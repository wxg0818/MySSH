<script lang="ts">
  import { Icon, StatusDot, type Status } from '$lib/theme';
  import { formatBytes } from '$lib/stores/sftp';
  import {
    transferHistory,
    summarizeHistory,
    filterHistory,
    formatDuration,
    formatTransferTime,
    isRecordActive,
    type TransferFilter,
    type TransferRecord
  } from '$lib/stores/transferHistory';
  import { dialogs } from '$lib/stores/dialogs';
  import { palette } from '$lib/stores/palette';
  import { maskText } from '$lib/stores/streamer';
  import { shellCopy } from './shellCopy';

  let {
    open,
    sftpSessionId,
    scopeLabel,
    statusDot,
    connected = true,
    triggerEl,
    onClose
  }: {
    open: boolean;
    sftpSessionId: number;
    scopeLabel: string;
    statusDot: Status;
    connected?: boolean;
    triggerEl?: HTMLElement;
    onClose: () => void;
  } = $props();

  let panelEl = $state<HTMLDivElement>();
  let filter = $state<TransferFilter>('all');
  let now = $state(typeof performance !== 'undefined' ? performance.now() : Date.now());
  let errorTooltip = $state<{ text: string; right: number; bottom: number } | null>(null);
  let lastSessionId: number | undefined;

  const copy = $derived($shellCopy.transfers);
  const items = $derived($transferHistory.get(sftpSessionId) ?? []);
  const summary = $derived(summarizeHistory(items));
  const filtered = $derived(filterHistory(items, filter));

  $effect(() => {
    if (sftpSessionId !== lastSessionId) {
      lastSessionId = sftpSessionId;
      filter = 'all';
    }
  });

  $effect(() => {
    if (!open || !summary.active) return;
    now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const timer = setInterval(() => {
      now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    }, 100);
    return () => clearInterval(timer);
  });

  function onWindowPointerDown(e: PointerEvent): void {
    if (!open) return;
    const target = e.target as Node | null;
    if (!target) return;
    if (panelEl?.contains(target) || triggerEl?.contains(target)) return;
    onClose();
  }

  function onWindowKeyDown(e: KeyboardEvent): void {
    if (!open || e.key !== 'Escape') return;
    if ($dialogs.length > 0 || $palette.open) return;
    e.preventDefault();
    onClose();
  }

  function progressPercent(item: TransferRecord): number {
    if (item.total <= 0) return 0;
    return Math.min(99, Math.round((item.done / item.total) * 100));
  }

  function displaySize(item: TransferRecord): string {
    const bytes = item.total > 0 ? item.total : item.done;
    if (bytes === 0 && item.status === 'preparing') return '—';
    return formatBytes(bytes);
  }

  function displayDuration(item: TransferRecord): string {
    if (isRecordActive(item.status)) {
      return formatDuration(Math.max(item.durationMs, now - item.startedAt));
    }
    return formatDuration(item.durationMs);
  }

  function itemTooltip(item: TransferRecord): string {
    return item.kind === 'upload'
      ? `${item.localPath} → ${item.remotePath}`
      : `${item.remotePath} → ${item.localPath}`;
  }

  $effect(() => {
    if (!open) errorTooltip = null;
  });

  function formatErrorText(raw?: string): string {
    if (!raw) return '';
    // Collapse adjacent duplicated error suffixes such as "Permission denied: Permission denied".
    const parts = raw.split(': ').filter(Boolean);
    const deduped: string[] = [];
    for (const part of parts) {
      if (deduped.at(-1) !== part) deduped.push(part);
    }
    return $maskText(deduped.join(': '));
  }

  function showErrorTooltip(el: HTMLElement, raw?: string): void {
    const text = formatErrorText(raw);
    if (!text) return;
    const rect = el.getBoundingClientRect();
    errorTooltip = {
      text,
      right: Math.max(12, window.innerWidth - rect.right),
      bottom: Math.max(12, window.innerHeight - rect.top + 8)
    };
  }

  function hideErrorTooltip(): void {
    errorTooltip = null;
  }

  function retryItem(item: TransferRecord): void {
    if (!connected) return;
    hideErrorTooltip();
    filter = 'all';
    transferHistory.retry(item);
  }
</script>

<svelte:window onpointerdown={onWindowPointerDown} onkeydown={onWindowKeyDown} />

