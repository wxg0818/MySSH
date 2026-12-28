// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { get } from 'svelte/store';
import {
  dashboardLayoutHotkey,
  isCloseTabChord,
  isCollapseChord,
  isGroupHotkey,
  isPaletteChord,
  isRefreshHotkey,
  isStreamerChord,
  paneCycleStep
} from './ui';
import { isMac } from '$lib/platform';
import { dialogs } from './dialogs';
import { palette } from './palette';
import { shortcuts } from './shortcuts';
import { parseCanonicalChord } from './shortcuts.logic';

// Collapse persistence (tech-gui.md §2, §3.5). The canonical layer needs a fake
// Tauri store — Vitest has no runtime — and a fresh module per test isolates the
// singleton's `interacted` latch and the localStorage-seeded initial value.
const backend = { get: vi.fn(), set: vi.fn(), save: vi.fn() };
vi.mock('@tauri-apps/plugin-store', () => ({ load: vi.fn(async () => backend) }));

async function fresh() {
  vi.resetModules();
  return (await import('./ui')).sidebarCollapsed;
}

describe('sidebar collapse persistence', () => {
  beforeEach(() => {
    localStorage.clear();
    backend.get.mockReset();
    backend.set.mockReset().mockResolvedValue(undefined);
    backend.save.mockReset().mockResolvedValue(undefined);
  });

  it('mirrors a toggle to localStorage so the next boot paints the right width', async () => {
    const sidebarCollapsed = await fresh();
    sidebarCollapsed.toggle();
    expect(get(sidebarCollapsed)).toBe(true);
    expect(localStorage.getItem('myssh-sidebar-collapsed')).toBe('true');
  });

  it('initialises from the localStorage mirror', async () => {
    localStorage.setItem('myssh-sidebar-collapsed', 'true');
    const sidebarCollapsed = await fresh();
    expect(get(sidebarCollapsed)).toBe(true);
  });

  it('writes the canonical tauri-plugin-store on a user flip', async () => {
    const sidebarCollapsed = await fresh();
    sidebarCollapsed.set(true);
    await vi.waitFor(() => {
      expect(backend.set).toHaveBeenCalledWith('sidebarCollapsed', true);
      expect(backend.save).toHaveBeenCalled();
    });
  });

  it('hydrate applies the stored value and refreshes the mirror', async () => {
    backend.get.mockResolvedValue(true);
    const sidebarCollapsed = await fresh();
    await sidebarCollapsed.hydrate();
    expect(get(sidebarCollapsed)).toBe(true);
    // Mirror must be rewritten or the next boot script paints the stale width.
    expect(localStorage.getItem('myssh-sidebar-collapsed')).toBe('true');
  });

  it('hydrate does not clobber a fresh user toggle', async () => {
    backend.get.mockResolvedValue(false); // stale persisted value
    const sidebarCollapsed = await fresh();
    sidebarCollapsed.set(true); // user acts before the async hydrate resolves
    await sidebarCollapsed.hydrate();
    expect(get(sidebarCollapsed)).toBe(true);
  });
});

describe('collapse chord (⌘B / Ctrl+B)', () => {
  const mod = isMac ? { metaKey: true } : { ctrlKey: true };
  const chord = (init: KeyboardEventInit) => isCollapseChord(new KeyboardEvent('keydown', init));

  it('matches platform default (⌘B on macOS, Ctrl+B elsewhere, either case)', () => {
    expect(chord({ key: 'b', ...mod })).toBe(true);
    expect(chord({ key: 'B', ...mod })).toBe(true);
  });

  it('ignores auto-repeat so a held chord is a single toggle', () => {
    expect(chord({ key: 'b', ...mod, repeat: true })).toBe(false);
  });

  it('rejects Alt-composed, IME-composing, unmodified, and other keys', () => {
    expect(chord({ key: 'b', ...mod, altKey: true })).toBe(false);
    expect(chord({ key: 'b', ...mod, isComposing: true })).toBe(false);
    expect(chord({ key: 'b' })).toBe(false);
    expect(chord({ key: 'k', ...mod })).toBe(false);
  });

  it('does not fire while typing in an editable field', () => {
    const input = document.createElement('input');
    document.body.append(input);
    let matched = true;
    input.addEventListener('keydown', (e) => (matched = isCollapseChord(e)));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', ...mod, bubbles: true }));
    input.remove();
    expect(matched).toBe(false);
  });
});

