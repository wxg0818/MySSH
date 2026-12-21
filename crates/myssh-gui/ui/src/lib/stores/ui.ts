import { readLocalPreference } from '$lib/stores/localPreferences';
import { get, writable } from 'svelte/store';
import { dialogs } from './dialogs';
import { palette } from './palette';
import { isMac } from '$lib/platform';

// Sticky UI-chrome prefs (tech-gui.md §2, §3.5). Sidebar collapse is manual-only
// (header button or ⌘B) and must survive restarts: persist canonically via
// tauri-plugin-store, and mirror to localStorage so the SPA renders the right width
// on first paint — and so a plain browser (Playwright, vite preview) persists it
// too. This mirrors the theme store's persistence shape.
const LOCAL_KEY = 'myssh-sidebar-collapsed';
const STORE_FILE = 'settings.json';
const STORE_KEY = 'sidebarCollapsed';

function mirroredCollapsed(): boolean {
  try {
    return readLocalPreference(LOCAL_KEY) === 'true';
  } catch {
    return false; // localStorage unavailable: default to expanded.
  }
}

function mirrorLocal(collapsed: boolean): void {
  try {
    localStorage.setItem(LOCAL_KEY, String(collapsed));
  } catch {
    // localStorage unavailable (hardened webview): the store copy is canonical.
  }
}

async function persistStore(collapsed: boolean): Promise<void> {
  try {
    const { load } = await import('@tauri-apps/plugin-store');
    const store = await load(STORE_FILE);
    await store.set(STORE_KEY, collapsed);
    await store.save();
  } catch {
    // Not under Tauri (tests, vite preview): the localStorage mirror suffices.
  }
}

function createSidebarCollapsed() {
  const initial = mirroredCollapsed();
  const { subscribe, set: setStore } = writable<boolean>(initial);
  let current = initial;
  let interacted = false;

  // `user` marks a deliberate flip: it writes the canonical store and blocks a late
  // hydrate from reverting it. The localStorage mirror is refreshed either way so
  // the next boot reads the true width.
  function apply(collapsed: boolean, user: boolean): void {
    current = collapsed;
    setStore(collapsed);
    mirrorLocal(collapsed);
    if (user) {
      interacted = true;
      void persistStore(collapsed);
    }
  }

  return {
    subscribe,
    set: (collapsed: boolean) => apply(collapsed, true),
    toggle: () => apply(!current, true),
    /** Reconcile with the canonical tauri-plugin-store value once the Tauri API is
     *  reachable (called from the layout's onMount). */
    async hydrate(): Promise<void> {
      try {
        const { load } = await import('@tauri-apps/plugin-store');
        const store = await load(STORE_FILE);
        const saved = await store.get<boolean>(STORE_KEY);
        if (!interacted && typeof saved === 'boolean') apply(saved, false);
      } catch {
        // Store unreachable: keep the mirrored value.
      }
    }
  };
}

export const sidebarCollapsed = createSidebarCollapsed();

// A transient "zen mode" (tech-gui.md §6, M4's pane toolbar "全屏" button): hides
// Sidebar/SessionBar/StatusBar so the active pane's content fills the window.
// Unlike sidebarCollapsed this is never persisted — it mirrors streamerMode's
// in-session-only shape (a plain writable + toggle), since there's no reason to
// reopen the app already zoomed in on whatever pane happened to be focused last.
function createContentFullscreen() {
  const { subscribe, set } = writable<boolean>(false);
  return {
    subscribe,
    set,
    toggle(): void {
      set(!get({ subscribe }));
    }
  };
}

export const contentFullscreen = createContentFullscreen();

/** The workspace's own measured pixel size — the area panes actually render
 *  into, mirrored here from a `ResizeObserver` in `+page.svelte` (the only place
 *  holding the bound element) so `canSplitLeaf`'s pixel math
 *  (paneLayout.logic.ts, pane-size review 2026-12-02, Plan C's "A") is reachable
 *  from any component that needs to know whether a pane is still big enough to
 *  split — the pane toolbar, the tab's right-click menu — without threading the
 *  DOM measurement itself through every intermediate component. Starts at
 *  {0,0}; `canSplitLeaf` treats that as "not measured yet, don't block" rather
 *  than "no room at all" (its own pixel checks short-circuit to `true` until a
 *  real size lands). */
export const workspaceSize = writable<{ width: number; height: number }>({ width: 0, height: 0 });

/** The manual sidebar-collapse chord (tech-gui.md §2): ⌘B / Ctrl+B. Auto-repeat is
 *  ignored so a held chord is a single toggle (not an oscillation + write storm),
 *  Alt-composed variants are left for other bindings, and the global chord never
 *  fires while typing in an editable surface (command palette / host forms arrive
 *  in later stages). */
