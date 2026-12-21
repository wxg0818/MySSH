// O(N) xterm buffer adapter for terminal search (doc/terminal-search-design-v2.md §6).
// Merges wrapped physical rows into logical lines in a single linear pass (avoiding
// @xterm/addon-search's O(W^2 * cols) rescan on long wrapped JSON logs) and maps only
// visible / active matches back to xterm markers & decorations.

import type { IDecoration, IMarker, Terminal } from '@xterm/xterm';
import type { SearchDecorationColors } from './terminalSearch';

export const MAX_SNAPSHOT_UTF16 = 2_000_000;
const MAX_VISIBLE_DECORATIONS = 400;
const VIEWPORT_PADDING_ROWS = 6;

export interface LogicalLineMeta {
  /** Physical buffer row index at snapshot time. */
  startRow: number;
  /** Number of physical rows spanned by this logical line. */
  rowCount: number;
  /** UTF-16 start offset in the merged logical string for each physical row. */
  segmentOffsets: number[];
}

export interface BufferSnapshot {
  lines: string[];
  meta: LogicalLineMeta[];
  cols: number;
  bufferType: 'normal' | 'alternate';
  /** Anchor marker placed near the end of the normal buffer to track scrollback eviction. */
  anchorMarker: IMarker | null;
  anchorRow: number;
  tooLarge: boolean;
}

export interface MatchLocation {
  logicalLine: number;
  start: number;
  end: number;
}

export interface ActiveMatchAnchor {
  bufferType: 'normal' | 'alternate';
  /** Independent xterm marker tracking scrollback eviction in the normal buffer. */
  marker: IMarker | null;
  /** Physical row index (fallback for alternate screen where scrollback markers don't apply). */
  physRow: number;
  startCol: number;
  endCol: number;
  text: string;
}

export interface AltHighlightSegment {
  /** 0-based screen row relative to viewport top. */
  row: number;
  col: number;
  width: number;
  active: boolean;
}

interface PhysicalSegment {
  row: number;
  col: number;
  width: number;
}

function readPhysicalRow(
  buf: Terminal['buffer']['active'],
  row: number,
  totalRows: number
): { text: string; wrappedNext: boolean } | null {
  const line = buf.getLine(row);
  if (!line) return null;
  const next = row + 1 < totalRows ? buf.getLine(row + 1) : undefined;
  const wrappedNext = Boolean(next && next.isWrapped);
  let text = line.translateToString(!wrappedNext);
  // When a double-width CJK/emoji char wraps to the next row, xterm leaves a single
  // empty pad cell at the end of the current row; strip it so the merged string matches
  // the true text without a phantom space.
  if (wrappedNext && next) {
    const lastCell = line.getCell(line.length - 1);
    const firstNext = next.getCell(0);
    if (lastCell && lastCell.getCode() === 0 && lastCell.getWidth() === 1 && firstNext?.getWidth() === 2) {
      text = text.slice(0, -1);
    }
  }
  return { text, wrappedNext };
}

/** Single-pass O(N) extraction of logical lines from the active xterm buffer. */
export function captureBufferSnapshot(term: Terminal): BufferSnapshot {
  const buf = term.buffer.active;
  const totalRows = buf.length;
  const cols = term.cols;
  const bufferType = buf.type;

  const lines: string[] = [];
  const meta: LogicalLineMeta[] = [];
  let totalChars = 0;
  let tooLarge = false;

  let row = 0;
  while (row < totalRows) {
    const startRow = row;
    const parts: string[] = [];
    const segmentOffsets: number[] = [0];
    let mergedLen = 0;

    while (row < totalRows) {
      const parsed = readPhysicalRow(buf, row, totalRows);
      if (!parsed) {
        row += 1;
        break;
      }
      parts.push(parsed.text);
      mergedLen += parsed.text.length;
      row += 1;
      if (!parsed.wrappedNext) break;
      segmentOffsets.push(mergedLen);
    }

    totalChars += mergedLen;
    if (totalChars > MAX_SNAPSHOT_UTF16) {
      tooLarge = true;
      break;
    }

    lines.push(parts.length === 1 ? parts[0] : parts.join(''));
    meta.push({
      startRow,
      rowCount: row - startRow,
      segmentOffsets
    });
  }

  let anchorMarker: IMarker | null = null;
  const anchorRow = Math.max(0, totalRows - 1);
  if (!tooLarge && bufferType === 'normal' && totalRows > 0) {
    const cursorAbsRow = buf.baseY + buf.cursorY;
    anchorMarker = term.registerMarker(anchorRow - cursorAbsRow) ?? null;
  }

  return {
    lines,
    meta,
    cols,
    bufferType,
    anchorMarker,
    anchorRow,
    tooLarge
  };
}

