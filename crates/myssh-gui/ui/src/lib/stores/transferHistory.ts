import { writable } from 'svelte/store';

export type TransferDirection = 'upload' | 'download';
export type TransferRecordStatus =
  | 'preparing'
  | 'transferring'
  | 'paused'
  | 'success'
  | 'failed'
  | 'cancelled';
export type TransferFilter = 'all' | 'success' | 'failed' | 'cancelled';

export interface TransferRecord {
  id: string;
  /** Frontend SFTP session id, matching `Session.id` / `terminal.pairedTo`. */
  sftpSessionId: number;
  /** Backend SFTP transfer id for per-task cancel / pause / resume. */
  transferId?: number;
  kind: TransferDirection;
  name: string;
  localPath: string;
  remotePath: string;
  done: number;
  total: number;
  /** Wall-clock timestamp (`Date.now()`) for displaying YYYY-MM-DD HH:mm:ss. */
  createdAt: number;
  startedAt: number;
  /** Accumulated active milliseconds prior to the current active segment (for pause/resume). */
  elapsedBeforePauseMs?: number;
  durationMs: number;
  status: TransferRecordStatus;
  error?: string;
}

export interface StartTransferInput {
  kind: TransferDirection;
  name: string;
  localPath: string;
  remotePath: string;
  /** Optional existing failed/cancelled record id to update in place on retry. */
  reuseId?: string;
}

export interface TransferSummary {
  total: number;
  success: number;
  failed: number;
  cancelled: number;
  active: boolean;
}

const MAX_RECORDS_PER_SESSION = 200;
let seq = 0;

function nowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function formatTransferTime(timestampMs: number): string {
  const d = new Date(timestampMs);
  if (Number.isNaN(d.getTime())) return '—';
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

export function formatTransferShortTime(timestampMs: number): string {
  const d = new Date(timestampMs);
  if (Number.isNaN(d.getTime())) return '—';
  return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function formatDuration(ms: number): string {
  const safe = Math.max(0, ms);
  const secs = safe / 1000;
  if (secs < 60) return `${secs.toFixed(1)}s`;
  const mins = Math.floor(secs / 60);
  const rem = Math.round(secs % 60);
  return rem === 60 ? `${mins + 1}m 0s` : `${mins}m ${rem}s`;
}

/** Human-readable transfer throughput (e.g. `1.8 MB/s`), or null before enough bytes/time arrive. */
export function formatTransferSpeed(done: number, durationMs: number): string | null {
  if (done <= 0 || durationMs < 100) return null;
  const bps = done / (durationMs / 1000);
  if (!Number.isFinite(bps) || bps <= 0) return null;
  const units = ['B/s', 'KB/s', 'MB/s', 'GB/s'];
  let val = bps;
  let u = 0;
  while (val >= 1024 && u < units.length - 1) {
    val /= 1024;
    u += 1;
  }
  return `${val >= 10 || u === 0 ? Math.round(val) : val.toFixed(1)} ${units[u]}`;
}

/** Estimated remaining time for an active transfer (e.g. `12s` / `2m 5s`), or null when unknown. */
export function formatTransferEta(done: number, total: number, durationMs: number): string | null {
  if (done <= 0 || total <= done || durationMs < 100) return null;
  const remainingBytes = total - done;
  const remainingMs = (remainingBytes / done) * durationMs;
  if (!Number.isFinite(remainingMs) || remainingMs < 0) return null;
  const secs = Math.ceil(remainingMs / 1000);
  if (secs < 60) return `${secs}s`;
  const mins = Math.floor(secs / 60);
  const rem = secs % 60;
  return `${mins}m ${rem}s`;
}

export function summarizeHistory(items: readonly TransferRecord[]): TransferSummary {
  let success = 0;
  let failed = 0;
  let cancelled = 0;
  let active = false;
  for (const item of items) {
    if (item.status === 'success') success += 1;
    else if (item.status === 'failed') failed += 1;
    else if (item.status === 'cancelled') cancelled += 1;
    else active = true;
  }
  return { total: items.length, success, failed, cancelled, active };
}

export function filterHistory(
  items: readonly TransferRecord[],
  filter: TransferFilter
): TransferRecord[] {
  if (filter === 'success') return items.filter((item) => item.status === 'success');
  if (filter === 'failed') return items.filter((item) => item.status === 'failed');
  if (filter === 'cancelled') return items.filter((item) => item.status === 'cancelled');
  return [...items];
}

export function isRecordActive(status: TransferRecordStatus): boolean {
  return status === 'preparing' || status === 'transferring';
}

type RecordHandler = (record: TransferRecord) => void;
type NavigateRemoteHandler = (dir: string) => void;

function createTransferHistory() {
  const { subscribe, update } = writable<Map<number, TransferRecord[]>>(new Map());
  const backendToSession = new Map<number, number>();
  const activeRecordIds = new Map<number, string>();
  const retryHandlers = new Map<number, RecordHandler>();
  const cancelHandlers = new Map<number, RecordHandler>();
  const pauseHandlers = new Map<number, RecordHandler>();
  const resumeHandlers = new Map<number, RecordHandler>();
  const navigateRemoteHandlers = new Map<number, NavigateRemoteHandler>();

  function updateSession(
    sftpSessionId: number,
    fn: (list: TransferRecord[]) => TransferRecord[]
  ): void {
    update((map) => {
      const current = map.get(sftpSessionId) ?? [];
      const nextList = fn(current);
      if (nextList === current) return map;
      const next = new Map(map);
      next.set(sftpSessionId, nextList);
      return next;
    });
  }

  return {
    subscribe,

    bindBackend(backendId: number, sftpSessionId: number): void {
      backendToSession.set(backendId, sftpSessionId);
    },

    unbindBackend(backendId: number): void {
      backendToSession.delete(backendId);
    },

    registerRetryHandler(sftpSessionId: number, handler: RecordHandler): void {
      retryHandlers.set(sftpSessionId, handler);
    },

    unregisterRetryHandler(sftpSessionId: number): void {
      retryHandlers.delete(sftpSessionId);
    },

    canRetry(sftpSessionId: number): boolean {
      return retryHandlers.has(sftpSessionId);
    },

    retry(record: TransferRecord): boolean {
      const handler = retryHandlers.get(record.sftpSessionId);
      if (!handler) return false;
      handler(record);
      return true;
    },

    registerCancelHandler(sftpSessionId: number, handler: RecordHandler): void {
      cancelHandlers.set(sftpSessionId, handler);
    },

    canCancel(sftpSessionId: number): boolean {
      return cancelHandlers.has(sftpSessionId);
    },

    cancel(record: TransferRecord): boolean {
      const handler = cancelHandlers.get(record.sftpSessionId);
      if (!handler) return false;
      handler(record);
      return true;
    },

    registerPauseHandler(sftpSessionId: number, handler: RecordHandler): void {
      pauseHandlers.set(sftpSessionId, handler);
    },

    canPause(sftpSessionId: number): boolean {
      return pauseHandlers.has(sftpSessionId);
    },

    pause(record: TransferRecord): boolean {
      const handler = pauseHandlers.get(record.sftpSessionId);
      if (!handler) return false;
      handler(record);
      return true;
    },

    registerResumeHandler(sftpSessionId: number, handler: RecordHandler): void {
      resumeHandlers.set(sftpSessionId, handler);
    },

    canResume(sftpSessionId: number): boolean {
      return resumeHandlers.has(sftpSessionId);
    },

    resume(record: TransferRecord): boolean {
      const handler = resumeHandlers.get(record.sftpSessionId);
      if (!handler) return false;
      handler(record);
      return true;
    },

    registerNavigateRemoteHandler(sftpSessionId: number, handler: NavigateRemoteHandler): void {
      navigateRemoteHandlers.set(sftpSessionId, handler);
    },

    canNavigateRemote(sftpSessionId: number): boolean {
      return navigateRemoteHandlers.has(sftpSessionId);
    },

    navigateRemote(sftpSessionId: number, dir: string): boolean {
      const handler = navigateRemoteHandlers.get(sftpSessionId);
      if (!handler) return false;
      handler(dir);
      return true;
    },

    attachTransferId(sftpSessionId: number, recordId: string, transferId: number): void {
      updateSession(sftpSessionId, (list) => {
        const index = list.findIndex((item) => item.id === recordId);
        if (index === -1) return list;
        const next = [...list];
        next[index] = { ...list[index], transferId };
        return next;
      });
    },

    markPaused(sftpSessionId: number, recordId: string): void {
      const now = nowMs();
      updateSession(sftpSessionId, (list) => {
        const index = list.findIndex((item) => item.id === recordId);
        if (index === -1) return list;
        const item = list[index];
        if (!isRecordActive(item.status)) return list;
        const elapsed = (item.elapsedBeforePauseMs ?? 0) + Math.max(0, now - item.startedAt);
        const next = [...list];
        next[index] = {
          ...item,
          elapsedBeforePauseMs: elapsed,
          durationMs: elapsed,
          status: 'paused'
        };
        return next;
      });
    },

    markResumed(sftpSessionId: number, recordId: string): void {
      const now = nowMs();
      updateSession(sftpSessionId, (list) => {
        const index = list.findIndex((item) => item.id === recordId);
        if (index === -1) return list;
        const item = list[index];
        if (item.status !== 'paused') return list;
        const next = [...list];
        next[index] = {
          ...item,
          startedAt: now,
          status: item.total > 0 ? 'transferring' : 'preparing'
        };
        return next;
      });
    },

    startRecord(sftpSessionId: number, input: StartTransferInput): string {
      const createdAt = Date.now();
      const startedAt = nowMs();
      const id = input.reuseId ?? `tr-${++seq}-${Math.round(startedAt)}`;
      activeRecordIds.set(sftpSessionId, id);

      updateSession(sftpSessionId, (list) => {
        const record: TransferRecord = {
          id,
          sftpSessionId,
          kind: input.kind,
          name: input.name,
          localPath: input.localPath,
          remotePath: input.remotePath,
          done: 0,
          total: 0,
          createdAt,
          startedAt,
          durationMs: 0,
          status: 'preparing'
        };
        const rest = input.reuseId ? list.filter((item) => item.id !== input.reuseId) : list;
        return [record, ...rest].slice(0, MAX_RECORDS_PER_SESSION);
      });
      return id;
    },

    onBackendProgress(backendId: number, done: number, total: number): void {
      const sftpSessionId = backendToSession.get(backendId);
      if (sftpSessionId == null) return;
      const activeId = activeRecordIds.get(sftpSessionId);
      if (!activeId) return;
      const now = nowMs();

      updateSession(sftpSessionId, (list) => {
        const index = list.findIndex((item) => item.id === activeId);
        if (index === -1) return list;
        const item = list[index];
        if (item.status === 'paused') return list;
        const next = [...list];
        next[index] = {
          ...item,
          done,
          total,
          durationMs: (item.elapsedBeforePauseMs ?? 0) + Math.max(0, now - item.startedAt),
          status: 'transferring'
        };
        return next;
      });
    },

    onBackendOpDone(backendId: number, ok: boolean, error?: string, cancelled = false): void {
      const sftpSessionId = backendToSession.get(backendId);
      if (sftpSessionId == null) return;
      const activeId = activeRecordIds.get(sftpSessionId);
      if (!activeId) return;
      activeRecordIds.delete(sftpSessionId);
      const now = nowMs();

      updateSession(sftpSessionId, (list) => {
        const index = list.findIndex((item) => item.id === activeId);
        if (index === -1) return list;
        const item = list[index];
        const status: TransferRecordStatus = ok ? 'success' : cancelled ? 'cancelled' : 'failed';
        const total = item.total;
        const done = ok ? Math.max(total, item.done) : item.done;
        const durationMs =
          item.status === 'paused'
            ? item.durationMs
            : (item.elapsedBeforePauseMs ?? 0) + Math.max(0, now - item.startedAt);
        const next = [...list];
        next[index] = {
          ...item,
          done,
          total,
          durationMs,
          status,
          error: ok ? undefined : (error ?? 'Transfer failed')
        };
        return next;
      });
    },

    clearCompleted(sftpSessionId: number): void {
      updateSession(sftpSessionId, (list) => list.filter((item) => item.status !== 'success'));
    },

    removeSession(sftpSessionId: number): void {
      activeRecordIds.delete(sftpSessionId);
      retryHandlers.delete(sftpSessionId);
      cancelHandlers.delete(sftpSessionId);
      pauseHandlers.delete(sftpSessionId);
      resumeHandlers.delete(sftpSessionId);
      navigateRemoteHandlers.delete(sftpSessionId);
      for (const [backendId, sid] of backendToSession.entries()) {
        if (sid === sftpSessionId) backendToSession.delete(backendId);
      }
      update((map) => {
        if (!map.has(sftpSessionId)) return map;
        const next = new Map(map);
        next.delete(sftpSessionId);
        return next;
      });
    }
  };
}

export const transferHistory = createTransferHistory();
