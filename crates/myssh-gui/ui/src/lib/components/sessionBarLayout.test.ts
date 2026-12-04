import { describe, expect, it } from 'vitest';
import {
  COMPACT_EXIT_MARGIN_PX,
  TAB_GAP_PX,
  availableTrackWidthPx,
  shouldUseCompactTabs,
  tabTrackOverflows
} from './sessionBarLayout';

describe('SessionBar two-column layout (2026-12-02 full rewrite)', () => {
  // The explicit correction this rewrite answers: no fixed NORMAL_TAB_MIN_PX/
  // RESERVED_FOR_FLOATING_ACTIONS_PX assumption survives -- every width here
  // is a number the caller measured from real DOM, so these tests exercise
  // the pure arithmetic directly against hand-picked measured widths.

  it('3 short tabs stay in normal mode on a wide track', () => {
    const widths = [60, 60, 60]; // short IPs, e.g. "8.8.1.8"
    const available = availableTrackWidthPx(900, 90);
    expect(shouldUseCompactTabs(widths, available, false)).toBe(false);
  });

  it('the same 3 tabs switch to compact mode once the track narrows enough', () => {
    const widths = [60, 60, 60];
    const available = availableTrackWidthPx(260, 90);
    expect(shouldUseCompactTabs(widths, available, false)).toBe(true);
  });

  it('a long IP triggers compact mode earlier than a short hostname would, at the same track width', () => {
    const available = availableTrackWidthPx(400, 90);
    const shortWidths = [50, 50, 50];
    const longWidths = [140, 140, 140]; // e.g. "ip-10-220-100-233.ec2.internal"
    expect(shouldUseCompactTabs(shortWidths, available, false)).toBe(false);
    expect(shouldUseCompactTabs(longWidths, available, false)).toBe(true);
  });

  it('a wider action zone shrinks the available width and can push tabs into compact mode', () => {
    const widths = [70, 70, 70];
    const roomyAvailable = availableTrackWidthPx(400, 40);
    const tightAvailable = availableTrackWidthPx(400, 160);
    expect(roomyAvailable).toBeGreaterThan(tightAvailable);
    expect(shouldUseCompactTabs(widths, roomyAvailable, false)).toBe(false);
    expect(shouldUseCompactTabs(widths, tightAvailable, false)).toBe(true);
  });

  it('compact mode is still allowed to overflow -- tabTrackOverflows reports it rather than compacting further', () => {
    const compactWidths = [50, 50, 50, 50, 50, 50, 50, 50]; // 8 compact-mode tabs
    const available = 200;
    expect(tabTrackOverflows(compactWidths, available)).toBe(true);
  });

  it('widening the track back out lets compact mode exit, once past the hysteresis margin', () => {
    const widths = [70, 70, 70];
    const required = widths.reduce((a, b) => a + b, 0) + (widths.length - 1) * TAB_GAP_PX;

    // Still inside the exit margin: stays compact.
    expect(shouldUseCompactTabs(widths, required + COMPACT_EXIT_MARGIN_PX - 1, true)).toBe(true);
    // Past the exit margin: now allowed to leave compact mode.
    expect(shouldUseCompactTabs(widths, required + COMPACT_EXIT_MARGIN_PX + 1, true)).toBe(false);
  });

  it('a width sitting exactly at the entry threshold does not flicker across repeated calls', () => {
    const widths = [70, 70, 70];
    const required = widths.reduce((a, b) => a + b, 0) + (widths.length - 1) * TAB_GAP_PX;
    // Was normal, available width is exactly enough -> stays normal (not compact).
    expect(shouldUseCompactTabs(widths, required, false)).toBe(false);
    // Was already compact at that same exact width -> the exit margin keeps
    // it compact rather than flipping back and forth at the boundary.
    expect(shouldUseCompactTabs(widths, required, true)).toBe(true);
  });

  it('never triggers with no tabs', () => {
    expect(shouldUseCompactTabs([], 10, false)).toBe(false);
    expect(tabTrackOverflows([], 10)).toBe(false);
  });

  it('treats an unmeasured (zero-or-negative) available width as the conservative compact default', () => {
    expect(shouldUseCompactTabs([60, 60], 0, false)).toBe(true);
    expect(availableTrackWidthPx(0, 90)).toBe(0);
  });
});
