import { writable } from 'svelte/store';
import type { FileEntryDto, TransferProgressDto } from '$lib/bindings';
import { transferHistory } from './transferHistory';

// Per-session SFTP state for the dual-pane browser (tech-gui.md §3.2, §3.5), keyed by
// the backend public session id — the same id the `sftp-*` events carry, so the router
// routes each event to the right tab. Navigation/marking/transfer logic lives here as
// pure reducers so it is unit-testable; `SftpView.svelte` is a thin view + dispatcher.

export type PaneSide = 'local' | 'remote';
export type SftpStatus = 'connecting' | 'connected' | 'unsupported' | 'failed';
type OpKind = 'upload' | 'download' | 'mkdir' | 'rename' | 'delete';

/** One side's browsing state: current directory, its entries, and the marked set. */
export interface Pane {
  path: string;
  entries: FileEntryDto[];
  loading: boolean;
  /** Marked entry paths — the batch transfer/delete targets. */
  marked: Set<string>;
  error?: string;
}

/** The transfer currently reporting progress (one at a time — the core is sequential). */
interface Transfer {
  kind: 'upload' | 'download';
  name: string;
  done: number;
  total: number;
  /** It succeeded: the strip shows it full for {@link FINISHED_LINGER_MS} before it goes,
   *  so the end of a fast transfer can be seen. */
  finished?: boolean;
}

/** How long a finished transfer stays on the strip, full, before the strip goes. */
export const FINISHED_LINGER_MS = 600;

/** A file preview (a remote `file-preview` event, or a local read) shown in a modal. */
interface PreviewTarget {
  side: PaneSide;
  path: string;
}

interface Preview extends PreviewTarget {
  content: string;
  size: number;
}

/** The `sftp-op-done` error of a cancelled transfer, in the core's words. */
export const CANCELLED = 'Transfer cancelled';

// A mutating op awaiting its `sftp-op-done`. The core processes commands sequentially,
// so op-done events arrive in issue order — this FIFO correlates each op-done to the op
// that produced it (the contract carries no op id, §4.3). `refresh` is the pane whose
// listing the op invalidates.
interface PendingOp {
  kind: OpKind;
  name?: string;
  refresh: PaneSide;
  /** Optimistic rename payload so the remote listing drops the old name immediately
   *  once `sftp-op-done` lands, before the follow-up directory listing returns. */
  rename?: { from: string; to: string; newName: string };
}

export interface SftpSession {
  hostName: string;
  status: SftpStatus;
  local: Pane;
  remote: Pane;
  pending: PendingOp[];
  transfer?: Transfer;
  preview?: Preview;
  previewRequest?: PreviewTarget & { size: number };
  /** The last operation error, surfaced in the UI until the next successful action. */
  error?: string;
  /** Pane(s) to re-list once `pending` drains (a mutation changed the FS); the
   *  component performs the listing and clears this. */
  refresh?: PaneSide | 'both';
}

function emptyPane(): Pane {
  return { path: '', entries: [], loading: true, marked: new Set() };
}

/** A fresh session in the connecting state, both panes empty. */
export function newSession(hostName: string): SftpSession {
  return {
    hostName,
    status: 'connecting',
    local: emptyPane(),
    remote: emptyPane(),
    pending: []
  };
}

/** A directory listing landed for a pane: replace entries at `path`, clear marks. */
export function applyListing(pane: Pane, path: string, entries: FileEntryDto[]): Pane {
  return { ...pane, path, entries, loading: false, marked: new Set(), error: undefined };
}

/** A missing path gets a short label beside the directory; other errors keep their reason. */
export function directoryErrorMessage(error: string): string {
  return /no such file|not found|does not exist|enoent|not a director/i.test(error)
    ? '目录不存在'
    : error;
}

/** Toggle an entry's marked state (the batch transfer/delete set). */
export function toggleMark(pane: Pane, path: string): Pane {
  const marked = new Set(pane.marked);
  if (marked.has(path)) marked.delete(path);
  else marked.add(path);
  return { ...pane, marked };
}

