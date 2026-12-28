<script lang="ts">
  import { onDestroy } from 'svelte';
  import { Icon } from '$lib/theme';
  import DangerConfirmModal from '$lib/components/DangerConfirmModal.svelte';
  import { isMac } from '$lib/platform';
  import { language } from '$lib/stores/language';
  import {
    shortcutLabels,
    shortcutOverrides,
    shortcutRecording,
    shortcuts
  } from '$lib/stores/shortcuts';
  import {
    SHORTCUT_REGISTRY,
    chordFromEvent,
    formatChord,
    isShortcutSupportedOnPlatform,
    type ConflictCheckResult,
    type KeyChord,
    type ShortcutId,
    type ShortcutScope
  } from '$lib/stores/shortcuts.logic';

  type PendingAction =
    | {
        kind: 'conflict';
        targetId: ShortcutId;
        chord: KeyChord;
        conflicts: ShortcutId[];
        canSwap: boolean;
      }
    | {
        kind: 'warning';
        targetId: ShortcutId;
        chord: KeyChord;
        shellHint: string;
      };

  const SCOPE_ORDER: readonly ShortcutScope[] = ['global', 'terminal', 'dashboard', 'editor'];

  const COPY = {
    en: {
      title: 'Keyboard shortcuts',
      expand: 'Configure',
      collapse: 'Collapse',
      customBadge: (n: number) => `${n} custom`,
      summaryDefault: (total: number) =>
        `${total} shortcuts · All defaults. Expand to customize bindings and manage conflicts.`,
      summaryCustom: (total: number, custom: number) =>
        `${total} shortcuts · ${custom} customized. Expand to adjust or reset.`,
      searchPlaceholder: 'Filter shortcuts by action or key…',
      resetAll: 'Reset all',
      resetAllTitle: 'Reset all shortcuts?',
      resetAllBody: 'All custom shortcuts will be restored to their platform defaults.',
      resetAllAck: 'Restore all shortcuts to defaults',
      resetAllConfirm: 'Reset all',
      unset: 'Not set',
      recording: 'Press shortcut…',
      recordingHint:
        'Press a new key combination · Esc to cancel · Backspace to clear · If nothing happens, the key may be captured by the OS or another app.',
      clear: 'Clear shortcut',
      resetOne: 'Reset to default',
      modified: 'Custom',
      noMatches: 'No shortcuts match your filter.',
      scopes: {
        global: 'Global',
        terminal: 'Terminal',
        dashboard: 'Dashboard',
        editor: 'File Editor & Preview'
      } satisfies Record<ShortcutScope, string>,
      actions: {
        'palette.toggle': { name: 'Command palette', desc: 'Open or close the quick navigator' },
        'sidebar.toggle': { name: 'Toggle sidebar', desc: 'Collapse or expand the left sidebar' },
        'streamer.toggle': { name: 'Streamer mode', desc: 'Mask host addresses for demos' },
        'sync.toggle': { name: 'Sync terminal input', desc: 'Broadcast input across split panes' },
        'tab.close': { name: 'Close active tab', desc: 'Close the focused session tab' },
        'pane.prev': { name: 'Previous split pane', desc: 'Move focus to the previous pane' },
        'pane.next': { name: 'Next split pane', desc: 'Move focus to the next pane' },
        'terminal.search': { name: 'Find in terminal', desc: 'Open the terminal search bar' },
        'terminal.searchNext': { name: 'Next search match', desc: 'Jump to the next match' },
        'terminal.searchPrev': { name: 'Previous search match', desc: 'Jump to the previous match' },
        'terminal.copy': { name: 'Copy terminal selection', desc: 'Copy selected text in terminal' },
        'dashboard.refresh': { name: 'Refresh metrics', desc: 'Refresh host metrics on Dashboard' },
        'dashboard.group': { name: 'Group by tag', desc: 'Toggle tag grouping on Dashboard' },
        'dashboard.layoutCard': { name: 'Card layout', desc: 'Switch Dashboard to card view' },
        'dashboard.layoutIcon': { name: 'Icon layout', desc: 'Switch Dashboard to icon view' },
        'dashboard.layoutList': { name: 'List layout', desc: 'Switch Dashboard to list view' },
        'editor.find': { name: 'Find in file', desc: 'Search inside file editor or preview' },
        'editor.save': { name: 'Save file', desc: 'Save edits in the file editor' }
      } satisfies Record<ShortcutId, { name: string; desc: string }>,
      errors: {
        reserved_escape: 'Esc is reserved for closing dialogs and canceling actions.',
        reserved_system: 'This shortcut is reserved by the system or application menu.',
        bare_key_disallowed: 'Add a modifier key (Ctrl / Alt / Shift / Cmd) or use a function key.'
      },
      conflictWith: (names: string) => `Conflicts with "${names}".`,
      replaceAction: 'Replace & clear existing',
      swapAction: 'Swap',
      shellWarn: (hint: string) =>
        `This intercepts remote shell control sequence ${hint} when focused in terminal.`,
      useAnyway: 'Use anyway',
      cancel: 'Cancel'
    },
    zh: {
      title: '快捷键',
      expand: '展开配置',
      collapse: '收起',
      customBadge: (n: number) => `已自定义 ${n} 项`,
      summaryDefault: (total: number) =>
        `共 ${total} 项快捷键 · 全部为默认配置，点击右侧展开进行自定义与冲突管理。`,
      summaryCustom: (total: number, custom: number) =>
        `共 ${total} 项快捷键 · 已自定义 ${custom} 项，展开可继续调整或恢复默认。`,
      searchPlaceholder: '搜索功能名称或快捷键…',
      resetAll: '全部恢复默认',
      resetAllTitle: '恢复全部默认快捷键？',
      resetAllBody: '所有自定义快捷键都将重置为当前平台的默认配置。',
      resetAllAck: '确认将全部快捷键恢复为默认',
      resetAllConfirm: '恢复默认',
      unset: '未设置',
      recording: '请按下快捷键…',
      recordingHint:
        '请按下新的组合键 · Esc 取消 · Backspace 清空 · 若按键无响应，可能已被系统或其他软件的全局快捷键占用',
      clear: '清空快捷键',
      resetOne: '恢复默认',
      modified: '已自定义',
      noMatches: '没有匹配的快捷键。',
      scopes: {
        global: '全局',
        terminal: '终端',
        dashboard: '仪表盘',
        editor: '文件编辑与预览'
      } satisfies Record<ShortcutScope, string>,
      actions: {
        'palette.toggle': { name: '命令面板', desc: '打开或关闭快捷跳转面板' },
        'sidebar.toggle': { name: '展开 / 收起侧边栏', desc: '手动切换左侧导航栏宽度' },
        'streamer.toggle': { name: '演示模式', desc: '遮盖真实主机地址，便于录屏分享' },
        'sync.toggle': { name: '同步终端输入', desc: '开启或关闭多终端同步输入' },
        'tab.close': { name: '关闭当前标签页', desc: '关闭当前激活的会话标签' },
        'pane.prev': { name: '切换到上一个分屏', desc: '在分屏内向前移动焦点' },
        'pane.next': { name: '切换到下一个分屏', desc: '在分屏内向后移动焦点' },
        'terminal.search': { name: '终端内查找', desc: '打开终端搜索栏' },
        'terminal.searchNext': { name: '下一个匹配项', desc: '跳转到下一个搜索结果' },
        'terminal.searchPrev': { name: '上一个匹配项', desc: '跳转到上一个搜索结果' },
        'terminal.copy': { name: '复制终端选区', desc: '复制终端中选中的文本' },
        'dashboard.refresh': { name: '刷新指标', desc: '在仪表盘手动刷新主机监控指标' },
        'dashboard.group': { name: '按标签分组', desc: '切换仪表盘标签分组展示' },
        'dashboard.layoutCard': { name: '卡片视图', desc: '切换仪表盘为卡片布局' },
        'dashboard.layoutIcon': { name: '图标视图', desc: '切换仪表盘为图标布局' },
        'dashboard.layoutList': { name: '列表视图', desc: '切换仪表盘为列表布局' },
        'editor.find': { name: '文件内查找', desc: '在文件编辑器或预览窗口内搜索' },
        'editor.save': { name: '保存文件', desc: '保存文件编辑器中的修改' }
      } satisfies Record<ShortcutId, { name: string; desc: string }>,
      errors: {
        reserved_escape: 'Esc 保留用于关闭弹窗和取消操作，无法绑定。',
        reserved_system: '该组合键已被系统或原生应用菜单保留，无法绑定。',
        bare_key_disallowed: '请搭配修饰键（Ctrl / Alt / Shift / ⌘）或使用功能键（F1–F12）。'
      },
      conflictWith: (names: string) => `与「${names}」冲突。`,
      replaceAction: '替换并清空原绑定',
      swapAction: '互换两者',
      shellWarn: (hint: string) => `该按键会拦截远端 Shell 的控制序列 ${hint}。`,
      useAnyway: '仍要使用',
      cancel: '取消'
    }
  } as const;

  const copy = $derived($language === 'zh-CN' ? COPY.zh : COPY.en);

  let expanded = $state(false);
  let query = $state('');
  let recordingId = $state<ShortcutId | null>(null);
  let errorMsg = $state<string | null>(null);
  let pending = $state<PendingAction | null>(null);
  let confirmResetAll = $state(false);

  const supportedTotal = $derived(
    SHORTCUT_REGISTRY.filter((def) => isShortcutSupportedOnPlatform(def, isMac)).length
  );
  const customCount = $derived(Object.keys($shortcutOverrides).length);
  const hasCustomOverrides = $derived(customCount > 0);

  function toggleExpanded(): void {
    expanded = !expanded;
    if (!expanded) stopRecording();
  }

  const visibleGroups = $derived.by(() => {
    const q = query.trim().toLowerCase();
    return SCOPE_ORDER.map((scope) => {
      const items = SHORTCUT_REGISTRY.filter((def) => {
        if (def.scope !== scope) return false;
        if (!isShortcutSupportedOnPlatform(def, isMac)) return false;
        if (!q) return true;
        const meta = copy.actions[def.id];
        const label = $shortcutLabels[def.id];
        return (
          meta.name.toLowerCase().includes(q) ||
          meta.desc.toLowerCase().includes(q) ||
          label.toLowerCase().includes(q)
        );
      });
      return { scope, items };
    }).filter((g) => g.items.length > 0);
  });

  function startRecording(id: ShortcutId): void {
    recordingId = id;
    errorMsg = null;
    pending = null;
    shortcutRecording.set(true);
  }

  function stopRecording(): void {
    recordingId = null;
    errorMsg = null;
    pending = null;
    shortcutRecording.set(false);
  }

  function applyCheck(id: ShortcutId, chord: KeyChord, result: ConflictCheckResult): void {
    if (result.kind === 'ok') {
      shortcuts.set(id, chord, 'normal');
      stopRecording();
      return;
    }
    if (result.kind === 'error') {
      errorMsg = copy.errors[result.reason];
      pending = null;
      return;
    }
    if (result.kind === 'conflict') {
      errorMsg = null;
      pending = {
        kind: 'conflict',
        targetId: id,
        chord,
        conflicts: result.conflicts,
        canSwap: result.canSwap
      };
      return;
    }
    errorMsg = null;
    pending = {
      kind: 'warning',
      targetId: id,
      chord,
      shellHint: result.shellHint
    };
  }

  function onWindowKeydown(e: KeyboardEvent): void {
    if (!recordingId) return;
    if (e.isComposing || e.keyCode === 229) return;

    e.preventDefault();
    e.stopPropagation();

    if (e.key === 'Escape' && !e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey) {
      stopRecording();
      return;
    }

    if (
      !pending &&
      e.key === 'Backspace' &&
      !e.ctrlKey &&
      !e.altKey &&
      !e.shiftKey &&
      !e.metaKey
    ) {
      shortcuts.clear(recordingId);
      stopRecording();
      return;
    }

    const chord = chordFromEvent(e);
    if (!chord) return;

    const result = shortcuts.check(recordingId, chord);
    applyCheck(recordingId, chord, result);
  }

  function confirmPending(mode: 'replace' | 'swap' | 'normal'): void {
    if (!pending) return;
    shortcuts.set(pending.targetId, pending.chord, mode);
    stopRecording();
  }

  onDestroy(() => {
    shortcutRecording.set(false);
  });
