import { readLocalPreference } from '$lib/stores/localPreferences';
import { writable } from 'svelte/store';
import type { HostDto, HostSourceDto } from '$lib/bindings';

const LOCAL_KEY = 'myssh-hidden-hosts';
const STORE_FILE = 'settings.json';
const STORE_KEY = 'hiddenHosts';

export interface HiddenHostRecord {
  name: string;
  hostname: string;
  user: string;
  port: number;
  source: HostSourceDto;
  hasKey: boolean;
  failure?: string;
  hiddenAt: string;
}

function parseRecords(raw: unknown): HiddenHostRecord[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const records: HiddenHostRecord[] = [];
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) continue;
    const value = item as Record<string, unknown>;
    if (typeof value.name !== 'string' || !value.name || seen.has(value.name)) continue;
    if (typeof value.hostname !== 'string' || typeof value.user !== 'string') continue;
    if (typeof value.port !== 'number' || !Number.isFinite(value.port)) continue;
    const source = value.source === 'sshConfig' ? 'sshConfig' : 'manual';
    records.push({
      name: value.name,
      hostname: value.hostname,
      user: value.user,
      port: value.port,
      source,
      hasKey: value.hasKey === true,
      failure: typeof value.failure === 'string' ? value.failure : undefined,
      hiddenAt: typeof value.hiddenAt === 'string' ? value.hiddenAt : new Date(0).toISOString()
    });
    seen.add(value.name);
  }
  return records;
}

function readMirror(): HiddenHostRecord[] {
  try {
    const raw = readLocalPreference(LOCAL_KEY);
    return raw ? parseRecords(JSON.parse(raw)) : [];
  } catch {
    return [];
  }
}

function mirror(records: HiddenHostRecord[]): void {
  try {
    localStorage.setItem(LOCAL_KEY, JSON.stringify(records));
  } catch {
    // The Tauri store remains canonical when localStorage is unavailable.
  }
}

async function persist(records: HiddenHostRecord[]): Promise<void> {
  try {
    const { load } = await import('@tauri-apps/plugin-store');
    const store = await load(STORE_FILE);
    await store.set(STORE_KEY, records);
    await store.save();
  } catch {
    // Plain browser and tests use the mirror only.
  }
}

function createHiddenHosts() {
  const initial = readMirror();
  const { subscribe, set } = writable<HiddenHostRecord[]>(initial);
  let current = initial;
  let interacted = false;

  function apply(records: HiddenHostRecord[], user: boolean): void {
    current = parseRecords(records);
    set(current);
    mirror(current);
    if (user) {
      interacted = true;
      void persist(current);
    }
  }

  return {
    subscribe,
    hide(host: HostDto, failure?: string): void {
      const existing = current.find((record) => record.name === host.name);
      const record: HiddenHostRecord = {
        name: host.name,
        hostname: host.hostname,
        user: host.user,
        port: host.port,
        source: host.source,
        hasKey: host.hasKey,
        failure: failure ?? existing?.failure,
        hiddenAt: existing?.hiddenAt ?? new Date().toISOString()
      };
      apply([record, ...current.filter((item) => item.name !== host.name)], true);
    },
    restore(name: string): void {
      apply(current.filter((record) => record.name !== name), true);
    },
    isHidden(name: string): boolean {
      return current.some((record) => record.name === name);
    },
    async hydrate(): Promise<void> {
      try {
        const { load } = await import('@tauri-apps/plugin-store');
        const store = await load(STORE_FILE);
        const saved = await store.get<unknown>(STORE_KEY);
        if (!interacted && saved !== undefined) apply(parseRecords(saved), false);
      } catch {
        // Keep the local mirror when the native store is unavailable.
      }
    }
  };
}

export const hiddenHosts = createHiddenHosts();
