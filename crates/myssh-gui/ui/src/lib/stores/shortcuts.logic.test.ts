import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  SHORTCUT_REGISTRY,
  TAURI_MENU_RESERVED_MAC,
  TAURI_MENU_RESERVED_OTHER,
  applyShortcutChange,
  checkShortcutConflict,
  chordFromEvent,
  formatChord,
  matchesChord,
  normalizeOverrides,
  parseCanonicalChord,
  resolveShortcuts,
  scopesOverlap,
  serializeChord
} from './shortcuts.logic';

describe('shortcuts.logic — parse / serialize / format', () => {
  it('round-trips canonical chords and rejects invalid strings', () => {
    const c = parseCanonicalChord('Shift+Meta+KeyS');
    expect(c).toEqual({
      code: 'KeyS',
      key: 's',
      ctrl: false,
      alt: false,
      shift: true,
      meta: true
    });
    expect(serializeChord(c!)).toBe('Shift+Meta+KeyS');
    expect(parseCanonicalChord('')).toBeNull();
    expect(parseCanonicalChord('Meta+Meta+KeyK')).toBeNull();
    expect(parseCanonicalChord('Super+KeyK')).toBeNull();
    expect(parseCanonicalChord('UnknownKey')).toBeNull();
  });

  it('formats labels matching platform conventions', () => {
    expect(formatChord(parseCanonicalChord('Shift+Meta+KeyS'), true)).toBe('⌘⇧S');
    expect(formatChord(parseCanonicalChord('Ctrl+Shift+KeyS'), false)).toBe('Ctrl+Shift+S');
    expect(formatChord(parseCanonicalChord('Meta+BracketLeft'), true)).toBe('⌘[');
    expect(formatChord(parseCanonicalChord('Ctrl+Alt+ArrowLeft'), false)).toBe('Ctrl+Alt+←');
    expect(formatChord(parseCanonicalChord('F3'), false)).toBe('F3');
    expect(formatChord(null, true)).toBe('');
  });

  it('extracts chords from DOM events, ignoring modifier-only presses', () => {
    expect(
      chordFromEvent({ key: 'Meta', code: 'MetaLeft', ctrlKey: false, altKey: false, shiftKey: false, metaKey: true })
    ).toBeNull();
    expect(
      chordFromEvent({ key: 'k', code: 'KeyK', ctrlKey: false, altKey: false, shiftKey: false, metaKey: true })
    ).toMatchObject({ code: 'KeyK', meta: true });
    // Non-Latin layout falls back to physical code.
    expect(
      chordFromEvent({ key: 'л', code: 'KeyK', ctrlKey: true, altKey: false, shiftKey: false, metaKey: false })
    ).toMatchObject({ code: 'KeyK', ctrl: true });
  });
});

describe('shortcuts.logic — matching & non-Latin fallback', () => {
  it('matches Latin letters, AZERTY remapping, and non-Latin fallback safely', () => {
    const cmdW = parseCanonicalChord('Meta+KeyW')!;
    expect(matchesChord({ key: 'w', code: 'KeyW', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false }, cmdW)).toBe(true);
    // AZERTY W on physical KeyZ
    expect(matchesChord({ key: 'w', code: 'KeyZ', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false }, cmdW)).toBe(true);
    // Greek ς on physical KeyW
    expect(matchesChord({ key: '\u03c2', code: 'KeyW', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false }, cmdW)).toBe(true);
    // AZERTY Z on physical KeyW must NOT match ⌘W
    expect(matchesChord({ key: 'z', code: 'KeyW', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false }, cmdW)).toBe(false);
  });
});

