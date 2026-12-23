<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import { getCurrentWebview } from '@tauri-apps/api/webview';
  import { open as openFileDialog } from '@tauri-apps/plugin-dialog';
  import type {
    ConflictPolicyDto,
    HostGroupDto,
    ImportPreviewDto,
    ImportResultDto,
    ImportSourceDto
  } from '$lib/bindings';
  import Modal from '$lib/components/Modal.svelte';
  import { Button, Icon } from '$lib/theme';
  import { cancelHostImport, confirmHostImport, previewHostImport } from '$lib/ipc/commands';
  import { computeImportRows, computeImportSummary, sourceDisplayLabel } from './hostImport';

  let {
    existingHostNames,
    existingGroups,
    onImported,
    onClose
  }: {
    existingHostNames: readonly string[];
    existingGroups: readonly HostGroupDto[];
    onImported: (result: ImportResultDto) => Promise<void> | void;
    onClose: () => void;
  } = $props();

  let step = $state<1 | 2>(1);
  let source = $state<ImportSourceDto>('auto');
  let loading = $state(false);
  let submitting = $state(false);
  let error = $state('');
  let dropActive = $state(false);

  let preview = $state<ImportPreviewDto | null>(null);
  let policy = $state<ConflictPolicyDto>('skip');
  let selectedIndices = $state<Set<number>>(new Set());
  let diagExpanded = $state(false);

  const SOURCE_OPTIONS: readonly {
    id: ImportSourceDto;
    title: string;
    badge?: string;
    subtitle: string;
    hint: string;
    filterText: string;
  }[] = [
    {
      id: 'auto',
      title: '自动识别',
      badge: '默认',
      subtitle: '按魔数与内容特征自动嗅探',
      hint: '支持 .xts、.xsh、OpenSSH config 文件或包含 .xsh 的文件夹；多选文件时逐文件嗅探，无法识别的单个文件自动跳过。',
      filterText: '支持 .xts / .xsh / OpenSSH config 文件或 Sessions 文件夹'
    },
    {
      id: 'xshell',
      title: 'Xshell',
      subtitle: '支持 .xts 导出包 / .xsh / 目录',
      hint: '在 Xshell 中点击「文件 → 导出」生成 .xts，或直接选择/拖入 .xsh 文件与 Sessions 文件夹。多层目录将自动映射为扁平分组（如「生产 / 华东」）。',
      filterText: '已过滤扩展名：.xts、.xsh（或直接选择目录）'
    },
    {
      id: 'sshConfig',
      title: 'OpenSSH Config',
      subtitle: '支持标准 config 配置文件',
      hint: '导入其他设备的标准 SSH config，完整保留 IdentityFile、ProxyJump、LocalForward、ForwardAgent 并落盘为 Manual 主机。',
      filterText: '支持任意 config / .conf 文本文件'
    }
  ];

  const activeSourceMeta = $derived(
    SOURCE_OPTIONS.find((opt) => opt.id === source) ?? SOURCE_OPTIONS[0]
  );

  const rows = $derived(
    preview ? computeImportRows(preview.candidates, policy, existingHostNames) : []
  );

  const summary = $derived(
    preview
      ? computeImportSummary(rows, selectedIndices, existingGroups, preview.skipped.length)
      : {
          willImportCount: 0,
          renamedCount: 0,
          conflictSkippedCount: 0,
          totalSkippedCount: 0,
          newGroups: []
        }
  );

  const selectableIndices = $derived(
    rows.filter((r) => !r.blockedBySkip).map((r) => r.candidate.index)
  );
  const allSelected = $derived(
    selectableIndices.length > 0 && selectableIndices.every((idx) => selectedIndices.has(idx))
  );
  const someSelected = $derived(
    selectableIndices.some((idx) => selectedIndices.has(idx)) && !allSelected
  );

  let unlistenDrop: (() => void) | undefined;
  let destroyed = false;

  onMount(() => {
    let webview: ReturnType<typeof getCurrentWebview>;
    try {
      webview = getCurrentWebview();
    } catch {
      return;
    }
    void webview
      .onDragDropEvent((event) => {
        if (destroyed || step !== 1 || loading) return;
        const p = event.payload;
        if (p.type === 'leave') {
          dropActive = false;
          return;
        }
        if (p.type === 'enter' || p.type === 'over') {
          dropActive = true;
          return;
        }
        if (p.type === 'drop') {
          dropActive = false;
          if (p.paths.length > 0) {
            void runPreview(p.paths);
          }
        }
      })
      .then((fn) => {
        if (destroyed) fn();
        else unlistenDrop = fn;
      })
      .catch(() => {});
  });

  onDestroy(() => {
    destroyed = true;
    unlistenDrop?.();
    if (preview) {
      void cancelHostImport(preview.previewId).catch(() => {});
    }
  });

  function discardPreview(): void {
    if (preview) {
      const id = preview.previewId;
      preview = null;
      void cancelHostImport(id).catch(() => {});
    }
  }

  function handleClose(): void {
    if (submitting || loading) return;
    discardPreview();
    onClose();
  }

  function goBack(): void {
    if (submitting) return;
    discardPreview();
    step = 1;
    error = '';
    diagExpanded = false;
  }

  async function choosePaths(directory: boolean): Promise<void> {
    if (loading) return;
    error = '';
    try {
      const filters =
        !directory && source === 'xshell'
          ? [{ name: 'Xshell 会话文件', extensions: ['xts', 'xsh'] }]
          : undefined;
      const selected = await openFileDialog({
        title: directory ? '选择 Xshell 会话文件夹' : '选择要导入的主机文件',
        multiple: true,
        directory,
        ...(filters ? { filters } : {})
      });
      if (destroyed || selected == null) return;
      const paths = Array.isArray(selected) ? selected : [selected];
      if (paths.length > 0) {
        await runPreview(paths);
      }
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
  }

  async function runPreview(paths: string[]): Promise<void> {
    if (loading) return;
    loading = true;
    error = '';
    try {
      discardPreview();
      const result = await previewHostImport(paths, source);
      if (destroyed) {
        void cancelHostImport(result.previewId).catch(() => {});
        return;
      }
      preview = result;
      policy = 'skip';
      selectedIndices = new Set(result.candidates.map((c) => c.index));
      diagExpanded = false;
      step = 2;
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      loading = false;
    }
  }

  function toggleRow(index: number, checked: boolean): void {
    const next = new Set(selectedIndices);
    if (checked) next.add(index);
    else next.delete(index);
    selectedIndices = next;
  }

  function toggleAll(checked: boolean): void {
    const next = new Set(selectedIndices);
    for (const idx of selectableIndices) {
      if (checked) next.add(idx);
      else next.delete(idx);
    }
    selectedIndices = next;
  }

  async function submitImport(): Promise<void> {
    if (!preview || submitting || summary.willImportCount === 0) return;
    submitting = true;
    error = '';
    try {
      const previewId = preview.previewId;
      const indices = rows
        .filter((r) => !r.blockedBySkip && selectedIndices.has(r.candidate.index))
        .map((r) => r.candidate.index);
      const result = await confirmHostImport(previewId, indices, policy);
      preview = null;
      await onImported(result);
      onClose();
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      submitting = false;
    }
  }

  const existingGroupLower = $derived(new Set(existingGroups.map((g) => g.name.toLowerCase())));
</script>

<Modal label="导入主机" size="wide" onClose={handleClose}>
  <div class="flex min-h-0 flex-col">
    <header class="flex items-center justify-between border-b border-default px-5 py-3.5">
      <div class="flex items-center gap-2.5">
        <h2 class="text-sm font-semibold">导入主机</h2>
        <span class="rounded-full bg-surface-inset px-2.5 py-0.5 text-xs text-muted">
          {step === 1 ? '步骤 1 / 2 · 选择来源与文件' : '步骤 2 / 2 · 预览确认'}
        </span>
      </div>
      <Button variant="icon" title="关闭" disabled={loading || submitting} onclick={handleClose}>
        <Icon name="close" size={16} />
      </Button>
    </header>

    <div class="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
      {#if step === 1}
        <div class="space-y-2">
          <p class="text-xs font-medium text-muted">选择来源格式</p>
          <div class="grid grid-cols-1 gap-2 sm:grid-cols-3">
            {#each SOURCE_OPTIONS as option (option.id)}
              <button
                type="button"
                class="rounded-xl border p-3 text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus {source ===
                option.id
                  ? 'border-primary bg-primary-soft'
                  : 'border-default bg-surface hover:border-strong'}"
                onclick={() => (source = option.id)}
              >
                <div class="flex items-center justify-between gap-2 text-xs font-semibold">
                  <span>{option.title}</span>
                  {#if option.badge}
                    <span class="rounded bg-primary/15 px-1.5 py-0.5 text-[11px] text-primary">
                      {option.badge}
                    </span>
                  {/if}
                </div>
                <p class="mt-1 text-xs text-muted">{option.subtitle}</p>
              </button>
            {/each}
          </div>
        </div>

        <div class="rounded-xl border border-default bg-surface-inset px-3.5 py-2.5 text-xs text-muted">
          {activeSourceMeta.hint}
        </div>

        <div
          class="flex flex-col items-center justify-center gap-3 rounded-xl border-2 border-dashed px-5 py-8 text-center transition {dropActive
            ? 'border-primary bg-primary-soft text-primary'
            : 'border-strong bg-surface'}"
        >
          <div class="grid h-10 w-10 place-items-center rounded-full bg-primary-soft text-primary">
            <Icon name="upload" size={18} />
          </div>
          <div class="space-y-1">
            <p class="text-sm font-medium">
              {loading ? '正在解析文件...' : '将文件或文件夹拖放到此处，或点击下方按钮选择'}
            </p>
            <p class="text-xs text-muted">{activeSourceMeta.filterText}</p>
          </div>
          <div class="flex flex-wrap items-center justify-center gap-2 pt-1">
            <Button variant="primary" disabled={loading} onclick={() => void choosePaths(false)}>
              <Icon name="file" size={14} />
              选择文件
            </Button>
            {#if source !== 'sshConfig'}
              <Button variant="ghost" disabled={loading} onclick={() => void choosePaths(true)}>
                <Icon name="folder" size={14} />
                选择文件夹
              </Button>
            {/if}
          </div>
        </div>
      {:else if preview}
        <div class="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
          <div class="rounded-xl border border-default bg-surface p-3">
            <div class="text-xs text-muted">识别来源</div>
            <div class="mt-1 truncate text-sm font-semibold">
              {sourceDisplayLabel(preview.detectedSources)}
            </div>
          </div>
          <div class="rounded-xl border border-default bg-surface p-3">
            <div class="text-xs text-muted">本次将导入</div>
            <div class="mt-1 font-mono text-sm font-semibold text-primary tabular-nums">
              {summary.willImportCount} 台
            </div>
          </div>
          <div class="rounded-xl border border-default bg-surface p-3">
            <div class="text-xs text-muted">将新建分组</div>
            <div class="mt-1 font-mono text-sm font-semibold text-status-ok tabular-nums">
              {summary.newGroups.length} 个
            </div>
          </div>
          <div class="rounded-xl border border-default bg-surface p-3">
            <div class="text-xs text-muted">跳过 / 冲突</div>
            <div class="mt-1 font-mono text-sm font-semibold text-status-warn tabular-nums">
              {summary.totalSkippedCount} 条
            </div>
          </div>
        </div>

        <div class="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-default bg-surface px-3.5 py-2.5 text-xs">
          <span class="font-medium">同名冲突处理策略：</span>
          <div class="flex flex-wrap items-center gap-4">
            <label class="inline-flex cursor-pointer items-center gap-1.5">
              <input
                type="radio"
                name="importConflictPolicy"
                value="skip"
                checked={policy === 'skip'}
                onchange={() => (policy = 'skip')}
              />
              <span>跳过冲突（默认，继续导入其余项）</span>
            </label>
            <label class="inline-flex cursor-pointer items-center gap-1.5">
              <input
                type="radio"
                name="importConflictPolicy"
                value="rename"
                checked={policy === 'rename'}
                onchange={() => (policy = 'rename')}
              />
              <span>自动重命名（如 <code class="font-mono">name (2)</code>）</span>
            </label>
          </div>
        </div>

        {#if preview.warnings.length > 0 || preview.skipped.length > 0}
          <div class="overflow-hidden rounded-xl border border-default bg-surface">
            <button
              type="button"
              class="flex w-full items-center justify-between px-3.5 py-2.5 text-left text-xs font-medium text-status-warn transition hover:bg-surface-inset"
              onclick={() => (diagExpanded = !diagExpanded)}
            >
              <span>
                注意：{preview.warnings.length} 条告警提示，{preview.skipped.length} 条不支持条目已自动跳过
              </span>
              <span class="text-muted">{diagExpanded ? '收起详情' : '展开详情'}</span>
            </button>
            {#if diagExpanded}
              <div class="max-h-36 space-y-1 overflow-y-auto border-t border-default px-3.5 py-2.5 text-xs text-muted">
                {#each preview.warnings as w, i (`w-${i}`)}
                  <p>• [告警] {w.message}</p>
                {/each}
                {#each preview.skipped as s, i (`s-${i}`)}
                  <p>• [跳过] {s.origin} — {s.reason}</p>
                {/each}
              </div>
            {/if}
          </div>
        {/if}

        {#if rows.length === 0}
          <div class="rounded-xl border border-default bg-surface px-4 py-10 text-center text-xs text-muted">
            未解析出可导入的 SSH 主机，请展开上方跳过详情或返回重新选择文件。
          </div>
        {:else}
          <div class="overflow-hidden rounded-xl border border-default bg-surface">
            <div class="max-h-72 overflow-auto">
              <table class="w-full border-collapse text-left text-xs">
                <thead class="sticky top-0 bg-surface-inset text-muted">
                  <tr class="border-b border-default">
                    <th class="w-9 py-2.5 pl-3 pr-2">
                      <input
                        type="checkbox"
                        aria-label="全选可导入主机"
                        checked={allSelected}
                        indeterminate={someSelected}
                        disabled={selectableIndices.length === 0}
                        onchange={(e) => toggleAll(e.currentTarget.checked)}
                      />
                    </th>
                    <th class="px-2 py-2.5 font-medium">名称</th>
                    <th class="px-2 py-2.5 font-medium">连接地址</th>
                    <th class="px-2 py-2.5 font-medium">分组</th>
                    <th class="px-2 py-2.5 font-medium">状态</th>
                  </tr>
                </thead>
                <tbody class="divide-y divide-default">
                  {#each rows as row (row.candidate.index)}
                    {@const c = row.candidate}
                    {@const isNewGroup =
                      !!c.groupName && !existingGroupLower.has(c.groupName.toLowerCase())}
                    <tr class={row.blockedBySkip ? 'opacity-55' : 'hover:bg-surface-inset/60'}>
                      <td class="py-2 pl-3 pr-2">
                        <input
                          type="checkbox"
                          aria-label="选择 {c.name}"
                          checked={!row.blockedBySkip && selectedIndices.has(c.index)}
                          disabled={row.blockedBySkip}
                          onchange={(e) => toggleRow(c.index, e.currentTarget.checked)}
                        />
                      </td>
                      <td class="px-2 py-2 font-medium">
                        {#if row.renamedTo}
                          <span class="mr-1 text-muted line-through">{c.name}</span>
                          <span class="text-primary">→ {row.renamedTo}</span>
                        {:else}
                          {c.name}
                        {/if}
                      </td>
                      <td class="px-2 py-2 font-mono text-muted">
                        {c.user}@{c.hostname}:{c.port}
                      </td>
                      <td class="px-2 py-2">
                        {#if c.groupName}
                          <span class="inline-flex items-center gap-1 rounded bg-surface-inset px-1.5 py-0.5">
                            {c.groupName}
                            {#if isNewGroup}
                              <span class="font-medium text-status-ok">新</span>
                            {/if}
                          </span>
                        {:else}
                          <span class="text-muted">无分组</span>
                        {/if}
                      </td>
                      <td class="px-2 py-2">
                        <div class="flex flex-wrap items-center gap-1">
                          <span
                            class="rounded px-1.5 py-0.5 {row.blockedBySkip
                              ? 'bg-status-warn-soft text-status-warn'
                              : row.renamedTo
                                ? 'bg-primary-soft text-primary'
                                : 'bg-status-ok-soft text-status-ok'}"
                          >
                            {row.conflictLabel}
                          </span>
                          {#if c.hasKey}
                            <span class="rounded bg-surface-inset px-1.5 py-0.5 text-muted">含私钥</span>
                          {/if}
                          {#if c.hasProxyJump}
                            <span class="rounded bg-surface-inset px-1.5 py-0.5 text-muted">跳板机</span>
                          {/if}
                        </div>
                      </td>
                    </tr>
                  {/each}
                </tbody>
              </table>
            </div>
          </div>
        {/if}
      {/if}

      {#if error}
        <p role="alert" class="rounded-lg bg-status-crit-soft px-3 py-2 text-xs text-status-crit">
          {error}
        </p>
      {/if}
    </div>

    <footer class="flex items-center justify-between gap-2 border-t border-default px-5 py-3">
      <div>
        {#if step === 2}
          <Button variant="ghost" disabled={submitting} onclick={goBack}>上一步</Button>
        {/if}
      </div>
      <div class="flex items-center gap-2">
        <Button variant="ghost" disabled={loading || submitting} onclick={handleClose}>取消</Button>
        {#if step === 2}
          <Button
            variant="primary"
            disabled={submitting || summary.willImportCount === 0}
            onclick={() => void submitImport()}
          >
            {submitting ? '导入中...' : `确认导入 (${summary.willImportCount} 台)`}
          </Button>
        {/if}
      </div>
    </footer>
  </div>
</Modal>
