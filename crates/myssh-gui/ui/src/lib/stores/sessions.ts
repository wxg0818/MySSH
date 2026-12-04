import { writable } from 'svelte/store';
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
  /** Whether the real, interactive terminal underneath the connect overlay has
   *  actually been exposed to the user (TerminalView.svelte's own
   *  `terminalExposed`, mirrored here so other components — e.g. +page.svelte's
   *  docked SFTP side panel — can gate on it without reaching into TerminalView's
   *  internals). False until the backend reports Ready AND the paced overlay /
   *  first-output grace period have both elapsed; undefined for non-terminal
   *  sessions, where it has no meaning. */
  terminalExposed?: boolean;
}

/** The visible session label: just the host name. The type (terminal/SFTP) is already
 *  carried by the row's type icon, so the text stays compact and readable at any width. */
export function sessionLabel(s: Session): string {
  return s.hostName;
}

/** The accessible/tooltip label: host + type, so hover and screen readers still convey
 *  the connection type the icon shows visually. */
export function sessionTitle(s: Session): string {
  return `${s.hostName} · ${s.kind}`;
}

function createSessions() {
  const { subscribe, update } = writable<Session[]>([]);
  let nextId = 1;
  return {
    subscribe,
    spawn(kind: SessionKind, hostName: string): Session {
      const session: Session = {
        id: nextId++,
        kind,
        hostName,
        status: 'connecting',
        connectLogs: []
      };
      update((list) => [...list, session]);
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
    setConnectProgress(id: number, stage: TerminalConnectStage, message: string): void {
      update((list) =>
        list.map((s) => {
          if (s.id !== id || s.kind !== 'terminal') return s;
          const logs = s.connectLogs.includes(message)
            ? s.connectLogs
            : [...s.connectLogs.slice(-63), message];
          return {
            ...s,
            connectStage: stage,
            connectLogs: logs,
            connectError: stage === 'failed' ? message : s.connectError,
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
