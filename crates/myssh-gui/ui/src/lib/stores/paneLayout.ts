// Per-tab-group pane-split state (doc/split-pane-implementation.md §2). Each tab
// group that has been split owns one entry here, keyed by the same group id
// `tabGroups.ts` hands out; an unsplit tab has no entry at all — "no entry" and
// "single pane" are the same state, so M1's tabs (which never split) never touch
// this store.
import { writable, get } from 'svelte/store';
import {
  type PaneNode,
  type SplitDirection,
  makeLeaf,
  splitLeaf as splitLeafTree,
  closeLeaf as closeLeafTree,
  setRatio as setRatioTree,
  replaceLeafSession as replaceLeafSessionTree,
  findLeafBySessionId,
  listLeaves
} from './paneLayout.logic';

import type { Status } from '$lib/theme';

/** A candidate shown in the split-target picker (TabContextMenu's "分屏" flyout):
 *  either the originating tab's own host reopened fresh, or an already-open tab
 *  being moved into the new split. Kept here, not in the .svelte file, since a
 *  component's instance script may only export props (`export let`), not plain
 *  type declarations. `'host'` is the default-list case (doc §6 M4 follow-up,
 *  2026-12-02): the picker now lists every configured host, not just already-open
 *  tabs, so picking one that has no open tab yet must say which host to dial —
 *  there is no session id to reuse. */
export type SplitChoice =
  | { kind: 'new' }
  | { kind: 'existing'; sessionId: number }
  | { kind: 'host'; hostName: string };

/** One row in the picker. Keyed by host name now, not session id — the list is
 *  host-identified (every configured host, deduped), and `choice` already carries
 *  whichever `SplitChoice` picking this row should perform, so the picker itself
 *  never has to reconstruct it from a bare session id. */
export interface SplitTarget {
  key: string;
  label: string;
  statusDot: Status;
  summary: string;
  choice: SplitChoice;
}

export interface PaneLayout {
  root: PaneNode;
  /** Which leaf receives keyboard input / is the base for the next "split" action.
   *  Always one of `root`'s leaves — enforced by `setFocus` and by every mutator
   *  re-pointing focus at a leaf that still exists after the change. */
  focusedLeafId: string;
}

function createPaneLayouts() {
  const { subscribe, update } = writable<Map<string, PaneLayout>>(new Map());

  function layoutFor(groupId: string): PaneLayout | undefined {
    return get({ subscribe }).get(groupId);
  }

  return {
    subscribe,

    /** Seeds a fresh group as a single unsplit pane. Call once when a tab group is
     *  created; a group with no entry already behaves like a single pane, so this
     *  only matters once something is about to split it. */
    ensureSingle(groupId: string, sessionId: number): void {
      update((layouts) => {
        if (layouts.has(groupId)) return layouts;
        const leaf = makeLeaf(sessionId);
        const next = new Map(layouts);
        next.set(groupId, { root: leaf, focusedLeafId: leaf.id });
        return next;
      });
    },

    /** Splits the leaf whose session is `atSessionId` — explicitly, not whichever
     *  leaf happens to be focused: a multi-pane group's focus can have drifted
     *  away from the pane the user is actually clicking "split" on (its own
     *  toolbar, or its tab's right-click menu while another pane is focused), so
     *  this must locate that exact leaf rather than trust `focusedLeafId`.
     *  `targetSessionId` is either a freshly spawned session (new connection) or
     *  an existing one being moved in from another tab group — the caller
     *  decides which before calling this. Falls back to `focusedLeafId` only if
     *  `atSessionId`'s leaf can't be found (shouldn't happen when the caller
     *  resolved `groupId` correctly, but safer than silently no-op-ing). */
    split(groupId: string, direction: SplitDirection, targetSessionId: number, atSessionId: number): void {
      update((layouts) => {
        const existing = layouts.get(groupId);
        const current = existing ?? { root: makeLeaf(atSessionId), focusedLeafId: '' };
        const atLeafId =
          findLeafBySessionId(current.root, atSessionId)?.id ??
          (current.root.kind === 'leaf' ? current.root.id : existing?.focusedLeafId ?? '');
        const nextRoot = splitLeafTree(current.root, atLeafId, direction, targetSessionId);
        if (nextRoot === current.root) return layouts; // focus leaf not found: no-op
        const newLeaf = listLeaves(nextRoot).find((leaf) => leaf.sessionId === targetSessionId);
        const next = new Map(layouts);
        next.set(groupId, { root: nextRoot, focusedLeafId: newLeaf?.id ?? atLeafId });
        return next;
      });
    },

    /** Removes a leaf. If the tree collapses to a single leaf, the group reverts to
     *  "no entry" — the caller (navigation layer) treats that the same as a tab that
     *  was never split. Returns the surviving session id to focus, if any, so the
     *  caller can re-point the tab group's primary session; `undefined` means the
     *  whole group is gone (its last pane was closed). */
    closeLeaf(groupId: string, leafId: string): number | undefined {
      const existing = layoutFor(groupId);
      if (!existing) return undefined;
      const nextRoot = closeLeafTree(existing.root, leafId);
      update((layouts) => {
        const next = new Map(layouts);
        if (nextRoot === null) {
          next.delete(groupId);
        } else if (nextRoot.kind === 'leaf') {
          // Degenerated to a single pane: drop the entry, same as ensureSingle never
          // having run — a plain tab, no divider, nothing left to track here.
          next.delete(groupId);
        } else {
          const stillFocused = listLeaves(nextRoot).some((leaf) => leaf.id === existing.focusedLeafId);
          next.set(groupId, {
            root: nextRoot,
            focusedLeafId: stillFocused ? existing.focusedLeafId : listLeaves(nextRoot)[0].id
          });
        }
        return next;
      });
      if (nextRoot === null) return undefined;
      const leaves = listLeaves(nextRoot);
      return leaves[0]?.sessionId;
    },

    setRatio(groupId: string, splitId: string, ratio: number): void {
      update((layouts) => {
        const existing = layouts.get(groupId);
        if (!existing) return layouts;
        const next = new Map(layouts);
        next.set(groupId, { ...existing, root: setRatioTree(existing.root, splitId, ratio) });
        return next;
      });
    },

    setFocus(groupId: string, leafId: string): void {
      update((layouts) => {
        const existing = layouts.get(groupId);
        if (!existing || existing.focusedLeafId === leafId) return layouts;
        const next = new Map(layouts);
        next.set(groupId, { ...existing, focusedLeafId: leafId });
        return next;
      });
    },

    /** Swaps a leaf's session id in place after a reconnect spawns a new session —
     *  keeps the split layout instead of it collapsing (doc §9). */
    replaceLeafSession(groupId: string, leafId: string, newSessionId: number): void {
      update((layouts) => {
        const existing = layouts.get(groupId);
        if (!existing) return layouts;
        const next = new Map(layouts);
        next.set(groupId, { ...existing, root: replaceLeafSessionTree(existing.root, leafId, newSessionId) });
        return next;
      });
    },

    removeGroup(groupId: string): void {
      update((layouts) => {
        if (!layouts.has(groupId)) return layouts;
        const next = new Map(layouts);
        next.delete(groupId);
        return next;
      });
    },

    /** Renames a group's key in place (same entry, new map key) — used when the
     *  group's anchor pane (the leaf whose session id the group was keyed by) is
     *  closed but other panes survive: the group needs a new anchor id so later
     *  lookups by `String(survivingSessionId)` find it (doc §9's "anchor closed"
     *  case, M3). A no-op if `oldId` has no entry or `newId` already does (the
     *  latter would silently clobber an unrelated group — callers are expected to
     *  pick a `newId` that is genuinely free). */
    rekey(oldId: string, newId: string): void {
      update((layouts) => {
        if (oldId === newId || !layouts.has(oldId) || layouts.has(newId)) return layouts;
        const next = new Map(layouts);
        const entry = next.get(oldId)!;
        next.delete(oldId);
        next.set(newId, entry);
        return next;
      });
    },

    layoutFor
  };
}