describe('palette chord (⌘K / Ctrl+K)', () => {
  const mod = isMac ? { metaKey: true } : { ctrlKey: true };
  const chord = (init: KeyboardEventInit) => isPaletteChord(new KeyboardEvent('keydown', init));

  it('matches platform default (⌘K on macOS, Ctrl+K elsewhere, either case)', () => {
    expect(chord({ key: 'k', ...mod })).toBe(true);
    expect(chord({ key: 'K', ...mod })).toBe(true);
  });

  it('rejects auto-repeat, Alt-composed, IME-composing, unmodified, and other keys', () => {
    expect(chord({ key: 'k', ...mod, repeat: true })).toBe(false);
    expect(chord({ key: 'k', ...mod, altKey: true })).toBe(false);
    expect(chord({ key: 'k', ...mod, isComposing: true })).toBe(false);
    expect(chord({ key: 'k' })).toBe(false);
    expect(chord({ key: 'b', ...mod })).toBe(false);
  });

  it('fires even while typing in an input, unlike the collapse chord', () => {
    const input = document.createElement('input');
    document.body.append(input);
    let matched = false;
    input.addEventListener('keydown', (e) => (matched = isPaletteChord(e)));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ...mod, bubbles: true }));
    input.remove();
    expect(matched).toBe(true);
  });
});

describe('close-tab chord (⌘W)', () => {
  const chord = (init: KeyboardEventInit) => isCloseTabChord(new KeyboardEvent('keydown', init));

  it('matches ⌘W when bound (macOS default or user-customized), by key or by physical key', () => {
    if (!isMac) shortcuts.set('tab.close', parseCanonicalChord('Meta+KeyW')!);
    try {
      expect(chord({ key: 'w', metaKey: true })).toBe(true);
      expect(chord({ key: 'W', metaKey: true })).toBe(true);
      // AZERTY puts W where QWERTY has Z.
      expect(chord({ key: 'w', code: 'KeyZ', metaKey: true })).toBe(true);
      // A Greek layout names the key ς.
      expect(chord({ key: '\u03c2', code: 'KeyW', metaKey: true })).toBe(true);
    } finally {
      shortcuts.reset('tab.close');
    }
  });

  it('leaves the W key to a Latin layout that puts another character there', () => {
    expect(chord({ key: 'z', code: 'KeyW', metaKey: true })).toBe(false); // AZERTY ⌘Z
    expect(chord({ key: ',', code: 'KeyW', metaKey: true })).toBe(false); // Dvorak ⌘,
  });

  it('leaves Ctrl+W to the shell, ⌘⇧W to the window, and a held chord at one tab', () => {
    expect(chord({ key: 'w', ctrlKey: true })).toBe(false);
    expect(chord({ key: 'w', metaKey: true, shiftKey: true })).toBe(false);
    expect(chord({ key: 'w', metaKey: true, altKey: true })).toBe(false);
    expect(chord({ key: 'w', metaKey: true, repeat: true })).toBe(false);
    expect(chord({ key: 'w' })).toBe(false);
  });
});

describe('streamer chord (⌘⇧S / Ctrl+Shift+S)', () => {
  const mod = isMac ? { metaKey: true } : { ctrlKey: true };
  const chord = (init: KeyboardEventInit) => isStreamerChord(new KeyboardEvent('keydown', init));

  it('matches platform default (⌘⇧S on macOS, Ctrl+Shift+S elsewhere, either case)', () => {
    expect(chord({ key: 'S', code: 'KeyS', ...mod, shiftKey: true })).toBe(true);
    expect(chord({ key: 's', code: 'KeyS', ...mod, shiftKey: true })).toBe(true);
  });

  it('goes by the physical key under a non-Latin layout, but not for another Latin letter', () => {
    expect(chord({ key: 'Σ', code: 'KeyS', ...mod, shiftKey: true })).toBe(true);
    expect(chord({ key: 'Unidentified', code: 'KeyS', ...mod, shiftKey: true })).toBe(true);
    expect(chord({ key: 'O', code: 'KeyS', ...mod, shiftKey: true })).toBe(false); // Dvorak
  });

  it('rejects auto-repeat, Alt, IME composing, a missing Shift or modifier, and other keys', () => {
    expect(chord({ key: 'S', ...mod, shiftKey: true, repeat: true })).toBe(false);
    expect(chord({ key: 'S', ...mod, shiftKey: true, altKey: true })).toBe(false);
    expect(chord({ key: 'S', ...mod, shiftKey: true, isComposing: true })).toBe(false);
    expect(chord({ key: 's', ...mod })).toBe(false);
    expect(chord({ key: 'S', shiftKey: true })).toBe(false);
    expect(chord({ key: 'K', ...mod, shiftKey: true })).toBe(false);
  });

  it('fires even while typing in an input', () => {
    const input = document.createElement('input');
    document.body.append(input);
    let matched = false;
    input.addEventListener('keydown', (e) => (matched = isStreamerChord(e)));
    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'S', ...mod, shiftKey: true, bubbles: true })
    );
    input.remove();
    expect(matched).toBe(true);
  });
});

