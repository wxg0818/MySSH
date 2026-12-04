import { describe, expect, it, beforeEach } from 'vitest';
import { get } from 'svelte/store';
import {
  paneLayouts,
  isAbsorbedSession,
  findGroupContainingSession,
  groupIdForSession,
  sessionIdForLeaf,
  listLeaves
} from './paneLayout';
import { resetNodeIds } from './paneLayout.logic';

// The per-group pane-split store (doc/split-pane-implementation.md §2). An unsplit
// tab has no entry at all — these tests check that "no entry" boundary as much as
// the tree mutations themselves, since that's what lets M1's never-split tabs
// ignore this store entirely.
describe('paneLayouts store', () => {
  beforeEach(() => {
    resetNodeIds();
    // Drain any groups a prior test left behind — paneLayouts is a module
    // singleton, same as `sessions`/`activeEntity`.
    for (const groupId of get(paneLayouts).keys()) paneLayouts.removeGroup(groupId);
  });

  it('a group with no entry behaves like a single pane', () => {
    expect(paneLayouts.layoutFor('g1')).toBeUndefined();
  });

  it('ensureSingle seeds exactly one leaf, focused', () => {
    paneLayouts.ensureSingle('g1', 10);
    const layout = paneLayouts.layoutFor('g1');
    expect(layout?.root).toMatchObject({ kind: 'leaf', sessionId: 10 });
    expect(layout?.focusedLeafId).toBe(layout?.root.id);
  });

  it('ensureSingle is a no-op once the group already has an entry', () => {
    paneLayouts.ensureSingle('g1', 10);
    const before = paneLayouts.layoutFor('g1');
    paneLayouts.ensureSingle('g1', 999); // different session id — must not overwrite
    expect(paneLayouts.layoutFor('g1')).toEqual(before);
  });

  it('split seeds the group itself when nothing called ensureSingle first', () => {
    paneLayouts.split('g1', 'row', 20, 10);
    const layout = paneLayouts.layoutFor('g1');
    expect(layout?.root.kind).toBe('split');
    if (layout?.root.kind === 'split') {
      expect(layout.root.children.map((c) => c.kind === 'leaf' && c.sessionId)).toEqual([10, 20]);
    }
  });

  it('split focuses the newly created leaf', () => {
    paneLayouts.ensureSingle('g1', 10);
    paneLayouts.split('g1', 'row', 20, 10);
    const layout = paneLayouts.layoutFor('g1');
    const focused = layout && layout.root.kind === 'split' ? layout.root.children[1] : undefined;
    expect(focused).toMatchObject({ sessionId: 20 });
    expect(layout?.focusedLeafId).toBe(focused?.id);
  });

  it('split targets the leaf for atSessionId explicitly, not whichever leaf is focused', () => {
    // [10 | 20], then focus drifts to 10 (e.g. the user clicked back into it)
    // while 20 stays the most-recently-split leaf.
    paneLayouts.ensureSingle('g1', 10);
    paneLayouts.split('g1', 'row', 20, 10);
    const root = paneLayouts.layoutFor('g1')?.root;
    paneLayouts.setFocus('g1', root?.kind === 'split' ? root.children[0].id : '');
    // Splitting "at" session 20 must split 20's leaf, even though focus is on 10's.
    paneLayouts.split('g1', 'column', 30, 20);
    const layout = paneLayouts.layoutFor('g1')!;
    // 20's leaf became a [20/30] split, nested under the original [10 | ...] split —
    // not a split of 10 (which would instead produce [[10/30] | 20]).
    expect(layout.root.kind).toBe('split');
    const rightChild = layout.root.kind === 'split' ? layout.root.children[1] : undefined;
    expect(rightChild?.kind).toBe('split');
    expect(listLeaves(layout.root).map((l) => l.sessionId)).toEqual([10, 20, 30]);
  });

  it('closeLeaf on the last-remaining split removes the group entirely', () => {
    paneLayouts.ensureSingle('g1', 10);
    paneLayouts.split('g1', 'row', 20, 10);
    const layout = paneLayouts.layoutFor('g1');
    const leafId = layout?.root.kind === 'split' ? layout.root.children[0].id : '';
    const survivor = paneLayouts.closeLeaf('g1', leafId);
    expect(survivor).toBe(20);
    // Degenerated to one pane: the group drops out of the store, same as a tab
    // that was never split (doc §2).
    expect(paneLayouts.layoutFor('g1')).toBeUndefined();
  });

  it('closeLeaf re-focuses a surviving leaf when the focused one is removed', () => {
    paneLayouts.ensureSingle('g1', 10);
    paneLayouts.split('g1', 'row', 20, 10); // focus moves to 20's leaf
    paneLayouts.split('g1', 'column', 30, 20); // split again under the focused leaf
    const layout = paneLayouts.layoutFor('g1');
    const focusedId = layout?.focusedLeafId ?? '';
    paneLayouts.closeLeaf('g1', focusedId);
    const after = paneLayouts.layoutFor('g1');
    expect(after).not.toBeUndefined();
    // Focus landed on some leaf that still exists — never a stale id pointing at
    // nothing, which would silently break "split" on this group forever after.
    const remainingIds = new Set(
      after!.root.kind === 'leaf' ? [after!.root.id] : after!.root.children.map((c) => c.id)
    );
    expect(remainingIds.has(after!.focusedLeafId)).toBe(true);
  });

  it('removeGroup drops the entry outright', () => {
    paneLayouts.ensureSingle('g1', 10);
    paneLayouts.split('g1', 'row', 20, 10);
    paneLayouts.removeGroup('g1');
    expect(paneLayouts.layoutFor('g1')).toBeUndefined();
  });

  it('setRatio and replaceLeafSession are no-ops on a group with no entry', () => {
    paneLayouts.setRatio('ghost', 'split-1', 70);
    paneLayouts.replaceLeafSession('ghost', 'leaf-1', 99);
    expect(paneLayouts.layoutFor('ghost')).toBeUndefined();
  });

  it('operations on one group never touch another', () => {
    paneLayouts.ensureSingle('g1', 10);
    paneLayouts.ensureSingle('g2', 20);
    paneLayouts.split('g1', 'row', 11, 10);
    expect(paneLayouts.layoutFor('g2')?.root).toMatchObject({ kind: 'leaf', sessionId: 20 });
  });
});

