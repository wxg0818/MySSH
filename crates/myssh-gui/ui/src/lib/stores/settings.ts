import { readLocalPreference } from '$lib/stores/localPreferences';
import { writable } from 'svelte/store';

// The metric auto-refresh interval, in seconds (tech-gui.md §4.3). A UI preference —
// persisted via tauri-plugin-store with a localStorage mirror, exactly like the sidebar
// collapse / theme (§4.2, "UI prefs use tauri-plugin-store directly, no bespoke Rust
// command"). The frontend drives an immediate `refresh_metrics` on this cadence; the
// backend keeps its own baseline poll, so this is a floor on how *fresh* the dashboard
// stays, not a throttle.
const LOCAL_KEY = 'myssh-refresh-interval';
const STORE_FILE = 'settings.json';
const STORE_KEY = 'refreshInterval';

/** The intervals the settings screen offers, in seconds. */
export const REFRESH_OPTIONS = [10, 30, 60, 120, 300] as const;
const DEFAULT = 30;

/** Coerce any stored/typed value to a sane positive interval (seconds). */
export function clampInterval(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) && n >= 1 ? Math.round(n) : DEFAULT;
}

function mirrored(): number {
  try {
    const raw = readLocalPreference(LOCAL_KEY);
    return raw == null ? DEFAULT : clampInterval(raw);
  } catch {
    return DEFAULT;
  }
}

function mirrorLocal(seconds: number): void {
  try {
    localStorage.setItem(LOCAL_KEY, String(seconds));
  } catch {
    // localStorage unavailable (hardened webview): the store copy is canonical.
  }
}

async function persistStore(seconds: number): Promise<void> {
  try {
    const { load } = await import('@tauri-apps/plugin-store');
    const store = await load(STORE_FILE);
    await store.set(STORE_KEY, seconds);
    await store.save();
  } catch {
    // Not under Tauri (tests, vite preview): the localStorage mirror suffices.
  }
}

function createRefreshInterval() {
  const initial = mirrored();
  const { subscribe, set: setStore } = writable<number>(initial);
  let current = initial;
  let interacted = false;

  function apply(seconds: number, user: boolean): void {
    const value = clampInterval(seconds);
    current = value;
    setStore(value);
    mirrorLocal(value);
    if (user) {
      interacted = true;
      void persistStore(value);
    }
  }

  return {
    subscribe,
    set: (seconds: number) => apply(seconds, true),
    /** Reconcile with the canonical tauri-plugin-store value once Tauri is reachable. */
    async hydrate(): Promise<void> {
      try {
        const { load } = await import('@tauri-apps/plugin-store');
        const store = await load(STORE_FILE);
        const saved = await store.get<number>(STORE_KEY);
        if (!interacted && typeof saved === 'number') apply(saved, false);
      } catch {
        // Store unreachable: keep the mirrored value.
      }
    }
  };
}

export const refreshInterval = createRefreshInterval();

/** Drive `refresh` on the current interval, re-arming whenever the interval changes.
 *  Returns a disposer. Kept free of the ipc layer so it stays unit-testable — the
 *  layout passes in the actual `refresh_metrics` call. */
export function driveMetricsRefresh(
  refresh: () => void,
  setInterval_: typeof setInterval = setInterval,
  clearInterval_: typeof clearInterval = clearInterval
): () => void {
  let timer: ReturnType<typeof setInterval> | undefined;
  const unsub = refreshInterval.subscribe((seconds) => {
    if (timer !== undefined) clearInterval_(timer);
    timer = setInterval_(refresh, clampInterval(seconds) * 1000);
  });
  return () => {
    unsub();
    if (timer !== undefined) clearInterval_(timer);
  };
}

// The pane-split count limit (pane-size review, 2026-12-02 follow-up): how many
// times one tab group may be split, in total, regardless of direction or which
// pane the split started from. Panes form a binary tree (paneLayout.logic.ts), so
// a group with N leaves has had exactly N-1 splits — there is no separate counter
// to maintain; `canSplitLeaf` compares `totalLeaves - 1` against this directly.
// Persisted the same way as `refreshInterval` above: tauri-plugin-store canonical,
// localStorage mirror for first paint and non-Tauri environments (tests, vite
// preview). A user who wants deeper splits raises this in Settings rather than
// hitting a silent, unexplained wall — the earlier pixel-size backstop
// (MIN_PANE_WIDTH_PX/MIN_PANE_HEIGHT_PX in paneLayout.logic.ts) stays in place
// underneath this as a sanity floor, since even a group within this count can
// still be too small to use on a genuinely small window.
const SPLIT_LOCAL_KEY = 'myssh-max-splits';
const SPLIT_STORE_KEY = 'maxSplits';

