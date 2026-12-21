<script lang="ts">
  // Bottom region (tech-gui.md §2): where background errors surface (§3.5). The host
  // counts moved to the dashboard header and the streamer-mode eye was dropped
  // (2026-12-11); streamer mode itself still masks every address it did.
  // 2026-12-11 (多开识别): on a terminal it also names the pane that has focus —
  // `● 已连接 · name (address) · 6 ms` on the left, `窗格 1/2 · SFTP 就绪` on the
  // right — so with several tabs or a split open the target of the next keystroke
  // is confirmed in one more place. Anywhere else it stays 「就绪」 or the error.
  import { lastError } from '$lib/stores/notifications';
  import { displayHostname, maskText, streamerMode } from '$lib/stores/streamer';
  import { sessions, sessionLabel, sessionStatusDot } from '$lib/stores/sessions';
  import { activeEntity } from '$lib/stores/activeEntity';
  import { hosts } from '$lib/stores/hosts';
  import { latencies, latencyStatus, formatLatency } from '$lib/stores/latency';
  import { findGroupContainingSession, listLeaves, paneLayouts } from '$lib/stores/paneLayout';
  import { transferHistory, summarizeHistory } from '$lib/stores/transferHistory';
  import { terminalSync } from '$lib/stores/terminalSync';
  import { StatusDot } from '$lib/theme';
  import { LATENCY_TEXT, SESSION_STATUS_TEXT, paneSummary } from './statusBarText';
  import { shellCopy } from './shellCopy';
  import TransferHistoryPopover from './TransferHistoryPopover.svelte';

  let { focusedSessionId = null }: { focusedSessionId?: number | null } = $props();

  let popoverOpen = $state(false);
  let triggerEl = $state<HTMLButtonElement>();

  const terminal = $derived(
    focusedSessionId == null
      ? undefined
      : $sessions.find((s) => s.id === focusedSessionId && s.kind === 'terminal')
  );
  const standaloneSftp = $derived(
    !terminal && $activeEntity.kind === 'session'
      ? $sessions.find((s) => s.id === $activeEntity.id && s.kind === 'sftp')
      : undefined
  );
  const sftpSession = $derived(
    terminal?.pairedTo != null
      ? $sessions.find((s) => s.id === terminal.pairedTo && s.kind === 'sftp')
      : standaloneSftp
  );
  const scopeSession = $derived(terminal ?? standaloneSftp);
  const host = $derived(scopeSession ? $hosts.find((h) => h.name === scopeSession.hostName) : undefined);
  const address = $derived(host ? displayHostname(host.hostname, $streamerMode) : '');
  const latency = $derived(terminal ? $latencies.get(terminal.hostName) : undefined);
  const pane = $derived.by(() => {
    if (!terminal) return null;
    const found = findGroupContainingSession($paneLayouts, terminal.id);
    const layout = found ? $paneLayouts.get(found.groupId) : undefined;
    if (!layout) return null;
    const leaves = listLeaves(layout.root);
    return { index: leaves.findIndex((leaf) => leaf.sessionId === terminal.id) + 1, total: leaves.length };
  });
  const sftpReady = $derived(sftpSession?.status === 'connected');
  const right = $derived(terminal && terminal.status === 'connected' ? paneSummary(pane, sftpReady) : '');

  const transferItems = $derived(sftpSession ? ($transferHistory.get(sftpSession.id) ?? []) : []);
  const transferSummary = $derived(summarizeHistory(transferItems));
  const syncCopy = $derived($shellCopy.terminalSync);
  const syncActive = $derived($terminalSync.phase !== 'idle');
  const syncStatusLabel = $derived.by(() => {
    if (!syncActive) return '';
    const count = $terminalSync.memberIds.size;
    if ($terminalSync.phase === 'paused') {
      if ($terminalSync.sensitiveIds.size > 0) {
        const names = [...$terminalSync.sensitiveIds]
          .map((id) => {
            const s = $sessions.find((entry) => entry.id === id);
            return s ? sessionLabel(s) : `#${id}`;
          })
          .join(', ');
        return syncCopy.statusPausedSensitive(names);
      }
      if ($terminalSync.pauseReasons.has('alternate-screen')) return syncCopy.statusPausedAlt;
      if ($terminalSync.pauseReasons.has('member-changed')) return syncCopy.statusPausedMember;
      return syncCopy.statusPausedManual;
    }
    if (terminal && !$terminalSync.memberIds.has(terminal.id)) {
      return syncCopy.statusNotMember(count);
    }
    return syncCopy.statusActive(count);
  });
  const scopeLabel = $derived(
    scopeSession
      ? `${sessionLabel(scopeSession)}${address ? ` · ${address}` : ''}`
      : ''
  );

  $effect(() => {
    if (!sftpSession) popoverOpen = false;
  });
</script>

