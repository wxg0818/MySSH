// Global multi-terminal synchronized input store (M1).
// Purely in-memory (never persisted across restarts): manages sync group membership,
// safety pause reasons (password prompts, alternate screen, manual pause), endpoint
// registration, dangerous-command pre-flight confirmation, and fan-out dispatch.

import { writable } from 'svelte/store';
import { applyCommandLineInput, type CommandLineState } from '$lib/screens/terminalHistory';
import { assessCommandRisk, type CommandRisk } from '$lib/screens/dangerousCommands';
import {
  classifyTerminalInput,
  containsSubmitNewline,
  isMultiLineText,
  unwrapBracketedPaste
} from '$lib/screens/terminalSyncInput';

export type SyncPhase = 'idle' | 'active' | 'paused' | 'confirming';

export type SyncPauseReason =
  | 'manual'
  | 'sensitive'
  | 'alternate-screen'
  | 'member-changed'
  | 'transport-error';

export interface TerminalSyncStatus {
  available: boolean;
  sensitive: boolean;
  altScreen: boolean;
}

export interface TerminalSyncSnapshot extends TerminalSyncStatus {
  bracketedPaste: boolean;
  lineState: CommandLineState;
  /** Actual command text read from xterm's active cursor line (accurate even after Tab / ↑). */
  liveCommandLine: string;
  cwd: string;
}

export interface TerminalSyncEndpoint {
  /** Fast O(1) availability/safety check for UI lists (never reads xterm buffer). */
  getStatus: () => TerminalSyncStatus;
  getSnapshot: () => TerminalSyncSnapshot;
  /** Sends raw user input directly to this terminal (observeInput + sendInput),
   *  bypassing `term.onData` so it never triggers recursive broadcast. */
  writeInput: (data: string) => void;
  /** Pastes plain text using this terminal's own bracketedPasteMode. */
  pasteText: (text: string) => void;
}

export interface PendingSyncConfirmation {
  requestId: number;
  revision: number;
  sourceId: number;
  targetIds: number[];
  rawData: string;
  pasteText: string | null;
  commandPreview: string;
  risk: CommandRisk | null;
  unknownLine: boolean;
  multiLinePaste: boolean;
  memberCwds: Array<{ sessionId: number; cwd: string }>;
}

export interface TerminalSyncState {
  phase: SyncPhase;
  memberIds: ReadonlySet<number>;
  pauseReasons: ReadonlySet<SyncPauseReason>;
  sensitiveIds: ReadonlySet<number>;
  altScreenIds: ReadonlySet<number>;
  /** True when a sensitive/alt-screen pause has cleared and the user can one-click resume. */
  readyToResume: boolean;
  revision: number;
  pendingConfirmation: PendingSyncConfirmation | null;
}

const INITIAL_STATE: TerminalSyncState = {
  phase: 'idle',
  memberIds: new Set<number>(),
  pauseReasons: new Set<SyncPauseReason>(),
  sensitiveIds: new Set<number>(),
  altScreenIds: new Set<number>(),
  readyToResume: false,
  revision: 0,
  pendingConfirmation: null
};

export type DispatchOutcome = 'local' | 'broadcast' | 'intercepted' | 'blocked';