/** The range the settings screen's wheel picker (2026-12-02 follow-up) scrolls
 *  through — every integer, not a sparse list, since a swipe/scroll picker reads
 *  through its values in sequence the way the old segmented buttons' discrete
 *  [1,2,3,4,6] set didn't need to. 2 is the default — enough for a basic
 *  side-by-side layout without inviting the runaway-subdivision case the
 *  2026-12-02 screenshot showed (a column split repeatedly into slivers).
 *  Narrowed to 1-5 (2026-12-02 follow-up #2, explicit user request) — no
 *  longer mirroring `MAX_PANES` (paneLayout.logic.ts): that constant remains
 *  a wholly separate, independent hard backstop (`canSplitLeaf`'s fallback
 *  default parameter, used only where a caller hasn't threaded this setting
 *  through), decoupled from whatever range this picker happens to expose. A
 *  value above 5 can still reach here from a pre-existing `settings.json`
 *  written before this change; `clampMaxSplits` folds it down to 5 rather
 *  than erroring, same as any other out-of-range persisted value. */
export const MAX_SPLITS_MIN = 1;
export const MAX_SPLITS_MAX = 5;
const SPLIT_DEFAULT = 2;

/** Coerce any stored/typed value to a sane split count. */
export function clampMaxSplits(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) && n >= MAX_SPLITS_MIN ? Math.min(MAX_SPLITS_MAX, Math.round(n)) : SPLIT_DEFAULT;
}

function mirroredMaxSplits(): number {
  try {
    const raw = readLocalPreference(SPLIT_LOCAL_KEY);
    return raw == null ? SPLIT_DEFAULT : clampMaxSplits(raw);
  } catch {
    return SPLIT_DEFAULT;
  }
}

function createMaxSplits() {
  const initial = mirroredMaxSplits();
  const { subscribe, set: setStore } = writable<number>(initial);
  let interacted = false;

  function apply(value: number, user: boolean): void {
    const clamped = clampMaxSplits(value);
    setStore(clamped);
    try {
      localStorage.setItem(SPLIT_LOCAL_KEY, String(clamped));
    } catch {
      // localStorage unavailable (hardened webview): the store copy is canonical.
    }
    if (user) {
      interacted = true;
      void (async () => {
        try {
          const { load } = await import('@tauri-apps/plugin-store');
          const store = await load(STORE_FILE);
          await store.set(SPLIT_STORE_KEY, clamped);
          await store.save();
        } catch {
          // Not under Tauri (tests, vite preview): the localStorage mirror suffices.
        }
      })();
    }
  }

  return {
    subscribe,
    set: (value: number) => apply(value, true),
    /** Reconcile with the canonical tauri-plugin-store value once Tauri is reachable. */
    async hydrate(): Promise<void> {
      try {
        const { load } = await import('@tauri-apps/plugin-store');
        const store = await load(STORE_FILE);
        const saved = await store.get<number>(SPLIT_STORE_KEY);
        if (!interacted && typeof saved === 'number') apply(saved, false);
      } catch {
        // Store unreachable: keep the mirrored value.
      }
    }
  };
}

export const maxSplits = createMaxSplits();

// SFTP hidden files (2026-12-02, "默认就会显示隐藏文件 在系统设置增加开关 默认关闭"):
// neither do_list_dir (remote, myssh-core/src/ssh/sftp.rs) nor list_local_dir
// (local) filter dotfiles -- every entry the server/filesystem reports comes
// straight through. That is unconditional today; this setting adds a display-only
// toggle (filtered in SftpPane.svelte, not here or on the backend) so a user who
// wants a cleaner listing can turn it off without the core losing the ability to
// show everything when asked. Same tauri-plugin-store + localStorage mirror
// pattern as confirmQuit (stores/quit.ts) -- a plain boolean, not a range like
// maxSplits above, so it borrows confirmQuit's simpler shape rather than
// maxSplits' clamping one.
const HIDDEN_FILES_LOCAL_KEY = 'myssh-show-hidden-files';
const HIDDEN_FILES_STORE_KEY = 'showHiddenFiles';

