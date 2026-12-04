// Pure pane-tree math for split panes (doc/split-pane-implementation.md §2). Kept
// free of the store/DOM so it is unit-testable in isolation, mirroring sftpPanel.ts's
// split between pure percentage math and the pointer-driven store wiring around it.
//
// A PaneNode is a binary tree: each `split` has exactly two children and a ratio
// (the first child's share, 0-100; the second gets the remainder). Repeated splits
// nest rather than fan out, so "three panes side by side" is a split whose second
// child is itself a split — the same shape a user builds by splitting one pane at a
// time, which is all the UI ever does.

export type SplitDirection = 'row' | 'column'; // row = side-by-side (向右分屏), column = stacked (上下分屏)

export type PaneNode =
  | { kind: 'leaf'; id: string; sessionId: number }
  | {
      kind: 'split';
      id: string;
      direction: SplitDirection;
      children: [PaneNode, PaneNode];
      ratio: number;
    };

export const MIN_RATIO = 15;
export const MAX_RATIO = 85;

export function clampRatio(value: number): number {
  if (!Number.isFinite(value)) return 50;
  return Math.min(MAX_RATIO, Math.max(MIN_RATIO, value));
}

/** Hard cap on how many leaves one split group may ever contain (pane-size review,
 *  2026-12-02, Plan C's "B" backstop) — independent of pixel size, so a rapid run
 *  of splits (a held shortcut, a scripted click) can never grow a group large
 *  enough that simply rendering or measuring it becomes its own problem.
 *  Superseded as the primary, user-visible limit by the configurable split count
 *  (2026-12-02 follow-up — `settings.ts`'s `maxSplits`, default 2): a count the
 *  user chooses in Settings reads as an intentional limit, where a pixel
 *  threshold reads as an unexplained wall. This constant now only serves as the
 *  outer ceiling `clampMaxSplits` won't let the setting exceed, and as the
 *  fallback `canSplitLeaf` uses when no configured value is passed in (keeping
 *  it usable from contexts — tests, call sites not yet threading the setting —
 *  that haven't been updated to pass one explicitly). */
export const MAX_PANES = 12;

/** Minimum usable pixel size for one pane (Plan C's "A", the primary, user-visible
 *  limit). Sized so the pane toolbar (five ~28px buttons + gaps, doc §6) and a
 *  legible sliver of terminal columns both still fit — a pane split below this
 *  reads as "the toolbar is the content", which was exactly the complaint in the
 *  second screenshot of the 2026-12-02 pane-size review (one column split by
 *  itself three times over, each resulting pane barely wider than its own
 *  toolbar). */
export const MIN_PANE_WIDTH_PX = 240;
export const MIN_PANE_HEIGHT_PX = 160;

/** Whether splitting the leaf occupying `leafRectPercent` of a `containerPx`-sized
 *  workspace, in `direction`, would still leave every pane it produces usable.
 *  Pure percentage/pixel arithmetic — no store, no DOM — so it is unit-testable
 *  the same way as the rest of this module; the actual container measurement
 *  lives in `+page.svelte` (a `ResizeObserver` on the workspace div, mirrored
 *  into `ui.ts`'s `workspaceSize` store), and `navigation.ts`'s `canSplit` wraps
 *  this with the live store/tree lookups a UI component needs.
 *
 *  `totalLeaves` is the group's leaf count *before* this split (1 for a
 *  not-yet-split tab, about to become 2); since a tree with N leaves has had
 *  exactly N-1 splits, `totalLeaves - 1` IS the "how many splits so far" count —
 *  checked against `maxSplits` (2026-12-02 follow-up: the user-configurable
 *  primary limit, `settings.ts`, default 2) first. This also covers the
 *  not-yet-measured case (container width/height still 0 on first paint) —
 *  that must read as "don't block" rather than "infinite room", and the pixel
 *  checks below already short-circuit to `true` then, so the split-count check
 *  is what still actually applies pre-measurement. */
