// Local output highlighting (2026-12-11): a plain-text log streamed by `tail -f`
// carries no colour of its own, so whole lines of it are coloured here, before
// xterm draws them, by inserting SGR codes around what the rules match — levels,
// timestamps, ids, addresses, URLs, Java locations, exceptions, outcomes. The codes
// take no cells, so the cursor, wrapping and resizing are untouched, and a copy
// gives back the text exactly as the remote sent it. Colours come from the
// terminal's 16-colour palette, so they follow the light and dark themes.
//
// Only what is surely plain is touched. Left exactly as sent:
// - the trailing part of a line with no newline yet (the prompt, typed input), and
//   the rest of a line whose start was already drawn that way;
// - anything while a full-screen program (vim, top, less) has the alternate screen;
// - a line that carries escape sequences of its own, or follows output that left
//   a colour or attribute on;
// - a line with a lone `\r` (a progress bar) or other control characters;
// - a line over MAX_LINE characters, and whatever follows MAX_PER_PUSH in one push.

const ESC = '\x1b';
export const MAX_LINE = 4096;
export const MAX_PER_PUSH = 256 * 1024;

/** The palette a rule may use: the terminal's own ANSI colours, so a rule follows
 *  the light and dark themes like everything else the terminal draws. */
export const HIGHLIGHT_COLORS = ['red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'gray', 'pink'] as const;
export type HighlightColor = (typeof HIGHLIGHT_COLORS)[number];

const COLOR_SGR: Record<HighlightColor, string> = {
  red: '31',
  green: '32',
  yellow: '33',
  blue: '34',
  magenta: '35',
  cyan: '36',
  gray: '90',
  pink: '95'
};

/** The groups of built-in rules, each of which Settings can turn off on its own. */
export const BUILTIN_CATEGORIES = ['level', 'time', 'id', 'address', 'url', 'java', 'exception', 'outcome'] as const;
export type BuiltinCategory = (typeof BUILTIN_CATEGORIES)[number];
export type BuiltinToggles = Record<BuiltinCategory, boolean>;
export const ALL_BUILTINS_ON: BuiltinToggles = Object.fromEntries(
  BUILTIN_CATEGORIES.map((c) => [c, true])
) as BuiltinToggles;

/** One compiled rule, built-in or the user's own. */
export interface Rule {
  re: RegExp;
  color: HighlightColor;
  bold?: boolean;
  underline?: boolean;
  /** Colour the whole line when it matches, and nothing else in it. */
  wholeLine?: boolean;
  /** Extra check on a match (an IP's octets). */
  accept?: (text: string) => boolean;
  category?: BuiltinCategory;
}

/** The SGR parameters for a rule's look: bold, underline, then the colour. */
export function sgrFor(rule: Pick<Rule, 'color' | 'bold' | 'underline'>): string {
  return [rule.bold ? '1' : '', rule.underline ? '4' : '', COLOR_SGR[rule.color]].filter(Boolean).join(';');
}

const validIp = (text: string): boolean =>
  text
    .split(':')[0]
    .split('.')
    .every((part) => Number(part) <= 255);

// In priority order: an earlier rule's match wins, and later ones never colour
// inside it (an IP inside a URL stays part of the URL).
export const BUILTIN_RULES: readonly Rule[] = [
  { category: 'url', re: /\bhttps?:\/\/[^\s'"<>]*[^\s'"<>.,;:)\]]/g, color: 'blue', underline: true },
  { category: 'java', re: /^\s+at [\w$.<>/]+\(.*\)\s*$/g, color: 'gray' },
  { category: 'java', re: /^\s+\.\.\. \d+ (?:more|common frames omitted)\s*$/g, color: 'gray' },
  { category: 'java', re: /\[[\w$.-]+\.(?:java|kt|scala|groovy):\d+\]/g, color: 'gray' },
  { category: 'exception', re: /\bCaused by:/g, color: 'red' },
  { category: 'exception', re: /\b(?:[a-z_][\w$]*\.)+[A-Z][\w$]*(?:Exception|Error)\b/g, color: 'red' },
  {
    category: 'time',
    re: /\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:[.,]\d{1,9})?(?:Z|[+-]\d{2}:?\d{2})?(?![\w])/g,
    color: 'cyan'
  },
  { category: 'id', re: /\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b/g, color: 'magenta' },
  { category: 'id', re: /\b[0-9a-f]{32,64}\b/g, color: 'magenta' },
  { category: 'address', re: /\b(?:\d{1,3}\.){3}\d{1,3}(?::\d{1,5})?\b/g, color: 'pink', accept: validIp },
  { category: 'level', re: /\b(?:ERROR|FATAL|SEVERE|CRITICAL)\b/g, color: 'red', bold: true },
  { category: 'level', re: /\b(?:WARN|WARNING)\b/g, color: 'yellow' },
  { category: 'level', re: /\bINFO\b/g, color: 'blue' },
  { category: 'level', re: /\b(?:DEBUG|TRACE)\b/g, color: 'gray' },
  { category: 'outcome', re: /\b(?:fail(?:ed|ure|s)?|denied|refused|timed out|timeout|unreachable)\b/gi, color: 'red' },
  { category: 'outcome', re: /\b(?:success(?:ful(?:ly)?)?|succeeded|passed|ok|OK)\b/g, color: 'green' }
];

/** A rule of the user's own, as Settings stores it. */
export interface HighlightRule {
  id: string;
  name: string;
  /** A JavaScript regular expression, without the slashes. */
  pattern: string;
  color: HighlightColor;
  bold: boolean;
  underline: boolean;
  ignoreCase: boolean;
  wholeLine: boolean;
  enabled: boolean;
}

export const MAX_PATTERN = 300;
export const MAX_RULES = 50;

export type RuleProblem =
  | { kind: 'nameRequired' }
  | { kind: 'patternRequired' }
  | { kind: 'patternTooLong' }
  | { kind: 'invalid'; message: string }
  | { kind: 'matchesEmpty' };

/** The first problem with a rule, or null when it can be saved. A pattern that
 *  matches the empty string would colour everywhere, so it is refused. */
export function ruleProblem(rule: Pick<HighlightRule, 'name' | 'pattern' | 'ignoreCase'>): RuleProblem | null {
  if (!rule.name.trim()) return { kind: 'nameRequired' };
  if (!rule.pattern) return { kind: 'patternRequired' };
  if (rule.pattern.length > MAX_PATTERN) return { kind: 'patternTooLong' };
  let re: RegExp;
  try {
    re = new RegExp(rule.pattern, rule.ignoreCase ? 'i' : '');
  } catch (e) {
    return { kind: 'invalid', message: (e instanceof Error ? e.message : String(e)).replace(/^Invalid regular expression: /, '') };
  }
  if (re.test('')) return { kind: 'matchesEmpty' };
  return null;
}

/** The rule set the terminal uses: the user's enabled, valid rules first, in their
 *  order, then the built-ins whose category is on. */
export function compileRules(custom: readonly HighlightRule[], builtins: BuiltinToggles): Rule[] {
  const mine: Rule[] = [];
  for (const r of custom) {
    if (!r.enabled || ruleProblem(r)) continue;
    mine.push({
      re: new RegExp(r.pattern, r.ignoreCase ? 'gi' : 'g'),
      color: r.color,
      bold: r.bold,
      underline: r.underline,
      wholeLine: r.wholeLine
    });
  }
  return [...mine, ...BUILTIN_RULES.filter((r) => r.category == null || builtins[r.category] !== false)];
}

export const DEFAULT_RULES: readonly Rule[] = BUILTIN_RULES;

/** A coloured stretch of a line, for the terminal (SGR) or a Settings preview. */
export interface Span {
  start: number;
  end: number;
  rule: Rule;
}

/** Where `rules` colour `line`. A whole-line rule that matches takes the line; else
 *  each rule's matches, an earlier rule winning wherever two overlap. */
export function highlightSpans(line: string, rules: readonly Rule[] = DEFAULT_RULES): Span[] {
  for (const rule of rules) {
    if (!rule.wholeLine) continue;
    rule.re.lastIndex = 0;
    if (rule.re.test(line)) {
      rule.re.lastIndex = 0;
      return line ? [{ start: 0, end: line.length, rule }] : [];
    }
  }
  const spans: Span[] = [];
  for (const rule of rules) {
    if (rule.wholeLine) continue;
    rule.re.lastIndex = 0;
    for (const m of line.matchAll(rule.re)) {
      const start = m.index ?? 0;
      const end = start + m[0].length;
      if (end === start || (rule.accept && !rule.accept(m[0]))) continue;
      if (spans.some((s) => start < s.end && end > s.start)) continue;
      spans.push({ start, end, rule });
    }
  }
  return spans.sort((a, b) => a.start - b.start);
}

/** `line` (no newline, no escapes) with every rule's matches wrapped in SGR codes. */
export function colorizeLine(line: string, rules: readonly Rule[] = DEFAULT_RULES): string {
  const spans = highlightSpans(line, rules);
  if (spans.length === 0) return line;
  let out = '';
  let at = 0;
  for (const s of spans) {
    out += line.slice(at, s.start) + `${ESC}[${sgrFor(s.rule)}m` + line.slice(s.start, s.end) + `${ESC}[0m`;
    at = s.end;
  }
  return out + line.slice(at);
}

// Control characters that make a line unsafe to touch (tab, CR and LF are judged
// separately).
const CONTROL = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/;
// A complete CSI or OSC sequence, for the state scan.
const SEQUENCE = /\x1b\[([0-?]*)([ -/]*)([@-~])|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\^_]/g;

export class OutputHighlighter {
  /** The current line was started by output drawn as sent. */
  private midLine = false;
  private fg = false;
  private bg = false;
  private attrs = false;
  private alternate = false;
  /** The unfinished escape sequence a chunk ended in, for the next state scan. */
  private carry = '';

  /** True when nothing is coloured or styled, so inserted codes cannot clash. */
  get plainState(): boolean {
    return !this.fg && !this.bg && !this.attrs;
  }

  get inAlternateScreen(): boolean {
    return this.alternate;
  }

  /** The text to draw for `text`, the next decoded piece of output, coloured by
   *  `rules` (compileRules). `enabled`
   *  false (the setting is off) and `alternate` (xterm's own view of the screen)
   *  both mean "draw as sent"; the state is kept up to date either way. */
  push(text: string, enabled = true, alternate = false, rules: readonly Rule[] = DEFAULT_RULES): string {
    if (!text) return text;
    let out = '';
    let budget = MAX_PER_PUSH;
    let from = 0;
    while (from < text.length) {
      const nl = text.indexOf('\n', from);
      const end = nl < 0 ? text.length : nl + 1;
      const segment = text.slice(from, end);
      const complete = nl >= 0;
      if (complete && enabled && !alternate && budget > 0 && this.eligible(segment)) {
        const body = segment.endsWith('\r\n') ? segment.slice(0, -2) : segment.slice(0, -1);
        out += colorizeLine(body, rules) + segment.slice(body.length);
        budget -= segment.length;
      } else {
        out += segment;
      }
      this.scan(segment);
      this.midLine = !complete && segment.length > 0 ? true : complete ? false : this.midLine;
      from = end;
    }
    return out;
  }

  private eligible(segment: string): boolean {
    if (this.midLine || this.alternate || !this.plainState || this.carry) return false;
    if (segment.length > MAX_LINE + 2 || segment.includes(ESC)) return false;
    const body = segment.endsWith('\r\n') ? segment.slice(0, -2) : segment.slice(0, -1);
    return !body.includes('\r') && !CONTROL.test(body);
  }

  /** Follows SGR and alternate-screen switches through `segment`. */
  private scan(segment: string): void {
    const text = this.carry + segment;
    this.carry = '';
    if (!text.includes(ESC)) return;
    let last = 0;
    SEQUENCE.lastIndex = 0;
    for (const m of text.matchAll(SEQUENCE)) {
      last = (m.index ?? 0) + m[0].length;
      if (m[3] === 'm' && !m[2]) this.applySgr(m[1]);
      else if ((m[3] === 'h' || m[3] === 'l') && /^\?(?:1049|1047|47)$/.test(m[1])) this.alternate = m[3] === 'h';
    }
    // An escape after the last complete sequence is unfinished: keep it (bounded).
    const tail = text.slice(last);
    const open = tail.lastIndexOf(ESC);
    if (open >= 0 && tail.length - open < 256) this.carry = tail.slice(open);
  }

  private applySgr(params: string): void {
    const codes = params === '' ? [0] : params.split(/[;:]/).map((p) => (p === '' ? 0 : Number(p)));
    for (let i = 0; i < codes.length; i++) {
      const c = codes[i];
      if (c === 0) this.fg = this.bg = this.attrs = false;
      else if (c === 38 || c === 48) {
        if (c === 38) this.fg = true;
        else this.bg = true;
        i += codes[i + 1] === 5 ? 2 : codes[i + 1] === 2 ? 4 : 0;
      } else if (c === 39) this.fg = false;
      else if (c === 49) this.bg = false;
      else if ((c >= 30 && c <= 37) || (c >= 90 && c <= 97)) this.fg = true;
      else if ((c >= 40 && c <= 47) || (c >= 100 && c <= 107)) this.bg = true;
      else if (c >= 1 && c <= 9) this.attrs = true;
      else if (c >= 21 && c <= 29) this.attrs = false;
    }
  }
}
