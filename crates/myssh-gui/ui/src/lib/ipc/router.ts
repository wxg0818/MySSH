// Pure event->store routing (tech-gui.md §3.5). Kept free of the Tauri runtime
// so it is unit-testable; `subscribe.ts` wires these to the generated events.

import { get } from 'svelte/store';
import type {
  ConnectionStatusDto,
  FilePreview,
  HostDto,
  HostKeyChangeDto,
  HostKeyChangeInvalidated,
  KeyPassphraseRequired,
  KeySetupComplete,
  KeySetupFailed,
  KeySetupProgress,
  KeySetupRollback,
  MetricsDto,
  PasswordRequired,
  ServiceDto,
  SftpConnected,
  SftpDirListed,
  SftpDisconnected,
  SftpOpDone,
  SnippetResult,
  TransferProgressDto,
  TunnelStatusChanged,
  TerminalConnectProgress
} from '$lib/bindings';
import { activeEntity } from '$lib/stores/activeEntity';
import { hosts } from '$lib/stores/hosts';
import {
  invalidateHostKeyChange,
  monitorHostKeyChanges,
  observeHostKeyChange,
  pruneHostKeyChangesForHosts
} from '$lib/stores/hostKeyChanges';
import { statuses } from '$lib/stores/statuses';
import { metrics, mergeMetrics } from '$lib/stores/metrics';
import { latencies } from '$lib/stores/latency';
import { services } from '$lib/stores/services';
import { tunnels } from '$lib/stores/tunnels';
import { snippetRun, reduceRunResult } from '$lib/stores/snippets';
import { sessions } from '$lib/stores/sessions';
import { sftp } from '$lib/stores/sftp';
import { closeSession } from '$lib/stores/navigation';
import { lastError } from '$lib/stores/notifications';
import {
  keySetup,
  reduceComplete,
  reduceFailed,
  reduceProgress,
  reduceRollback
} from '$lib/stores/keySetup';
import { enqueuePassphrase, passphraseQueue } from '$lib/stores/passphrase';
import { passwordQueue } from '$lib/stores/password';
import { offerUpdate } from '$lib/stores/update';
import type { UpdateAvailable } from '$lib/bindings';

export function applyHostsLoaded(payload: HostDto[]): void {
  hosts.set(payload);
  // Drop status/metrics for hosts that are gone, so a name reused by a new host
  // never inherits the old host's stale sample.
  const names = new Set(payload.map((h) => h.name));
  const prune = <V>(m: Map<string, V>) => new Map([...m].filter(([name]) => names.has(name)));
  statuses.update(prune);
  metrics.update(prune);
  latencies.update(prune);
  services.update(prune);
  tunnels.update(prune);
  pruneHostKeyChangesForHosts(names);
}

export function applyHostStatusChanged(payload: {
  hostName: string;
  status: ConnectionStatusDto;
  hostKey?: HostKeyChangeDto | null;
}): void {
  statuses.update((m) => new Map(m).set(payload.hostName, payload.status));
  if (payload.status.kind === 'failed' && payload.hostKey) {
    const hostKey = payload.hostKey;
    monitorHostKeyChanges.update((m) => new Map(m).set(payload.hostName, hostKey));
    observeHostKeyChange(
      hostKey,
      { kind: 'monitor', hostName: payload.hostName },
      { autoOpen: false }
    );
  } else if (payload.status.kind !== 'connecting') {
    monitorHostKeyChanges.update((m) => {
      if (!m.has(payload.hostName)) return m;
      const next = new Map(m);
      next.delete(payload.hostName);
      return next;
    });
  }
}

export function applyHostKeyChangeInvalidated(payload: HostKeyChangeInvalidated): void {
  invalidateHostKeyChange(payload.changeId, payload.reason);
}

export function applyHostLatencyUpdated(payload: { hostName: string; latencyMs: number | null }): void {
  latencies.update((m) => new Map(m).set(payload.hostName, payload.latencyMs));
}

export function applyMetricsUpdated(payload: { hostName: string; metrics: MetricsDto }): void {
  metrics.update((m) => new Map(m).set(payload.hostName, mergeMetrics(m.get(payload.hostName), payload.metrics)));
}

export function applyServicesDetected(payload: { hostName: string; services: ServiceDto[] }): void {
  services.update((m) =>
    new Map(m).set(payload.hostName, { kind: 'detected', services: payload.services })
  );
}

export function applyServicesFailed(payload: { hostName: string; message: string }): void {
  services.update((m) => new Map(m).set(payload.hostName, { kind: 'failed', message: payload.message }));
}

// A stopped tunnel leaves no entry, so a host that is renamed or deleted while its
// tunnel winds down does not keep a stale one.
export function applyTunnelStatusChanged(payload: TunnelStatusChanged): void {
  tunnels.update((m) => {
    const next = new Map(m);
    if (payload.status.kind === 'stopped') next.delete(payload.hostName);
    else next.set(payload.hostName, payload.status);
    return next;
  });
}

