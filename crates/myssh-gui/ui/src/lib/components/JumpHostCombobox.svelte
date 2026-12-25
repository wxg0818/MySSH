<script lang="ts">
  // ProxyJump combobox for HostEditor: pulls deduplicated known hosts (excluding
  // the host currently being edited) + shared jump_history.toml entries, filters
  // locally while typing, validates via `resolve_chain` on blur, and lets users
  // forget individual history entries. History persistence happens only on save.
  import type { JumpCandidateDto } from '$lib/bindings';
  import { Icon } from '$lib/theme';
  import { forgetJumpHost, listJumpCandidates, validateJumpSpec } from '$lib/ipc/commands';

  let {
    value = $bindable(''),
    excludeHost,
    targetName,
    targetHostname,
    targetUser,
    targetPort,
    disabled = false,
    onChange,
    onValidationChange
  }: {
    value?: string;
    excludeHost?: string;
    targetName: string;
    targetHostname: string;
    targetUser: string;
    targetPort: number;
    disabled?: boolean;
    onChange?: () => void;
    onValidationChange?: (error: string | null) => void;
  } = $props();

  let candidates = $state<JumpCandidateDto[]>([]);
  let loaded = $state(false);
  let open = $state(false);
  let activeIndex = $state(-1);
  let validationError = $state<string | null>(null);
  let resolvedHops = $state<string[]>([]);
  let validateSeq = 0;

  const query = $derived(value.trim().toLowerCase());
  const filtered = $derived(
    candidates.filter((c) => {
      if (!query) return true;
      return (
        c.value.toLowerCase().includes(query) ||
        (c.detail?.toLowerCase().includes(query) ?? false)
      );
    })
  );
  const knownFiltered = $derived(filtered.filter((c) => c.source === 'knownHost'));
  const historyFiltered = $derived(filtered.filter((c) => c.source === 'history'));
  const orderedFiltered = $derived([...knownFiltered, ...historyFiltered]);

  async function ensureLoaded(): Promise<void> {
    if (loaded) return;
    try {
      candidates = await listJumpCandidates(excludeHost);
      loaded = true;
    } catch {
      candidates = [];
    }
  }

  export async function runValidation(): Promise<boolean> {
    const seq = ++validateSeq;
    const trimmed = value.trim();
    if (!trimmed || trimmed.toLowerCase() === 'none') {
      validationError = null;
      resolvedHops = [];
      onValidationChange?.(null);
      return true;
    }
    try {
      const hops = await validateJumpSpec(
        targetName.trim() || targetHostname.trim() || 'host',
        targetHostname.trim(),
        targetUser.trim() || 'root',
        Number.isFinite(targetPort) && targetPort > 0 ? targetPort : 22,
        trimmed
      );
      if (seq !== validateSeq) return validationError == null;
      validationError = null;
      resolvedHops = hops;
      onValidationChange?.(null);
      return true;
    } catch (e) {
      if (seq !== validateSeq) return validationError == null;
      const msg = e instanceof Error ? e.message : String(e);
      validationError = msg;
      resolvedHops = [];
      onValidationChange?.(msg);
      return false;
    }
  }

  function pick(next: string): void {
    value = next;
    open = false;
    activeIndex = -1;
    onChange?.();
    void runValidation();
  }

  function clearValue(): void {
    value = '';
    validationError = null;
    resolvedHops = [];
    onValidationChange?.(null);
    onChange?.();
  }

  async function removeHistory(target: string, e: MouseEvent): Promise<void> {
    e.preventDefault();
    e.stopPropagation();
    candidates = candidates.filter((c) => !(c.source === 'history' && c.value === target));
    try {
      await forgetJumpHost(target);
    } catch {
      // Best-effort removal; reload on next open.
      loaded = false;
    }
  }

  function onFocus(): void {
    open = true;
    activeIndex = -1;
    void ensureLoaded();
  }

  function onBlur(): void {
    // Allow mousedown on dropdown items before closing.
    setTimeout(() => {
      open = false;
      activeIndex = -1;
    }, 120);
    void runValidation();
  }

  function onKeydown(e: KeyboardEvent): void {
    if (!open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      open = true;
      void ensureLoaded();
      return;
    }
    if (!open || orderedFiltered.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      activeIndex = (activeIndex + 1) % orderedFiltered.length;
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      activeIndex = activeIndex <= 0 ? orderedFiltered.length - 1 : activeIndex - 1;
    } else if (e.key === 'Enter' && activeIndex >= 0) {
      e.preventDefault();
      pick(orderedFiltered[activeIndex].value);
    } else if (e.key === 'Escape') {
      e.stopPropagation();
      open = false;
      activeIndex = -1;
    }
  }
</script>

