<script lang="ts">
  // A terminal pane's own header (2026-12-11, 多开识别): status dot, the session's
  // label (`name #2` for a second session to the same host) and user@address with a
  // copy button. One line in a lone pane, which carries no buttons — new connection,
  // 快捷指令 and split live once in the session bar's action zone. Inside a split it is
  // taller, two lines, with just 「关闭此窗格」, and the focused pane's header turns
  // light blue to match its blue frame (TerminalView's `framed`). Rendered by
  // TerminalView above the terminal, so the terminal's own ResizeObserver refits it
  // whenever this header's height changes.
  import { Icon, StatusDot } from '$lib/theme';
  import { hosts } from '$lib/stores/hosts';
  import { lastError } from '$lib/stores/notifications';
  import { displayHostname, streamerMode } from '$lib/stores/streamer';
  import { sessionLabel, sessionStatusDot, type Session } from '$lib/stores/sessions';
  import { terminalSync } from '$lib/stores/terminalSync';
  import { shellCopy } from './shellCopy';

  let {
    session,
    split = false,
    focused = false,
    onClose
  }: {
    session: Session;
    /** Inside a split group: taller, two lines, with a close button. */
    split?: boolean;
    /** The split pane that takes the keyboard. */
    focused?: boolean;
    /** Closes just this pane of the split. */
    onClose?: () => void;
  } = $props();

  const label = $derived(sessionLabel(session));
  const host = $derived($hosts.find((entry) => entry.name === session.hostName));
  // Masked in streamer mode, like every other address on screen.
  const address = $derived(host ? `${host.user}@${displayHostname(host.hostname, $streamerMode)}` : '');
  const highlighted = $derived(split && focused);
  const syncCopy = $derived($shellCopy.terminalSync);
  const isSynced = $derived($terminalSync.phase !== 'idle' && $terminalSync.memberIds.has(session.id));
  const isSyncSensitive = $derived($terminalSync.sensitiveIds.has(session.id));

  let copied = $state(false);
  let copiedTimer: ReturnType<typeof setTimeout> | undefined;
  /** Copies the real address, as the dashboard card does, even while it is masked. */
  async function copyAddress(): Promise<void> {
    if (!host) return;
    try {
      await navigator.clipboard.writeText(`${host.user}@${host.hostname}:${host.port}`);
      copied = true;
      clearTimeout(copiedTimer);
      copiedTimer = setTimeout(() => (copied = false), 1500);
    } catch (e) {
      lastError.set(e instanceof Error ? e.message : String(e));
    }
  }

  const iconBtn =
    'grid shrink-0 place-items-center rounded-md text-faint transition hover:bg-surface-inset hover:text-fg ' +
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus';
</script>

<div
  role="group"
  aria-label="窗格 {label}"
  data-pane-header
  data-focused={highlighted ? 'true' : undefined}
  class="flex shrink-0 items-center gap-2 border-b px-3 transition-colors {split ? 'h-10' : 'h-8'} {highlighted
    ? 'border-primary-border bg-primary-soft'
    : 'border-default bg-surface'}"
>
  <StatusDot status={sessionStatusDot[session.status]} size={8} />
  <div class="flex min-w-0 flex-1 {split ? 'flex-col justify-center leading-tight' : 'items-center gap-2'}">
    <span class="truncate text-[13px] font-semibold text-fg">{label}</span>
    {#if address}
      <span class="flex min-w-0 items-center gap-1">
        <span class="truncate font-mono text-[11px] text-muted">{address}</span>
        <button
          type="button"
          class="{iconBtn} h-5 w-5 {copied ? 'text-status-ok' : ''}"
          title={copied ? '已复制' : '复制地址'}
          aria-label="复制 {label} 的地址"
          onclick={(e) => {
            e.stopPropagation();
            void copyAddress();
          }}
        >
          <Icon name={copied ? 'check' : 'copy'} size={12} />
        </button>
      </span>
    {/if}
  </div>
  {#if isSynced}
    <span
      class="shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-[10.5px] font-medium {$terminalSync.phase === 'confirming'
        ? 'bg-status-crit/15 text-status-crit'
        : $terminalSync.phase === 'paused'
          ? 'bg-surface-inset text-muted'
          : 'bg-status-warn/15 text-status-warn'}"
    >
      {#if $terminalSync.phase === 'confirming'}
        {syncCopy.badgeConfirming}
      {:else if isSyncSensitive}
        {syncCopy.badgeSensitive}
      {:else if $terminalSync.phase === 'paused'}
        {syncCopy.badgePaused}
      {:else if focused}
        {syncCopy.badgeSynced} · {syncCopy.badgeSource}
      {:else}
        {syncCopy.badgeSynced}
      {/if}
    </span>
  {/if}
  {#if split && onClose}
    <button
      type="button"
      class="{iconBtn} h-7 w-7 hover:bg-status-crit/10 hover:text-status-crit"
      title="关闭此窗格"
      aria-label="关闭此窗格"
      onclick={(e) => {
        e.stopPropagation();
        onClose();
      }}
    >
      <Icon name="close" size={14} />
    </button>
  {/if}
</div>