function mirroredShowHiddenFiles(): boolean {
  try {
    // Default OFF, unlike confirmQuit's default-on `!== 'false'`: nothing stored
    // yet means "never touched this toggle", and the explicit ask is for that
    // case to read as hidden-files-off.
    return readLocalPreference(HIDDEN_FILES_LOCAL_KEY) === 'true';
  } catch {
    return false;
  }
}

function createShowHiddenFiles() {
  const initial = mirroredShowHiddenFiles();
  const { subscribe, set: setStore } = writable<boolean>(initial);
  let current = initial;
  let interacted = false;

  function apply(on: boolean, user: boolean): void {
    current = on;
    setStore(on);
    try {
      localStorage.setItem(HIDDEN_FILES_LOCAL_KEY, String(on));
    } catch {
      // localStorage unavailable (hardened webview): the store copy is canonical.
    }
    if (user) {
      interacted = true;
      void (async () => {
        try {
          const { load } = await import('@tauri-apps/plugin-store');
          const store = await load(STORE_FILE);
          await store.set(HIDDEN_FILES_STORE_KEY, on);
          await store.save();
        } catch {
          // Not under Tauri (tests, vite preview): the localStorage mirror suffices.
        }
      })();
    }
  }

  return {
    subscribe,
    set: (on: boolean) => apply(on, true),
    toggle: () => apply(!current, true),
    /** Reconcile with the canonical tauri-plugin-store value once Tauri is reachable. */
    async hydrate(): Promise<void> {
      try {
        const { load } = await import('@tauri-apps/plugin-store');
        const store = await load(STORE_FILE);
        const saved = await store.get<boolean>(HIDDEN_FILES_STORE_KEY);
        if (!interacted && typeof saved === 'boolean') apply(saved, false);
      } catch {
        // Store unreachable: keep the mirrored value.
      }
    }
  };
}

export const showHiddenFiles = createShowHiddenFiles();

// Terminal output highlighting (2026-12-11, screens/terminalHighlight.ts): local
// colours for plain log lines. Default ON — nothing stored reads as on — with the
// same tauri-plugin-store + localStorage mirror as showHiddenFiles above.
const HIGHLIGHT_LOCAL_KEY = 'myssh-output-highlight';
const HIGHLIGHT_STORE_KEY = 'outputHighlight';

function mirroredOutputHighlight(): boolean {
  try {
    return readLocalPreference(HIGHLIGHT_LOCAL_KEY) !== 'false';
  } catch {
    return true;
  }
}

function createOutputHighlight() {
  const initial = mirroredOutputHighlight();
  const { subscribe, set: setStore } = writable<boolean>(initial);
  let current = initial;
  let interacted = false;

  function apply(on: boolean, user: boolean): void {
    current = on;
    setStore(on);
    try {
      localStorage.setItem(HIGHLIGHT_LOCAL_KEY, String(on));
    } catch {
      // localStorage unavailable (hardened webview): the store copy is canonical.
    }
    if (user) {
      interacted = true;
      void (async () => {
        try {
          const { load } = await import('@tauri-apps/plugin-store');
          const store = await load(STORE_FILE);
          await store.set(HIGHLIGHT_STORE_KEY, on);
          await store.save();
        } catch {
          // Not under Tauri (tests, vite preview): the localStorage mirror suffices.
        }
      })();
    }
  }

  return {
    subscribe,
    set: (on: boolean) => apply(on, true),
    toggle: () => apply(!current, true),
    /** Reconcile with the canonical tauri-plugin-store value once Tauri is reachable. */
    async hydrate(): Promise<void> {
      try {
        const { load } = await import('@tauri-apps/plugin-store');
        const store = await load(STORE_FILE);
        const saved = await store.get<boolean>(HIGHLIGHT_STORE_KEY);
        if (!interacted && typeof saved === 'boolean') apply(saved, false);
      } catch {
        // Store unreachable: keep the mirrored value.
      }
    }
  };
}

export const outputHighlight = createOutputHighlight();

// The 隐藏主机 feature (2026-12-11): the sidebar page, the dashboard's hide action
// and its links. Default ON. Off only hides the feature's entry points; hosts already
// hidden stay hidden (hiddenHosts.ts still filters them) until it is turned back on.
const HIDDEN_ACCESS_LOCAL_KEY = 'myssh-hidden-access';
const HIDDEN_ACCESS_STORE_KEY = 'hiddenAccess';

