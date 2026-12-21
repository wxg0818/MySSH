import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PANEL_WIDTH,
  MAX_PANEL_WIDTH,
  MIN_PANEL_WIDTH,
  clampPanelWidth,
  dockedSftpWrapperBlocksPointerEvents,
  panelWidthFromPointer,
  parseStoredPanelVisible,
  parseStoredPanelWidth
} from './sftpPanel';

describe('SFTP panel width', () => {
  it('starts at 22 percent and limits the panel to 18–35 percent', () => {
    expect(DEFAULT_PANEL_WIDTH).toBe(22);
    expect(panelWidthFromPointer(0, 0, 1000)).toBe(35);
    expect(panelWidthFromPointer(1000, 0, 1000)).toBe(18);
  });

  it('clamps pointer drags to readable limits', () => {
    expect(panelWidthFromPointer(0, 0, 1000)).toBe(MAX_PANEL_WIDTH);
    expect(panelWidthFromPointer(1000, 0, 1000)).toBe(MIN_PANEL_WIDTH);
  });

  it('maps a pointer inside the allowed range', () => {
    expect(panelWidthFromPointer(700, 0, 1000)).toBe(30);
  });

  it('falls back to the default for invalid widths', () => {
    expect(clampPanelWidth(Number.NaN)).toBe(DEFAULT_PANEL_WIDTH);
    expect(panelWidthFromPointer(10, 0, 0)).toBe(DEFAULT_PANEL_WIDTH);
  });
});

describe('remembered SFTP panel state', () => {
  it('restores a stored width and clamps out-of-range values', () => {
    expect(parseStoredPanelWidth('28')).toBe(28);
    expect(parseStoredPanelWidth('99')).toBe(MAX_PANEL_WIDTH);
    expect(parseStoredPanelWidth('1')).toBe(MIN_PANEL_WIDTH);
  });

  it('falls back to the default for missing or garbage widths', () => {
    expect(parseStoredPanelWidth(null)).toBe(DEFAULT_PANEL_WIDTH);
    expect(parseStoredPanelWidth('')).toBe(DEFAULT_PANEL_WIDTH);
    expect(parseStoredPanelWidth('abc')).toBe(DEFAULT_PANEL_WIDTH);
  });

  it('shows the panel unless it was explicitly hidden', () => {
    expect(parseStoredPanelVisible(null)).toBe(true);
    expect(parseStoredPanelVisible('true')).toBe(true);
    expect(parseStoredPanelVisible('false')).toBe(false);
  });
});

describe('docked SFTP panel hit-testing (2026-12-02 regression)', () => {
  // Covers the bug: clicking blank terminal chrome while the docked SFTP side
  // panel is open silently hit an invisible full-bleed wrapper instead of the
  // terminal underneath it, because that wrapper has no split-leaf rect to size
  // itself by and falls back to covering the whole workspace.
  it('blocks pointer events on the wrapper when the panel is docked beside a terminal', () => {
    expect(dockedSftpWrapperBlocksPointerEvents(true)).toBe(true);
  });

  it('leaves every other pane wrapper (split leaf, unsplit tab, closed side panel) alone', () => {
    expect(dockedSftpWrapperBlocksPointerEvents(false)).toBe(false);
  });
});
