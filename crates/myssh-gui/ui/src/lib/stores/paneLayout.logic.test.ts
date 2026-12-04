import { describe, expect, it, beforeEach } from 'vitest';
import {
  resetNodeIds,
  makeLeaf,
  splitLeaf,
  closeLeaf,
  setRatio,
  replaceLeafSession,
  listLeaves,
  findLeafBySessionId,
  rectFor,
  clampRatio,
  ratioFromPointer,
  MIN_RATIO,
  MAX_RATIO
} from './paneLayout.logic';

// Pure tree math backing the split-pane feature (doc/split-pane-implementation.md
// §2, §7). Mirrors sftpPanel.test.ts's style: no store, no DOM, just the math.
describe('pane layout tree', () => {
  beforeEach(() => resetNodeIds());

  it('a fresh leaf carries its session id', () => {
    const leaf = makeLeaf(42);
    expect(leaf).toMatchObject({ kind: 'leaf', sessionId: 42 });
  });

  it('splitting a leaf wraps it in a split with the new session as the other child', () => {
    const leaf = makeLeaf(1);
    const tree = splitLeaf(leaf, leaf.id, 'row', 2);
    expect(tree.kind).toBe('split');
    if (tree.kind !== 'split') throw new Error('unreachable');
    expect(tree.direction).toBe('row');
    expect(tree.ratio).toBe(50);
    expect(tree.children[0]).toMatchObject({ sessionId: 1 });
    expect(tree.children[1]).toMatchObject({ sessionId: 2 });
  });

  it('splitting a leaf nested two levels deep only touches that leaf', () => {
    let tree = makeLeaf(1);
    tree = splitLeaf(tree, tree.id, 'row', 2); // [1 | 2]
    const rightLeafId = tree.kind === 'split' ? tree.children[1].id : '';
    tree = splitLeaf(tree, rightLeafId, 'column', 3); // [1 | [2 / 3]]
    const leaves = listLeaves(tree);
    expect(leaves.map((l) => l.sessionId)).toEqual([1, 2, 3]);
  });

  it('splitting a stale/missing leaf id is a no-op, not a throw', () => {
    const leaf = makeLeaf(1);
    const tree = splitLeaf(leaf, 'does-not-exist', 'row', 2);
    expect(tree).toBe(leaf);
  });

  it('closing the only leaf empties the tree', () => {
    const leaf = makeLeaf(1);
    expect(closeLeaf(leaf, leaf.id)).toBeNull();
  });

  it('closing one side of a split collapses to the surviving child directly', () => {
    const leaf = makeLeaf(1);
    const tree = splitLeaf(leaf, leaf.id, 'row', 2);
    const closed = closeLeaf(tree, leaf.id);
    // Degenerates to the plain leaf — never a split with only one child, which
    // would render a divider with nothing on the other side (doc §9).
    expect(closed).toMatchObject({ kind: 'leaf', sessionId: 2 });
  });

  it('closing a leaf inside a nested split keeps the rest of the tree intact', () => {
    let tree = makeLeaf(1);
    tree = splitLeaf(tree, tree.id, 'row', 2); // [1 | 2]
    const rightId = tree.kind === 'split' ? tree.children[1].id : '';
    tree = splitLeaf(tree, rightId, 'column', 3); // [1 | [2 / 3]]
    const leafTwoId = findLeafBySessionId(tree, 2)?.id ?? '';
    const closed = closeLeaf(tree, leafTwoId);
    expect(closed).not.toBeNull();
    expect(listLeaves(closed!).map((l) => l.sessionId)).toEqual([1, 3]);
  });

  it('setRatio only changes the targeted split node', () => {
    let tree = makeLeaf(1);
    tree = splitLeaf(tree, tree.id, 'row', 2);
    const splitId = tree.kind === 'split' ? tree.id : '';
    tree = setRatio(tree, splitId, 70);
    expect(tree.kind === 'split' && tree.ratio).toBe(70);
  });

  it('setRatio clamps to the readable range', () => {
    let tree = makeLeaf(1);
    tree = splitLeaf(tree, tree.id, 'row', 2);
    const splitId = tree.kind === 'split' ? tree.id : '';
    tree = setRatio(tree, splitId, 5);
    expect(tree.kind === 'split' && tree.ratio).toBe(MIN_RATIO);
    tree = setRatio(tree, splitId, 95);
    expect(tree.kind === 'split' && tree.ratio).toBe(MAX_RATIO);
  });

  it('replaceLeafSession swaps the session id without changing the tree shape', () => {
    let tree = makeLeaf(1);
    tree = splitLeaf(tree, tree.id, 'row', 2);
    const leafOneId = findLeafBySessionId(tree, 1)?.id ?? '';
    tree = replaceLeafSession(tree, leafOneId, 99);
    expect(listLeaves(tree).map((l) => l.sessionId)).toEqual([99, 2]);
  });

  it('rectFor splits the full rect proportionally to ratio and direction', () => {
    let tree = makeLeaf(1);
    tree = splitLeaf(tree, tree.id, 'row', 2);
    const splitId = tree.kind === 'split' ? tree.id : '';
    tree = setRatio(tree, splitId, 30);
    const leafOneId = findLeafBySessionId(tree, 1)?.id ?? '';
    const leafTwoId = findLeafBySessionId(tree, 2)?.id ?? '';
    expect(rectFor(tree, leafOneId)).toEqual({ top: 0, left: 0, width: 30, height: 100 });
    expect(rectFor(tree, leafTwoId)).toEqual({ top: 0, left: 30, width: 70, height: 100 });
  });

  it('rectFor stacks top/bottom for a column split', () => {
    let tree = makeLeaf(1);
    tree = splitLeaf(tree, tree.id, 'column', 2);
    const leafOneId = findLeafBySessionId(tree, 1)?.id ?? '';
    const leafTwoId = findLeafBySessionId(tree, 2)?.id ?? '';
    expect(rectFor(tree, leafOneId)).toEqual({ top: 0, left: 0, width: 100, height: 50 });
    expect(rectFor(tree, leafTwoId)).toEqual({ top: 50, left: 0, width: 100, height: 50 });
  });

  it('rectFor resolves correctly through nested splits', () => {
    let tree = makeLeaf(1);
    tree = splitLeaf(tree, tree.id, 'row', 2); // [1 | 2], ratio 50
    const rightId = tree.kind === 'split' ? tree.children[1].id : '';
    tree = splitLeaf(tree, rightId, 'column', 3); // [1 | [2 / 3]]
    const leafThreeId = findLeafBySessionId(tree, 3)?.id ?? '';
    // Right half (50-100 of width), bottom half of that (50-100 of height).
    expect(rectFor(tree, leafThreeId)).toEqual({ top: 50, left: 50, width: 50, height: 50 });
  });

  it('rectFor returns undefined for a leaf not in the tree', () => {
    const tree = makeLeaf(1);
    expect(rectFor(tree, 'nope')).toBeUndefined();
  });
});

describe('ratioFromPointer', () => {
  it('maps a pointer position to a percentage, generalized over row/column', () => {
    expect(ratioFromPointer('row', 500, 0, 1000)).toBe(50);
    expect(ratioFromPointer('column', 250, 0, 1000)).toBe(25);
  });

  it('clamps to the readable range like panelWidthFromPointer does', () => {
    expect(ratioFromPointer('row', 0, 0, 1000)).toBe(MIN_RATIO);
    expect(ratioFromPointer('row', 1000, 0, 1000)).toBe(MAX_RATIO);
  });

  it('falls back to 50 for an invalid container size', () => {
    expect(ratioFromPointer('row', 10, 0, 0)).toBe(50);
    expect(clampRatio(Number.NaN)).toBe(50);
  });
});