function mirroredHiddenAccess(): boolean {
  try {
    return readLocalPreference(HIDDEN_ACCESS_LOCAL_KEY) !== 'false';
  } catch {
    return true;
  }
}

function createHiddenAccess() {
  const initial = mirroredHiddenAccess();
  const { subscribe, set: setStore } = writable<boolean>(initial);
  let current = initial;
  let interacted = false;

  function apply(on: boolean, user: boolean): void {
    current = on;
    setStore(on);
    try {
      localStorage.setItem(HIDDEN_ACCESS_LOCAL_KEY, String(on));
    } catch {
      // localStorage unavailable (hardened webview): the store copy is canonical.
    }
    if (user) {
      interacted = true;
      void (async () => {
        try {
          const { load } = await import('@tauri-apps/plugin-store');
          const store = await load(STORE_FILE);
          await store.set(HIDDEN_ACCESS_STORE_KEY, on);
          await store.save();
        } catch {
          // Not under Tauri (tests, vite preview): the localStorage mirror suffices.
        }
      })();
    }
  }

  return {
    subscribe,
    set: (on: boolean) => apply(on, true),
    toggle: () => apply(!current, true),
    /** Reconcile with the canonical tauri-plugin-store value once Tauri is reachable. */
    async hydrate(): Promise<void> {
      try {
        const { load } = await import('@tauri-apps/plugin-store');
        const store = await load(STORE_FILE);
        const saved = await store.get<boolean>(HIDDEN_ACCESS_STORE_KEY);
        if (!interacted && typeof saved === 'boolean') apply(saved, false);
      } catch {
        // Store unreachable: keep the mirrored value.
      }
    }
  };
}

export const hiddenAccess = createHiddenAccess();

// Terminal -> SFTP directory sync: when enabled, terminal `cd` changes mirror to the
// paired SFTP side panel while it is expanded (and catch up on re-expand). Default OFF.
const SYNC_CWD_LOCAL_KEY = 'myssh-sync-terminal-cwd';
const SYNC_CWD_STORE_KEY = 'syncTerminalCwd';

function mirroredSyncTerminalCwd(): boolean {
  try {
    return readLocalPreference(SYNC_CWD_LOCAL_KEY) === 'true';
  } catch {
    return false;
  }
}

function createSyncTerminalCwd() {
  const initial = mirroredSyncTerminalCwd();
  const { subscribe, set: setStore } = writable<boolean>(initial);
  let current = initial;
  let interacted = false;

  function apply(on: boolean, user: boolean): void {
    current = on;
    setStore(on);
    try {
      localStorage.setItem(SYNC_CWD_LOCAL_KEY, String(on));
    } catch {
      // localStorage unavailable (hardened webview): the store copy is canonical.
    }
    if (user) {
      interacted = true;
      void (async () => {
        try {
          const { load } = await import('@tauri-apps/plugin-store');
          const store = await load(STORE_FILE);
          await store.set(SYNC_CWD_STORE_KEY, on);
          await store.save();
        } catch {
          // Not under Tauri (tests, vite preview): the localStorage mirror suffices.
        }
      })();
    }
  }

  return {
    subscribe,
    set: (on: boolean) => apply(on, true),
    toggle: () => apply(!current, true),
    /** Reconcile with the canonical tauri-plugin-store value once Tauri is reachable. */
    async hydrate(): Promise<void> {
      try {
        const { load } = await import('@tauri-apps/plugin-store');
        const store = await load(STORE_FILE);
        const saved = await store.get<boolean>(SYNC_CWD_STORE_KEY);
        if (!interacted && typeof saved === 'boolean') apply(saved, false);
      } catch {
        // Store unreachable: keep the mirrored value.
      }
    }
  };
}

export const syncTerminalCwd = createSyncTerminalCwd();

// Terminal scrollback buffer size (lines). Persisted via tauri-plugin-store with a
// localStorage mirror; TerminalView subscribes so changing it updates open terminals
// immediately without reconnecting.
const SCROLLBACK_LOCAL_KEY = 'myssh-terminal-scrollback';
const SCROLLBACK_STORE_KEY = 'terminalScrollback';
export const SCROLLBACK_MIN = 500;
export const SCROLLBACK_MAX = 100_000;
export const SCROLLBACK_DEFAULT = 5000;
export const SCROLLBACK_OPTIONS = [1000, 3000, 5000, 10000, 20000, 50000] as const;

