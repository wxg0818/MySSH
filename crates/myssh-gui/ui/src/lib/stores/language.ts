import { derived, writable } from 'svelte/store';
import { readLocalPreference } from './localPreferences';

export type Language = 'en' | 'zh-CN';
export type ResolvedLanguage = 'en' | 'zh-CN';

const LOCAL_KEY = 'myssh-language';
const STORE_FILE = 'settings.json';
const STORE_KEY = 'language';

export function systemLanguage(): ResolvedLanguage {
  if (typeof navigator !== 'undefined' && navigator.language.toLowerCase().startsWith('zh')) {
    return 'zh-CN';
  }
  return 'en';
}

function initialLanguage(): Language {
  const saved = readLocalPreference(LOCAL_KEY);
  return saved === 'en' || saved === 'zh-CN' ? saved : systemLanguage();
}

function reflect(language: ResolvedLanguage): void {
  if (typeof document !== 'undefined') {
    document.documentElement.lang = language;
  }
}

function mirror(language: Language): void {
  try {
    localStorage.setItem(LOCAL_KEY, language);
  } catch {
    // The native store remains canonical when localStorage is unavailable.
  }
}

async function persist(language: Language): Promise<void> {
  try {
    const { load } = await import('@tauri-apps/plugin-store');
    const store = await load(STORE_FILE);
    await store.set(STORE_KEY, language);
    await store.save();
  } catch {
    // Tests and a plain Vite preview use the local mirror.
  }
}

function createLanguage() {
  const initial = initialLanguage();
  const { subscribe, set: setStore } = writable<Language>(initial);
  let current = initial;
  let interacted = false;

  function apply(language: Language, user: boolean): void {
    current = language;
    mirror(language);
    reflect(language);
    setStore(language);
    if (user) {
      interacted = true;
      void persist(language);
    }
  }

  return {
    subscribe,
    set(language: Language): void {
      apply(language, true);
    },
    async hydrate(): Promise<void> {
      try {
        const { load } = await import('@tauri-apps/plugin-store');
        const store = await load(STORE_FILE);
        const saved = await store.get<Language>(STORE_KEY);
        if (!interacted && (saved === 'en' || saved === 'zh-CN')) {
          apply(saved, false);
        } else {
          reflect(current);
        }
      } catch {
        reflect(current);
      }
    }
  };
}

export const language = createLanguage();
export const resolvedLanguage = derived(language, (value) => value);