export function disposeSnapshot(snapshot: BufferSnapshot | null): void {
  snapshot?.anchorMarker?.dispose();
}

/** How many physical rows the snapshot shifted upward due to scrollback eviction. */
export function snapshotRowDelta(snapshot: BufferSnapshot): number {
  if (snapshot.bufferType !== 'normal' || !snapshot.anchorMarker) return 0;
  if (snapshot.anchorMarker.isDisposed || snapshot.anchorMarker.line < 0) return 0;
  return snapshot.anchorMarker.line - snapshot.anchorRow;
}

/** Converts a UTF-16 offset within a single physical row to a 0-based screen column. */
function offsetToCol(term: Terminal, physicalRow: number, offsetInRow: number): number {
  if (offsetInRow <= 0) return 0;
  const line = term.buffer.active.getLine(physicalRow);
  if (!line) return Math.min(offsetInRow, term.cols);

  let consumed = 0;
  let col = 0;
  const limit = Math.min(line.length, term.cols);
  while (col < limit && consumed < offsetInRow) {
    const cell = line.getCell(col);
    if (!cell) break;
    const width = cell.getWidth();
    if (width === 0) {
      col += 1;
      continue;
    }
    const chars = cell.getChars();
    consumed += chars.length === 0 ? 1 : chars.length;
    col += width;
  }
  return Math.min(col, term.cols);
}

/** Maps a match on a logical line to 1+ physical `{ row, col, width }` segments. */
export function matchToSegments(
  term: Terminal,
  snapshot: BufferSnapshot,
  match: MatchLocation,
  rowDelta: number
): PhysicalSegment[] {
  const lineMeta = snapshot.meta[match.logicalLine];
  if (!lineMeta) return [];

  const offsets = lineMeta.segmentOffsets;
  let startSeg = 0;
  while (startSeg < offsets.length - 1 && match.start >= offsets[startSeg + 1]) {
    startSeg += 1;
  }
  let endSeg = startSeg;
  while (endSeg < offsets.length - 1 && match.end > offsets[endSeg + 1]) {
    endSeg += 1;
  }

  const segments: PhysicalSegment[] = [];
  for (let seg = startSeg; seg <= endSeg; seg += 1) {
    const physRow = lineMeta.startRow + seg + rowDelta;
    if (physRow < 0 || physRow >= term.buffer.active.length) continue;

    const segStartOffset = seg === startSeg ? match.start - offsets[seg] : 0;
    const segEndOffset =
      seg === endSeg
        ? match.end - offsets[seg]
        : (offsets[seg + 1] ?? match.end) - offsets[seg];

    const colStart = offsetToCol(term, physRow, segStartOffset);
    const colEnd = offsetToCol(term, physRow, segEndOffset);
    const width = Math.max(1, colEnd - colStart);
    if (colStart < term.cols) {
      segments.push({
        row: physRow,
        col: colStart,
        width: Math.min(width, term.cols - colStart)
      });
    }
  }
  return segments;
}

/** Scrolls the viewport so `match` is centered if it is currently off-screen. */
export function scrollToMatch(
  term: Terminal,
  snapshot: BufferSnapshot,
  match: MatchLocation,
  rowDelta: number
): void {
  const segments = matchToSegments(term, snapshot, match, rowDelta);
  if (segments.length === 0) return;
  const targetRow = segments[0].row;
  const buf = term.buffer.active;
  if (targetRow >= buf.viewportY && targetRow < buf.viewportY + term.rows) return;
  const nextTop = Math.max(0, targetRow - Math.floor(term.rows / 2));
  term.scrollToLine(nextTop);
}

/** Binary search: given a compact `lineStarts` index and a global match index, returns
 *  the logical line index and UTF-16 `[start, end)` range. */
