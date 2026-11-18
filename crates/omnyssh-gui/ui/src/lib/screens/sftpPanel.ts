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
