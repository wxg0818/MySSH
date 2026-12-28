import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SEARCH_OPTIONS,
  SEARCH_HIGHLIGHT_LIMIT,
  escapeRegExp,
  formatSearchCount,
  isSearchChord,
  isValidRegex,
  openTerminalSearch,
  parseStoredSearchOptions,
  registerTerminalSearchOpener,
  searchChordLabel,
  searchStep,
  seedFromSelection,
  toSearchOptions
} from './terminalSearch';

function key(
  init: Partial<KeyboardEventInit> & { key: string; type?: string; keyCode?: number }
): KeyboardEvent {
  return {
    type: init.type ?? 'keydown',
    key: init.key,
    code: init.code ?? '',
    ctrlKey: init.ctrlKey ?? false,
    metaKey: init.metaKey ?? false,
    shiftKey: init.shiftKey ?? false,
    altKey: init.altKey ?? false,
    repeat: init.repeat ?? false,
    isComposing: init.isComposing ?? false,
    keyCode: init.keyCode ?? 0
  } as KeyboardEvent;
}

describe('isSearchChord', () => {
  it('is ⌘F on macOS and not plain Ctrl+F', () => {
    expect(isSearchChord(key({ key: 'f', metaKey: true }), true)).toBe(true);
    expect(isSearchChord(key({ key: 'f', ctrlKey: true }), true)).toBe(false);
    expect(isSearchChord(key({ key: 'f', metaKey: true, shiftKey: true }), true)).toBe(false);
  });

  it('is Ctrl+Shift+F elsewhere, leaving plain Ctrl+F to the shell', () => {
    expect(isSearchChord(key({ key: 'F', ctrlKey: true, shiftKey: true }), false)).toBe(true);
    expect(isSearchChord(key({ key: 'f', ctrlKey: true }), false)).toBe(false);
    expect(isSearchChord(key({ key: 'f', metaKey: true }), false)).toBe(false);
  });

  it('falls back to the physical key under a non-Latin layout', () => {
    expect(isSearchChord(key({ key: 'а', code: 'KeyF', metaKey: true }), true)).toBe(true);
  });

  it('ignores repeats, Alt and composition', () => {
    expect(isSearchChord(key({ key: 'f', metaKey: true, repeat: true }), true)).toBe(false);
    expect(isSearchChord(key({ key: 'f', metaKey: true, altKey: true }), true)).toBe(false);
    expect(isSearchChord(key({ key: 'f', metaKey: true, isComposing: true }), true)).toBe(false);
    expect(isSearchChord(key({ key: 'f', metaKey: true, type: 'keyup' }), true)).toBe(false);
  });
});

describe('searchStep', () => {
  it('moves with F3 / Shift+F3', () => {
    expect(searchStep(key({ key: 'F3' }), false)).toBe(1);
    expect(searchStep(key({ key: 'F3', shiftKey: true }), false)).toBe(-1);
  });

  it('moves with ⌘G / ⌘⇧G on macOS only (F3 removed on macOS in favor of single-key model)', () => {
    expect(searchStep(key({ key: 'g', metaKey: true }), true)).toBe(1);
    expect(searchStep(key({ key: 'G', metaKey: true, shiftKey: true }), true)).toBe(-1);
    expect(searchStep(key({ key: 'g', metaKey: true }), false)).toBe(0);
    expect(searchStep(key({ key: 'F3' }), true)).toBe(0);
    expect(searchStep(key({ key: 'F3', shiftKey: true }), true)).toBe(0);
  });

  it('is 0 for any other key', () => {
    expect(searchStep(key({ key: 'g' }), true)).toBe(0);
    expect(searchStep(key({ key: 'F3', ctrlKey: true }), false)).toBe(0);
  });
});

describe('seedFromSelection', () => {
  it('takes a short single-line selection, preserving leading/trailing spaces', () => {
    expect(seedFromSelection('  OutOfMemory ', false)).toBe('  OutOfMemory ');
  });

  it('refuses empty, multi-line and over-long selections', () => {
    expect(seedFromSelection(undefined, false)).toBeNull();
    expect(seedFromSelection('   ', false)).toBeNull();
    expect(seedFromSelection('a\nb', false)).toBeNull();
    expect(seedFromSelection('x'.repeat(201), false)).toBeNull();
  });

  it('escapes the text in regex mode so it matches literally', () => {
    expect(seedFromSelection('a.b(c)', true)).toBe('a\\.b\\(c\\)');
  });
});

describe('regex helpers', () => {
  it('escapes every special character', () => {
    const text = '.*+?^${}()|[]\\';
    expect(new RegExp(escapeRegExp(text)).test(text)).toBe(true);
  });

  it('detects an invalid pattern', () => {
    expect(isValidRegex('ERR(OR)?')).toBe(true);
    expect(isValidRegex('[')).toBe(false);
  });
});

describe('toSearchOptions', () => {
  it('carries the toggles and the incremental flag', () => {
    const opts = toSearchOptions({ caseSensitive: true, wholeWord: false, regex: true }, undefined, true);
    expect(opts).toMatchObject({ caseSensitive: true, wholeWord: false, regex: true, incremental: true });
  });
});

describe('formatSearchCount', () => {
  it('is empty without a query or with a bad regex', () => {
    expect(formatSearchCount('', false, -1, 0)).toBe('');
    expect(formatSearchCount('[', true, -1, 0)).toBe('');
  });

  it('shows 0 for no match and "3 / 128" for a current match', () => {
    expect(formatSearchCount('x', false, -1, 0)).toBe('0');
    expect(formatSearchCount('x', false, 2, 128)).toBe('3 / 128');
  });

  it('caps the total above the highlight limit and supports custom no-results label', () => {
    expect(formatSearchCount('x', false, 0, SEARCH_HIGHLIGHT_LIMIT)).toBe('1 / 1000');
    expect(formatSearchCount('x', false, 0, SEARCH_HIGHLIGHT_LIMIT + 1)).toBe('1 / 1000+');
    expect(formatSearchCount('x', false, -1, SEARCH_HIGHLIGHT_LIMIT + 1)).toBe('1000+');
    expect(formatSearchCount('x', false, -1, 0, '无结果')).toBe('无结果');
  });
});

describe('searchChordLabel & opener registry', () => {
  it('formats platform shortcut labels', () => {
    expect(searchChordLabel(true)).toBe('⌘F');
    expect(searchChordLabel(false)).toBe('Ctrl+Shift+F');
  });

  it('registers, triggers, and unregisters per-session openers', () => {
    let calls = 0;
    const unregister = registerTerminalSearchOpener(42, () => {
      calls += 1;
    });
    expect(openTerminalSearch(42)).toBe(true);
    expect(calls).toBe(1);
    expect(openTerminalSearch(99)).toBe(false);
    unregister();
    expect(openTerminalSearch(42)).toBe(false);
  });
});

describe('stored search options', () => {
  it('restores saved toggles', () => {
    expect(parseStoredSearchOptions('{"caseSensitive":true,"wholeWord":false,"regex":true}')).toEqual({
      caseSensitive: true,
      wholeWord: false,
      regex: true
    });
  });

  it('falls back to the defaults for missing or broken data', () => {
    expect(parseStoredSearchOptions(null)).toEqual(DEFAULT_SEARCH_OPTIONS);
    expect(parseStoredSearchOptions('not json')).toEqual(DEFAULT_SEARCH_OPTIONS);
    expect(parseStoredSearchOptions('{"regex":"yes"}')).toEqual(DEFAULT_SEARCH_OPTIONS);
  });
});