export const paneLayouts = createPaneLayouts();

export type { PaneNode, SplitDirection, LeafInfo, PaneRect, DividerInfo } from './paneLayout.logic';
export {
  listLeaves, rectFor, collectDividers, canSplitLeaf, FULL_RECT,
  MAX_PANES, MIN_PANE_WIDTH_PX, MIN_PANE_HEIGHT_PX
} from './paneLayout.logic';

/** Whether `sessionId` is a non-anchor leaf of some *other* group — i.e. a pane
 *  moved/created inside a split, which must not also show as its own tab in the
 *  strip (doc §5/§9). A group's own anchor (whose session id equals `groupId`)
 *  is never "absorbed", even though it's also one of that same group's leaves. */
export function isAbsorbedSession(layouts: Map<string, PaneLayout>, sessionId: number): boolean {
  const anchorKey = String(sessionId);
  if (layouts.has(anchorKey)) return false;
  for (const [groupId, layout] of layouts) {
    if (groupId === anchorKey) continue;
    if (listLeaves(layout.root).some((leaf) => leaf.sessionId === sessionId)) return true;
  }
  return false;
}

/** The group (and leaf within it) containing `sessionId`, wherever it is —
 *  whether `sessionId` is the group's anchor or some other leaf. `undefined` if
 *  the session isn't part of any split group at all (the common, unsplit case). */
export function findGroupContainingSession(
  layouts: Map<string, PaneLayout>,
  sessionId: number
): { groupId: string; leafId: string } | undefined {
  const anchorKey = String(sessionId);
  const anchorLayout = layouts.get(anchorKey);
  if (anchorLayout) {
    const own = listLeaves(anchorLayout.root).find((leaf) => leaf.sessionId === sessionId);
    if (own) return { groupId: anchorKey, leafId: own.id };
  }
  for (const [groupId, layout] of layouts) {
    if (groupId === anchorKey) continue;
    const leaf = listLeaves(layout.root).find((l) => l.sessionId === sessionId);
    if (leaf) return { groupId, leafId: leaf.id };
  }
  return undefined;
}

/** Just the group id for `sessionId`, or `undefined` if it isn't part of any split
 *  group — the single question +page.svelte needs to decide whether to render a
 *  session through `PaneSplitter` or through the old single-pane path. */
export function groupIdForSession(layouts: Map<string, PaneLayout>, sessionId: number): string | undefined {
  return findGroupContainingSession(layouts, sessionId)?.groupId;
}

/** The session id behind a given leaf id within one layout. `undefined` if the
 *  layout has no such leaf (e.g. a stale id from a race). */
export function sessionIdForLeaf(layout: PaneLayout, leafId: string): number | undefined {
  return listLeaves(layout.root).find((leaf) => leaf.id === leafId)?.sessionId;
}