function createTerminalSync() {
  let state: TerminalSyncState = INITIAL_STATE;
  const { subscribe, set } = writable<TerminalSyncState>(state);
  const endpoints = new Map<number, TerminalSyncEndpoint>();
  let confirmSeq = 0;

  function commit(next: TerminalSyncState): void {
    state = next;
    set(state);
  }

  function recomputeSafety(base: TerminalSyncState, bumpRevision = false): TerminalSyncState {
    if (base.memberIds.size < 2) {
      return {
        ...INITIAL_STATE,
        revision: base.revision + 1
      };
    }

    const nextSensitive = new Set<number>();
    const nextAlt = new Set<number>();
    for (const id of base.memberIds) {
      const snap = endpoints.get(id)?.getSnapshot();
      if (snap ? snap.sensitive : base.sensitiveIds.has(id)) nextSensitive.add(id);
      if (snap ? snap.altScreen : base.altScreenIds.has(id)) nextAlt.add(id);
    }

    const reasons = new Set(base.pauseReasons);
    if (nextSensitive.size > 0) reasons.add('sensitive');
    else reasons.delete('sensitive');

    if (nextAlt.size > 0) reasons.add('alternate-screen');
    else reasons.delete('alternate-screen');

    // Auto-pause when sensitive or alt-screen appears; require explicit user resume
    // once sensitive clears so a failed password retry never leaks into other hosts.
    const hadSensitive = base.sensitiveIds.size > 0;
    const clearedSensitive = hadSensitive && nextSensitive.size === 0;
    if (clearedSensitive) {
      reasons.add('manual');
    }

    const readyToResume = reasons.size === 1 && reasons.has('manual') && nextSensitive.size === 0 && nextAlt.size === 0;
    const nextPhase: SyncPhase =
      reasons.size > 0
        ? 'paused'
        : base.pendingConfirmation
          ? 'confirming'
          : 'active';

    return {
      ...base,
      phase: nextPhase,
      pauseReasons: reasons,
      sensitiveIds: nextSensitive,
      altScreenIds: nextAlt,
      readyToResume,
      pendingConfirmation: reasons.size > 0 ? null : base.pendingConfirmation,
      revision: bumpRevision ? base.revision + 1 : base.revision
    };
  }

  function sendToTargets(targetIds: number[], rawData: string, pasteText: string | null): void {
    for (const id of targetIds) {
      const ep = endpoints.get(id);
      if (!ep) continue;
      if (!ep.getSnapshot().available) continue;
      if (pasteText !== null) {
        ep.pasteText(pasteText);
      } else {
        ep.writeInput(rawData);
      }
    }
  }

  return {
    subscribe,

    registerEndpoint(sessionId: number, endpoint: TerminalSyncEndpoint): () => void {
      endpoints.set(sessionId, endpoint);
      return () => {
        if (endpoints.get(sessionId) === endpoint) {
          endpoints.delete(sessionId);
          if (state.memberIds.has(sessionId)) {
            this.removeMember(sessionId);
          }
        }
      };
    },

    getEndpointStatus(sessionId: number): TerminalSyncStatus | null {
      return endpoints.get(sessionId)?.getStatus() ?? null;
    },

    getEndpointSnapshot(sessionId: number): TerminalSyncSnapshot | null {
      return endpoints.get(sessionId)?.getSnapshot() ?? null;
    },

    start(ids: Iterable<number>): boolean {
      const valid = new Set<number>();
      for (const id of ids) {
        const snap = endpoints.get(id)?.getSnapshot();
        if (snap?.available) valid.add(id);
      }
      if (valid.size < 2) return false;

      const next = recomputeSafety(
        {
          phase: 'active',
          memberIds: valid,
          pauseReasons: new Set(),
          sensitiveIds: new Set(),
          altScreenIds: new Set(),
          readyToResume: false,
          revision: state.revision + 1,
          pendingConfirmation: null
        },
        false
      );
      commit(next);
      return true;
    },

    updateMembers(ids: Iterable<number>): boolean {
      const valid = new Set<number>();
      for (const id of ids) {
        const snap = endpoints.get(id)?.getSnapshot();
        if (snap?.available) valid.add(id);
      }
      if (valid.size < 2) {
        this.stop();
        return false;
      }
      const next = recomputeSafety(
        {
          ...state,
          memberIds: valid,
          pendingConfirmation: null,
          revision: state.revision + 1
        },
        false
      );
      commit(next);
      return true;
    },

    removeMember(sessionId: number): void {
      if (!state.memberIds.has(sessionId)) return;
      const nextMembers = new Set(state.memberIds);
      nextMembers.delete(sessionId);
      if (nextMembers.size < 2) {
        this.stop();
        return;
      }
      const nextReasons = new Set(state.pauseReasons);
      nextReasons.add('member-changed');
      const nextSensitive = new Set(state.sensitiveIds);
      nextSensitive.delete(sessionId);
      const nextAlt = new Set(state.altScreenIds);
      nextAlt.delete(sessionId);
      commit(
        recomputeSafety(
          {
            ...state,
            memberIds: nextMembers,
            pauseReasons: nextReasons,
            sensitiveIds: nextSensitive,
            altScreenIds: nextAlt,
            pendingConfirmation: null,
            revision: state.revision + 1
          },
          false
        )
      );
    },

    stop(): void {
      if (state.phase === 'idle' && state.memberIds.size === 0) return;
      commit({
        ...INITIAL_STATE,
        revision: state.revision + 1
      });
    },

    pause(reason: SyncPauseReason = 'manual'): void {
      if (state.phase === 'idle') return;
      const reasons = new Set(state.pauseReasons);
      reasons.add(reason);
      commit({
        ...state,
        phase: 'paused',
        pauseReasons: reasons,
        readyToResume: false,
        pendingConfirmation: null,
        revision: state.revision + 1
      });
    },

    resume(): boolean {
      if (state.phase !== 'paused') return false;
      // Re-check live endpoint status; refuse to resume if any member is still
      // waiting for a password or in an alternate screen.
      const nextSensitive = new Set<number>();
      const nextAlt = new Set<number>();
      for (const id of state.memberIds) {
        const snap = endpoints.get(id)?.getSnapshot();
        if (!snap?.available) continue;
        if (snap.sensitive) nextSensitive.add(id);
        if (snap.altScreen) nextAlt.add(id);
      }
      if (nextSensitive.size > 0 || nextAlt.size > 0) {
        const reasons = new Set<SyncPauseReason>();
        if (nextSensitive.size > 0) reasons.add('sensitive');
        if (nextAlt.size > 0) reasons.add('alternate-screen');
        commit({
          ...state,
          phase: 'paused',
          pauseReasons: reasons,
          sensitiveIds: nextSensitive,
          altScreenIds: nextAlt,
          readyToResume: false
        });
        return false;
      }
      commit({
        ...state,
        phase: 'active',
        pauseReasons: new Set(),
        sensitiveIds: new Set(),
        altScreenIds: new Set(),
        readyToResume: false,
        revision: state.revision + 1
      });
      return true;
    },

    setSensitive(sessionId: number, sensitive: boolean): void {
      if (!state.memberIds.has(sessionId)) return;
      const has = state.sensitiveIds.has(sessionId);
      if (has === sensitive) return;
      const nextSensitive = new Set(state.sensitiveIds);
      if (sensitive) nextSensitive.add(sessionId);
      else nextSensitive.delete(sessionId);
      commit(recomputeSafety({ ...state, sensitiveIds: nextSensitive }, sensitive));
    },

    setAlternateScreen(sessionId: number, active: boolean): void {
      if (!state.memberIds.has(sessionId)) return;
      const has = state.altScreenIds.has(sessionId);
      if (has === active) return;
      const nextAlt = new Set(state.altScreenIds);
      if (active) nextAlt.add(sessionId);
      else nextAlt.delete(sessionId);
      commit(recomputeSafety({ ...state, altScreenIds: nextAlt }, active));
    },

    /** Routes a user input event from `sourceId`. Returns how TerminalView should handle it. */
    dispatch(sourceId: number, rawData: string): DispatchOutcome {
      if (state.phase === 'idle' || !state.memberIds.has(sourceId)) {
        return 'local';
      }
      if (classifyTerminalInput(rawData) === 'protocol') {
        return 'local';
      }
      if (state.phase === 'confirming') {
        return 'blocked';
      }
      if (state.phase === 'paused') {
        return 'local';
      }

      const targets = [...state.memberIds];
      const snapshots = targets.map((id) => ({
        id,
        snap: endpoints.get(id)?.getSnapshot()
      }));

      // Guard: if any member dropped or entered sensitive/alt-screen, pause immediately.
      for (const { id, snap } of snapshots) {
        if (!snap || !snap.available) {
          this.removeMember(id);
          return 'local';
        }
        if (snap.sensitive) {
          this.setSensitive(id, true);
          return 'local';
        }
        if (snap.altScreen) {
          this.setAlternateScreen(id, true);
          return 'local';
        }
      }

      const unwrapped = unwrapBracketedPaste(rawData);
      const isPaste = unwrapped.isBracketed || unwrapped.text.length > 1;
      const multiLine = isPaste && isMultiLineText(unwrapped.text);
      const submits = containsSubmitNewline(unwrapped.text);

      if (submits || multiLine) {
        // Simulate command submission on the source terminal's current line buffer without side effects.
        const sourceSnap = snapshots.find((s) => s.id === sourceId)?.snap;
        const sim = sourceSnap
          ? applyCommandLineInput(sourceSnap.lineState, unwrapped.text)
          : null;
        // Prefer xterm's actual rendered cursor line when raw keystroke tracking lost sync
        // (e.g. after Tab completion or remote ↑ history), so `cd /usr/local/` is evaluated
        // accurately instead of garbled keystrokes like `cd /ulo`.
        const liveCmd = sourceSnap?.liveCommandLine?.trim() ?? '';
        const candidateText =
          !isPaste && sourceSnap && !sourceSnap.lineState.known && liveCmd
            ? liveCmd
            : sim && sim.submitted.length > 0
              ? sim.submitted.join('\n')
              : liveCmd || unwrapped.text.trim() || sourceSnap?.lineState.text.trim() || '';
        const risk = candidateText ? assessCommandRisk(candidateText) : null;
        // Only treat as unknown when we could not read a live command line from xterm either.
        const unknownLine = Boolean(
          submits && !isPaste && sourceSnap && !sourceSnap.lineState.known && !liveCmd
        );

        if (risk || unknownLine || multiLine) {
          const confirmation: PendingSyncConfirmation = {
            requestId: ++confirmSeq,
            revision: state.revision,
            sourceId,
            targetIds: targets,
            rawData,
            pasteText: isPaste ? unwrapped.text : null,
            commandPreview: candidateText || unwrapped.text,
            risk,
            unknownLine,
            multiLinePaste: multiLine,
            memberCwds: snapshots.map(({ id, snap }) => ({
              sessionId: id,
              cwd: snap?.cwd ?? ''
            }))
          };
          commit({
            ...state,
            phase: 'confirming',
            pendingConfirmation: confirmation
          });
          return 'intercepted';
        }
      }

      sendToTargets(targets, rawData, unwrapped.isBracketed ? unwrapped.text : null);
      return 'broadcast';
    },

    /** Fills plain text (e.g. from QuickCommandMenu) across all synced terminals using
     *  each terminal's own bracketedPasteMode, running the same pre-flight checks. */
    dispatchPaste(sourceId: number, text: string): DispatchOutcome {
      if (state.phase === 'idle' || !state.memberIds.has(sourceId)) {
        return 'local';
      }
      if (state.phase === 'confirming') return 'blocked';
      if (state.phase === 'paused') return 'local';

      const targets = [...state.memberIds];
      const snapshots = targets.map((id) => ({
        id,
        snap: endpoints.get(id)?.getSnapshot()
      }));

      for (const { id, snap } of snapshots) {
        if (!snap || !snap.available) {
          this.removeMember(id);
          return 'local';
        }
        if (snap.sensitive) {
          this.setSensitive(id, true);
          return 'local';
        }
        if (snap.altScreen) {
          this.setAlternateScreen(id, true);
          return 'local';
        }
      }

      const multiLine = isMultiLineText(text);
      const risk = text.trim() ? assessCommandRisk(text) : null;
      if (risk || multiLine) {
        const confirmation: PendingSyncConfirmation = {
          requestId: ++confirmSeq,
          revision: state.revision,
          sourceId,
          targetIds: targets,
          rawData: text,
          pasteText: text,
          commandPreview: text,
          risk,
          unknownLine: false,
          multiLinePaste: multiLine,
          memberCwds: snapshots.map(({ id, snap }) => ({
            sessionId: id,
            cwd: snap?.cwd ?? ''
          }))
        };
        commit({
          ...state,
          phase: 'confirming',
          pendingConfirmation: confirmation
        });
        return 'intercepted';
      }

      sendToTargets(targets, text, text);
      return 'broadcast';
    },

    confirmAll(): void {
      const pending = state.pendingConfirmation;
      if (!pending || state.phase !== 'confirming' || pending.revision !== state.revision) {
        return;
      }
      // Re-verify all targets remain available & safe before sending.
      const validTargets = pending.targetIds.filter((id) => {
        const snap = endpoints.get(id)?.getSnapshot();
        return Boolean(snap && snap.available && !snap.sensitive && !snap.altScreen);
      });
      commit({
        ...state,
        phase: 'active',
        pendingConfirmation: null
      });
      sendToTargets(validTargets, pending.rawData, pending.pasteText);
    },

    confirmCurrent(): void {
      const pending = state.pendingConfirmation;
      if (!pending || state.phase !== 'confirming' || pending.revision !== state.revision) {
        return;
      }
      // Pause sync after single-host execution because sibling terminals still hold the
      // uncommitted command text.
      const reasons = new Set(state.pauseReasons);
      reasons.add('manual');
      commit({
        ...state,
        phase: 'paused',
        pauseReasons: reasons,
        readyToResume: true,
        pendingConfirmation: null,
        revision: state.revision + 1
      });
      sendToTargets([pending.sourceId], pending.rawData, pending.pasteText);
    },

    cancelConfirmation(): void {
      if (state.phase !== 'confirming') return;
      commit({
        ...state,
        phase: 'active',
        pendingConfirmation: null
      });
    }
  };
}

export const terminalSync = createTerminalSync();
