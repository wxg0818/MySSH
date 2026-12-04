export const DEFAULT_PANEL_WIDTH = 22;
export const MIN_PANEL_WIDTH = 18;
export const MAX_PANEL_WIDTH = 35;

export function clampPanelWidth(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_PANEL_WIDTH;
  return Math.min(MAX_PANEL_WIDTH, Math.max(MIN_PANEL_WIDTH, value));
}

/** Convert a pointer position into the right-hand panel's percentage width. */
export function panelWidthFromPointer(clientX: number, left: number, width: number): number {
  if (!Number.isFinite(width) || width <= 0) return DEFAULT_PANEL_WIDTH;
  return clampPanelWidth(((left + width - clientX) / width) * 100);
}

/** Whether +page.svelte's per-session absolute wrapper should itself refuse
 *  pointer events (2026-12-02, "终端空白处点击后无法输入" -- traced to a
 *  layering bug, not an SSH/input-path issue): the wrapper around a docked
 *  SFTP side panel has no split-leaf `rect` to size itself by (it isn't a
 *  split leaf), so it falls back to a full-bleed `top:0;left:0;right:0;
 *  bottom:0` covering the ENTIRE workspace -- including the terminal's own
 *  78% on the left -- even though SftpView's own root already correctly
 *  restricts its visible content to the right `panelWidth`%. Because the
 *  docked SFTP counts as `visible`, that wrapper kept normal pointer events,
 *  so it silently became the top hit-test target over the whole workspace
 *  (it mounts after the terminal's own wrapper in `{#each $sessions}`, so it
 *  stacks above it) -- a click anywhere on the "blank" terminal area was
 *  actually landing on this invisible full-bleed div, never reaching
 *  TerminalView's own `onclick` or xterm's hidden textarea. Only the docked
 *  case needs this: a split leaf or the one active unsplit session already
 *  gets a `rect`/full-bleed box that correctly matches what's drawn there. */
export function dockedSftpWrapperBlocksPointerEvents(isDockedSftp: boolean): boolean {
  return isDockedSftp;
}
