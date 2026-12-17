// Best-effort client-side syntax highlighting for the SFTP file-preview modal
// (requested 2026-12-02: "预览能否按照原文件格式展开，比如 yml 文件就按 yml 格式").
// Detects a language from the file's name/extension and renders the preview's
// `<pre>` content as pre-escaped HTML with `tok-*` span classes (styled in
// SftpView.svelte's `<style>` block using the app's existing semantic color
// tokens — no new colors invented, matching the "semantic tokens only" rule
// followed elsewhere, e.g. SftpPane.svelte's own comment to that effect).
//
// This is a line-oriented scanner, not a real parser: it is accurate enough for
// the common sysadmin-facing formats (yaml, json, ini/env/toml, shell, python,
// Dockerfile, js/ts, markup, css, sql) to read far better than plain text, but
// it does not handle every edge case of each grammar (e.g. Python triple-quoted
// multi-line strings, JS template-literal interpolation). That tradeoff is
// deliberate: a hand-rolled approximate highlighter in-house, rather than
// pulling in a full grammar/lexer library for a quick preview pane — the same
// philosophy as this app's other custom interaction primitives (sftpPanel.ts,
// paneLayout.logic.ts). Pure functions throughout, no DOM/store access, so this
// stays unit-testable the same way as those modules.
import { baseName } from '$lib/stores/sftp';

export interface HighlightResult {
  /** Pre-escaped, safe-to-render-via-`{@html}` HTML: every character of the
   *  original content that isn't part of a `tok-*` span wrapper has gone
   *  through `escapeHtml`, and every span's own text content is escaped the
   *  same way before being wrapped — so the output can never inject an
   *  attribute or tag the file's own content didn't literally ask for via a
   *  fixed, hardcoded `class="tok-…"` string this module controls. */
  html: string;
  language: string;
}

/** Display label for the badge shown next to the detected language in the
 *  preview header. Falls back to the raw id (effectively just 'text') for
 *  anything not listed. */
export const LANGUAGE_LABELS: Record<string, string> = {
  yaml: 'YAML',
  json: 'JSON',
  toml: 'TOML',
  ini: 'INI',
  shell: 'Shell',
  python: 'Python',
  dockerfile: 'Dockerfile',
  js: 'JavaScript/TypeScript',
  markup: 'XML/HTML',
  css: 'CSS',
  markdown: 'Markdown',
  sql: 'SQL',
  text: 'Plain text'
};

const EXT_LANGUAGE: Record<string, string> = {
  yml: 'yaml',
  yaml: 'yaml',
  json: 'json',
  jsonc: 'json',
  toml: 'toml',
  ini: 'ini',
  cfg: 'ini',
  conf: 'ini',
  properties: 'ini',
  env: 'ini',
  sh: 'shell',
  bash: 'shell',
  zsh: 'shell',
  py: 'python',
  pyw: 'python',
  js: 'js',
  mjs: 'js',
  cjs: 'js',
  jsx: 'js',
  ts: 'js',
  tsx: 'js',
  xml: 'markup',
  html: 'markup',
  htm: 'markup',
  xhtml: 'markup',
  svg: 'markup',
  css: 'css',
  scss: 'css',
  less: 'css',
  md: 'markdown',
  markdown: 'markdown',
  sql: 'sql'
};

/** Exact (lowercased) basenames that aren't distinguished by extension. */
const NAME_LANGUAGE: Record<string, string> = {
  dockerfile: 'dockerfile',
  makefile: 'shell',
  '.env': 'ini',
  '.gitignore': 'ini',
  '.dockerignore': 'ini',
  'nginx.conf': 'ini'
};

/** The language id this module would highlight `path` as — exported so a
 *  caller can decide what to show (e.g. the badge) even before calling
 *  `highlightPreview`. */
export function detectLanguage(path: string): string {
  const name = baseName(path).toLowerCase();
  if (NAME_LANGUAGE[name]) return NAME_LANGUAGE[name];
  if (name === 'dockerfile' || name.startsWith('dockerfile.')) return 'dockerfile';
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 ? name.slice(dot + 1) : '';
  return EXT_LANGUAGE[ext] ?? 'text';
}

export function escapeHtml(text: string): string {
  return esc(text);
}