export function isCollapseChord(e: KeyboardEvent): boolean {
  if (e.repeat || e.altKey || e.isComposing) return false;
  if (!(e.metaKey || e.ctrlKey) || (e.key !== 'b' && e.key !== 'B')) return false;
  const t = e.target as HTMLElement | null;
  return !t?.isContentEditable && !/^(input|textarea|select)$/i.test(t?.tagName ?? '');
}

/** The command-palette chord (tech-gui.md §2): ⌘K / Ctrl+K. Unlike collapse it fires
 *  regardless of focus so the palette is reachable from anywhere (including its own
 *  input); auto-repeat and Alt-composed variants are still ignored. */
export function isPaletteChord(e: KeyboardEvent): boolean {
  if (e.repeat || e.altKey || e.isComposing) return false;
  return (e.metaKey || e.ctrlKey) && (e.key === 'k' || e.key === 'K');
}

/** The macOS close-tab chord: ⌘W. The app menu leaves it free; off macOS Ctrl+W stays
 *  the shell's delete-word. The physical key only when the layout names no ASCII
 *  character there: on AZERTY it is ⌘Z, on Dvorak ⌘, — but on Greek it is ⌘W. */
export function isCloseTabChord(e: KeyboardEvent): boolean {
  if (e.repeat || e.altKey || e.ctrlKey || e.shiftKey || e.isComposing || !e.metaKey) return false;
  return e.key === 'w' || e.key === 'W' || (e.code === 'KeyW' && !/^[\x21-\x7e]$/.test(e.key));
}

/** The streamer-mode chord: ⌘⇧S / Ctrl+Shift+S. It fires regardless of focus, like the
 *  palette's, so it hides addresses at once from wherever the user is. A non-Latin
 *  layout (or WebKitGTK naming no key) goes by the physical key. */
export function isStreamerChord(e: KeyboardEvent): boolean {
  if (e.repeat || e.altKey || e.isComposing || !e.shiftKey || !(e.metaKey || e.ctrlKey)) return false;
  return e.key === 's' || e.key === 'S' || (e.code === 'KeyS' && !/^[a-z]$/i.test(e.key));
}

export const streamerChordLabel = isMac ? '⌘⇧S' : 'Ctrl+Shift+S';

/** Multi-terminal sync input toggle chord: ⌘⇧Y on macOS, Ctrl+Shift+Y elsewhere
 *  (avoids Ctrl+Shift+I DevTools conflict). */
export function isSyncChord(e: KeyboardEvent): boolean {
  if (e.repeat || e.altKey || e.isComposing || !e.shiftKey || !(e.metaKey || e.ctrlKey)) return false;
  return e.key === 'y' || e.key === 'Y' || (e.code === 'KeyY' && !/^[a-z]$/i.test(e.key));
}

export const syncChordLabel = isMac ? '⌘⇧Y' : 'Ctrl+Shift+Y';

/** Moves focus to the previous (-1) or next (1) pane of a split (2026-12-11): ⌘[ / ⌘]
 *  on macOS, where ⌘ never reaches the shell; Ctrl+Alt+← / → elsewhere — not Ctrl+[,
 *  which a terminal reads as Esc. 0 for any other key. Held keys repeat on purpose. */
export function paneCycleStep(e: KeyboardEvent): -1 | 0 | 1 {
  if (e.isComposing || e.shiftKey) return 0;
  if (isMac) {
    if (!e.metaKey || e.ctrlKey || e.altKey) return 0;
    if (e.key === '[' || e.code === 'BracketLeft') return -1;
    if (e.key === ']' || e.code === 'BracketRight') return 1;
    return 0;
  }
  if (!e.ctrlKey || !e.altKey || e.metaKey) return 0;
  return e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
}

export const paneCycleLabel = isMac ? '⌘[ / ⌘]' : 'Ctrl+Alt+← / →';

/** A bare-letter dashboard hotkey (mirrors the TUI): no modifier, ignored while typing in
 *  an editable surface so it never eats a keystroke, and while any modal or the command
 *  palette is open so it never changes the view behind it. Terminal input is never
 *  disrupted because the dashboard — the only mounter of this listener — unmounts
 *  whenever a session is active (tech-gui.md §2). */
function isDashboardKey(e: KeyboardEvent, letter: string): boolean {
  if (e.repeat || e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return false;
  // Autofill fires keydown events without a key.
  if (e.key?.toLowerCase() !== letter || get(dialogs).length > 0 || get(palette).open) return false;
  const t = e.target as HTMLElement | null;
  return !t?.isContentEditable && !/^(input|textarea|select)$/i.test(t?.tagName ?? '');
}

/** The metric-refresh hotkey, the TUI's `r`. */
export function isRefreshHotkey(e: KeyboardEvent): boolean {
  return isDashboardKey(e, 'r');
}

/** The group-by-tag hotkey, the TUI's `g`. */
export function isGroupHotkey(e: KeyboardEvent): boolean {
  return isDashboardKey(e, 'g');
}
