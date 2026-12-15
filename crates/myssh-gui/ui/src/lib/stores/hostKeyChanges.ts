// Process-local state for pending host key changes, dialog queue, and dashboard
// monitor host key alerts. Kept free of `ipc/router.ts` and `stores/navigation.ts`
// imports to avoid circular dependencies (doc §9.3, §10).

import { derived, get, writable } from 'svelte/store';
import type {
  HostKeyChangeDto,
  HostKeyInvalidatedReasonDto
} from '$lib/bindings';

export type HostKeyDialogSource =
  | { kind: 'terminal'; sessionId: number; hostName: string }
  | { kind: 'sftp'; sessionId: number; hostName: string }
  | { kind: 'monitor'; hostName: string };

export interface HostKeyDialogEntry {
  key: string;
  change: HostKeyChangeDto;
  receivedAtMs: number;
  sources: HostKeyDialogSource[];
  invalidatedReason?: HostKeyInvalidatedReasonDto;
}

interface HostKeyQueueState {
  current: HostKeyDialogEntry | null;
  queue: HostKeyDialogEntry[];
  /** `changeId` -> expiry timestamp (ms from performance.now()) */
  dismissedIds: Map<string, number>;
  /** `changeId` -> expiry timestamp (ms from performance.now()) */
  settledIds: Map<string, number>;
}

const SETTLED_RETENTION_MS = 5 * 60 * 1000;

function nowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

function sourceEquals(a: HostKeyDialogSource, b: HostKeyDialogSource): boolean {
  if (a.kind !== b.kind || a.hostName !== b.hostName) return false;
  if (a.kind === 'monitor' || b.kind === 'monitor') return true;
  return a.sessionId === b.sessionId;
}

function mergeSources(
  existing: HostKeyDialogSource[],
  incoming: HostKeyDialogSource
): HostKeyDialogSource[] {
  if (existing.some((s) => sourceEquals(s, incoming))) return existing;
  return [...existing, incoming];
}

export function entryKeyForChange(change: HostKeyChangeDto): string {
  if (change.changeId) return `id:${change.changeId}`;
  const normalizedHost = change.host.replace(/^\[|\]$/g, '').toLowerCase();
  return `review:${normalizedHost}:${change.port}:${change.newFingerprint}:${change.reason ?? 'unknown'}`;
}

function pruneTimestamps(map: Map<string, number>, now: number): Map<string, number> {
  let changed = false;
  for (const [, exp] of map) {
    if (exp <= now) {
      changed = true;
      break;
    }
  }
  if (!changed) return map;
  const next = new Map<string, number>();
  for (const [k, exp] of map) {
    if (exp > now) next.set(k, exp);
  }
  return next;
}

/** Per-host monitor host key change details shown on Dashboard cards. */
export const monitorHostKeyChanges = writable<Map<string, HostKeyChangeDto>>(new Map());

const initialQueueState = (): HostKeyQueueState => ({
  current: null,
  queue: [],
  dismissedIds: new Map(),
  settledIds: new Map()
});

const queueState = writable<HostKeyQueueState>(initialQueueState());

/** The currently active host key verification dialog entry, if any. */
export const activeHostKeyDialog = derived(queueState, ($s) => $s.current);

/** Number of queued dialogs waiting behind the active one. */
export const queuedHostKeyDialogCount = derived(queueState, ($s) => $s.queue.length);

/**
 * Records an observed host key change from a terminal, SFTP, or monitor source.
 * - Deduplicates by `changeId` (or endpoint+fingerprint+reason for `reviewOnly`).
 * - Appends new sources to an already-open or queued entry without resetting its input.
 * - Only auto-opens when `autoOpen` is true and the `changeId` was not dismissed/settled.
 */