</script>

<svelte:window onkeydown={onWindowKeydown} />

<div>
  <!-- Compact summary header (always visible) -->
  <div class="flex items-center justify-between gap-4">
    <div class="min-w-0">
      <div class="flex flex-wrap items-center gap-2">
        <h2 class="text-sm font-semibold">{copy.title}</h2>
        {#if hasCustomOverrides}
          <span class="rounded-full bg-primary-soft px-2 py-0.5 text-[11px] font-medium text-primary">
            {copy.customBadge(customCount)}
          </span>
        {/if}
      </div>
      <p class="mt-1 text-xs text-muted">
        {hasCustomOverrides
          ? copy.summaryCustom(supportedTotal, customCount)
          : copy.summaryDefault(supportedTotal)}
      </p>
    </div>

    <button
      type="button"
      aria-expanded={expanded}
      onclick={toggleExpanded}
      class="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-default bg-surface-inset px-3 py-1.5 text-xs font-medium text-fg transition hover:border-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
    >
      <span>{expanded ? copy.collapse : copy.expand}</span>
      <svg
        class="h-3.5 w-3.5 text-muted transition-transform duration-200 motion-reduce:transition-none {expanded
          ? 'rotate-180'
          : ''}"
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        stroke-width="1.8"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <path d="M4 6l4 4 4-4" />
      </svg>
    </button>
  </div>

  <!-- Smooth collapsible body -->
  <div
    class="grid transition-[grid-template-rows,opacity] duration-200 ease-out motion-reduce:transition-none {expanded
      ? 'grid-rows-[1fr] opacity-100'
      : 'grid-rows-[0fr] opacity-0'}"
  >
    <div class="overflow-hidden">
      {#if expanded}
        <div class="mt-4 space-y-4 border-t border-default pt-4">
          <div class="flex flex-wrap items-center justify-between gap-2">
    <div class="relative min-w-[12rem] flex-1">
      <span
        class="pointer-events-none absolute inset-y-0 left-2.5 flex items-center text-faint"
        aria-hidden="true"
      >
        <Icon name="search" size={13} />
      </span>
      <input
        type="text"
        bind:value={query}
        placeholder={copy.searchPlaceholder}
        aria-label={copy.searchPlaceholder}
        class="w-full rounded-lg border border-default bg-surface-inset py-1.5 pl-8 pr-3 text-xs text-fg placeholder:text-faint focus-visible:border-primary focus-visible:outline-none"
      />
    </div>
    <button
      type="button"
      disabled={!hasCustomOverrides}
      onclick={() => (confirmResetAll = true)}
      class="rounded-lg border border-default bg-surface-inset px-3 py-1.5 text-xs text-muted transition hover:text-fg disabled:cursor-not-allowed disabled:opacity-45"
    >
      {copy.resetAll}
    </button>
  </div>

  {#if recordingId}
    <p class="rounded-lg border border-primary/30 bg-primary-soft/40 px-3 py-2 text-xs text-muted">
      {copy.recordingHint}
    </p>
  {/if}

  {#if visibleGroups.length === 0}
    <p class="py-4 text-center text-xs text-faint">{copy.noMatches}</p>
  {:else}
    <div class="space-y-5">
      {#each visibleGroups as group (group.scope)}
        <div>
          <h3 class="mb-2 text-[11px] font-medium uppercase tracking-wider text-faint">
            {copy.scopes[group.scope]}
          </h3>
          <div class="divide-y divide-default rounded-xl border border-default bg-surface-inset/40">
            {#each group.items as def (def.id)}
              {@const meta = copy.actions[def.id]}
              {@const label = $shortcutLabels[def.id]}
              {@const isRecording = recordingId === def.id}
              {@const isModified = Object.prototype.hasOwnProperty.call($shortcutOverrides, def.id)}
              <div class="px-3.5 py-2.5">
                <div class="flex items-center justify-between gap-3">
                  <div class="min-w-0">
                    <div class="flex items-center gap-2">
                      <span class="truncate text-sm text-fg">{meta.name}</span>
                      {#if isModified}
                        <span
                          class="rounded-full bg-primary-soft px-1.5 py-0.5 text-[10px] font-medium text-primary"
                        >
                          {copy.modified}
                        </span>
                      {/if}
                    </div>
                    <p class="truncate text-xs text-muted">{meta.desc}</p>
                  </div>

                  <div class="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      data-shortcut-id={def.id}
                      aria-pressed={isRecording}
                      onclick={() => (isRecording ? stopRecording() : startRecording(def.id))}
                      class="min-w-[5.25rem] rounded-lg border px-2.5 py-1 text-center font-mono text-xs transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus {isRecording
                        ? 'border-primary bg-primary-soft text-primary ring-2 ring-primary/30'
                        : label
                          ? 'border-default bg-surface text-fg hover:border-strong'
                          : 'border-dashed border-default bg-transparent text-faint hover:border-strong hover:text-muted'}"
                    >
                      {#if isRecording}
                        {pending ? formatChord(pending.chord, isMac) : copy.recording}
                      {:else}
                        {label || copy.unset}
                      {/if}
                    </button>

                    {#if label && !isRecording}
                      <button
                        type="button"
                        title={copy.clear}
                        aria-label={`${copy.clear}: ${meta.name}`}
                        onclick={() => shortcuts.clear(def.id)}
                        class="grid h-7 w-7 place-items-center rounded-md text-faint transition hover:bg-surface-inset hover:text-fg"
                      >
                        <Icon name="close" size={12} />
                      </button>
                    {/if}

                    {#if isModified && !isRecording}
                      <button
                        type="button"
                        title={copy.resetOne}
                        aria-label={`${copy.resetOne}: ${meta.name}`}
                        onclick={() => shortcuts.reset(def.id)}
                        class="grid h-7 w-7 place-items-center rounded-md text-faint transition hover:bg-surface-inset hover:text-fg"
                      >
                        <Icon name="refresh" size={12} />
                      </button>
                    {/if}
                  </div>
                </div>

                {#if isRecording && errorMsg}
                  <p class="mt-2 text-xs text-status-crit" role="alert">{errorMsg}</p>
                {/if}

                {#if isRecording && pending && pending.targetId === def.id}
                  <div
                    class="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs {pending.kind === 'conflict'
                      ? 'border-status-crit/40 bg-status-crit/10 text-fg'
                      : 'border-status-warn/40 bg-status-warn/10 text-fg'}"
                    role="alert"
                  >
                    <span>
                      {#if pending.kind === 'conflict'}
                        {copy.conflictWith(
                          pending.conflicts.map((cid) => copy.actions[cid].name).join(' / ')
                        )}
                      {:else}
                        {copy.shellWarn(pending.shellHint)}
                      {/if}
                    </span>
                    <div class="flex items-center gap-1.5">
                      {#if pending.kind === 'conflict'}
                        <button
                          type="button"
                          onclick={() => confirmPending('replace')}
                          class="rounded-md bg-status-crit px-2.5 py-1 text-xs font-medium text-white transition hover:opacity-90"
                        >
                          {copy.replaceAction}
                        </button>
                        {#if pending.canSwap}
                          <button
                            type="button"
                            onclick={() => confirmPending('swap')}
                            class="rounded-md border border-default bg-surface px-2.5 py-1 text-xs text-fg transition hover:border-strong"
                          >
                            {copy.swapAction}
                          </button>
                        {/if}
                      {:else}
                        <button
                          type="button"
                          onclick={() => confirmPending('normal')}
                          class="rounded-md bg-status-warn px-2.5 py-1 text-xs font-medium text-white transition hover:opacity-90"
                        >
                          {copy.useAnyway}
                        </button>
                      {/if}
                      <button
                        type="button"
                        onclick={stopRecording}
                        class="rounded-md border border-default bg-surface px-2.5 py-1 text-xs text-muted transition hover:text-fg"
                      >
                        {copy.cancel}
                      </button>
                    </div>
                  </div>
                {/if}
              </div>
            {/each}
          </div>
        </div>
      {/each}
    </div>
  {/if}
        </div>
      {/if}
    </div>
  </div>
</div>

{#if confirmResetAll}
  <DangerConfirmModal
    title={copy.resetAllTitle}
    description={copy.resetAllBody}
    ackLabel={copy.resetAllAck}
    confirmLabel={copy.resetAllConfirm}
    onConfirm={() => {
      shortcuts.resetAll();
      confirmResetAll = false;
    }}
    onCancel={() => (confirmResetAll = false)}
  />
{/if}