// Helpers used by M3's real rendering + close-handling (doc §5/§7/§9): deciding
// which session is "absorbed" into someone else's split, which group a session
// belongs to regardless of whether it's the anchor, and resolving a leaf id back
// to a session id for the active group's focused pane.
describe('pane group lookup helpers', () => {
  beforeEach(() => {
    resetNodeIds();
    for (const groupId of get(paneLayouts).keys()) paneLayouts.removeGroup(groupId);
  });

  it('a session with no group at all is neither absorbed nor found', () => {
    const layouts = get(paneLayouts);
    expect(isAbsorbedSession(layouts, 42)).toBe(false);
    expect(findGroupContainingSession(layouts, 42)).toBeUndefined();
    expect(groupIdForSession(layouts, 42)).toBeUndefined();
  });

  it("a group's anchor is never absorbed, even though it's also one of its own leaves", () => {
    paneLayouts.ensureSingle('10', 10);
    paneLayouts.split('10', 'row', 20, 10);
    const layouts = get(paneLayouts);
    expect(isAbsorbedSession(layouts, 10)).toBe(false);
    expect(groupIdForSession(layouts, 10)).toBe('10');
  });

  it('a session moved into a split (not the anchor) is absorbed and found by group', () => {
    paneLayouts.ensureSingle('10', 10);
    paneLayouts.split('10', 'row', 20, 10);
    const layouts = get(paneLayouts);
    expect(isAbsorbedSession(layouts, 20)).toBe(true);
    const found = findGroupContainingSession(layouts, 20);
    expect(found?.groupId).toBe('10');
    expect(groupIdForSession(layouts, 20)).toBe('10');
  });

  it('sessionIdForLeaf resolves a leaf id back to its session id', () => {
    paneLayouts.ensureSingle('10', 10);
    paneLayouts.split('10', 'row', 20, 10);
    const layout = paneLayouts.layoutFor('10')!;
    expect(sessionIdForLeaf(layout, layout.focusedLeafId)).toBe(20);
  });

  it('sessionIdForLeaf returns undefined for a leaf id not in the layout', () => {
    paneLayouts.ensureSingle('10', 10);
    const layout = paneLayouts.layoutFor('10')!;
    expect(sessionIdForLeaf(layout, 'not-a-real-leaf')).toBeUndefined();
  });

  it('rekey moves the entry to a new key and old lookups miss', () => {
    paneLayouts.ensureSingle('10', 10);
    paneLayouts.split('10', 'row', 20, 10);
    paneLayouts.rekey('10', '20');
    expect(paneLayouts.layoutFor('10')).toBeUndefined();
    expect(paneLayouts.layoutFor('20')?.root.kind).toBe('split');
  });

  it('rekey is a no-op if the new key is already taken, to avoid clobbering an unrelated group', () => {
    paneLayouts.ensureSingle('10', 10);
    paneLayouts.split('10', 'row', 20, 10);
    paneLayouts.ensureSingle('20', 99);
    paneLayouts.rekey('10', '20');
    // Group '20' still holds its own unrelated single pane — untouched.
    expect(paneLayouts.layoutFor('20')?.root).toMatchObject({ kind: 'leaf', sessionId: 99 });
    // Group '10' is also untouched since the rekey bailed out.
    expect(paneLayouts.layoutFor('10')?.root.kind).toBe('split');
  });
});