{#if open}
  <div
    bind:this={panelEl}
    role="region"
    aria-label={copy.title}
    class="transfer-popover fixed bottom-10 right-3 z-[55] flex max-h-[365px] w-[680px] max-w-[calc(100vw-24px)] flex-col overflow-hidden rounded-xl border border-default bg-surface-raised shadow-soft"
  >
    <!-- Popover Header -->
    <div class="flex shrink-0 items-center justify-between gap-2 border-b border-default bg-surface-raised px-4 py-2.5">
      <div class="flex min-w-0 items-center gap-2">
        <span class="shrink-0 text-[13px] font-semibold text-fg">{copy.title}</span>
        <span
          class="inline-flex min-w-0 items-center gap-1.5 rounded-full border border-default bg-surface-inset px-2 py-0.5 text-[11px] text-muted"
          title={scopeLabel}
        >
          <StatusDot status={statusDot} size={6} />
          <span class="truncate font-medium">{scopeLabel}</span>
        </span>
      </div>
      <div class="flex shrink-0 items-center gap-1">
        <button
          type="button"
          class="rounded-md px-2 py-1 text-[11px] text-muted transition hover:bg-surface-inset hover:text-fg disabled:cursor-not-allowed disabled:opacity-40"
          disabled={summary.success === 0}
          onclick={() => transferHistory.clearCompleted(sftpSessionId)}
        >
          {copy.clearCompleted}
        </button>
        <button
          type="button"
          title={copy.close}
          aria-label={copy.close}
          class="flex h-6 w-6 items-center justify-center rounded-md text-muted transition hover:bg-surface-inset hover:text-fg"
          onclick={onClose}
        >
          <Icon name="close" size={14} />
        </button>
      </div>
    </div>

    <!-- Summary & Filter Strip -->
    <div class="flex shrink-0 items-center gap-2 border-b border-default bg-surface-inset/60 px-4 py-2 text-xs">
      <button
        type="button"
        class="flex items-center gap-1 rounded-md px-2 py-0.5 font-medium transition {filter === 'all'
          ? 'bg-surface text-fg ring-1 ring-default'
          : 'text-muted hover:bg-surface/80 hover:text-fg'}"
        onclick={() => (filter = 'all')}
      >
        <span>{copy.total}</span>
        <span class="font-mono font-bold tabular-nums text-fg">{summary.total}</span>
      </button>
      <span class="select-none text-faint" aria-hidden="true">｜</span>
      <button
        type="button"
        class="flex items-center gap-1 rounded-md px-2 py-0.5 font-medium transition {filter === 'success'
          ? 'bg-surface text-fg ring-1 ring-default'
          : 'text-muted hover:bg-surface/80 hover:text-fg'}"
        onclick={() => (filter = 'success')}
      >
        <span>{copy.success}</span>
        <span class="font-mono font-bold tabular-nums text-status-ok">{summary.success}</span>
      </button>
      <span class="select-none text-faint" aria-hidden="true">｜</span>
      <button
        type="button"
        class="flex items-center gap-1 rounded-md px-2 py-0.5 font-medium transition {filter === 'failed'
          ? 'bg-surface text-fg ring-1 ring-default'
          : 'text-muted hover:bg-surface/80 hover:text-fg'}"
        onclick={() => (filter = 'failed')}
      >
        <span>{copy.failed}</span>
        <span class="font-mono font-bold tabular-nums text-status-crit">{summary.failed}</span>
      </button>
    </div>

    <!-- Table Header -->
    <div
      class="grid shrink-0 grid-cols-[minmax(0,1fr)_148px_72px_56px_104px] gap-3 border-b border-default bg-surface-raised px-4 py-1.5 text-[11px] font-semibold text-faint"
    >
      <div class="text-left">{copy.colFile}</div>
      <div class="text-left">{copy.colTime}</div>
      <div class="text-left">{copy.colSize}</div>
      <div class="text-left">{copy.colDuration}</div>
      <div class="text-right">{copy.colStatus}</div>
    </div>

    <!-- Scrollable Transfer Rows -->
    <div
      class="min-h-[170px] max-h-[230px] flex-1 divide-y divide-default overflow-y-auto bg-surface-raised"
      onscroll={hideErrorTooltip}
    >
      {#if filtered.length === 0}
        <div class="py-10 text-center text-xs text-faint">
          {copy.empty}
        </div>
      {:else}
        {#each filtered as item (item.id)}
          <div
            class="transfer-row group grid grid-cols-[minmax(0,1fr)_148px_72px_56px_104px] items-center gap-3 px-4 py-2.5 text-xs transition hover:bg-surface-inset/50"
          >
            <div class="flex min-w-0 items-center gap-2">
              {#if item.kind === 'upload'}
                <span
                  class="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded bg-primary-soft text-[10px] font-bold text-primary"
                  title={copy.upload}
                >
                  ↑
                </span>
              {:else}
                <span
                  class="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded bg-status-ok-soft text-[10px] font-bold text-status-ok"
                  title={copy.download}
                >
                  ↓
                </span>
              {/if}
              <span class="truncate font-medium text-fg" title={itemTooltip(item)}>{item.name}</span>
            </div>

            <div class="whitespace-nowrap text-left font-mono text-[11px] tabular-nums text-muted">
              {formatTransferTime(item.createdAt)}
            </div>

            <div class="whitespace-nowrap text-left font-mono text-[11.5px] tabular-nums text-muted">
              {displaySize(item)}
            </div>

            <div class="whitespace-nowrap text-left font-mono text-[11.5px] tabular-nums text-muted">
              {displayDuration(item)}
            </div>

            <div class="text-right">
              {#if item.status === 'success'}
                <span
                  class="inline-flex items-center rounded-full bg-status-ok-soft px-2 py-0.5 text-[11px] font-medium text-status-ok"
                >
                  {copy.statusSuccess}
                </span>
              {:else if item.status === 'failed' || item.status === 'cancelled'}
                <div class="inline-flex items-center justify-end gap-1.5">
                  {#if connected && transferHistory.canRetry(sftpSessionId)}
                    <button
                      type="button"
                      class="text-[11px] font-medium text-primary opacity-0 transition hover:underline focus-visible:opacity-100 group-hover:opacity-100"
                      onclick={() => retryItem(item)}
                    >
                      {copy.retry}
                    </button>
                  {/if}
                  <span
                    role="status"
                    class="inline-flex items-center rounded-full bg-status-crit-soft px-2 py-0.5 text-[11px] font-medium text-status-crit {item.error
                      ? 'cursor-help'
                      : ''}"
                    onmouseenter={(e) => showErrorTooltip(e.currentTarget, item.error)}
                    onmouseleave={hideErrorTooltip}
                  >
                    {item.status === 'cancelled' ? copy.statusCancelled : copy.statusFailed}
                  </span>
                </div>
              {:else if item.status === 'preparing'}
                <div class="flex flex-col items-end gap-0.5">
                  <div class="inline-flex items-center gap-1.5">
                    {#if transferHistory.canCancel(sftpSessionId)}
                      <button
                        type="button"
                        class="text-[10.5px] font-medium text-muted opacity-0 transition hover:text-status-crit focus-visible:opacity-100 group-hover:opacity-100"
                        onclick={() => transferHistory.cancel(sftpSessionId)}
                      >
                        {copy.cancel}
                      </button>
                    {/if}
                    <span class="font-mono text-[10.5px] font-medium text-primary">{copy.preparing}</span>
                  </div>
                  <div class="h-1.5 w-20 overflow-hidden rounded-full bg-primary-soft" role="progressbar" aria-label={item.name}>
                    <div class="h-full w-1/3 rounded-full bg-primary motion-safe:animate-pulse"></div>
                  </div>
                </div>
              {:else}
                {@const pct = progressPercent(item)}
                <div class="flex flex-col items-end gap-0.5">
                  <div class="inline-flex items-center gap-1.5">
                    {#if transferHistory.canCancel(sftpSessionId)}
                      <button
                        type="button"
                        class="text-[10.5px] font-medium text-muted opacity-0 transition hover:text-status-crit focus-visible:opacity-100 group-hover:opacity-100"
                        onclick={() => transferHistory.cancel(sftpSessionId)}
                      >
                        {copy.cancel}
                      </button>
                    {/if}
                    <span class="font-mono text-[10.5px] font-medium tabular-nums text-primary">
                      {copy.transferring(pct)}
                    </span>
                  </div>
                  <div class="h-1.5 w-20 overflow-hidden rounded-full bg-primary-soft" role="progressbar" aria-label={item.name} aria-valuenow={pct}>
                    <div
                      class="h-full rounded-full bg-primary transition-[width] duration-100 ease-linear"
                      style="width: {pct}%"
                    ></div>
                  </div>
                </div>
              {/if}
            </div>
          </div>
        {/each}
      {/if}
    </div>
  </div>
{/if}

{#if open && errorTooltip}
  <div
    role="tooltip"
    class="pointer-events-none fixed z-[60] max-w-[320px] break-words rounded-lg border border-default bg-surface-raised px-3 py-2 text-left text-xs leading-relaxed text-status-crit shadow-soft"
    style="right: {errorTooltip.right}px; bottom: {errorTooltip.bottom}px;"
  >
    {errorTooltip.text}
  </div>
{/if}

<style>
  .transfer-popover {
    transform-origin: bottom right;
    animation: popoverIn 0.2s cubic-bezier(0.16, 1, 0.3, 1);
  }

  @keyframes popoverIn {
    from {
      opacity: 0;
      transform: translateY(8px) scale(0.97);
    }
    to {
      opacity: 1;
      transform: translateY(0) scale(1);
    }
  }
</style>