<div class="space-y-1.5">
  <div class="flex items-center justify-between gap-2 text-xs font-medium text-muted">
    <label for="host-proxy-jump">跳板机 (ProxyJump)</label>
    {#if resolvedHops.length > 0 && !validationError}
      <span class="truncate font-mono text-[11px] font-normal text-primary">
        本机 → {resolvedHops.join(' → ')} → {targetName.trim() || targetHostname.trim() || '目标'}
      </span>
    {/if}
  </div>

  <div class="relative">
    <div
      class="flex items-center rounded-lg border bg-surface px-3 py-2 text-sm text-fg transition focus-within:ring-2 focus-within:ring-focus {validationError
        ? 'border-status-crit'
        : 'border-default focus-within:border-strong'}"
    >
      <input
        id="host-proxy-jump"
        type="text"
        bind:value
        {disabled}
        autocomplete="off"
        role="combobox"
        aria-expanded={open}
        aria-controls="jump-host-listbox"
        aria-invalid={validationError ? 'true' : undefined}
        class="w-full min-w-0 bg-transparent font-mono text-sm text-fg placeholder:text-faint focus:outline-none disabled:opacity-50"
        placeholder="选择已有主机或输入 user@host:port（支持多跳 a,b）"
        onfocus={onFocus}
        onblur={onBlur}
        oninput={() => {
          open = true;
          activeIndex = -1;
          validationError = null;
          onValidationChange?.(null);
          onChange?.();
        }}
        onkeydown={onKeydown}
      />
      {#if value && !disabled}
        <button
          type="button"
          class="ml-1.5 grid h-5 w-5 shrink-0 place-items-center rounded text-muted transition hover:bg-surface-inset hover:text-fg"
          title="清空跳板机（直连）"
          aria-label="清空跳板机"
          onmousedown={(e) => e.preventDefault()}
          onclick={clearValue}
        >
          <Icon name="close" size={12} />
        </button>
      {/if}
    </div>

    {#if open && !disabled}
      <div
        id="jump-host-listbox"
        role="listbox"
        class="absolute left-0 right-0 top-[calc(100%+4px)] z-30 max-h-52 overflow-y-auto rounded-xl border border-default bg-surface py-1 shadow-soft"
      >
        {#if knownFiltered.length > 0}
          <div class="px-3 pb-1 pt-1.5 text-[11px] font-semibold text-faint">已有主机</div>
          {#each knownFiltered as item, idx (item.value)}
            <div
              role="option"
              tabindex="-1"
              aria-selected={activeIndex === idx}
              class="flex cursor-pointer items-center justify-between gap-2 px-3 py-1.5 text-xs transition {activeIndex === idx
                ? 'bg-primary-soft text-primary'
                : 'text-fg hover:bg-surface-inset'}"
              onmousedown={(e) => {
                e.preventDefault();
                pick(item.value);
              }}
            >
              <span class="truncate font-mono font-medium">{item.value}</span>
              {#if item.detail}
                <span class="shrink-0 font-mono text-[11px] text-muted">{item.detail}</span>
              {/if}
            </div>
          {/each}
        {/if}

        {#if historyFiltered.length > 0}
          <div
            class="px-3 pb-1 pt-1.5 text-[11px] font-semibold text-faint {knownFiltered.length > 0
              ? 'mt-1 border-t border-default'
              : ''}"
          >
            历史输入
          </div>
          {#each historyFiltered as item, hIdx (item.value)}
            {@const flatIdx = knownFiltered.length + hIdx}
            <div
              role="option"
              tabindex="-1"
              aria-selected={activeIndex === flatIdx}
              class="group flex cursor-pointer items-center justify-between gap-2 px-3 py-1.5 text-xs transition {activeIndex === flatIdx
                ? 'bg-primary-soft text-primary'
                : 'text-fg hover:bg-surface-inset'}"
              onmousedown={(e) => {
                e.preventDefault();
                pick(item.value);
              }}
            >
              <span class="truncate font-mono">{item.value}</span>
              <button
                type="button"
                class="shrink-0 rounded px-1.5 py-0.5 text-[11px] text-muted opacity-0 transition hover:text-status-crit group-hover:opacity-100 focus-visible:opacity-100"
                title="移除历史记录"
                aria-label={`移除历史 ${item.value}`}
                onmousedown={(e) => void removeHistory(item.value, e)}
              >
                删除
              </button>
            </div>
          {/each}
        {/if}

        {#if orderedFiltered.length === 0}
          <div class="px-3 py-2 text-xs text-faint">无匹配候选，可直接输入跳板地址后保存</div>
        {/if}
      </div>
    {/if}
  </div>

  {#if validationError}
    <p role="alert" class="text-xs text-status-crit">{validationError}</p>
  {:else}
    <p class="text-xs text-faint">留空或填 none 表示直连；支持别名、user@host:port 或逗号多跳。</p>
  {/if}
</div>
