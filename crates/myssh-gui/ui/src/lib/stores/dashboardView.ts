import { readLocalPreference } from '$lib/stores/localPreferences';
import { writable } from 'svelte/store';

// Dashboard organisation prefs: grouping, folded sections, sort and the order cards were
// dragged into. Like the sidebar collapse (./ui.ts) they survive restarts: persisted
// canonically via tauri-plugin-store, mirrored to localStorage for first paint and for a
// plain browser (Playwright, vite preview).
const LOCAL_KEY = 'myssh-dashboard-view';
const STORE_FILE = 'settings.json';
const STORE_KEY = 'dashboardView';

/** How the dashboard displays hosts: detailed cards, Finder-style icons, or a dense list. */
export type DashboardLayout = 'card' | 'icon' | 'list';

/** How the dashboard orders cards: custom drag order, name, status, latency, or OS. */
export type CardSort = 'custom' | 'name' | 'status' | 'latency' | 'os';

export type SortDirection = 'asc' | 'desc';

export const DEFAULT_ICON_SIZE = 45;

interface DashboardView {
  /** Presentation mode; defaults to `card` for backward compatibility. */
  layout: DashboardLayout;
  /** Icon-view zoom slider value (0..100). */
  iconSize: number;
  /** Split the grid into one section per first tag. */
  groupByTag: boolean;
  /** Folded sections by tag; '' is "Untagged", which no trimmed tag can be. */
  collapsed: string[];
  sort: CardSort;
  /** Ascending or descending for column/field sorts (`custom` ignores direction). */
  sortDir: SortDirection;
  /** Hosts in the custom order, as `orderKeys` names them. */
  order: string[];
}

const LAYOUTS: readonly DashboardLayout[] = ['card', 'icon', 'list'];
const SORTS: readonly CardSort[] = ['custom', 'name', 'status', 'latency', 'os'];
const DIRS: readonly SortDirection[] = ['asc', 'desc'];

const clampIconSize = (v: unknown): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.round(Math.min(100, Math.max(0, v))) : DEFAULT_ICON_SIZE;

const strings = (v: unknown): string[] =>
  Array.isArray(v) ? [...new Set(v.filter((s): s is string => typeof s === 'string'))] : [];

/** Coerce an untrusted persisted value into a valid view, falling back per field. */
function parseView(raw: unknown): DashboardView {
  const v = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  return {
    layout: LAYOUTS.find((l) => l === v.layout) ?? 'card',
    iconSize: clampIconSize(v.iconSize),
    groupByTag: typeof v.groupByTag === 'boolean' ? v.groupByTag : false,
    collapsed: strings(v.collapsed),
    sort: SORTS.find((s) => s === v.sort) ?? 'custom',
    sortDir: DIRS.find((d) => d === v.sortDir) ?? 'asc',
    order: strings(v.order)
  };
}

function mirroredView(): DashboardView {
  try {
    const raw = readLocalPreference(LOCAL_KEY);
    return parseView(raw ? JSON.parse(raw) : null);
  } catch {
    return parseView(null); // localStorage unavailable or corrupt: defaults.
  }
}

function mirrorLocal(view: DashboardView): void {
  try {
    localStorage.setItem(LOCAL_KEY, JSON.stringify(view));
  } catch {
    // localStorage unavailable (hardened webview): the store copy is canonical.
  }
}

async function persistStore(view: DashboardView): Promise<void> {
  try {
    const { load } = await import('@tauri-apps/plugin-store');
    const store = await load(STORE_FILE);
    await store.set(STORE_KEY, view);
    await store.save();
  } catch {
    // Not under Tauri (tests, vite preview): the localStorage mirror suffices.
  }
}

function createDashboardView() {
  const initial = mirroredView();
  const { subscribe, set: setStore } = writable<DashboardView>(initial);
  let current = initial;
  let interacted = false;

  // `user` marks a deliberate change: it writes the canonical store and blocks a late
  // hydrate from reverting it.
  function apply(view: DashboardView, user: boolean): void {
    current = view;
    setStore(view);
    mirrorLocal(view);
    if (user) {
      interacted = true;
      void persistStore(view);
    }
  }

  return {
    subscribe,
    setLayout: (layout: DashboardLayout) => apply({ ...current, layout }, true),
    setIconSize: (iconSize: number) => apply({ ...current, iconSize: clampIconSize(iconSize) }, true),
    toggleGroupByTag: () => apply({ ...current, groupByTag: !current.groupByTag }, true),
    /** Fold or unfold a section. */
    toggleCollapsed: (key: string) =>
      apply(
        {
          ...current,
          collapsed: current.collapsed.includes(key)
            ? current.collapsed.filter((k) => k !== key)
            : [...current.collapsed, key]
        },
        true
      ),
    setSort: (sort: CardSort) => apply({ ...current, sort, sortDir: 'asc' }, true),
    /** Toggle sort on a list column: clicking the active column flips asc/desc. */
    toggleColumnSort: (sort: Exclude<CardSort, 'custom'>) =>
      apply(
        {
          ...current,
          sort,
          sortDir: current.sort === sort && current.sortDir === 'asc' ? 'desc' : 'asc'
        },
        true
      ),
    /** Store a custom order, which is then what the dashboard shows. */
    setOrder: (order: string[]) => apply({ ...current, sort: 'custom', sortDir: 'asc', order }, true),
    /** Reconcile with the canonical tauri-plugin-store value (called from the layout's onMount). */
    async hydrate(): Promise<void> {
      try {
        const { load } = await import('@tauri-apps/plugin-store');
        const store = await load(STORE_FILE);
        const saved = await store.get<unknown>(STORE_KEY);
        if (!interacted && saved !== undefined) apply(parseView(saved), false);
      } catch {
        // Store unreachable: keep the mirrored value.
      }
    }
  };
}

export const dashboardView = createDashboardView();
