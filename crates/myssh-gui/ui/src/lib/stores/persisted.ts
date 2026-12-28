import { readLocalPreference } from '$lib/stores/localPreferences';
import { writable, type Writable } from 'svelte/store';

const STORE_FILE = 'settings.json';

export interface PersistedStore<T> extends Writable<T> {
  /** Reconcile with the canonical tauri-plugin-store value once Tauri is reachable. */
  hydrate(): Promise<void>;
}

/**
 * A writable store mirrored to localStorage for synchronous first paint and persisted
 * atomically to `settings.json` via `tauri-plugin-store`. A deliberate user write sets
 * the `interacted` latch so a late async `hydrate()` never reverts it.
 */
export function persisted<T>(
  localKey: string,
  storeKey: string,
  fallback: T,
  read: (raw: unknown) => T
): PersistedStore<T> {
  let initial = fallback;
  try {
    const raw = readLocalPreference(localKey);
    if (raw != null) initial = read(JSON.parse(raw));
  } catch {
    // Unreadable mirror: fall back to defaults.
  }

  const { subscribe, set: setStore } = writable<T>(initial);
  let current = initial;
  let interacted = false;

  function apply(value: T, user: boolean): void {
    current = value;
    setStore(value);
    try {
      localStorage.setItem(localKey, JSON.stringify(value));
    } catch {
      // localStorage unavailable (hardened webview): tauri-plugin-store is canonical.
    }
    if (user) {
      interacted = true;
      void (async () => {
        try {
          const { load } = await import('@tauri-apps/plugin-store');
          const store = await load(STORE_FILE);
          await store.set(storeKey, value);
          await store.save();
        } catch {
          // Not under Tauri (tests, vite preview): the localStorage mirror suffices.
        }
      })();
    }
  }

  return {
    subscribe,
    set: (value: T) => apply(value, true),
    update: (fn: (value: T) => T) => apply(fn(current), true),
    async hydrate(): Promise<void> {
      try {
        const { load } = await import('@tauri-apps/plugin-store');
        const store = await load(STORE_FILE);
        const saved = await store.get<unknown>(storeKey);
        if (!interacted && saved !== undefined && saved !== null) {
          apply(read(saved), false);
        }
      } catch {
        // Store unreachable: keep the mirrored value.
      }
    }
  };
}