export function observeHostKeyChange(
  change: HostKeyChangeDto,
  source: HostKeyDialogSource,
  options: { autoOpen: boolean; forceOpen?: boolean }
): void {
  const now = nowMs();
  const key = entryKeyForChange(change);

  queueState.update((state) => {
    const dismissedIds = pruneTimestamps(state.dismissedIds, now);
    const settledIds = pruneTimestamps(state.settledIds, now);

    if (change.changeId && settledIds.has(change.changeId) && !options.forceOpen) {
      return { ...state, dismissedIds, settledIds };
    }

    // Update current entry in place if it matches.
    if (state.current && state.current.key === key) {
      return {
        ...state,
        dismissedIds,
        settledIds,
        current: {
          ...state.current,
          sources: mergeSources(state.current.sources, source)
        }
      };
    }

    // Update queued entry in place if it matches.
    const idx = state.queue.findIndex((e) => e.key === key);
    if (idx >= 0) {
      const updated = {
        ...state.queue[idx],
        sources: mergeSources(state.queue[idx].sources, source)
      };
      if (options.forceOpen) {
        const rest = state.queue.filter((_, i) => i !== idx);
        return {
          ...state,
          dismissedIds,
          settledIds,
          current: updated,
          queue: state.current ? [state.current, ...rest] : rest
        };
      }
      const nextQueue = [...state.queue];
      nextQueue[idx] = updated;
      return { ...state, dismissedIds, settledIds, queue: nextQueue };
    }

    // Respect prior dismissal unless user explicitly clicked "Verify host key".
    if (!options.forceOpen) {
      if (!options.autoOpen) {
        return { ...state, dismissedIds, settledIds };
      }
      if (change.changeId && dismissedIds.has(change.changeId)) {
        return { ...state, dismissedIds, settledIds };
      }
    }

    const entry: HostKeyDialogEntry = {
      key,
      change,
      receivedAtMs: now,
      sources: [source]
    };

    if (!state.current) {
      return { ...state, dismissedIds, settledIds, current: entry };
    }
    if (options.forceOpen) {
      return {
        ...state,
        dismissedIds,
        settledIds,
        current: entry,
        queue: [state.current, ...state.queue]
      };
    }
    return {
      ...state,
      dismissedIds,
      settledIds,
      queue: [...state.queue, entry]
    };
  });
}

/** Explicitly opens the verification dialog when the user clicks "核验主机密钥". */
export function openHostKeyDialog(
  change: HostKeyChangeDto,
  source: HostKeyDialogSource
): void {
  observeHostKeyChange(change, source, { autoOpen: true, forceOpen: true });
}

/** Dismisses the currently open dialog and remembers its `changeId` so background
 *  re-observations do not steal focus again. */
export function dismissCurrentHostKeyDialog(): void {
  const now = nowMs();
  queueState.update((state) => {
    const dismissedIds = pruneTimestamps(state.dismissedIds, now);
    const settledIds = pruneTimestamps(state.settledIds, now);
    if (state.current?.change.changeId) {
      const ttl = Math.max(state.current.change.remainingMs, 60_000);
      dismissedIds.set(state.current.change.changeId, now + ttl);
    }
    const [next, ...rest] = state.queue;
    return {
      current: next ?? null,
      queue: rest,
      dismissedIds,
      settledIds
    };
  });
}

/** Marks a `changeId` as settled after successful save, closing it and removing
 *  any matching dashboard monitor alerts. */
export function markHostKeySettled(changeId: string): void {
  const now = nowMs();
  queueState.update((state) => {
    const dismissedIds = pruneTimestamps(state.dismissedIds, now);
    const settledIds = pruneTimestamps(state.settledIds, now);
    settledIds.set(changeId, now + SETTLED_RETENTION_MS);

    const nextQueue = state.queue.filter((e) => e.change.changeId !== changeId);
    let nextCurrent = state.current;
    if (nextCurrent?.change.changeId === changeId) {
      nextCurrent = nextQueue.shift() ?? null;
    }
    return {
      current: nextCurrent,
      queue: nextQueue,
      dismissedIds,
      settledIds
    };
  });

  monitorHostKeyChanges.update((m) => {
    let changed = false;
    for (const [, dto] of m) {
      if (dto.changeId === changeId) {
        changed = true;
        break;
      }
    }
    if (!changed) return m;
    const next = new Map<string, HostKeyChangeDto>();
    for (const [name, dto] of m) {
      if (dto.changeId !== changeId) next.set(name, dto);
    }
    return next;
  });
}