export function canSplitLeaf(
  leafRectPercent: PaneRect,
  containerPx: { width: number; height: number },
  direction: SplitDirection,
  totalLeaves: number,
  maxSplits: number = MAX_PANES
): boolean {
  if (totalLeaves - 1 >= maxSplits) return false;
  if (containerPx.width <= 0 || containerPx.height <= 0) return true;
  const leafPxWidth = (containerPx.width * leafRectPercent.width) / 100;
  const leafPxHeight = (containerPx.height * leafRectPercent.height) / 100;
  // A fresh split always starts at ratio 50 (splitLeaf, below), so each side of
  // the new divider gets exactly half of whichever dimension the split consumes;
  // the other dimension is unaffected by this split and only needs to already be
  // big enough (it was already checked when whatever split produced it ran).
  if (direction === 'row') {
    return leafPxWidth / 2 >= MIN_PANE_WIDTH_PX && leafPxHeight >= MIN_PANE_HEIGHT_PX;
  }
  return leafPxHeight / 2 >= MIN_PANE_HEIGHT_PX && leafPxWidth >= MIN_PANE_WIDTH_PX;
}

/** Same math as sftpPanel.ts's panelWidthFromPointer, generalized to either axis and
 *  to "first child's share" instead of "the fixed right-hand panel's share". */
export function ratioFromPointer(
  direction: SplitDirection,
  pointer: number, // row: clientX, column: clientY
  containerStart: number, // row: rect.left, column: rect.top
  containerSize: number // row: rect.width, column: rect.height
): number {
  if (!Number.isFinite(containerSize) || containerSize <= 0) return 50;
  return clampRatio(((pointer - containerStart) / containerSize) * 100);
}

let nextNodeId = 1;
/** Monotonic, never reused within a process — mirrors sessions.ts's id allocator
 *  so a closed/replaced pane's id can never collide with a later one. Exported for
 *  tests to reset between cases; production code never needs to touch it. */
export function resetNodeIds(): void {
  nextNodeId = 1;
}
function freshNodeId(prefix: 'leaf' | 'split'): string {
  return `${prefix}-${nextNodeId++}`;
}

export function makeLeaf(sessionId: number): PaneNode {
  return { kind: 'leaf', id: freshNodeId('leaf'), sessionId };
}

/** Splits the leaf `leafId` into two: the original session stays as one child, a new
 *  leaf for `newSessionId` becomes the other, ordered so the direction reads
 *  naturally — "split right" puts the new pane on the right, "split down" puts it
 *  below. Returns the same tree reference if `leafId` isn't found (no-op, not a
 *  throw: a stale id from a race — e.g. the pane closed between menu-open and
 *  pick — should do nothing rather than corrupt the tree). */
export function splitLeaf(
  tree: PaneNode,
  leafId: string,
  direction: SplitDirection,
  newSessionId: number
): PaneNode {
  if (tree.kind === 'leaf') {
    if (tree.id !== leafId) return tree;
    return {
      kind: 'split',
      id: freshNodeId('split'),
      direction,
      children: [tree, makeLeaf(newSessionId)],
      ratio: 50
    };
  }
  const [first, second] = tree.children;
  const nextFirst = splitLeaf(first, leafId, direction, newSessionId);
  if (nextFirst !== first) return { ...tree, children: [nextFirst, second] };
  const nextSecond = splitLeaf(second, leafId, direction, newSessionId);
  if (nextSecond !== second) return { ...tree, children: [first, nextSecond] };
  return tree;
}

/** Removes the leaf `leafId`. Returns `null` if removing it empties the tree (the
 *  caller then has no pane tree at all — the tab reverts to an unsplit single
 *  session). A `split` left with one child collapses to that child directly, so a
 *  pane never ends up with a visible divider but only one side — the degenerate
 *  case called out in doc/split-pane-implementation.md §9. */
export function closeLeaf(tree: PaneNode, leafId: string): PaneNode | null {
  if (tree.kind === 'leaf') {
    return tree.id === leafId ? null : tree;
  }
  const [first, second] = tree.children;
  const nextFirst = closeLeaf(first, leafId);
  if (nextFirst !== first) return nextFirst === null ? second : { ...tree, children: [nextFirst, second] };
  const nextSecond = closeLeaf(second, leafId);
  if (nextSecond !== second) return nextSecond === null ? first : { ...tree, children: [first, nextSecond] };
  return tree;
}

/** Updates the ratio of the `split` node `splitId` (a divider drag). No-op if the
 *  id isn't found. */
export function setRatio(tree: PaneNode, splitId: string, ratio: number): PaneNode {
  if (tree.kind === 'leaf') return tree;
  if (tree.id === splitId) return { ...tree, ratio: clampRatio(ratio) };
  const [first, second] = tree.children;
  const nextFirst = setRatio(first, splitId, ratio);
  if (nextFirst !== first) return { ...tree, children: [nextFirst, second] };
  const nextSecond = setRatio(second, splitId, ratio);
  if (nextSecond !== second) return { ...tree, children: [first, nextSecond] };
  return tree;
}