export function clampScrollback(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return SCROLLBACK_DEFAULT;
  return Math.max(SCROLLBACK_MIN, Math.min(SCROLLBACK_MAX, Math.round(n)));
}

function createTerminalScrollback() {
  let initial = SCROLLBACK_DEFAULT;
  try {
    const raw = readLocalPreference(SCROLLBACK_LOCAL_KEY);
    if (raw != null) initial = clampScrollback(raw);
  } catch {
    // localStorage unavailable: use default until hydrate resolves.
  }

  const { subscribe, set: setStore } = writable<number>(initial);
  let interacted = false;

  function apply(lines: number, user: boolean): void {
    const value = clampScrollback(lines);
    setStore(value);
    try {
      localStorage.setItem(SCROLLBACK_LOCAL_KEY, String(value));
    } catch {
      // localStorage unavailable (hardened webview): the store copy is canonical.
    }
    if (user) {
      interacted = true;
      void (async () => {
        try {
          const { load } = await import('@tauri-apps/plugin-store');
          const store = await load(STORE_FILE);
          await store.set(SCROLLBACK_STORE_KEY, value);
          await store.save();
        } catch {
          // Not under Tauri (tests, vite preview): the localStorage mirror suffices.
        }
      })();
    }
  }

  return {
    subscribe,
    set: (lines: number) => apply(lines, true),
    /** Reconcile with the canonical tauri-plugin-store value once Tauri is reachable. */
    async hydrate(): Promise<void> {
      try {
        const { load } = await import('@tauri-apps/plugin-store');
        const store = await load(STORE_FILE);
        const saved = await store.get<number>(SCROLLBACK_STORE_KEY);
        if (!interacted && typeof saved === 'number') apply(saved, false);
      } catch {
        // Store unreachable: keep the mirrored value.
      }
    }
  };
}

export const terminalScrollback = createTerminalScrollback();

// Restrict synchronized input to split panes only. Default ON so users cannot
// accidentally broadcast keystrokes to hidden background tabs unless they
// explicitly confirm disabling this safeguard in Settings.
const SYNC_SPLIT_ONLY_LOCAL_KEY = 'myssh-sync-split-only';
const SYNC_SPLIT_ONLY_STORE_KEY = 'syncSplitOnly';

function mirroredSyncSplitOnly(): boolean {
  try {
    return readLocalPreference(SYNC_SPLIT_ONLY_LOCAL_KEY) !== 'false';
  } catch {
    return true;
  }
}

function createSyncSplitOnly() {
  const initial = mirroredSyncSplitOnly();
  const { subscribe, set: setStore } = writable<boolean>(initial);
  let current = initial;
  let interacted = false;

  function apply(on: boolean, user: boolean): void {
    current = on;
    setStore(on);
    try {
      localStorage.setItem(SYNC_SPLIT_ONLY_LOCAL_KEY, String(on));
    } catch {
      // localStorage unavailable (hardened webview): the store copy is canonical.
    }
    if (user) {
      interacted = true;
      void (async () => {
        try {
          const { load } = await import('@tauri-apps/plugin-store');
          const store = await load(STORE_FILE);
          await store.set(SYNC_SPLIT_ONLY_STORE_KEY, on);
          await store.save();
        } catch {
          // Not under Tauri (tests, vite preview): the localStorage mirror suffices.
        }
      })();
    }
  }

  return {
    subscribe,
    set: (on: boolean) => apply(on, true),
    toggle: () => apply(!current, true),
    /** Reconcile with the canonical tauri-plugin-store value once Tauri is reachable. */
    async hydrate(): Promise<void> {
      try {
        const { load } = await import('@tauri-apps/plugin-store');
        const store = await load(STORE_FILE);
        const saved = await store.get<boolean>(SYNC_SPLIT_ONLY_STORE_KEY);
        if (!interacted && typeof saved === 'boolean') apply(saved, false);
      } catch {
        // Store unreachable: keep the mirrored value.
      }
    }
  };
}

export const syncSplitOnly = createSyncSplitOnly();

// Default local directory for SFTP downloads. Empty string means "follow the OS
// Downloads folder" (`@tauri-apps/api/path` `downloadDir()`).
const DOWNLOAD_DIR_LOCAL_KEY = 'myssh-default-download-dir';
const DOWNLOAD_DIR_STORE_KEY = 'defaultDownloadDir';

