// Web Worker for terminal search (doc/terminal-search-design-v2.md §5, §7).
// Executes literal, whole-word, and regex matching completely off the UI thread so
// huge wrapped logs or pathological regexes can never freeze xterm or page interaction.

export interface WorkerSearchRequest {
  requestId: number;
  lines: string[];
  query: string;
  caseSensitive: boolean;
  wholeWord: boolean;
  regex: boolean;
}

export type WorkerSearchReply =
  | {
      kind: 'ready';
    }
  | {
      requestId: number;
      kind: 'matches';
      lineStarts: Uint32Array;
      ranges: Uint32Array;
    }
  | {
      requestId: number;
      kind: 'error';
      code: 'invalid' | 'zeroWidth';
    };

const WORD_CHAR = /[\p{L}\p{M}\p{N}_]/u;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function advanceCodePoint(text: string, index: number): number {
  const cp = text.codePointAt(index);
  if (cp === undefined) return index + 1;
  return index + (cp > 0xffff ? 2 : 1);
}

function prevCodePointChar(text: string, index: number): string {
  if (index <= 0) return '';
  const lo = text.charCodeAt(index - 1);
  if (lo >= 0xdc00 && lo <= 0xdfff && index >= 2) {
    const hi = text.charCodeAt(index - 2);
    if (hi >= 0xd800 && hi <= 0xdbff) return text.slice(index - 2, index);
  }
  return text[index - 1];
}

function nextCodePointChar(text: string, index: number): string {
  if (index >= text.length) return '';
  const cp = text.codePointAt(index);
  if (cp === undefined) return '';
  return String.fromCodePoint(cp);
}

function isWholeWordBoundary(line: string, start: number, end: number): boolean {
  const before = prevCodePointChar(line, start);
  if (before && WORD_CHAR.test(before)) return false;
  const after = nextCodePointChar(line, end);
  if (after && WORD_CHAR.test(after)) return false;
  return true;
}

export function runSearch(req: WorkerSearchRequest): WorkerSearchReply {
  const pattern = req.regex ? req.query : escapeRegExp(req.query);
  let re: RegExp;
  try {
    re = new RegExp(pattern, req.caseSensitive ? 'gu' : 'giu');
  } catch {
    return { requestId: req.requestId, kind: 'error', code: 'invalid' };
  }

  const lineCount = req.lines.length;
  const lineStarts = new Uint32Array(lineCount + 1);
  const rawRanges: number[] = [];
  let sawZeroWidthOnly = false;
  let totalMatches = 0;

  for (let i = 0; i < lineCount; i += 1) {
    lineStarts[i] = totalMatches;
    const line = req.lines[i];
    if (!line) continue;

    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(line)) !== null) {
      const start = m.index;
      const len = m[0].length;
      if (len === 0) {
        sawZeroWidthOnly = true;
        const nextIdx = advanceCodePoint(line, start);
        if (nextIdx <= re.lastIndex) break;
        re.lastIndex = nextIdx;
        continue;
      }
      const end = start + len;
      if (req.wholeWord && !isWholeWordBoundary(line, start, end)) {
        // Boundary failed: resume from the next code point so `foobar foo` still finds `foo`.
        re.lastIndex = advanceCodePoint(line, start);
        continue;
      }
      rawRanges.push(start, end);
      totalMatches += 1;
    }
  }
  lineStarts[lineCount] = totalMatches;

  if (totalMatches === 0 && sawZeroWidthOnly) {
    return { requestId: req.requestId, kind: 'error', code: 'zeroWidth' };
  }

  const ranges = Uint32Array.from(rawRanges);
  return {
    requestId: req.requestId,
    kind: 'matches',
    lineStarts,
    ranges
  };
}

if (typeof self !== 'undefined' && typeof self.postMessage === 'function') {
  self.onmessage = (event: MessageEvent<WorkerSearchRequest>) => {
    const reply = runSearch(event.data);
    if (reply.kind === 'matches') {
      self.postMessage(reply, { transfer: [reply.lineStarts.buffer, reply.ranges.buffer] });
    } else {
      self.postMessage(reply);
    }
  };
  self.postMessage({ kind: 'ready' } satisfies WorkerSearchReply);
}