<footer
  class="col-span-2 col-start-1 row-start-2 flex items-center gap-4 border-t border-default bg-surface px-5 py-2 text-xs text-muted"
>
  {#if terminal}
    <span class="flex min-w-0 shrink items-center gap-1.5" aria-label="当前窗格">
      <StatusDot status={sessionStatusDot[terminal.status]} size={8} />
      <span class="min-w-0 truncate">
        {SESSION_STATUS_TEXT[terminal.status]} · {sessionLabel(terminal)}{address ? ` (${address})` : ''}
      </span>
      {#if terminal.status === 'connected' && latency !== undefined}
        <span aria-hidden="true">·</span>
        <span class="shrink-0 tabular-nums {LATENCY_TEXT[latencyStatus(latency)]}">{formatLatency(latency)}</span>
      {/if}
    </span>
  {/if}
  {#if $lastError}
    {@const text = $maskText($lastError)}
    <!-- A long error (a hint to act on) is cut to one line; hover shows all of it. -->
    <span class="min-w-0 truncate text-status-crit" title={text}>{text}</span>
  {:else if !terminal}
    <span class="min-w-0 truncate">就绪</span>
  {/if}
  {#if right || sftpSession || syncActive}
    <div class="ml-auto flex shrink-0 items-center gap-3">
      {#if syncActive}
        <div
          class="inline-flex h-[22px] items-center gap-1.5 rounded-md border px-2 text-[11px] font-medium {$terminalSync.phase === 'paused'
            ? 'border-status-warn/40 bg-status-warn/10 text-status-warn'
            : 'border-status-warn/60 bg-status-warn/15 text-status-warn'}"
        >
          <span
            class="h-1.5 w-1.5 shrink-0 rounded-full {$terminalSync.phase === 'active'
              ? 'bg-status-warn motion-safe:animate-pulse'
              : 'bg-muted'}"
          ></span>
          <span class="max-w-56 truncate">{syncStatusLabel}</span>
          {#if $terminalSync.phase === 'paused'}
            {@const resumeBlocked = $terminalSync.sensitiveIds.size > 0 || $terminalSync.altScreenIds.size > 0}
            <button
              type="button"
              disabled={resumeBlocked}
              title={resumeBlocked ? syncStatusLabel : undefined}
              class="rounded px-1.5 py-0.5 text-[10.5px] font-semibold transition disabled:cursor-not-allowed disabled:opacity-40 {$terminalSync.readyToResume
                ? 'bg-primary text-primary-fg hover:opacity-90'
                : 'bg-surface text-fg hover:bg-surface-inset'}"
              onclick={() => terminalSync.resume()}
            >
              {syncCopy.resume}
            </button>
          {:else if $terminalSync.phase === 'active'}
            <button
              type="button"
              class="rounded px-1 py-0.5 text-[10.5px] text-muted transition hover:bg-surface hover:text-fg"
              onclick={() => terminalSync.pause('manual')}
            >
              {syncCopy.pause}
            </button>
          {/if}
          <button
            type="button"
            title={syncCopy.stop}
            aria-label={syncCopy.stop}
            class="grid h-4 w-4 place-items-center rounded text-muted transition hover:bg-status-crit/15 hover:text-status-crit"
            onclick={() => terminalSync.stop()}
          >
            ✕
          </button>
        </div>
      {/if}
      {#if right}
        <span class="tabular-nums">{right}</span>
      {/if}
      {#if sftpSession}
        <button
          bind:this={triggerEl}
          type="button"
          aria-expanded={popoverOpen}
          aria-label={$shellCopy.transfers.title}
          class="inline-flex h-[22px] items-center gap-1.5 rounded-md border px-2 font-medium transition {popoverOpen
            ? 'border-primary-border bg-primary-soft text-primary'
            : 'border-transparent text-muted hover:bg-surface-inset hover:text-fg'}"
          onclick={() => (popoverOpen = !popoverOpen)}
        >
          {#if transferSummary.active}
            <span class="h-1.5 w-1.5 rounded-full bg-primary motion-safe:animate-pulse" role="img" aria-label={$shellCopy.transfers.progress}></span>
          {/if}
          <svg
            class="h-3.5 w-3.5 shrink-0"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2.1"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path d="m7 15 5 5 5-5" />
            <path d="m7 9 5-5 5 5" />
          </svg>
          <span>{$shellCopy.transfers.trigger}</span>
        </button>
      {/if}
    </div>
  {/if}
</footer>

{#if sftpSession && scopeSession}
  <TransferHistoryPopover
    open={popoverOpen}
    sftpSessionId={sftpSession.id}
    {scopeLabel}
    statusDot={sessionStatusDot[scopeSession.status]}
    connected={sftpReady}
    {triggerEl}
    onClose={() => (popoverOpen = false)}
  />
{/if}