export function locateMatch(
  lineStarts: Uint32Array,
  ranges: Uint32Array,
  matchIndex: number
): MatchLocation | null {
  const total = lineStarts.length > 0 ? lineStarts[lineStarts.length - 1] : 0;
  if (matchIndex < 0 || matchIndex >= total) return null;

  let lo = 0;
  let hi = lineStarts.length - 2;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (lineStarts[mid] <= matchIndex) lo = mid;
    else hi = mid - 1;
  }
  const offset = matchIndex * 2;
  return {
    logicalLine: lo,
    start: ranges[offset],
    end: ranges[offset + 1]
  };
}

export interface RenderedDecorations {
  dispose: () => void;
}

export function disposeAnchor(anchor: ActiveMatchAnchor | null): void {
  anchor?.marker?.dispose();
}

/** Captures an independent line-marker + column + text anchor for the active match so
 *  background log refreshes never silently drift to a different log line. */
export function captureMatchAnchor(
  term: Terminal,
  snapshot: BufferSnapshot,
  match: MatchLocation,
  rowDelta: number
): ActiveMatchAnchor | null {
  const segments = matchToSegments(term, snapshot, match, rowDelta);
  if (segments.length === 0) return null;
  const first = segments[0];
  const text = snapshot.lines[match.logicalLine]?.slice(match.start, match.end) ?? '';
  if (!text) return null;

  let marker: IMarker | null = null;
  if (snapshot.bufferType === 'normal') {
    const buf = term.buffer.active;
    const cursorAbsRow = buf.baseY + buf.cursorY;
    marker = term.registerMarker(first.row - cursorAbsRow) ?? null;
  }
  return {
    bufferType: snapshot.bufferType,
    marker,
    physRow: first.row,
    startCol: first.col,
    endCol: first.col + first.width,
    text
  };
}

/** Relocates a previously anchored match inside a fresh snapshot's match index using
 *  marker row + exact text + closest column. Returns -1 if evicted or overwritten. */
export function relocateAnchoredMatch(
  term: Terminal,
  snapshot: BufferSnapshot,
  lineStarts: Uint32Array,
  ranges: Uint32Array,
  anchor: ActiveMatchAnchor
): number {
  if (anchor.bufferType !== snapshot.bufferType) return -1;
  const targetRow =
    anchor.bufferType === 'normal'
      ? anchor.marker && !anchor.marker.isDisposed && anchor.marker.line >= 0
        ? anchor.marker.line
        : -1
      : anchor.physRow;
  if (targetRow < 0) return -1;

  const rowDelta = snapshotRowDelta(snapshot);
  // Binary search logical line whose physical span covers `targetRow`.
  let lo = 0;
  let hi = snapshot.meta.length - 1;
  let lineIdx = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const m = snapshot.meta[mid];
    const start = m.startRow + rowDelta;
    const end = start + m.rowCount - 1;
    if (targetRow < start) hi = mid - 1;
    else if (targetRow > end) lo = mid + 1;
    else {
      lineIdx = mid;
      break;
    }
  }
  if (lineIdx < 0) return -1;

  const startMatch = lineStarts[lineIdx];
  const endMatch = lineStarts[lineIdx + 1];
  if (startMatch >= endMatch) return -1;

  const lineText = snapshot.lines[lineIdx];
  let bestIndex = -1;
  let bestColDist = Number.POSITIVE_INFINITY;

  for (let idx = startMatch; idx < endMatch; idx += 1) {
    const s = ranges[idx * 2];
    const e = ranges[idx * 2 + 1];
    if (lineText.slice(s, e) !== anchor.text) continue;
    const segments = matchToSegments(term, snapshot, { logicalLine: lineIdx, start: s, end: e }, rowDelta);
    if (segments.length === 0 || segments[0].row !== targetRow) continue;
    const dist = Math.abs(segments[0].col - anchor.startCol);
    if (dist < bestColDist) {
      bestColDist = dist;
      bestIndex = idx;
      if (dist === 0) break;
    }
  }
  return bestIndex;
}

/** Picks the nearest match relative to the current viewport when resuming navigation
 *  after the previous active match expired. */