function mirroredDefaultDownloadDir(): string {
  try {
    return (readLocalPreference(DOWNLOAD_DIR_LOCAL_KEY) ?? '').trim();
  } catch {
    return '';
  }
}

function createDefaultDownloadDir() {
  const initial = mirroredDefaultDownloadDir();
  const { subscribe, set: setStore } = writable<string>(initial);
  let interacted = false;

  function apply(dir: string, user: boolean): void {
    const clean = dir.trim();
    setStore(clean);
    try {
      if (clean) localStorage.setItem(DOWNLOAD_DIR_LOCAL_KEY, clean);
      else localStorage.removeItem(DOWNLOAD_DIR_LOCAL_KEY);
    } catch {
      // localStorage unavailable (hardened webview): the store copy is canonical.
    }
    if (user) {
      interacted = true;
      void (async () => {
        try {
          const { load } = await import('@tauri-apps/plugin-store');
          const store = await load(STORE_FILE);
          await store.set(DOWNLOAD_DIR_STORE_KEY, clean);
          await store.save();
        } catch {
          // Not under Tauri (tests, vite preview): the localStorage mirror suffices.
        }
      })();
    }
  }

  return {
    subscribe,
    set: (dir: string) => apply(dir, true),
    reset: () => apply('', true),
    /** Reconcile with the canonical tauri-plugin-store value once Tauri is reachable. */
    async hydrate(): Promise<void> {
      try {
        const { load } = await import('@tauri-apps/plugin-store');
        const store = await load(STORE_FILE);
        const saved = await store.get<string>(DOWNLOAD_DIR_STORE_KEY);
        if (!interacted && typeof saved === 'string') apply(saved, false);
      } catch {
        // Store unreachable: keep the mirrored value.
      }
    }
  };
}

export const defaultDownloadDir = createDefaultDownloadDir();

// Save SFTP context-menu / preview downloads straight into `defaultDownloadDir`
// without popping a folder picker each time. Default ON.
const DIRECT_DOWNLOAD_LOCAL_KEY = 'myssh-direct-download';
const DIRECT_DOWNLOAD_STORE_KEY = 'directDownload';

function mirroredDirectDownload(): boolean {
  try {
    return readLocalPreference(DIRECT_DOWNLOAD_LOCAL_KEY) !== 'false';
  } catch {
    return true;
  }
}

function createDirectDownload() {
  const initial = mirroredDirectDownload();
  const { subscribe, set: setStore } = writable<boolean>(initial);
  let current = initial;
  let interacted = false;

  function apply(on: boolean, user: boolean): void {
    current = on;
    setStore(on);
    try {
      localStorage.setItem(DIRECT_DOWNLOAD_LOCAL_KEY, String(on));
    } catch {
      // localStorage unavailable (hardened webview): the store copy is canonical.
    }
    if (user) {
      interacted = true;
      void (async () => {
        try {
          const { load } = await import('@tauri-apps/plugin-store');
          const store = await load(STORE_FILE);
          await store.set(DIRECT_DOWNLOAD_STORE_KEY, on);
          await store.save();
        } catch {
          // Not under Tauri (tests, vite preview): the localStorage mirror suffices.
        }
      })();
    }
  }

  return {
    subscribe,
    set: (on: boolean) => apply(on, true),
    toggle: () => apply(!current, true),
    /** Reconcile with the canonical tauri-plugin-store value once Tauri is reachable. */
    async hydrate(): Promise<void> {
      try {
        const { load } = await import('@tauri-apps/plugin-store');
        const store = await load(STORE_FILE);
        const saved = await store.get<boolean>(DIRECT_DOWNLOAD_STORE_KEY);
        if (!interacted && typeof saved === 'boolean') apply(saved, false);
      } catch {
        // Store unreachable: keep the mirrored value.
      }
    }
  };
}

export const directDownload = createDirectDownload();

// Server resources panel defaults (HostResources.svelte):
// 1. Whether the inline details section (OS, uptime, 1m/5m/15m load, top processes)
//    starts expanded by default. Default OFF so the card stays compact until opted in.
// 2. How many top-CPU processes to show (1..6, default 3), paired with WheelPicker.
const RESOURCE_DETAILS_OPEN_LOCAL_KEY = 'myssh-resource-details-default-open';
const RESOURCE_DETAILS_OPEN_STORE_KEY = 'resourceDetailsDefaultOpen';

