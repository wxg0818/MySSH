import { writable } from 'svelte/store';
import type { HostKeyChangeDto } from '$lib/bindings';
import type { Status } from '$lib/theme';

// The open terminal/SFTP tabs (tech-gui.md §2, §3.5). Spawners append a row here;
// Stage 3 makes the sessions real (live PTY / SFTP). Ids come from one monotonic
// space so a closed tab's id is never reused and terminal/SFTP ids never collide in
// the frontend.
export type SessionKind = 'terminal' | 'sftp';
// 'closed': the remote side ended a terminal that showed output; its tab stays readable.
export type SessionStatus =
  | 'connecting'
  | 'connected'
  | 'unsupported'
  | 'failed'
  | 'closed'
  | 'unknown';

export type TerminalConnectStage =
  | 'connecting'
  | 'authenticating'
  | 'openingChannel'
  | 'ready'
  | 'failed'
  | 'cancelled';

/** Session state on the shared server-state palette — one source for every session dot
 *  (sidebar row + command palette) so the two never drift. */
export const sessionStatusDot: Record<SessionStatus, Status> = {
  connecting: 'unknown',
  connected: 'ok',
  unsupported: 'warn',
  failed: 'crit',
  closed: 'off',
  unknown: 'unknown'
};

export interface Session {
  id: number;
  kind: SessionKind;
  hostName: string;
  status: SessionStatus;
  /** The backend public session id, set once `terminal_open` resolves (tech-gui.md
   *  §3.4). Undefined while connecting; the id crossing IPC is always this public id. */
  termId?: number;
  /** The paired SFTP/terminal session shown beside this session when available. */
  pairedTo?: number;
  /** The latest phase reported while a terminal connection is being established. */
  connectStage?: TerminalConnectStage;
  /** Safe, user-visible connection messages. */
  connectLogs: string[];
  /** The terminal connection error, when the remote side never became ready. */
  connectError?: string;
  /** Structured host key change when the session failed host-key verification. */
  hostKey?: HostKeyChangeDto;
  /** Monotonic counter incremented to retry an SFTP session in place without replacing its tab id. */
  sftpRetryVersion?: number;
  /** Whether the real, interactive terminal underneath the connect overlay has
   *  actually been exposed to the user (TerminalView.svelte's own
   *  `terminalExposed`, mirrored here so other components — e.g. +page.svelte's
   *  docked SFTP side panel — can gate on it without reaching into TerminalView's
   *  internals). False until the backend reports Ready AND the paced overlay /
   *  first-output grace period have both elapsed; undefined for non-terminal
   *  sessions, where it has no meaning. */
  terminalExposed?: boolean;
  /** Latest tracked working directory of this terminal session (absolute POSIX path). */
  terminalCwd?: string;
  /** Monotonic version incremented whenever `terminalCwd` changes so a paired SFTP
   *  panel only syncs on genuine terminal directory changes (and catches up on expand). */
  terminalCwdVersion?: number;
  /** A command to type into the terminal, with Enter, once it is first exposed —
   *  how a "run in a terminal" template (a log follow) starts. Cleared once sent, so
   *  a reconnect never runs it again. */
  pendingInput?: string;
  /** Which of the open sessions of this kind to this host it is, from 1. Fixed when
   *  the session opens — closing #1 never turns #2 into #1 — and the smallest free
   *  number is reused, so a second tab to a host reads `name #2` (2026-12-11). */
  ordinal: number;
}

/** The smallest number from 1 not held by an open session of `kind` to `hostName`. */
export function nextOrdinal(list: readonly Session[], kind: SessionKind, hostName: string): number {
  const taken = new Set(list.filter((s) => s.kind === kind && s.hostName === hostName).map((s) => s.ordinal));
  let n = 1;
  while (taken.has(n)) n++;
  return n;
}

/** The sidebar's terminal badge: connected terminal sessions, split panes included.
 *  SFTP sessions and ones still connecting, failed or ended are not counted. */
export function connectedTerminalCount(list: readonly Session[]): number {
  return list.filter((s) => s.kind === 'terminal' && s.status === 'connected').length;
}

/** The visible session label: the host name, plus `#n` from the second session of
 *  the same kind to that host on. The type (terminal/SFTP) is already carried by the
 *  row's type icon, so the text stays compact and readable at any width. */
export function sessionLabel(s: Pick<Session, 'hostName' | 'ordinal'>): string {
  return s.ordinal > 1 ? `${s.hostName} #${s.ordinal}` : s.hostName;
}

/** The accessible/tooltip label: label + type, so hover and screen readers still convey
 *  the connection type the icon shows visually. */
export function sessionTitle(s: Session): string {
  return `${sessionLabel(s)} · ${s.kind}`;
}

