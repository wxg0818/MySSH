import { readLocalPreference } from '$lib/stores/localPreferences';
import { get, writable } from 'svelte/store';
import { isMac } from '$lib/platform';
import { matchesShortcut } from './shortcuts';
import type { DashboardLayout } from './dashboardView';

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

/** The manual sidebar-collapse chord (default ⌘B / Ctrl+B). */
export function isCollapseChord(e: KeyboardEvent): boolean {
  return matchesShortcut(e, 'sidebar.toggle');
}

/** The command-palette chord (default ⌘K / Ctrl+K). */
export function isPaletteChord(e: KeyboardEvent): boolean {
  return matchesShortcut(e, 'palette.toggle');
}

/** The close-tab chord (default ⌘W on macOS, unset elsewhere unless customized). */
export function isCloseTabChord(e: KeyboardEvent): boolean {
  return matchesShortcut(e, 'tab.close');
}

/** The streamer-mode chord (default ⌘⇧S / Ctrl+Shift+S). */
export function isStreamerChord(e: KeyboardEvent): boolean {
  return matchesShortcut(e, 'streamer.toggle');
}

export const streamerChordLabel = isMac ? '⌘⇧S' : 'Ctrl+Shift+S';

/** Multi-terminal sync input toggle chord (default ⌘⇧Y / Ctrl+Shift+Y). */
export function isSyncChord(e: KeyboardEvent): boolean {
  return matchesShortcut(e, 'sync.toggle');
}

export const syncChordLabel = isMac ? '⌘⇧Y' : 'Ctrl+Shift+Y';

/** Moves focus to the previous (-1) or next (1) pane of a split. */
export function paneCycleStep(e: KeyboardEvent): -1 | 0 | 1 {
  if (matchesShortcut(e, 'pane.prev')) return -1;
  if (matchesShortcut(e, 'pane.next')) return 1;
  return 0;
}

export const paneCycleLabel = isMac ? '⌘[ / ⌘]' : 'Ctrl+Alt+← / →';

/** The metric-refresh hotkey (default `r`). */
export function isRefreshHotkey(e: KeyboardEvent): boolean {
  return matchesShortcut(e, 'dashboard.refresh');
}

/** The group-by-tag hotkey (default `g`). */
export function isGroupHotkey(e: KeyboardEvent): boolean {
  return matchesShortcut(e, 'dashboard.group');
}

/** Dashboard layout-mode hotkeys (default `1` card, `2` icon, `3` list). */
export function dashboardLayoutHotkey(e: KeyboardEvent): DashboardLayout | null {
  if (matchesShortcut(e, 'dashboard.layoutCard')) return 'card';
  if (matchesShortcut(e, 'dashboard.layoutIcon')) return 'icon';
  if (matchesShortcut(e, 'dashboard.layoutList')) return 'list';
  return null;
}