/** The marked entries in listing order — the stable sequence a batch transfer follows. */
export function markedEntries(pane: Pane): FileEntryDto[] {
  return pane.entries.filter((e) => pane.marked.has(e.path));
}

/** A name as a file system compares it: `caseless` for one that ignores case, as
 *  Windows and macOS do by default. macOS also takes an accented letter composed or not
 *  as the same; Windows does not, and gets a needless question at most. */
function nameKey(name: string, caseless: boolean): string {
  return caseless ? name.normalize('NFC').toLowerCase() : name;
}

/** How many of `names` the listing `entries` already holds: what a transfer into its
 *  directory would replace, or merge into for a folder. */
export function clashCount(names: string[], entries: FileEntryDto[], caseless: boolean): number {
  const there = new Set(
    entries.filter((e) => e.name !== '..').map((e) => nameKey(e.name, caseless))
  );
  return names.filter((name) => there.has(nameKey(name, caseless))).length;
}

/** A name in `names` that an earlier one would land on too: two files dropped from
 *  different folders, or `A.txt` and `a.txt` going where case is ignored. */
export function repeatedName(names: string[], caseless: boolean): string | undefined {
  const seen = new Set<string>();
  return names.find((name) => {
    const key = nameKey(name, caseless);
    if (seen.has(key)) return true;
    seen.add(key);
    return false;
  });
}

/** Whether a name the server listed can be created locally as itself: one plain path
 *  component. Joined onto a local folder, anything else would land below it, unseen by
 *  the Replace check. On Windows `\\` separates too. */
export function isPlainName(name: string, windows: boolean): boolean {
  if (['', '.', '..'].includes(name) || name.includes('/')) return false;
  return !(windows && name.includes('\\'));
}

/** What dragging `entry` carries: every marked entry when `entry` is one of them, else
 *  `entry` alone. Folders travel with their whole contents; `..` is not transferable,
 *  so dragging it carries nothing. */
export function dragPayload(pane: Pane, entry: FileEntryDto): FileEntryDto[] {
  if (entry.name === '..') return [];
  if (pane.marked.has(entry.path)) return markedEntries(pane);
  return [entry];
}

/** The root in `roots` that `path` lies under, or '' for none (a network share).
 *  Drive letters compare case-insensitively, as Windows does. */
export function rootOf(path: string, roots: string[]): string {
  const lower = path.toLowerCase();
  return roots.find((root) => lower.startsWith(root.toLowerCase())) ?? '';
}

// A Windows path that is only a root: a drive, a share ('\\\\server\\share'), or a drive,
// share or volume in the long form that starts '\\\\?\\'.
const WINDOWS_ROOT = /^(?:[a-z]:|\\\\[?.]\\(?:unc\\[^\\]+\\[^\\]+|[^\\]+)|\\\\[^\\]+\\[^\\]+)\\?$/i;

/** The name a local path is uploaded under: its last component, or '' for a root
 *  ('/', 'C:\\', '\\\\server\\share'), which has no name to give it on the server. A path
 *  with no '/' is a Windows one, where '\\' separates; elsewhere '\\' is part of a name. */
export function baseName(path: string): string {
  const sep = path.includes('/') ? '/' : '\\';
  if (sep === '\\' && WINDOWS_ROOT.test(path)) return '';
  return path.split(sep).filter(Boolean).at(-1) ?? '';
}

/** Human-readable byte size for a listing row or a transfer bar. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(value < 10 ? 1 : 0)} ${units[unit]}`;
}

const dateFormat = new Intl.DateTimeFormat(undefined, {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit'
});
const dateFormatFull = new Intl.DateTimeFormat(undefined, {
  dateStyle: 'full',
  timeStyle: 'medium'
});

/** A listing row's date from Unix seconds, or an em dash when the time is unknown.
 *  `full` gives the long form used in the hover title. */
export function formatDate(secs: number | null | undefined, full = false): string {
  if (secs == null || !Number.isFinite(secs)) return '—';
  const date = new Date(secs * 1000);
  if (Number.isNaN(date.getTime())) return '—';
  return (full ? dateFormatFull : dateFormat).format(date);
}