export function applySnippetResult(payload: SnippetResult): void {
  snippetRun.update((run) => reduceRunResult(run, payload));
}

// A terminal's remote shell exited or its connection dropped (tech-gui.md §3.4). The
// backend already tore down its session. A tab that showed output stays, marked
// closed, so whatever the server said last can still be read; one that never did (a
// failed connect, whose reason is in the status bar) is dropped. A user-initiated
// close never emits this, so there is no double-teardown.
//
// An instant-fail connect can emit terminal-exited before terminalOpen resolves, so
// the tab has no termId yet: park the id and let the tab reconcile once it records
// its backend id (`terminalDidExit`), rather than stranding a dead tab open.
export interface PendingTerminalExit {
  hadOutput: boolean;
  connectError?: string | null;
  hostKey?: HostKeyChangeDto | null;
}

export type TerminalConnectProgressInput = Omit<TerminalConnectProgress, 'hostKey'> & {
  hostKey?: HostKeyChangeDto | null;
};

const exitedBeforeMapped = new Map<number, PendingTerminalExit>();
const progressBeforeMapped = new Map<number, TerminalConnectProgressInput[]>();

function isTerminalAutoOpenTarget(sessionId: number): boolean {
  const active = get(activeEntity);
  return active.kind === 'session' && active.id === sessionId;
}

function recordTerminalProgressOnSession(
  sessionId: number,
  hostName: string,
  stage: TerminalConnectProgress['stage'],
  message: string,
  hostKey?: HostKeyChangeDto | null
): void {
  sessions.setConnectProgress(sessionId, stage, message, hostKey);
  if (stage === 'failed' && hostKey) {
    observeHostKeyChange(
      hostKey,
      { kind: 'terminal', sessionId, hostName },
      { autoOpen: isTerminalAutoOpenTarget(sessionId) }
    );
  }
}

/** Shared exit merge logic used by both live `applyTerminalExited` and the
 *  fast-fail early-exit path in `TerminalView.svelte` (doc §8.2.4). */
export function applyTerminalExitToSession(
  sessionId: number,
  exit: PendingTerminalExit
): void {
  const target = get(sessions).find((s) => s.id === sessionId);
  if (!target) return;

  const effectiveHostKey = exit.hostKey ?? target.hostKey ?? null;
  if (effectiveHostKey) {
    const message =
      exit.connectError ?? target.connectError ?? 'Host key verification failed';
    recordTerminalProgressOnSession(
      target.id,
      target.hostName,
      'failed',
      message,
      effectiveHostKey
    );
    return;
  }

  if (exit.hadOutput) {
    sessions.setStatus(target.id, 'closed');
  } else if (exit.connectError) {
    sessions.setConnectProgress(target.id, 'failed', exit.connectError);
  } else if (target.connectStage === 'failed') {
    sessions.setStatus(target.id, 'failed');
  } else {
    closeSession(target.id);
  }
}

export function applyTerminalExited(
  sessionId: number,
  hadOutput: boolean,
  connectError?: string | null,
  hostKey?: HostKeyChangeDto | null
): void {
  const target = get(sessions).find((s) => s.termId === sessionId);
  if (!target) {
    exitedBeforeMapped.set(sessionId, { hadOutput, connectError, hostKey });
    return;
  }
  applyTerminalExitToSession(target.id, { hadOutput, connectError, hostKey });
}

export function applyTerminalConnectProgress(payload: TerminalConnectProgressInput): void {
  const target = get(sessions).find((s) => s.termId === payload.sessionId);
  if (!target) {
    const pending = progressBeforeMapped.get(payload.sessionId) ?? [];
    if (pending.length < 64) {
      pending.push(payload);
    } else if (payload.stage === 'failed') {
      // Preserve the final failure event when the early-progress buffer is full.
      pending[pending.length - 1] = payload;
    }
    progressBeforeMapped.set(payload.sessionId, pending);
    return;
  }
  recordTerminalProgressOnSession(
    target.id,
    target.hostName,
    payload.stage,
    payload.message,
    payload.hostKey
  );
}

/** Applies progress that arrived while `terminal_open` was still resolving. */
export function terminalConnectProgressDidMap(termId: number, sessionId: number): void {
  const pending = progressBeforeMapped.get(termId);
  progressBeforeMapped.delete(termId);
  if (!pending) return;
  const target = get(sessions).find((s) => s.id === sessionId);
  const hostName = target?.hostName ?? '';
  for (const payload of pending) {
    recordTerminalProgressOnSession(
      sessionId,
      hostName,
      payload.stage,
      payload.message,
      payload.hostKey
    );
  }
}

/** Consumes a full early-exit record that arrived before `terminal_open` returned. */
export function consumeTerminalExit(termId: number): PendingTerminalExit | undefined {
  const exit = exitedBeforeMapped.get(termId);
  exitedBeforeMapped.delete(termId);
  return exit;
}

