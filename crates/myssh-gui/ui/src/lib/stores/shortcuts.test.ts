// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { get } from 'svelte/store';
import { parseCanonicalChord } from './shortcuts.logic';

const backend = { get: vi.fn(), set: vi.fn(), save: vi.fn() };
vi.mock('@tauri-apps/plugin-store', () => ({ load: vi.fn(async () => backend) }));

async function fresh() {
  vi.resetModules();
  const [mod, { dialogs }, { palette }] = await Promise.all([
    import('./shortcuts'),
    import('./dialogs'),
    import('./palette')
  ]);
  dialogs.set([]);
  palette.close();
  return { mod, dialogs, palette };
}

describe('shortcuts store — persistence & mutations', () => {
  beforeEach(() => {
    localStorage.clear();
    backend.get.mockReset();
    backend.set.mockReset().mockResolvedValue(undefined);
    backend.save.mockReset().mockResolvedValue(undefined);
  });

  it('persists overrides atomically to localStorage and tauri-plugin-store', async () => {
    const { mod } = await fresh();
    mod.shortcuts.set('sidebar.toggle', parseCanonicalChord('Ctrl+Shift+KeyB')!);
    expect(JSON.parse(localStorage.getItem('myssh-shortcuts')!)).toEqual({
      'sidebar.toggle': 'Ctrl+Shift+KeyB'
    });
    await vi.waitFor(() => {
      expect(backend.set).toHaveBeenCalledWith('shortcuts', {
        'sidebar.toggle': 'Ctrl+Shift+KeyB'
      });
      expect(backend.save).toHaveBeenCalled();
    });
  });

  it('supports replace, swap, clear, reset, and resetAll', async () => {
    const { mod } = await fresh();
    const altChord = parseCanonicalChord('Ctrl+Alt+KeyJ')!;
    const altChord2 = parseCanonicalChord('Ctrl+Alt+KeyL')!;

    mod.shortcuts.set('sidebar.toggle', altChord);
    mod.shortcuts.set('streamer.toggle', altChord2);
    // Swap sidebar.toggle and streamer.toggle
    mod.shortcuts.set('sidebar.toggle', altChord2, 'swap');
    expect(get(mod.resolvedShortcuts)['sidebar.toggle']?.code).toBe('KeyL');
    expect(get(mod.resolvedShortcuts)['streamer.toggle']?.code).toBe('KeyJ');

    // Replace clears the conflicting slot
    mod.shortcuts.set('sidebar.toggle', altChord, 'replace');
    expect(get(mod.resolvedShortcuts)['sidebar.toggle']?.code).toBe('KeyJ');
    expect(get(mod.resolvedShortcuts)['streamer.toggle']).toBeNull();

    // Clear and resetAll
    mod.shortcuts.clear('sidebar.toggle');
    expect(get(mod.resolvedShortcuts)['sidebar.toggle']).toBeNull();
    mod.shortcuts.resetAll();
    expect(get(mod.shortcuts)).toEqual({});
  });

  it('suppresses all matches while shortcutRecording is true', async () => {
    const { mod } = await fresh();
    const chord = get(mod.resolvedShortcuts)['palette.toggle']!;
    const ev = new KeyboardEvent('keydown', {
      key: chord.key,
      code: chord.code,
      ctrlKey: chord.ctrl,
      metaKey: chord.meta,
      shiftKey: chord.shift,
      altKey: chord.alt
    });
    expect(mod.matchesShortcut(ev, 'palette.toggle')).toBe(true);
    mod.shortcutRecording.set(true);
    expect(mod.matchesShortcut(ev, 'palette.toggle')).toBe(false);
    mod.shortcutRecording.set(false);
    expect(mod.matchesShortcut(ev, 'palette.toggle')).toBe(true);
  });

  it('enforces allowWhenBlocked via unified isKeyboardFree()', async () => {
    const { mod, dialogs } = await fresh();
    const paletteChord = get(mod.resolvedShortcuts)['palette.toggle']!;
    const paletteEv = new KeyboardEvent('keydown', {
      key: paletteChord.key,
      code: paletteChord.code,
      ctrlKey: paletteChord.ctrl,
      metaKey: paletteChord.meta
    });
    const dashEv = new KeyboardEvent('keydown', { key: '1', code: 'Digit1' });

    // Free keyboard: both match.
    expect(mod.matchesShortcut(paletteEv, 'palette.toggle')).toBe(true);
    expect(mod.matchesShortcut(dashEv, 'dashboard.layoutCard')).toBe(true);

    // Dialog open: palette.toggle (allowWhenBlocked: true) still matches, dashboard (false) blocked.
    const dlg = Symbol('dlg');
    dialogs.set([dlg]);
    expect(mod.isKeyboardFree()).toBe(false);
    expect(mod.matchesShortcut(paletteEv, 'palette.toggle')).toBe(true);
    expect(mod.matchesShortcut(dashEv, 'dashboard.layoutCard')).toBe(false);
    dialogs.set([]);
  });

  it('yields custom global shortcuts from terminal while respecting keyboardFree', async () => {
    const { mod, dialogs } = await fresh();
    const custom = parseCanonicalChord('Ctrl+Alt+KeyP')!;
    mod.shortcuts.set('streamer.toggle', custom);
    const ev = new KeyboardEvent('keydown', {
      key: 'p',
      code: 'KeyP',
      ctrlKey: true,
      altKey: true
    });
    expect(mod.shouldTerminalYieldGlobalShortcut(ev, false)).toBe(true);

    // When dialog is open, allowWhenBlocked: false (sync.toggle) does NOT yield as active shortcut.
    const syncChord = get(mod.resolvedShortcuts)['sync.toggle']!;
    const syncEv = new KeyboardEvent('keydown', {
      key: syncChord.key,
      code: syncChord.code,
      ctrlKey: syncChord.ctrl,
      metaKey: syncChord.meta,
      shiftKey: syncChord.shift
    });
    dialogs.set([Symbol('dlg')]);
    expect(mod.shouldTerminalYieldGlobalShortcut(syncEv, false)).toBe(false);
    expect(mod.shouldTerminalYieldGlobalShortcut(ev, false)).toBe(true);
    dialogs.set([]);
  });
});
