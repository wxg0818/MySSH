// Exact substring search and HTML-safe <mark> highlighting for SFTP file preview
// and inline file editor (preserves syntax highlighting from highlightPreview).

export interface ExactMatch {
  start: number;
  end: number;
  /** 0-based line index where the match starts. */
  line: number;
}

const MAX_HIGHLIGHT_MATCHES = 2000;

/** Finds all non-overlapping exact substring matches and their 0-based line numbers.
 *  Normalizes CRLF/CR to LF identically to `highlightPreview` so match offsets stay
 *  1:1 aligned with the rendered HTML. */
export function findExactMatches(content: string, query: string): ExactMatch[] {
  if (!query || !content) return [];
  const normalizedContent = content.replace(/\r\n?/g, '\n');
  const normalizedQuery = query.replace(/\r\n?/g, '\n');
  if (!normalizedQuery) return [];

  const matches: ExactMatch[] = [];
  let pos = 0;
  let line = 0;
  let lastScan = 0;

  while (pos <= normalizedContent.length - normalizedQuery.length) {
    const idx = normalizedContent.indexOf(normalizedQuery, pos);
    if (idx < 0) break;
    for (let i = lastScan; i < idx; i += 1) {
      if (normalizedContent.charCodeAt(i) === 10) line += 1;
    }
    lastScan = idx;
    matches.push({ start: idx, end: idx + normalizedQuery.length, line });
    pos = idx + normalizedQuery.length;
    if (matches.length >= MAX_HIGHLIGHT_MATCHES) break;
  }
  return matches;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function decodeEntity(entity: string): string {
  switch (entity) {
    case '&lt;':
      return '<';
    case '&gt;':
      return '>';
    case '&amp;':
      return '&';
    case '&quot;':
      return '"';
    case '&#39;':
    case '&apos;':
      return "'";
    default:
      return entity;
  }
}

/** Wraps exact match ranges into `<mark>` tags inside syntax-highlighted HTML without
 *  breaking existing `<span class="tok-...">` tags or HTML entities. */
export function applySearchMarksToHtml(
  html: string,
  matches: readonly ExactMatch[],
  activeIndex: number
): string {
  if (!html || matches.length === 0) return html;

  let out = '';
  let i = 0;
  let textOffset = 0;
  let mIdx = 0;
  let inMark = false;

  const openMark = (idx: number): string =>
    `<mark class="file-search-match${idx === activeIndex ? ' file-search-match-active' : ''}" data-match-idx="${idx}">`;

  while (i < html.length) {
    if (html[i] === '<') {
      const close = html.indexOf('>', i);
      if (close < 0) break;
      const tag = html.slice(i, close + 1);
      if (inMark) {
        out += '</mark>' + tag + openMark(mIdx);
      } else {
        out += tag;
      }
      i = close + 1;
      continue;
    }

    // Consume one plain-text character (either an HTML entity or a raw char).
    let rawChunk: string;
    let decoded: string;
    if (html[i] === '&') {
      const semi = html.indexOf(';', i);
      if (semi > i && semi - i <= 8) {
        rawChunk = html.slice(i, semi + 1);
        decoded = decodeEntity(rawChunk);
        i = semi + 1;
      } else {
        rawChunk = html[i];
        decoded = rawChunk;
        i += 1;
      }
    } else {
      rawChunk = html[i];
      decoded = rawChunk;
      i += 1;
    }

    const charLen = decoded.length;
    const nextOffset = textOffset + charLen;

    while (mIdx < matches.length && matches[mIdx].end <= textOffset) {
      if (inMark) {
        out += '</mark>';
        inMark = false;
      }
      mIdx += 1;
    }

    if (!inMark && mIdx < matches.length && matches[mIdx].start <= textOffset && matches[mIdx].end > textOffset) {
      out += openMark(mIdx);
      inMark = true;
    }

    out += rawChunk === decoded ? escapeHtml(decoded) : rawChunk;
    textOffset = nextOffset;

    if (inMark && mIdx < matches.length && textOffset >= matches[mIdx].end) {
      out += '</mark>';
      inMark = false;
      mIdx += 1;
    }
  }

  if (inMark) out += '</mark>';
  return out;
}