/** Handles `HostKeyChangeInvalidated` from the backend: marks the active dialog
 *  invalidated (so the user sees why and input is cleared) and removes queued entries. */
export function invalidateHostKeyChange(
  changeId: string,
  reason: HostKeyInvalidatedReasonDto
): void {
  queueState.update((state) => {
    const nextQueue = state.queue.filter((e) => e.change.changeId !== changeId);
    let nextCurrent = state.current;
    if (nextCurrent?.change.changeId === changeId) {
      nextCurrent = {
        ...nextCurrent,
        invalidatedReason: reason
      };
    }
    return {
      ...state,
      current: nextCurrent,
      queue: nextQueue
    };
  });

  monitorHostKeyChanges.update((m) => {
    let changed = false;
    for (const [, dto] of m) {
      if (dto.changeId === changeId) {
        changed = true;
        break;
      }
    }
    if (!changed) return m;
    const next = new Map<string, HostKeyChangeDto>();
    for (const [name, dto] of m) {
      if (dto.changeId !== changeId) next.set(name, dto);
    }
    return next;
  });
}

/** Removes a closed or manually retried session source; closes an empty dialog. */
export function removeHostKeySource(
  source: { kind: 'terminal' | 'sftp'; sessionId: number } | { kind: 'monitor'; hostName: string }
): void {
  const matches = (s: HostKeyDialogSource): boolean => {
    if (source.kind === 'monitor') {
      return s.kind === 'monitor' && s.hostName === source.hostName;
    }
    return s.kind === source.kind && s.sessionId === source.sessionId;
  };

  queueState.update((state) => {
    const nextQueue = state.queue
      .map((e) => ({ ...e, sources: e.sources.filter((s) => !matches(s)) }))
      .filter((e) => e.sources.length > 0);

    let nextCurrent = state.current;
    if (nextCurrent) {
      const remaining = nextCurrent.sources.filter((s) => !matches(s));
      if (remaining.length === 0) {
        nextCurrent = nextQueue.shift() ?? null;
      } else if (remaining.length !== nextCurrent.sources.length) {
        nextCurrent = { ...nextCurrent, sources: remaining };
      }
    }
    return {
      ...state,
      current: nextCurrent,
      queue: nextQueue
    };
  });
}

/** Drops monitor host key alerts and dialog sources for hosts removed on `HostsLoaded`. */
export function pruneHostKeyChangesForHosts(validHostNames: Set<string>): void {
  monitorHostKeyChanges.update((m) => {
    let changed = false;
    for (const name of m.keys()) {
      if (!validHostNames.has(name)) {
        changed = true;
        break;
      }
    }
    if (!changed) return m;
    const next = new Map<string, HostKeyChangeDto>();
    for (const [name, dto] of m) {
      if (validHostNames.has(name)) next.set(name, dto);
    }
    return next;
  });

  queueState.update((state) => {
    const filterSources = (sources: HostKeyDialogSource[]) =>
      sources.filter((s) => validHostNames.has(s.hostName));

    const nextQueue = state.queue
      .map((e) => ({ ...e, sources: filterSources(e.sources) }))
      .filter((e) => e.sources.length > 0);

    let nextCurrent = state.current;
    if (nextCurrent) {
      const remaining = filterSources(nextCurrent.sources);
      if (remaining.length === 0) {
        nextCurrent = nextQueue.shift() ?? null;
      } else if (remaining.length !== nextCurrent.sources.length) {
        nextCurrent = { ...nextCurrent, sources: remaining };
      }
    }
    return {
      ...state,
      current: nextCurrent,
      queue: nextQueue
    };
  });
}

/** Returns whether `changeId` has already been settled in this process. */
export function isHostKeySettled(changeId: string): boolean {
  const state = get(queueState);
  const exp = state.settledIds.get(changeId);
  return exp !== undefined && exp > nowMs();
}

/** Resets all host key change state (for unit tests). */
export function resetHostKeyChanges(): void {
  monitorHostKeyChanges.set(new Map());
  queueState.set(initialQueueState());
}
