import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PANEL_WIDTH,
  MAX_PANEL_WIDTH,
  MIN_PANEL_WIDTH,
  clampPanelWidth,
  panelWidthFromPointer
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