describe('shortcuts.logic — default registry & menu.rs alignment', () => {
  it('has zero conflicts among defaults on both macOS and other platforms', () => {
    for (const mac of [true, false]) {
      const resolved = resolveShortcuts({}, mac);
      const { droppedConflicts } = normalizeOverrides({}, mac);
      expect(droppedConflicts).toEqual([]);
      for (const def of SHORTCUT_REGISTRY) {
        const chord = resolved[def.id];
        if (!chord) continue;
        const res = checkShortcutConflict(def.id, chord, resolved, mac);
        expect(['ok', 'warning']).toContain(res.kind);
      }
    }
  });

  it('keeps TAURI_MENU_RESERVED lists in sync with crates/myssh-gui/src/menu.rs', () => {
    const menuRs = readFileSync(resolve(process.cwd(), '../src/menu.rs'), 'utf8');
    const accels = [...menuRs.matchAll(/Some\("([^"]+)"\)/g)].map((m) => m[1]);
    expect(accels).toContain('CmdOrCtrl+Q');
    expect(accels).toContain('CmdOrCtrl+Shift+W');
    expect(TAURI_MENU_RESERVED_MAC).toEqual(['Meta+KeyQ', 'Shift+Meta+KeyW']);
    expect(TAURI_MENU_RESERVED_OTHER).toEqual(['Ctrl+KeyQ', 'Ctrl+Shift+KeyW']);
  });
});

describe('shortcuts.logic — 3-tier conflict detection', () => {
  it('blocks Escape, system/menu reserved chords, and bare keys outside dashboard', () => {
    const resolvedMac = resolveShortcuts({}, true);
    expect(checkShortcutConflict('sidebar.toggle', parseCanonicalChord('Escape')!, resolvedMac, true)).toEqual({
      kind: 'error',
      reason: 'reserved_escape'
    });
    expect(checkShortcutConflict('sidebar.toggle', parseCanonicalChord('Meta+KeyQ')!, resolvedMac, true)).toEqual({
      kind: 'error',
      reason: 'reserved_system'
    });
    expect(checkShortcutConflict('sidebar.toggle', parseCanonicalChord('Meta+KeyC')!, resolvedMac, true)).toEqual({
      kind: 'error',
      reason: 'reserved_system'
    });
    expect(checkShortcutConflict('sidebar.toggle', parseCanonicalChord('KeyX')!, resolvedMac, true)).toEqual({
      kind: 'error',
      reason: 'bare_key_disallowed'
    });
    // Dashboard allows bare keys.
    expect(checkShortcutConflict('dashboard.refresh', parseCanonicalChord('KeyX')!, resolvedMac, true)).toEqual({
      kind: 'ok'
    });
    // Function keys are allowed bare even outside dashboard.
    expect(checkShortcutConflict('terminal.searchNext', parseCanonicalChord('F4')!, resolvedMac, true)).toEqual({
      kind: 'ok'
    });
  });

  it('detects overlapping-scope conflicts and allows mutually exclusive scopes to share keys', () => {
    expect(scopesOverlap('global', 'terminal')).toBe(true);
    expect(scopesOverlap('terminal', 'editor')).toBe(false);
    expect(scopesOverlap('terminal', 'dashboard')).toBe(false);

    const resolvedMac = resolveShortcuts({}, true);
    // sidebar.toggle (global) colliding with palette.toggle (global)
    expect(checkShortcutConflict('sidebar.toggle', parseCanonicalChord('Meta+KeyK')!, resolvedMac, true)).toEqual({
      kind: 'conflict',
      conflicts: ['palette.toggle'],
      canSwap: true
    });
    // editor.find and terminal.search both use Meta+KeyF on macOS without conflict
    expect(checkShortcutConflict('editor.find', parseCanonicalChord('Meta+KeyF')!, resolvedMac, true)).toEqual({
      kind: 'ok'
    });
  });

  it('warns on bare Ctrl+<letter/punctuation> shell control chords in global/terminal scopes', () => {
    const resolvedOther = resolveShortcuts({}, false);
    const res = checkShortcutConflict('terminal.search', parseCanonicalChord('Ctrl+KeyR')!, resolvedOther, false);
    expect(res.kind).toBe('warning');
    if (res.kind === 'warning') {
      expect(res.reason).toBe('shell_control_chord');
      expect(res.shellHint).toContain('^R');
    }
  });
});

describe('shortcuts.logic — applyShortcutChange & startup normalization', () => {
  it('supports replace (steal & clear) and swap modes', () => {
    const replaced = applyShortcutChange(
      {},
      'sidebar.toggle',
      parseCanonicalChord('Meta+KeyK'),
      true,
      'replace'
    );
    expect(replaced).toEqual({
      'sidebar.toggle': 'Meta+KeyK',
      'palette.toggle': null
    });

    const swapped = applyShortcutChange(
      {},
      'sidebar.toggle',
      parseCanonicalChord('Meta+KeyK'),
      true,
      'swap'
    );
    expect(swapped).toEqual({
      'sidebar.toggle': 'Meta+KeyK',
      'palette.toggle': 'Meta+KeyB'
    });
  });

  it('drops invalid entries and resolves hand-edited duplicate conflicts with keep-first', () => {
    const { overrides, droppedConflicts } = normalizeOverrides(
      {
        'palette.toggle': 'Meta+KeyJ',
        'sidebar.toggle': 'Meta+KeyJ', // duplicates palette.toggle
        'streamer.toggle': 'Meta+KeyQ', // reserved -> dropped back to default
        'nonexistent.id': 'Meta+KeyP'
      },
      true
    );
    expect(overrides['palette.toggle']).toBe('Meta+KeyJ');
    expect(overrides['sidebar.toggle']).toBeNull();
    expect(overrides['streamer.toggle']).toBeUndefined();
    expect(droppedConflicts).toEqual(['sidebar.toggle']);
  });
});