function createSessions() {
  const { subscribe, update } = writable<Session[]>([]);
  let nextId = 1;
  return {
    subscribe,
    /** `ordinal` keeps a reconnected session's number; otherwise the smallest free one. */
    spawn(kind: SessionKind, hostName: string, ordinal?: number): Session {
      let session!: Session;
      update((list) => {
        session = {
          id: nextId++,
          kind,
          hostName,
          status: 'connecting',
          connectLogs: [],
          ordinal: ordinal ?? nextOrdinal(list, kind, hostName)
        };
        return [...list, session];
      });
      return session;
    },
    /** Link a terminal to its companion SFTP tab for the split workspace view. */
    link(first: number, second: number): void {
      update((list) =>
        list.map((s) =>
          s.id === first ? { ...s, pairedTo: second } : s.id === second ? { ...s, pairedTo: first } : s
        )
      );
    },
    /** Record the backend public id once `terminal_open` resolves (tech-gui.md §3.4). */
    setTermId(id: number, termId: number): void {
      update((list) => list.map((s) => (s.id === id ? { ...s, termId } : s)));
    },
    /** Update a session's connection state (drives its status dot). */
    setStatus(id: number, status: SessionStatus): void {
      update((list) => list.map((s) => (s.id === id ? { ...s, status } : s)));
    },
    /** Records that `id`'s real terminal has been exposed to the user (mirrors
     *  TerminalView.svelte's own `terminalExposed` derived state), so other
     *  components can gate on it \u2014 see +page.svelte's `sidePanelOpen`. */
    setTerminalExposed(id: number, value: boolean): void {
      // Guarded (2026-12-04 regression fix): returning the SAME object reference
      // when the value is unchanged is not just an optimization here — it is what
      // breaks a feedback loop. TerminalView's own effect that calls this reads
      // `terminalExposed`, which itself reads `session.status` off the very prop
      // object this write replaces. Writing unconditionally (the old code) handed
      // +page.svelte's `{#each $sessions as s (s.id)}` a brand-new object every
      // single call, which Svelte treats as a changed `session` prop and uses to
      // re-invalidate every derived in TerminalView that reads `session.*` —
      // including `terminalExposed` itself — re-firing the same effect again,
      // forever, pegging the JS thread so hard that real backend connect-progress
      // events and button clicks never got a turn to run (the bug just reported:
      // stuck on stage 1, Cancel/Close unresponsive). Skipping the object
      // replacement when `value` already matches keeps this item's reference
      // stable across repeat calls, so the keyed each stops seeing a "changed"
      // session for anything but a genuine transition.
      update((list) =>
        list.map((s) => (s.id === id && s.terminalExposed !== value ? { ...s, terminalExposed: value } : s))
      );
    },
    /** Set or clear `id`'s pending input. Same reference when unchanged, for the
     *  reason `setTerminalExposed` gives. */
    setPendingInput(id: number, input: string | undefined): void {
      update((list) =>
        list.map((s) => (s.id === id && s.pendingInput !== input ? { ...s, pendingInput: input } : s))
      );
    },
    /** Spawn a session and insert it at `insertIndex` (preserving tab order on in-place reconnect). */
    spawnAt(kind: SessionKind, hostName: string, insertIndex: number, ordinal?: number): Session {
      let session!: Session;
      update((list) => {
        session = {
          id: nextId++,
          kind,
          hostName,
          status: 'connecting',
          connectLogs: [],
          ordinal: ordinal ?? nextOrdinal(list, kind, hostName)
        };
        const idx = Math.max(0, Math.min(insertIndex, list.length));
        return [...list.slice(0, idx), session, ...list.slice(idx)];
      });
      return session;
    },
    /** Set or clear structured host key change details on a session. */
    setHostKey(id: number, hostKey: HostKeyChangeDto | undefined): void {
      update((list) =>
        list.map((s) => (s.id === id ? { ...s, hostKey } : s))
      );
    },
    /** Increment an SFTP session's retry counter in place, clearing prior host-key failure. */
    bumpSftpRetry(id: number): void {
      update((list) =>
        list.map((s) =>
          s.id === id && s.kind === 'sftp'
            ? {
                ...s,
                status: 'connecting',
                hostKey: undefined,
                sftpRetryVersion: (s.sftpRetryVersion ?? 0) + 1
              }
            : s
        )
      );
    },
    setConnectProgress(
      id: number,
      stage: TerminalConnectStage,
      message: string,
      hostKey?: HostKeyChangeDto | null
    ): void {
      update((list) =>
        list.map((s) => {
          if (s.id !== id || s.kind !== 'terminal') return s;
          // Once failed with a structured host-key change, do not let a late
          // `connecting` / `authenticating` progress event overwrite it.
          if (
            s.status === 'failed' &&
            s.hostKey &&
            stage !== 'failed' &&
            stage !== 'ready' &&
            stage !== 'cancelled'
          ) {
            return s;
          }
          const logs = s.connectLogs.includes(message)
            ? s.connectLogs
            : [...s.connectLogs.slice(-63), message];
          const nextHostKey =
            stage === 'failed'
              ? hostKey !== undefined
                ? (hostKey ?? undefined)
                : s.hostKey
              : stage === 'ready' || stage === 'cancelled'
                ? undefined
                : s.hostKey;
          return {
            ...s,
            connectStage: stage,
            connectLogs: logs,
            connectError: stage === 'failed' ? message : s.connectError,
            hostKey: nextHostKey,
            status:
              stage === 'failed'
                ? 'failed'
                : stage === 'cancelled'
                  ? 'closed'
                  : stage === 'ready'
                    ? 'connected'
                    : 'connecting'
          };
        })
      );
    },
    setTerminalCwd(id: number, cwd: string): void {
      update((list) => {
        const target = list.find((s) => s.id === id && s.kind === 'terminal');
        if (!target || target.terminalCwd === cwd) return list;
        const nextVersion = (target.terminalCwdVersion ?? 0) + 1;
        return list.map((s) =>
          s.id === id ? { ...s, terminalCwd: cwd, terminalCwdVersion: nextVersion } : s
        );
      });
    },
    close(id: number): void {
      update((list) =>
        list
          .filter((s) => s.id !== id)
          .map((s) => (s.pairedTo === id ? { ...s, pairedTo: undefined } : s))
      );
    }
  };
}

export const sessions = createSessions();
