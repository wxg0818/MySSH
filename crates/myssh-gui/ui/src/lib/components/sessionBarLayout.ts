// Pure layout math for SessionBar's two-column adaptive layout (2026-12-02,
// full rewrite of the earlier single-constant pass): the tab track and the
// action-button zone are now two real flex columns in the same row (one
// `flex:1; min-width:0` scrollable track, one `flex-shrink:0` button group
// behind a real divider) — not a `position:fixed` overlay the track had to
// guess a reserved strip for. Every width this module needs is supplied by
// the caller from REAL `bind:clientWidth` measurements (a hidden, unclamped
// clone of each normal-mode tab, and the action zone's own rendered width),
// so this module is left with pure arithmetic over already-measured numbers —
// kept as standalone functions (same pattern as sftpPanel.ts's
// `dockedSftpWrapperBlocksPointerEvents`, paneLayout.logic.ts's
// `canSplitLeaf`) so the threshold/hysteresis decisions stay unit-testable
// without mounting the component or a real ResizeObserver.

/** SessionBar's own gap between tabs (`gap-2` in the component's class list). */
export const TAB_GAP_PX = 8;

/** The tab track's own left/right padding. Smaller than the previous pass's
 *  NAV_HORIZONTAL_PADDING_PX: the floating button group is a real flex
 *  sibling behind a real divider now, not a `position:fixed` overlay this
 *  track had to additionally reserve a guessed strip for on top of its own
 *  padding. */
export const TRACK_HORIZONTAL_PADDING_PX = 16;

/** The divider's own rendered footprint between the two columns — a real
 *  element (a 1px line plus a small margin on each side), not an assumption
 *  about a sibling's size the way the previous pass's reserved-px constant
 *  was. */
export const DIVIDER_FOOTPRINT_PX = 17;

/** How much slack the track's available width must regain, past the point
 *  where normal mode would exactly fit again, before `shouldUseCompactTabs`
 *  actually reports leaving compact mode — the hysteresis band that keeps a
 *  window sitting right at the threshold (a slow manual resize, or closing
 *  one tab that leaves the sum a pixel under) from flipping modes every
 *  frame. Entering compact mode has no such margin: the instant normal mode
 *  would overflow is the instant it switches — no half-measures on that
 *  side, since showing a mode that doesn't fit is the actual bug this
 *  whole mechanism exists to prevent. */
export const COMPACT_EXIT_MARGIN_PX = 20;

function sumWithGaps(widths: readonly number[], gap: number): number {
  if (widths.length === 0) return 0;
  return widths.reduce((total, w) => total + w, 0) + (widths.length - 1) * gap;
}

/** The tab track's own available width in pixels, given the SessionBar row's
 *  total measured width and the action zone's own measured width — never a
 *  constant: the 2026-12-02 bug report ("这也没生效啊") was exactly a fixed
 *  guess here outliving what it assumed about a sibling that had since
 *  moved to a different layout model entirely. A `barWidthPx` of 0
 *  (unmeasured, before the first `bind:clientWidth` callback has run) comes
 *  back as 0 here — deliberately the opposite convention from
 *  `workspaceSize`/`canSplitLeaf` elsewhere in this codebase (those treat an
 *  unmeasured 0 as "don't block yet"): `shouldUseCompactTabs` below reads a
 *  0-or-negative available width as "assume compact until proven otherwise",
 *  per the explicit requirement that first paint default to the conservative
 *  mode rather than briefly flashing normal mode before real widths land. */
export function availableTrackWidthPx(barWidthPx: number, actionZoneWidthPx: number): number {
  if (barWidthPx <= 0) return 0;
  return Math.max(0, barWidthPx - actionZoneWidthPx - DIVIDER_FOOTPRINT_PX - TRACK_HORIZONTAL_PADDING_PX);
}

/** Whether `tabWidths` (each tab's real rendered width, in whichever mode
 *  they were measured) would overflow `availableWidthPx` once laid out with
 *  `gap` between each. Used both as half of the compact-mode decision below,
 *  and on its own by the caller to decide whether the currently active mode
 *  (normal OR compact) still needs its scroll-fade affordance — compact mode
 *  is explicitly allowed to keep overflowing and scrolling rather than
 *  compressing further. */
export function tabTrackOverflows(tabWidths: readonly number[], availableWidthPx: number, gap = TAB_GAP_PX): boolean {
  if (tabWidths.length === 0) return false;
  if (availableWidthPx <= 0) return true;
  return sumWithGaps(tabWidths, gap) > availableWidthPx;
}

/** Whether the tab track should render in compact mode (icon + short host
 *  name) rather than normal mode (status dot + IP/address), given each tab's
 *  REAL normal-mode rendered width — unclamped, i.e. what it actually wants
 *  to be, not what a `max-width` would have truncated it down to — the
 *  track's own available width, and whether it was ALREADY in compact mode a
 *  moment ago.
 *
 *  Hysteresis (2026-12-02, "避免窗口尺寸变化时普通模式和紧凑模式反复闪烁"): entering
 *  compact mode happens the instant normal mode would overflow, but LEAVING
 *  it requires the available width to beat the normal requirement by
 *  `exitMarginPx`, not merely equal it. `wasCompact` is the only state this
 *  pure function depends on besides its explicit arguments — the caller
 *  (SessionBar.svelte) is the one holding that state across renders; this
 *  function never mutates anything itself, so it stays trivially testable. */
export function shouldUseCompactTabs(
  normalTabWidths: readonly number[],
  availableWidthPx: number,
  wasCompact: boolean,
  gap = TAB_GAP_PX,
  exitMarginPx = COMPACT_EXIT_MARGIN_PX
): boolean {
  if (normalTabWidths.length === 0) return false;
  if (availableWidthPx <= 0) return true;
  const required = sumWithGaps(normalTabWidths, gap);
  if (!wasCompact) return required > availableWidthPx;
  return required > availableWidthPx - exitMarginPx;
}