/** Widen the pending refresh target: two different sides collapse to `both`. */
export function mergeRefresh(
  current: PaneSide | 'both' | undefined,
  next: PaneSide
): PaneSide | 'both' {
  if (!current || current === next) return next;
  return 'both';
}

/** Fold a `transfer-progress` tick in. The transfer's kind/name come from the front
 *  pending op — which, because the core is sequential, is always the op now running —
 *  so the frontend never needs to know the backend-allocated transfer id in advance. */
export function applyProgress(session: SftpSession, p: TransferProgressDto): SftpSession {
  const front = session.pending[0];
  if (!front || (front.kind !== 'upload' && front.kind !== 'download')) return session;
  return {
    ...session,
    transfer: { kind: front.kind, name: front.name ?? '', done: p.done, total: p.total }
  };
}

function isTransfer(op: PendingOp | undefined): op is PendingOp & { kind: 'upload' | 'download' } {
  return op?.kind === 'upload' || op?.kind === 'download';
}

/** What the transfer strip shows: the running transfer's last tick or, from its dispatch
 *  until the first tick (the core may spend a while walking a folder), that it is being
 *  prepared. A finished transfer stays until the next one is dispatched. */
export function transferState(
  session: SftpSession
): (Transfer & { preparing: boolean }) | undefined {
  const front = session.pending[0];
  const shown = session.transfer;
  if (shown && !(shown.finished && isTransfer(front))) return { ...shown, preparing: false };
  if (!isTransfer(front)) return undefined;
  return { kind: front.kind, name: front.name ?? '', done: 0, total: 0, preparing: true };
}

/** Fold an `sftp-op-done` in: pop the front pending op (FIFO), record its refresh
 *  target, and surface any error. A transfer that succeeded, with no transfer queued
 *  behind it, is kept as `finished` — full — for the store to clear after
 *  {@link FINISHED_LINGER_MS}; a failed or cancelled one is cleared at once. */
export function applyOpDone(session: SftpSession, ok: boolean, error?: string): SftpSession {
  if (session.pending.length === 0) return session;
  const [front, ...rest] = session.pending;
  const wasTransfer = isTransfer(front);
  // A later op's success must NOT wipe an earlier op's failure in the same batch — that
  // silently masks e.g. a non-empty-folder delete beside a deleted sibling. Nor may the
  // user's own cancel. Transfer failures surface inside the transfer history popover
  // rather than the outer SFTP pane footer.
  const keep = ok || wasTransfer || (error === CANCELLED && session.error != null);
  let transfer = wasTransfer ? undefined : session.transfer;
  if (isTransfer(front) && ok && !isTransfer(rest[0])) {
    // The last tick of this transfer; a finished one still shown is an earlier one's.
    const ticked = session.transfer?.finished ? undefined : session.transfer;
    const total = ticked?.total ?? 0;
    transfer = {
      kind: front.kind,
      name: front.name ?? '',
      done: Math.max(total, ticked?.done ?? 0),
      total,
      finished: true
    };
  }
  let remote = session.remote;
  if (ok && front.kind === 'rename' && front.rename) {
    const { from, to, newName } = front.rename;
    const entries = remote.entries.map((entry) =>
      entry.path === from ? { ...entry, name: newName, path: to } : entry
    );
    const marked = new Set(remote.marked);
    if (marked.delete(from)) marked.add(to);
    remote = { ...remote, entries, marked };
  }
  return {
    ...session,
    remote,
    pending: rest,
    refresh: mergeRefresh(session.refresh, front.refresh),
    error: keep ? session.error : (error ?? 'Operation failed'),
    transfer
  };
}

/** Drop `shown` from the strip once its linger is over — unless the strip has moved on
 *  to another transfer since. */
export function clearFinished(session: SftpSession, shown: Transfer): SftpSession {
  return session.transfer === shown ? { ...session, transfer: undefined } : session;
}