export function findMatchNearViewport(
  term: Terminal,
  snapshot: BufferSnapshot,
  lineStarts: Uint32Array,
  ranges: Uint32Array,
  direction: -1 | 1
): number {
  const total = lineStarts.length > 0 ? lineStarts[lineStarts.length - 1] : 0;
  if (total <= 0) return -1;

  const buf = term.buffer.active;
  const rowDelta = snapshotRowDelta(snapshot);

  if (direction === 1) {
    const targetRow = buf.viewportY;
    for (let lineIdx = 0; lineIdx < snapshot.meta.length; lineIdx += 1) {
      const m = snapshot.meta[lineIdx];
      if (m.startRow + m.rowCount - 1 + rowDelta < targetRow) continue;
      const startMatch = lineStarts[lineIdx];
      const endMatch = lineStarts[lineIdx + 1];
      if (startMatch < endMatch) return startMatch;
    }
    return 0;
  }

  const targetRow = buf.viewportY + term.rows - 1;
  for (let lineIdx = snapshot.meta.length - 1; lineIdx >= 0; lineIdx -= 1) {
    const m = snapshot.meta[lineIdx];
    if (m.startRow + rowDelta > targetRow) continue;
    const startMatch = lineStarts[lineIdx];
    const endMatch = lineStarts[lineIdx + 1];
    if (startMatch < endMatch) return endMatch - 1;
  }
  return total - 1;
}

/** Verifies before scrolling that the live xterm buffer still holds the same text at the
 *  snapshot's mapped rows (catches overwrites during the 500ms output refresh window). */
export function verifyMatchAtSnapshot(
  term: Terminal,
  snapshot: BufferSnapshot,
  match: MatchLocation,
  rowDelta: number
): boolean {
  const buf = term.buffer.active;
  if (buf.type !== snapshot.bufferType || term.cols !== snapshot.cols) return false;
  const lineMeta = snapshot.meta[match.logicalLine];
  if (!lineMeta) return false;
  const expected = snapshot.lines[match.logicalLine]?.slice(match.start, match.end);
  if (expected === undefined) return false;

  const startRow = lineMeta.startRow + rowDelta;
  const endRow = startRow + lineMeta.rowCount;
  if (startRow < 0 || endRow > buf.length) return false;

  const parts: string[] = [];
  for (let r = startRow; r < endRow; r += 1) {
    const parsed = readPhysicalRow(buf, r, buf.length);
    if (!parsed) return false;
    parts.push(parsed.text);
  }
  const liveLine = parts.length === 1 ? parts[0] : parts.join('');
  return liveLine.slice(match.start, match.end) === expected;
}

/** Collects screen-relative highlight boxes for the alternate screen overlay (xterm 6
 *  hides DOM decorations in alternate buffer). */
export function collectAltScreenHighlights(
  term: Terminal,
  snapshot: BufferSnapshot,
  lineStarts: Uint32Array,
  ranges: Uint32Array,
  activeIndex: number
): AltHighlightSegment[] {
  const totalMatches = lineStarts.length > 0 ? lineStarts[lineStarts.length - 1] : 0;
  if (totalMatches === 0 || snapshot.bufferType !== 'alternate' || term.buffer.active.type !== 'alternate') {
    return [];
  }

  const buf = term.buffer.active;
  const viewportY = buf.viewportY;
  const rows = term.rows;
  const result: AltHighlightSegment[] = [];

  function pushMatch(match: MatchLocation, active: boolean): void {
    const segments = matchToSegments(term, snapshot, match, 0);
    for (const seg of segments) {
      if (!active && result.length >= MAX_VISIBLE_DECORATIONS) return;
      const screenRow = seg.row - viewportY;
      if (screenRow < 0 || screenRow >= rows) continue;
      result.push({ row: screenRow, col: seg.col, width: seg.width, active });
    }
  }

  if (activeIndex >= 0 && activeIndex < totalMatches) {
    const activeMatch = locateMatch(lineStarts, ranges, activeIndex);
    if (activeMatch) pushMatch(activeMatch, true);
  }

  for (let lineIdx = 0; lineIdx < snapshot.meta.length; lineIdx += 1) {
    const startMatch = lineStarts[lineIdx];
    const endMatch = lineStarts[lineIdx + 1];
    for (let idx = startMatch; idx < endMatch; idx += 1) {
      if (idx === activeIndex) continue;
      if (result.length >= MAX_VISIBLE_DECORATIONS) return result;
      pushMatch(
        {
          logicalLine: lineIdx,
          start: ranges[idx * 2],
          end: ranges[idx * 2 + 1]
        },
        false
      );
    }
  }
  return result;
}