function mirroredResourceDetailsDefaultOpen(): boolean {
  try {
    return readLocalPreference(RESOURCE_DETAILS_OPEN_LOCAL_KEY) === 'true';
  } catch {
    return false;
  }
}

function createResourceDetailsDefaultOpen() {
  const initial = mirroredResourceDetailsDefaultOpen();
  const { subscribe, set: setStore } = writable<boolean>(initial);
  let current = initial;
  let interacted = false;

  function apply(on: boolean, user: boolean): void {
    current = on;
    setStore(on);
    try {
      localStorage.setItem(RESOURCE_DETAILS_OPEN_LOCAL_KEY, String(on));
    } catch {
      // localStorage unavailable (hardened webview): the store copy is canonical.
    }
    if (user) {
      interacted = true;
      void (async () => {
        try {
          const { load } = await import('@tauri-apps/plugin-store');
          const store = await load(STORE_FILE);
          await store.set(RESOURCE_DETAILS_OPEN_STORE_KEY, on);
          await store.save();
        } catch {
          // Not under Tauri (tests, vite preview): the localStorage mirror suffices.
        }
      })();
    }
  }

  return {
    subscribe,
    set: (on: boolean) => apply(on, true),
    toggle: () => apply(!current, true),
    /** Reconcile with the canonical tauri-plugin-store value once Tauri is reachable. */
    async hydrate(): Promise<void> {
      try {
        const { load } = await import('@tauri-apps/plugin-store');
        const store = await load(STORE_FILE);
        const saved = await store.get<boolean>(RESOURCE_DETAILS_OPEN_STORE_KEY);
        if (!interacted && typeof saved === 'boolean') apply(saved, false);
      } catch {
        // Store unreachable: keep the mirrored value.
      }
    }
  };
}

export const resourceDetailsDefaultOpen = createResourceDetailsDefaultOpen();

const TOP_PROCESS_LOCAL_KEY = 'myssh-top-process-count';
const TOP_PROCESS_STORE_KEY = 'topProcessCount';

export const TOP_PROCESS_MIN = 1;
export const TOP_PROCESS_MAX = 6;
const TOP_PROCESS_DEFAULT = 3;

/** Coerce any stored/typed value to a valid top-process count (1..6, default 3). */
export function clampTopProcessCount(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) && n >= TOP_PROCESS_MIN
    ? Math.min(TOP_PROCESS_MAX, Math.round(n))
    : TOP_PROCESS_DEFAULT;
}

function mirroredTopProcessCount(): number {
  try {
    const raw = readLocalPreference(TOP_PROCESS_LOCAL_KEY);
    return raw == null ? TOP_PROCESS_DEFAULT : clampTopProcessCount(raw);
  } catch {
    return TOP_PROCESS_DEFAULT;
  }
}

function createTopProcessCount() {
  const initial = mirroredTopProcessCount();
  const { subscribe, set: setStore } = writable<number>(initial);
  let interacted = false;

  function apply(value: number, user: boolean): void {
    const clamped = clampTopProcessCount(value);
    setStore(clamped);
    try {
      localStorage.setItem(TOP_PROCESS_LOCAL_KEY, String(clamped));
    } catch {
      // localStorage unavailable (hardened webview): the store copy is canonical.
    }
    if (user) {
      interacted = true;
      void (async () => {
        try {
          const { load } = await import('@tauri-apps/plugin-store');
          const store = await load(STORE_FILE);
          await store.set(TOP_PROCESS_STORE_KEY, clamped);
          await store.save();
        } catch {
          // Not under Tauri (tests, vite preview): the localStorage mirror suffices.
        }
      })();
    }
  }

  return {
    subscribe,
    set: (value: number) => apply(value, true),
    /** Reconcile with the canonical tauri-plugin-store value once Tauri is reachable. */
    async hydrate(): Promise<void> {
      try {
        const { load } = await import('@tauri-apps/plugin-store');
        const store = await load(STORE_FILE);
        const saved = await store.get<number>(TOP_PROCESS_STORE_KEY);
        if (!interacted && typeof saved === 'number') apply(saved, false);
      } catch {
        // Store unreachable: keep the mirrored value.
      }
    }
  };
}

export const topProcessCount = createTopProcessCount();