function esc(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function span(cls: string, raw: string): string {
  return raw ? `<span class="tok-${cls}">${esc(raw)}</span>` : '';
}

interface LangSpec {
  lineComment?: string[];
  blockComment?: [string, string];
  /** Single-character quotes only (see the module comment on multi-line /
   *  triple-quoted string limitations). */
  stringQuotes: string[];
  keySeparator?: ':' | '=';
  /** `key: value` / `key=value` detection only applies at the very start of a
   *  line (before any comment/string has been consumed) — true for every
   *  format this module targets (yaml, ini/env/toml). */
  sectionHeader?: boolean;
  keywords?: string[];
  keywordsCaseInsensitive?: boolean;
  /** Highlighted with the same token class as `keywords` but kept distinct so
   *  a language can tell literals (true/false/null/…) apart from control-flow
   *  keywords despite sharing one combined regex pass. */
  boolNull?: string[];
  numbers?: boolean;
  /** Markup (tag name + attribute-name-before-`=`) highlighting. */
  tagMode?: boolean;
  /** CSS (property-name-before-`:` + hex color) highlighting. */
  cssMode?: boolean;
}

const SPECS: Record<string, LangSpec> = {
  yaml: {
    lineComment: ['#'],
    stringQuotes: ['"', "'"],
    keySeparator: ':',
    boolNull: ['true', 'false', 'null', 'yes', 'no', 'on', 'off', '~'],
    numbers: true
  },
  json: {
    // Standard JSON has no comments, but tolerating `//` costs nothing and helps
    // for a stray JSONC/JSON5 file previewed here.
    lineComment: ['//'],
    stringQuotes: ['"'],
    keySeparator: ':',
    boolNull: ['true', 'false', 'null'],
    numbers: true
  },
  toml: {
    lineComment: ['#'],
    stringQuotes: ['"', "'"],
    keySeparator: '=',
    sectionHeader: true,
    boolNull: ['true', 'false'],
    numbers: true
  },
  ini: {
    lineComment: ['#', ';'],
    stringQuotes: ['"', "'"],
    keySeparator: '=',
    sectionHeader: true,
    numbers: true
  },
  shell: {
    lineComment: ['#'],
    stringQuotes: ['"', "'"],
    keywords: [
      'if', 'then', 'else', 'elif', 'fi', 'for', 'while', 'do', 'done', 'case', 'esac',
      'function', 'return', 'export', 'local', 'echo', 'exit', 'in', 'select', 'until'
    ],
    numbers: true
  },
  python: {
    lineComment: ['#'],
    stringQuotes: ['"', "'"],
    keywords: [
      'if', 'elif', 'else', 'def', 'class', 'return', 'import', 'from', 'as', 'for', 'while',
      'try', 'except', 'finally', 'with', 'lambda', 'pass', 'break', 'continue', 'global',
      'nonlocal', 'yield', 'raise', 'and', 'or', 'not', 'in', 'is', 'async', 'await'
    ],
    boolNull: ['True', 'False', 'None'],
    numbers: true
  },
  dockerfile: {
    lineComment: ['#'],
    stringQuotes: ['"', "'"],
    keywords: [
      'FROM', 'RUN', 'CMD', 'LABEL', 'MAINTAINER', 'EXPOSE', 'ENV', 'ADD', 'COPY',
      'ENTRYPOINT', 'VOLUME', 'USER', 'WORKDIR', 'ARG', 'ONBUILD', 'STOPSIGNAL',
      'HEALTHCHECK', 'SHELL'
    ],
    keywordsCaseInsensitive: true,
    numbers: true
  },
  js: {
    lineComment: ['//'],
    blockComment: ['/*', '*/'],
    stringQuotes: ['"', "'", '`'],
    keywords: [
      'const', 'let', 'var', 'function', 'return', 'if', 'else', 'for', 'while', 'class',
      'extends', 'import', 'export', 'from', 'async', 'await', 'try', 'catch', 'finally',
      'new', 'this', 'typeof', 'instanceof', 'interface', 'type', 'enum', 'implements',
      'public', 'private', 'protected', 'readonly', 'static', 'switch', 'case', 'break',
      'default', 'throw', 'void', 'in', 'of'
    ],
    boolNull: ['true', 'false', 'null', 'undefined'],
    numbers: true
  },
  markup: {
    blockComment: ['<!--', '-->'],
    stringQuotes: ['"', "'"],
    tagMode: true
  },
  css: {
    lineComment: ['//'],
    blockComment: ['/*', '*/'],
    stringQuotes: ['"', "'"],
    cssMode: true,
    numbers: true
  },
  sql: {
    lineComment: ['--'],
    blockComment: ['/*', '*/'],
    stringQuotes: ["'"],
    keywords: [
      'SELECT', 'FROM', 'WHERE', 'INSERT', 'INTO', 'VALUES', 'UPDATE', 'SET', 'DELETE',
      'JOIN', 'LEFT', 'RIGHT', 'INNER', 'OUTER', 'ON', 'GROUP', 'BY', 'ORDER', 'HAVING',
      'LIMIT', 'CREATE', 'TABLE', 'ALTER', 'DROP', 'INDEX', 'PRIMARY', 'KEY', 'FOREIGN',
      'REFERENCES', 'NOT', 'NULL', 'DEFAULT', 'UNIQUE', 'AND', 'OR', 'IN', 'EXISTS', 'AS',
      'DISTINCT', 'UNION', 'CASE', 'WHEN', 'THEN', 'END'
    ],
    keywordsCaseInsensitive: true,
    numbers: true
  }
};

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildCombinedRegex(spec: LangSpec): RegExp | null {
  const alts: string[] = [];
  if (spec.keywords?.length) {
    alts.push(`(?<kw>\\b(?:${spec.keywords.map(escapeRegExp).join('|')})\\b)`);
  }
  if (spec.boolNull?.length) {
    alts.push(`(?<bool>\\b(?:${spec.boolNull.map(escapeRegExp).join('|')})\\b)`);
  }
  if (spec.numbers) {
    alts.push('(?<num>-?\\b\\d+(?:\\.\\d+)?\\b)');
  }
  if (spec.tagMode) {
    alts.push('(?<tag></?[A-Za-z][\\w:.-]*)');
    alts.push('(?<attr>[A-Za-z_:][-\\w:.]*)(?=\\s*=)');
  }
  if (spec.cssMode) {
    alts.push('(?<hex>#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})\\b)');
    alts.push('(?<prop>[-\\w]+)(?=\\s*:)');
  }
  if (!alts.length) return null;
  return new RegExp(alts.join('|'), spec.keywordsCaseInsensitive ? 'gi' : 'g');
}

function classify(m: RegExpMatchArray): string {
  const g = m.groups ?? {};
  if (g.kw !== undefined) return 'keyword';
  if (g.bool !== undefined) return 'bool';
  if (g.num !== undefined) return 'number';
  if (g.tag !== undefined) return 'tag';
  if (g.attr !== undefined) return 'attr';
  if (g.hex !== undefined) return 'number';
  if (g.prop !== undefined) return 'key';
  return 'plain';
}

/** `key:`/`key=`/`[section]` at the very start of a code run — only ever
 *  attempted on the first code segment of a line (see `highlightLine`), since
 *  that is the only position these patterns are meaningful at in yaml/ini/toml. */
function detectKeyPrefix(text: string, spec: LangSpec): { prefixHtml: string; rest: string } | null {
  if (spec.sectionHeader) {
    const m = text.match(/^(\s*)(\[[^\]]*\])(\s*)$/);
    if (m) return { prefixHtml: esc(m[1]) + span('key', m[2]) + esc(m[3]), rest: '' };
  }
  if (spec.keySeparator === ':') {
    const m = text.match(/^(\s*(?:-\s+)?)([\w.$"'-]+)(\s*)(:)(?=\s|$)/);
    if (m) {
      return {
        prefixHtml: esc(m[1]) + span('key', m[2]) + esc(m[3]) + span('punct', m[4]),
        rest: text.slice(m[0].length)
      };
    }
  } else if (spec.keySeparator === '=') {
    const m = text.match(/^(\s*)([\w.[\]-]+)(\s*)(=)/);
    if (m) {
      return {
        prefixHtml: esc(m[1]) + span('key', m[2]) + esc(m[3]) + span('punct', m[4]),
        rest: text.slice(m[0].length)
      };
    }
  }
  return null;
}

function highlightCodeRun(text: string, spec: LangSpec, atLineStart: boolean): string {
  let prefixHtml = '';
  let rest = text;
  if (atLineStart) {
    const kp = detectKeyPrefix(text, spec);
    if (kp) {
      prefixHtml = kp.prefixHtml;
      rest = kp.rest;
    }
  }
  const re = buildCombinedRegex(spec);
  if (!re || !rest) return prefixHtml + esc(rest);
  let out = '';
  let lastIndex = 0;
  for (const m of rest.matchAll(re)) {
    const idx = m.index ?? 0;
    if (idx > lastIndex) out += esc(rest.slice(lastIndex, idx));
    out += span(classify(m), m[0]);
    lastIndex = idx + m[0].length;
  }
  out += esc(rest.slice(lastIndex));
  return prefixHtml + out;
}

/** One line's worth of comment/string/code scanning. `blockState` carries a
 *  still-open block comment across the `\n` boundary into the next line (the
 *  one piece of state this module tracks between lines — everything else is
 *  resolved within a single line). */
function highlightLine(line: string, spec: LangSpec, blockState: { active: boolean }): string {
  let i = 0;
  let out = '';
  let codeBuf = '';
  let firstRunPending = true;

  function flush(): void {
    if (codeBuf) {
      out += highlightCodeRun(codeBuf, spec, firstRunPending);
      firstRunPending = false;
      codeBuf = '';
    }
  }

  while (i < line.length) {
    if (blockState.active) {
      const endMarker = spec.blockComment![1];
      const endIdx = line.indexOf(endMarker, i);
      if (endIdx === -1) {
        out += span('comment', line.slice(i));
        i = line.length;
      } else {
        out += span('comment', line.slice(i, endIdx + endMarker.length));
        i = endIdx + endMarker.length;
        blockState.active = false;
      }
      continue;
    }

    if (spec.blockComment && line.startsWith(spec.blockComment[0], i)) {
      flush();
      const [startMarker, endMarker] = spec.blockComment;
      const endIdx = line.indexOf(endMarker, i + startMarker.length);
      if (endIdx === -1) {
        out += span('comment', line.slice(i));
        blockState.active = true;
        i = line.length;
      } else {
        out += span('comment', line.slice(i, endIdx + endMarker.length));
        i = endIdx + endMarker.length;
      }
      continue;
    }

    const lineMarker = spec.lineComment?.find((marker) => line.startsWith(marker, i));
    if (lineMarker) {
      flush();
      out += span('comment', line.slice(i));
      i = line.length;
      continue;
    }

    const quote = spec.stringQuotes.find((q) => line[i] === q);
    if (quote) {
      flush();
      let j = i + 1;
      while (j < line.length) {
        if (line[j] === '\\' && j + 1 < line.length) {
          j += 2;
          continue;
        }
        if (line[j] === quote) {
          j += 1;
          break;
        }
        j += 1;
      }
      out += span('string', line.slice(i, j));
      i = j;
      continue;
    }

    codeBuf += line[i];
    i += 1;
  }
  flush();
  return out;
}

function highlightGeneric(content: string, spec: LangSpec): string {
  const blockState = { active: false };
  return content
    .split('\n')
    .map((line) => highlightLine(line, spec, blockState))
    .join('\n');
}

/** Markdown isn't comment/string-shaped like the languages above, so it gets its
 *  own lightweight pass: inline code first (so `*`/`_` inside a code span are
 *  never mistaken for emphasis markers), then links, then bold, then italic,
 *  then whole-line heading/blockquote wrapping. */
function highlightMarkdown(content: string): string {
  return content
    .split('\n')
    .map((line) => {
      const codeSpans: string[] = [];
      let working = line.replace(/`([^`]+)`/g, (_m, code: string) => {
        codeSpans.push(span('string', code));
        return `\u0000${codeSpans.length - 1}\u0000`;
      });
      working = esc(working);
      working = working.replace(/\u0000(\d+)\u0000/g, (_m, idx: string) => codeSpans[Number(idx)] ?? '');
      working = working.replace(
        /\[([^\]]*)\]\(([^)]*)\)/g,
        (_m, text: string, url: string) => `<span class="tok-key">${text}</span><span class="tok-comment">(${url})</span>`
      );
      working = working.replace(/(\*\*|__)(.+?)\1/g, (_m, _marker: string, text: string) => `<span class="tok-keyword">${text}</span>`);
      working = working.replace(/(\*|_)(.+?)\1/g, (_m, _marker: string, text: string) => `<span class="tok-bool">${text}</span>`);
      const heading = working.match(/^(#{1,6})(\s.*)$/);
      if (heading) return `<span class="tok-key">${heading[1]}</span><span class="tok-tag">${heading[2]}</span>`;
      if (/^&gt;\s?/.test(working)) return `<span class="tok-comment">${working}</span>`;
      return working;
    })
    .join('\n');
}

/** Highlights `content` the way `path`'s extension/name suggests it should be
 *  read — the SFTP preview modal's entry point. Falls back to plain escaped
 *  text (language `'text'`) for anything unrecognized, which is exactly the
 *  previous, un-highlighted behavior, so an unrecognized file is no worse off
 *  than before this feature existed. */
export function highlightPreview(path: string, content: string): HighlightResult {
  // Normalize CRLF/CR to LF for HTML rendering so a `</span>` closing tag cannot
  // split `\r\n` into `\r</span>\n` and produce phantom blank lines in `<pre>`.
  const normalized = content.replace(/\r\n?/g, '\n');
  const language = detectLanguage(path);
  if (language === 'markdown') return { html: highlightMarkdown(normalized), language };
  const spec = SPECS[language];
  if (!spec) return { html: esc(normalized), language: 'text' };
  return { html: highlightGeneric(normalized, spec), language };
}