/** Registers xterm decorations ONLY for matches visible in the current viewport (plus the
 *  active match), keeping DOM/WebGL overhead tiny even with tens of thousands of matches. */
export function renderViewportDecorations(
  term: Terminal,
  snapshot: BufferSnapshot,
  lineStarts: Uint32Array,
  ranges: Uint32Array,
  activeIndex: number,
  colors: SearchDecorationColors
): RenderedDecorations {
  const disposables: Array<{ dispose: () => void }> = [];
  const totalMatches = lineStarts.length > 0 ? lineStarts[lineStarts.length - 1] : 0;
  // xterm 6 hides DOM decorations in the alternate screen; those are drawn via the overlay.
  if (
    totalMatches === 0 ||
    snapshot.bufferType === 'alternate' ||
    term.buffer.active.type !== snapshot.bufferType
  ) {
    return { dispose: () => {} };
  }

  const buf = term.buffer.active;
  const rowDelta = snapshotRowDelta(snapshot);
  const minRow = Math.max(0, buf.viewportY - VIEWPORT_PADDING_ROWS);
  const maxRow = Math.min(buf.length - 1, buf.viewportY + term.rows + VIEWPORT_PADDING_ROWS);
  const cursorAbsRow = buf.baseY + buf.cursorY;

  let renderedCount = 0;

  function addMatch(match: MatchLocation, isActive: boolean): void {
    const segments = matchToSegments(term, snapshot, match, rowDelta);
    for (const seg of segments) {
      if (!isActive && renderedCount >= MAX_VISIBLE_DECORATIONS) return;
      const marker = term.registerMarker(seg.row - cursorAbsRow);
      if (!marker) continue;
      const dec: IDecoration | undefined = term.registerDecoration({
        marker,
        x: seg.col,
        width: seg.width,
        backgroundColor: isActive ? colors.activeMatchBackground : colors.matchBackground
      });
      if (!dec) {
        marker.dispose();
        continue;
      }
      const border = isActive ? colors.activeMatchBorder : colors.matchBorder;
      const onRenderDisp = dec.onRender((el) => {
        el.classList.add('xterm-find-result-decoration');
        if (isActive) el.classList.add('xterm-find-active-result-decoration');
        el.style.outline = `1px solid ${border}`;
      });
      disposables.push(onRenderDisp, dec, marker);
      renderedCount += 1;
    }
  }

  // Always draw the active match first so it is never dropped by the viewport budget.
  if (activeIndex >= 0 && activeIndex < totalMatches) {
    const activeMatch = locateMatch(lineStarts, ranges, activeIndex);
    if (activeMatch) addMatch(activeMatch, true);
  }

  // Binary search the first logical line whose end row >= minRow.
  let lo = 0;
  let hi = snapshot.meta.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const m = snapshot.meta[mid];
    if (m.startRow + m.rowCount - 1 + rowDelta < minRow) lo = mid + 1;
    else hi = mid;
  }

  for (let lineIdx = lo; lineIdx < snapshot.meta.length; lineIdx += 1) {
    const m = snapshot.meta[lineIdx];
    if (m.startRow + rowDelta > maxRow) break;
    const startMatch = lineStarts[lineIdx];
    const endMatch = lineStarts[lineIdx + 1];
    for (let idx = startMatch; idx < endMatch; idx += 1) {
      if (idx === activeIndex) continue;
      if (renderedCount >= MAX_VISIBLE_DECORATIONS) break;
      addMatch(
        {
          logicalLine: lineIdx,
          start: ranges[idx * 2],
          end: ranges[idx * 2 + 1]
        },
        false
      );
    }
    if (renderedCount >= MAX_VISIBLE_DECORATIONS) break;
  }

  return {
    dispose: () => {
      for (let i = disposables.length - 1; i >= 0; i -= 1) {
        disposables[i].dispose();
      }
      disposables.length = 0;
    }
  };
}
