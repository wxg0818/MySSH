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
  import { hosts } from '$lib/stores/hosts';
  import { latencies, latencyStatus, formatLatency } from '$lib/stores/latency';
  import { findGroupContainingSession, listLeaves, paneLayouts } from '$lib/stores/paneLayout';
  import { StatusDot } from '$lib/theme';
  import { LATENCY_TEXT, SESSION_STATUS_TEXT, paneSummary } from './statusBarText';

  let { focusedSessionId = null }: { focusedSessionId?: number | null } = $props();

  const terminal = $derived(
    focusedSessionId == null
      ? undefined
      : $sessions.find((s) => s.id === focusedSessionId && s.kind === 'terminal')
  );
  const host = $derived(terminal ? $hosts.find((h) => h.name === terminal.hostName) : undefined);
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
  const sftpReady = $derived(
    terminal?.pairedTo != null && $sessions.some((s) => s.id === terminal.pairedTo && s.status === 'connected')
  );
  const right = $derived(terminal && terminal.status === 'connected' ? paneSummary(pane, sftpReady) : '');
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
  {#if right}
    <span class="ml-auto shrink-0 tabular-nums">{right}</span>
  {/if}
</footer>