/** Whether backend session `termId` exited before its tab recorded it (the fast-fail
 *  race): its `hadOutput`, or `undefined` if it did not. */
export function terminalDidExit(termId: number): boolean | undefined {
  const exit = exitedBeforeMapped.get(termId);
  if (!exit) return undefined;
  if (!exit.connectError && !exit.hostKey) exitedBeforeMapped.delete(termId);
  return exit.hadOutput;
}

/** Consumes a failed-connect reason that arrived before `terminal_open` returned. */
export function terminalExitError(termId: number): string | undefined {
  const exit = exitedBeforeMapped.get(termId);
  exitedBeforeMapped.delete(termId);
  return exit?.connectError ?? undefined;
}

// SFTP events (tech-gui.md §3.4/§4.3). Each carries the backend session id the sftp
// store is keyed by, so the per-session forwarder's stamping routes it to the right
// tab with no path-based guessing. `SftpView` mirrors the store status to the sidebar.
export function applySftpConnected(payload: SftpConnected): void {
  sftp.setStatus(payload.sessionId, 'connected');
}

export function applySftpDirListed(payload: SftpDirListed): void {
  sftp.listing(payload.sessionId, 'remote', payload.path, payload.entries);
}

export function applySftpOpDone(payload: SftpOpDone): void {
  // The core sends a transfer's ticks before its op-done; a tick still waiting for its
  // frame must land first, or it would be bound to the op queued behind.
  flushTransferProgress(payload.sessionId);
  sftp.opDone(payload.sessionId, payload.ok, payload.error ?? undefined);
}

// The bridge routes listing errors through the existing `sftp-disconnected` event.
// Keep the listing and any active transfer while showing the error beside the path.
export function applySftpDisconnected(payload: SftpDisconnected): void {
  sftp.sessionError(payload.sessionId, payload.reason);
}

export function applyFilePreview(payload: FilePreview): void {
  sftp.setPreview(payload.sessionId, { side: 'remote', path: payload.path, content: payload.content });
}

// Transfer ticks are folded in at most once a frame, the latest per session: a store
// update re-renders the SFTP view, and more than one a frame is never seen anyway.
const pendingProgress = new Map<number, TransferProgressDto>();
let progressFrame: (() => void) | undefined;

function nextFrame(run: () => void): () => void {
  if (typeof requestAnimationFrame === 'function') {
    const frame = requestAnimationFrame(run);
    return () => cancelAnimationFrame(frame);
  }
  const timer = setTimeout(run, 16);
  return () => clearTimeout(timer);
}

export function applyTransferProgress(payload: TransferProgressDto): void {
  pendingProgress.set(payload.sessionId, payload);
  progressFrame ??= nextFrame(() => {
    progressFrame = undefined;
    flushTransferProgress();
  });
}

/** Applies the ticks still waiting for a frame: one session's, or every session's. */
export function flushTransferProgress(sessionId?: number): void {
  const ids = sessionId === undefined ? [...pendingProgress.keys()] : [sessionId];
  for (const id of ids) {
    const tick = pendingProgress.get(id);
    if (!tick) continue;
    pendingProgress.delete(id);
    sftp.progress(id, tick);
  }
  if (pendingProgress.size === 0 && progressFrame) {
    progressFrame();
    progressFrame = undefined;
  }
}

// Auto key-setup events (tech-gui.md §4.2/§4.3). Progress advances only the active
// host's run; a terminal outcome always shows for its host. The card refresh on
// completion is driven by the progress panel component (an ipc call), so this stays a
// pure store update.
export function applyKeySetupProgress(payload: KeySetupProgress): void {
  keySetup.update((run) => reduceProgress(run, payload.hostName, payload.step));
}

export function applyKeySetupComplete(payload: KeySetupComplete): void {
  keySetup.set(reduceComplete(payload.hostName, payload.keyPath, payload.passwordOff));
}

export function applyKeySetupFailed(payload: KeySetupFailed): void {
  keySetup.set(reduceFailed(payload.hostName, payload.error, payload.passwordMayBeOff));
}

export function applyKeySetupRollback(payload: KeySetupRollback): void {
  keySetup.set(reduceRollback(payload.hostName, payload.result));
}

// A newer release found by the startup check (tech-gui.md §4.3) → the update banner.
export function applyUpdateAvailable(payload: UpdateAvailable): void {
  offerUpdate(payload.info);
}

export function applyError(message: string): void {
  lastError.set(message);
}

// An encrypted key the core could not use (tech-gui.md §4.3). Queued per key, so
// the hosts sharing it wait on one dialog.
export function applyKeyPassphraseRequired(payload: KeyPassphraseRequired): void {
  passphraseQueue.update((queue) => enqueuePassphrase(queue, payload));
}

// A login waiting for its password (tech-gui.md §4.3); answered by `answer_password`.
export function applyPasswordRequired(payload: PasswordRequired): void {
  passwordQueue.update((queue) => [...queue, payload]);
}