/** Swaps the session at leaf `leafId` for `newSessionId` in place — used after a
 *  reconnect spawns a fresh session id for a pane that was already split, so the
 *  divider layout survives the retry instead of the tree collapsing to a single
 *  pane (doc/split-pane-implementation.md §9). */
export function replaceLeafSession(tree: PaneNode, leafId: string, newSessionId: number): PaneNode {
  if (tree.kind === 'leaf') {
    return tree.id === leafId ? { ...tree, sessionId: newSessionId } : tree;
  }
  const [first, second] = tree.children;
  const nextFirst = replaceLeafSession(first, leafId, newSessionId);
  if (nextFirst !== first) return { ...tree, children: [nextFirst, second] };
  const nextSecond = replaceLeafSession(second, leafId, newSessionId);
  if (nextSecond !== second) return { ...tree, children: [first, nextSecond] };
  return tree;
}

export interface LeafInfo {
  id: string;
  sessionId: number;
}

/** All leaves, left-to-right / top-to-bottom in tree order. */
export function listLeaves(tree: PaneNode): LeafInfo[] {
  if (tree.kind === 'leaf') return [{ id: tree.id, sessionId: tree.sessionId }];
  return [...listLeaves(tree.children[0]), ...listLeaves(tree.children[1])];
}

export function findLeafBySessionId(tree: PaneNode, sessionId: number): LeafInfo | undefined {
  return listLeaves(tree).find((leaf) => leaf.sessionId === sessionId);
}

export interface PaneRect {
  top: number;
  left: number;
  width: number;
  height: number;
}

export const FULL_RECT: PaneRect = { top: 0, left: 0, width: 100, height: 100 };

function splitRect(rect: PaneRect, direction: SplitDirection, ratio: number): [PaneRect, PaneRect] {
  if (direction === 'row') {
    const firstWidth = (rect.width * ratio) / 100;
    return [
      { ...rect, width: firstWidth },
      { ...rect, left: rect.left + firstWidth, width: rect.width - firstWidth }
    ];
  }
  const firstHeight = (rect.height * ratio) / 100;
  return [
    { ...rect, height: firstHeight },
    { ...rect, top: rect.top + firstHeight, height: rect.height - firstHeight }
  ];
}

/** The percentage rect (top/left/width/height, all 0-100) occupied by leaf `leafId`
 *  within the whole tree. `undefined` if the leaf isn't found. */
export function rectFor(tree: PaneNode, leafId: string, rect: PaneRect = FULL_RECT): PaneRect | undefined {
  if (tree.kind === 'leaf') {
    return tree.id === leafId ? rect : undefined;
  }
  const [firstRect, secondRect] = splitRect(rect, tree.direction, tree.ratio);
  return rectFor(tree.children[0], leafId, firstRect) ?? rectFor(tree.children[1], leafId, secondRect);
}

export interface DividerInfo {
  id: string;
  direction: SplitDirection;
  ratio: number;
  /** The rect this split node itself occupies — i.e. the combined area of both of
   *  its children — needed to size the divider along its cross-axis (a 'row'
   *  divider spans `rect.height`; a 'column' one spans `rect.width`). */
  rect: PaneRect;
}

/** Every divider in the tree, each paired with the rect of the split node it
 *  belongs to (doc/split-pane-implementation.md §7/§9's remount fix, M3-M4
 *  follow-up). Content (leaves) and dividers are rendered from two completely
 *  separate passes over the same percentage math — `rectFor` for leaves (used to
 *  position a stable, never-remounted TerminalView/SftpView instance), this for
 *  dividers (which hold no live state, so remounting them on every layout change
 *  is harmless; a recursive flexbox-nested renderer was the earlier approach, but
 *  it physically relocated the leaf *content* into a different part of the
 *  component tree on every split — moving a TerminalView to a new control-flow
 *  position makes Svelte treat it as a brand new instance, tearing down and
 *  re-opening its live SSH connection the instant a split happens). */
export function collectDividers(tree: PaneNode, rect: PaneRect = FULL_RECT): DividerInfo[] {
  if (tree.kind === 'leaf') return [];
  const [firstRect, secondRect] = splitRect(rect, tree.direction, tree.ratio);
  return [
    { id: tree.id, direction: tree.direction, ratio: tree.ratio, rect },
    ...collectDividers(tree.children[0], firstRect),
    ...collectDividers(tree.children[1], secondRect)
  ];
}
