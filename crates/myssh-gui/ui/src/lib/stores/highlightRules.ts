// The user's own output-highlight rules and the per-category built-in switches
// (2026-12-11, 第二期). Global — every terminal uses the same set — and local to this
// machine: kept in settings.json (tauri-plugin-store) with a localStorage mirror,
// like the other settings. Import/export is JSON, for moving them between machines.
// Terminals read `compiledHighlightRules`, compiled once per change, so a save takes
// effect from the next line of output with no reconnect.

import { derived, writable } from 'svelte/store';
import { readLocalPreference } from './localPreferences';
import {
  ALL_BUILTINS_ON,
  BUILTIN_CATEGORIES,
  HIGHLIGHT_COLORS,
  MAX_RULES,
  compileRules,
  ruleProblem,
  type BuiltinToggles,
  type HighlightRule
} from '$lib/screens/terminalHighlight';

const STORE_FILE = 'settings.json';

/** A writable mirrored to localStorage and persisted to settings.json, hydrated
 *  from the canonical store once Tauri is reachable (a user change wins a race). */
function persisted<T>(localKey: string, storeKey: string, fallback: T, read: (raw: unknown) => T) {
  let initial = fallback;
  try {
    const raw = readLocalPreference(localKey);
    if (raw != null) initial = read(JSON.parse(raw));
  } catch {
    // Unreadable mirror: the fallback.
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
      // localStorage unavailable (hardened webview): the store copy is canonical.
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
        if (!interacted && saved !== undefined && saved !== null) apply(read(saved), false);
      } catch {
        // Store unreachable: keep the mirrored value.
      }
    }
  };
}

let idCounter = 0;
/** A fresh rule id: unique within this run, and across runs by the clock. */
export function newRuleId(): string {
  idCounter += 1;
  return `r${Date.now().toString(36)}${idCounter.toString(36)}`;
}

/** `raw` as a rule, or null when it is not one. Unknown colours fall back to yellow,
 *  missing flags to off, a missing id to a fresh one. */
export function readRule(raw: unknown): HighlightRule | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.name !== 'string' || typeof r.pattern !== 'string') return null;
  const color = HIGHLIGHT_COLORS.includes(r.color as never) ? (r.color as HighlightRule['color']) : 'yellow';
  return {
    id: typeof r.id === 'string' && r.id ? r.id : newRuleId(),
    name: r.name,
    pattern: r.pattern,
    color,
    bold: r.bold === true,
    underline: r.underline === true,
    ignoreCase: r.ignoreCase === true,
    wholeLine: r.wholeLine === true,
    enabled: r.enabled !== false
  };
}

function readRules(raw: unknown): HighlightRule[] {
  return Array.isArray(raw)
    ? raw.map(readRule).filter((r): r is HighlightRule => r !== null).slice(0, MAX_RULES)
    : [];
}

function readToggles(raw: unknown): BuiltinToggles {
  const out = { ...ALL_BUILTINS_ON };
  if (raw && typeof raw === 'object') {
    for (const c of BUILTIN_CATEGORIES) {
      const v = (raw as Record<string, unknown>)[c];
      if (typeof v === 'boolean') out[c] = v;
    }
  }
  return out;
}

export const highlightRules = persisted<HighlightRule[]>(
  'myssh-highlight-rules',
  'highlightRules',
  [],
  readRules
);

export const builtinHighlight = persisted<BuiltinToggles>(
  'myssh-highlight-builtins',
  'highlightBuiltins',
  { ...ALL_BUILTINS_ON },
  readToggles
);

/** What every terminal colours with. */
export const compiledHighlightRules = derived([highlightRules, builtinHighlight], ([rules, toggles]) =>
  compileRules(rules, toggles)
);

/** The rules as a shareable JSON document. */
export function exportRules(rules: readonly HighlightRule[]): string {
  const plain = rules.map(({ id: _id, ...rest }) => rest);
  return JSON.stringify({ app: 'myssh', kind: 'highlightRules', version: 1, rules: plain }, null, 2);
}

export interface ImportResult {
  rules: HighlightRule[];
  added: number;
  skipped: number;
}

/** `existing` with the rules in `text` (an export, or a bare array) appended.
 *  Invalid rules, ones already there (same pattern and flags) and any past
 *  MAX_RULES are skipped. Throws when the text is not JSON of either shape. */
export function importRules(existing: readonly HighlightRule[], text: string): ImportResult {
  const doc: unknown = JSON.parse(text);
  const list = Array.isArray(doc) ? doc : (doc as { rules?: unknown })?.rules;
  if (!Array.isArray(list)) throw new Error('not a rule list');
  const out = [...existing];
  let added = 0;
  let skipped = 0;
  const key = (r: HighlightRule) => `${r.pattern}\u0000${r.ignoreCase}\u0000${r.wholeLine}`;
  const seen = new Set(out.map(key));
  for (const raw of list) {
    const rule = readRule(raw);
    if (!rule || ruleProblem(rule) || seen.has(key(rule)) || out.length >= MAX_RULES) {
      skipped += 1;
      continue;
    }
    rule.id = newRuleId();
    seen.add(key(rule));
    out.push(rule);
    added += 1;
  }
  return { rules: out, added, skipped };
}
