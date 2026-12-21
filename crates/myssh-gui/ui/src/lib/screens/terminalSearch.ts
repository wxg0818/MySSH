// Terminal search (v1.0.0, P1): the pure parts — key chords, option mapping and the
// selection seed — kept apart from TerminalView so they unit-test without an xterm
// instance, like terminalInput.ts and terminalFade.ts.

export interface SearchDecorationColors {
  matchBackground: string;
  matchBorder: string;
  activeMatchBackground: string;
  activeMatchBorder: string;
}

export interface SearchOptionsState {
  caseSensitive: boolean;
  wholeWord: boolean;
  regex: boolean;
}

export const DEFAULT_SEARCH_OPTIONS: SearchOptionsState = {
  caseSensitive: false,
  wholeWord: false,
  regex: false
};

/** More than this many matches are not all highlighted (keeps the renderer light). */
export const SEARCH_HIGHLIGHT_LIMIT = 1000;
/** A selection longer than this, or spanning lines, is not copied into the search box. */
export const SEARCH_SEED_MAX = 200;
/** A longer query is refused: a pathological regex on a big buffer would stall the UI. */
export const SEARCH_QUERY_MAX = 512;

const OPTIONS_KEY = 'myssh-terminal-search-options';

/** ⌘F on macOS, Ctrl+Shift+F elsewhere. Plain Ctrl+F stays the shell's (readline). A
 *  non-Latin layout (or WebKitGTK naming no key) goes by the physical key. */
export function isSearchChord(e: KeyboardEvent, mac: boolean): boolean {
  if (e.type !== 'keydown' || e.repeat || e.altKey || e.isComposing || e.keyCode === 229) return false;
  const isF = e.key === 'f' || e.key === 'F' || (e.code === 'KeyF' && !/^[a-z]$/i.test(e.key));
  if (!isF) return false;
  return mac ? e.metaKey && !e.ctrlKey && !e.shiftKey : e.ctrlKey && e.shiftKey && !e.metaKey;
}

export function searchChordLabel(mac: boolean): string {
  return mac ? '⌘F' : 'Ctrl+Shift+F';
}

/** Next / previous match while the bar is open: ⌘G / ⌘⇧G on macOS, F3 / Shift+F3
 *  elsewhere. 0 for any other key. */
export function searchStep(e: KeyboardEvent, mac: boolean): -1 | 0 | 1 {
  if (e.type !== 'keydown' || e.altKey || e.isComposing || e.keyCode === 229) return 0;
  if (e.key === 'F3' && !e.ctrlKey && !e.metaKey) return e.shiftKey ? -1 : 1;
  const isG = e.key === 'g' || e.key === 'G' || (e.code === 'KeyG' && !/^[a-z]$/i.test(e.key));
  if (mac && e.metaKey && !e.ctrlKey && isG) return e.shiftKey ? -1 : 1;
  return 0;
}

export function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function isValidRegex(pattern: string): boolean {
  try {
    new RegExp(pattern);
    return true;
  } catch {
    return false;
  }
}

const CONTROL_CHAR_RE = /[\r\n\x00-\x1f\x7f]/;

/** Counts Unicode code points (so emoji / astral characters count as 1, not 2 UTF-16 units). */
export function codePointLength(text: string): number {
  let count = 0;
  for (const _ of text) count += 1;
  return count;
}

/** The text a selection puts into the search box, or null when it should not: empty,
 *  contains line breaks or control characters, all-whitespace, or too long (by Unicode
 *  code points). Preserves meaningful leading/trailing spaces. In regex mode it is
 *  escaped so it matches literally. */
export function seedFromSelection(selection: string | undefined, regex: boolean): string | null {
  if (!selection) return null;
  if (CONTROL_CHAR_RE.test(selection)) return null;
  if (!selection.trim()) return null;
  if (codePointLength(selection) > SEARCH_SEED_MAX) return null;
  return regex ? escapeRegExp(selection) : selection;
}

/** Options payload passed to the search worker and controller. */
export function toSearchOptions(
  state: SearchOptionsState,
  decorations: SearchDecorationColors | undefined,
  incremental: boolean
): {
  caseSensitive: boolean;
  wholeWord: boolean;
  regex: boolean;
  incremental: boolean;
  decorations: SearchDecorationColors | undefined;
} {
  return {
    caseSensitive: state.caseSensitive,
    wholeWord: state.wholeWord,
    regex: state.regex,
    incremental,
    decorations
  };
}

/** What the bar shows next to the box: nothing, "No results", "3 / 128", "3 / 1000",
 *  "— / 128" (when the active match was evicted), or "1000+" (when >= 1001 matches). */
export function formatSearchCount(
  query: string,
  invalidRegex: boolean,
  resultIndex: number,
  resultCount: number,
  noResultsLabel = '0'
): string {
  if (!query || invalidRegex) return '';
  if (resultCount <= 0) return noResultsLabel;
  const overflow = resultCount > SEARCH_HIGHLIGHT_LIMIT;
  const total = overflow ? `${SEARCH_HIGHLIGHT_LIMIT}+` : String(resultCount);
  if (resultIndex >= 0) return `${resultIndex + 1} / ${total}`;
  return overflow ? total : `— / ${total}`;
}

export function parseStoredSearchOptions(raw: string | null): SearchOptionsState {
  if (!raw) return { ...DEFAULT_SEARCH_OPTIONS };
  try {
    const v = JSON.parse(raw) as Partial<SearchOptionsState> | null;
    return {
      caseSensitive: v?.caseSensitive === true,
      wholeWord: v?.wholeWord === true,
      regex: v?.regex === true
    };
  } catch {
    return { ...DEFAULT_SEARCH_OPTIONS };
  }
}

export function loadSearchOptions(): SearchOptionsState {
  try {
    return parseStoredSearchOptions(localStorage.getItem(OPTIONS_KEY));
  } catch {
    return { ...DEFAULT_SEARCH_OPTIONS };
  }
}

export function saveSearchOptions(state: SearchOptionsState): void {
  try {
    localStorage.setItem(OPTIONS_KEY, JSON.stringify(state));
  } catch {
    // localStorage unavailable (hardened webview): the toggles just aren't remembered.
  }
}

const searchOpeners = new Map<number, () => void>();

/** Lets the session-bar search button open the focused terminal pane's search bar
 *  without lifting per-pane search state into a global store. */
export function registerTerminalSearchOpener(sessionId: number, open: () => void): () => void {
  searchOpeners.set(sessionId, open);
  return () => {
    if (searchOpeners.get(sessionId) === open) searchOpeners.delete(sessionId);
  };
}

export function openTerminalSearch(sessionId: number): boolean {
  const opener = searchOpeners.get(sessionId);
  if (!opener) return false;
  opener();
  return true;
}