function createSftp() {
  const { subscribe, update } = writable<Map<number, SftpSession>>(new Map());

  /** Apply `fn` to one session, no-op if the id is unknown (a closed tab). */
  function mut(id: number, fn: (s: SftpSession) => SftpSession): void {
    update((m) => {
      const session = m.get(id);
      if (!session) return m;
      const next = new Map(m);
      next.set(id, fn(session));
      return next;
    });
  }

  return {
    subscribe,
    /** Register a freshly opened session (called once `sftp_open` resolves). */
    open(id: number, hostName: string): void {
      update((m) => new Map(m).set(id, newSession(hostName)));
    },
    setStatus(id: number, status: SftpStatus): void {
      mut(id, (s) => ({ ...s, status }));
    },
    /** Mark a pane as loading before a listing request goes out. */
    beginLoading(id: number, side: PaneSide): void {
      mut(id, (s) => ({ ...s, [side]: { ...s[side], loading: true, error: undefined } }));
    },
    listing(id: number, side: PaneSide, path: string, entries: FileEntryDto[]): void {
      mut(id, (s) => ({ ...s, [side]: applyListing(s[side], path, entries) }));
    },
    paneError(id: number, side: PaneSide, error: string): void {
      mut(id, (s) => ({ ...s, [side]: { ...s[side], loading: false, error } }));
    },
    toggleMark(id: number, side: PaneSide, path: string): void {
      mut(id, (s) => ({ ...s, [side]: toggleMark(s[side], path) }));
    },
    pushOp(id: number, op: PendingOp): void {
      mut(id, (s) => ({ ...s, pending: [...s.pending, op] }));
    },
    progress(id: number, p: TransferProgressDto): void {
      mut(id, (s) => applyProgress(s, p));
      transferHistory.onBackendProgress(id, p.done, p.total);
    },
    opDone(id: number, ok: boolean, error?: string): void {
      // A box, not a `let`: TypeScript does not see the write inside the callback.
      const linger: { shown?: Transfer; wasTransfer?: boolean } = {};
      mut(id, (s) => {
        linger.wasTransfer = isTransfer(s.pending[0]);
        const next = applyOpDone(s, ok, error);
        if (next.transfer?.finished && next.transfer !== s.transfer) linger.shown = next.transfer;
        return next;
      });
      if (linger.wasTransfer) {
        transferHistory.onBackendOpDone(id, ok, error, !ok && error === CANCELLED);
      }
      const { shown } = linger;
      if (shown) {
        setTimeout(() => mut(id, (s) => clearFinished(s, shown)), FINISHED_LINGER_MS);
      }
    },
    beginPreview(id: number, side: PaneSide, path: string, size: number): void {
      mut(id, (s) => ({ ...s, preview: undefined, previewRequest: { side, path, size } }));
    },
    setPreview(id: number, result: PreviewTarget & { content: string }): void {
      mut(id, (s) => {
        const request = s.previewRequest;
        if (request?.side !== result.side || request.path !== result.path) return s;
        return { ...s, preview: { ...result, size: request.size }, previewRequest: undefined };
      });
    },
    clearPreview(id: number): void {
      mut(id, (s) => ({ ...s, preview: undefined, previewRequest: undefined }));
    },
    clearRefresh(id: number): void {
      mut(id, (s) => ({ ...s, refresh: undefined }));
    },
    /** Drop the surfaced op error — called when a new batch is enqueued, so a fresh
     *  action starts clean while a finished batch's error still lingered until now. */
    clearError(id: number): void {
      mut(id, (s) => ({ ...s, error: undefined }));
    },
    /** A failed remote listing reported as `sftp-disconnected` (§4.3). It belongs to
     *  the path bar, not the transfer status. Keep the last successful listing visible. */
    sessionError(id: number, error: string): void {
      mut(id, (s) => ({ ...s, remote: { ...s.remote, loading: false, error } }));
    },
    remove(id: number): void {
      transferHistory.unbindBackend(id);
      update((m) => {
        if (!m.has(id)) return m;
        const next = new Map(m);
        next.delete(id);
        return next;
      });
    }
  };
}

export const sftp = createSftp();
