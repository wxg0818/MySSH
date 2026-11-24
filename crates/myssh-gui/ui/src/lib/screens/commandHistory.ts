import { readLocalPreference } from '$lib/stores/localPreferences';
import {
  MAX_HISTORY_ENTRIES,
  mergeHistory,
  recordHistory,
  type HistoryEntry
} from './terminalHistory';

const LOCAL_KEY = 'myssh-terminal-history-v1';
const STORE_FILE = 'settings.json';
const STORE_KEY = 'terminalHistory';

type HistoryBook = Record<string, HistoryEntry[]>;

let book = readLocal();
let hydration: Promise<void> | undefined;
let persistTimer: ReturnType<typeof setTimeout> | undefined;

function validBook(value: unknown): HistoryBook {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const result: HistoryBook = {};
  for (const [scope, entries] of Object.entries(value)) {
    if (!Array.isArray(entries)) continue;
    const merged = mergeHistory(entries as HistoryEntry[]).slice(0, MAX_HISTORY_ENTRIES);
    if (merged.length) result[scope] = merged;
  }
  return result;
}

function readLocal(): HistoryBook {
  try {
    const raw = readLocalPreference(LOCAL_KEY);
    return raw ? validBook(JSON.parse(raw)) : {};
  } catch {
    return {};
  }
}

function mirrorLocal(): void {
  try {
    localStorage.setItem(LOCAL_KEY, JSON.stringify(book));
  } catch {
    // A hardened webview may not expose localStorage; the native store remains canonical.
  }
}

function mergeBooks(left: HistoryBook, right: HistoryBook): HistoryBook {
  const merged: HistoryBook = { ...left };
  for (const [scope, entries] of Object.entries(right)) {
    merged[scope] = mergeHistory([...(merged[scope] ?? []), ...entries]).slice(0, MAX_HISTORY_ENTRIES);
  }
  return merged;
}

async function persist(): Promise<void> {
  try {
    const { load } = await import('@tauri-apps/plugin-store');
    const store = await load(STORE_FILE);
    await store.set(STORE_KEY, book);
    await store.save();
  } catch {
    // Tests and a plain Vite preview use the localStorage mirror only.
  }
}

function schedulePersist(): void {
  if (persistTimer !== undefined) clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    persistTimer = undefined;
    void persist();
  }, 200);
  (persistTimer as { unref?: () => void }).unref?.();
}

/** Hydrate the native store once, merging local entries created before it responded. */
export function hydrateCommandHistory(): Promise<void> {
  if (hydration) return hydration;
  hydration = (async () => {
    try {
      const { load } = await import('@tauri-apps/plugin-store');
      const store = await load(STORE_FILE);
      const saved = validBook(await store.get<unknown>(STORE_KEY));
      book = mergeBooks(saved, book);
      mirrorLocal();
    } catch {
      // Keep the synchronous local mirror when the native store is unavailable.
    }
  })();
  return hydration;
}

export function historyEntries(scope: string): HistoryEntry[] {
  return [...(book[scope] ?? [])];
}

export function recordCommand(scope: string, command: string, lastUsed = Date.now()): HistoryEntry[] {
  const next = recordHistory(book[scope] ?? [], command, lastUsed);
  if (next.length) book[scope] = next;
  else delete book[scope];
  mirrorLocal();
  schedulePersist();
  return [...next];
}