describe('refresh hotkey (r)', () => {
  const hot = (init: KeyboardEventInit) => isRefreshHotkey(new KeyboardEvent('keydown', init));

  it('matches a bare r/R with no modifier', () => {
    expect(hot({ key: 'r' })).toBe(true);
    expect(hot({ key: 'R' })).toBe(true);
  });

  it('rejects any modifier, auto-repeat, IME composing, and other keys', () => {
    expect(hot({ key: 'r', metaKey: true })).toBe(false);
    expect(hot({ key: 'r', ctrlKey: true })).toBe(false);
    expect(hot({ key: 'r', altKey: true })).toBe(false);
    expect(hot({ key: 'r', repeat: true })).toBe(false);
    expect(hot({ key: 'r', isComposing: true })).toBe(false);
    expect(hot({ key: 's' })).toBe(false);
  });

  it('does not fire while typing in an editable field (never eats a keystroke)', () => {
    const input = document.createElement('input');
    document.body.append(input);
    let matched = true;
    input.addEventListener('keydown', (e) => (matched = isRefreshHotkey(e)));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', bubbles: true }));
    input.remove();
    expect(matched).toBe(false);
  });
});

describe('group hotkey (g)', () => {
  const hot = (init: KeyboardEventInit) => isGroupHotkey(new KeyboardEvent('keydown', init));

  it('matches a bare g/G and rejects modifiers, repeat and other keys', () => {
    expect(hot({ key: 'g' })).toBe(true);
    expect(hot({ key: 'G' })).toBe(true);
    expect(hot({ key: 'g', ctrlKey: true })).toBe(false);
    expect(hot({ key: 'g', repeat: true })).toBe(false);
    expect(hot({ key: 'r' })).toBe(false);
  });

  it('ignores a keydown without a key, as autofill sends', () => {
    expect(isGroupHotkey(new Event('keydown') as KeyboardEvent)).toBe(false);
  });

  it('does not fire while typing in an editable field', () => {
    const input = document.createElement('input');
    document.body.append(input);
    let matched = true;
    input.addEventListener('keydown', (e) => (matched = isGroupHotkey(e)));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'g', bubbles: true }));
    input.remove();
    expect(matched).toBe(false);
  });
});

describe('dashboard hotkeys under a modal', () => {
  it('ignore r, g and layout keys while any dialog is open', () => {
    const id = Symbol('dialog');
    dialogs.set([id]);
    try {
      expect(isRefreshHotkey(new KeyboardEvent('keydown', { key: 'r' }))).toBe(false);
      expect(isGroupHotkey(new KeyboardEvent('keydown', { key: 'g' }))).toBe(false);
      expect(dashboardLayoutHotkey(new KeyboardEvent('keydown', { key: '2' }))).toBeNull();
    } finally {
      dialogs.set([]);
    }
    expect(isGroupHotkey(new KeyboardEvent('keydown', { key: 'g' }))).toBe(true);
    expect(dashboardLayoutHotkey(new KeyboardEvent('keydown', { key: '1' }))).toBe('card');
    expect(dashboardLayoutHotkey(new KeyboardEvent('keydown', { key: '2' }))).toBe('icon');
    expect(dashboardLayoutHotkey(new KeyboardEvent('keydown', { key: '3' }))).toBe('list');
    expect(dashboardLayoutHotkey(new KeyboardEvent('keydown', { key: '2', shiftKey: true }))).toBeNull();
    expect(dashboardLayoutHotkey(new KeyboardEvent('keydown', { key: '2', ctrlKey: true }))).toBeNull();
  });

  it('ignore r and g while the command palette is open', () => {
    palette.open();
    try {
      expect(isRefreshHotkey(new KeyboardEvent('keydown', { key: 'r' }))).toBe(false);
      expect(isGroupHotkey(new KeyboardEvent('keydown', { key: 'g' }))).toBe(false);
    } finally {
      palette.close();
    }
    expect(isGroupHotkey(new KeyboardEvent('keydown', { key: 'g' }))).toBe(true);
  });
});

// The split pane-cycle chord (2026-12-11): ⌘[ / ⌘] on macOS, Ctrl+Alt+←/→ elsewhere —
// never Ctrl+[, which a terminal reads as Esc.
describe('paneCycleStep', () => {
  const key = (init: KeyboardEventInit) => new KeyboardEvent('keydown', init);
  it('maps the platform chord to -1 / 1 and anything else to 0', () => {
    if (isMac) {
      expect(paneCycleStep(key({ key: '[', code: 'BracketLeft', metaKey: true }))).toBe(-1);
      expect(paneCycleStep(key({ key: ']', code: 'BracketRight', metaKey: true }))).toBe(1);
      expect(paneCycleStep(key({ key: ']', metaKey: true, shiftKey: true }))).toBe(0);
    } else {
      expect(paneCycleStep(key({ key: 'ArrowLeft', ctrlKey: true, altKey: true }))).toBe(-1);
      expect(paneCycleStep(key({ key: 'ArrowRight', ctrlKey: true, altKey: true }))).toBe(1);
      expect(paneCycleStep(key({ key: 'ArrowRight', ctrlKey: true }))).toBe(0);
    }
    expect(paneCycleStep(key({ key: '[', code: 'BracketLeft', ctrlKey: true }))).toBe(0);
    expect(paneCycleStep(key({ key: 'ArrowLeft' }))).toBe(0);
  });
});
