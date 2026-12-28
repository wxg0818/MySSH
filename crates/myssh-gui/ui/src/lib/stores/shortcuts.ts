import { derived, get, writable } from 'svelte/store';
import { isMac } from '$lib/platform';
import { dialogs } from './dialogs';
import { palette } from './palette';
import { lastError } from './notifications';
import { persisted } from './persisted';
import {
  SHORTCUT_BY_ID,
  SHORTCUT_REGISTRY,
  applyShortcutChange,
  checkShortcutConflict,
  formatChord,
  isShortcutSupportedOnPlatform,
  matchesChord,
  normalizeOverrides,
  resolveShortcuts,
  type ConflictCheckResult,
  type KeyChord,
  type KeyEventLike,
  type ResolvedShortcuts,
  type ShortcutId,
  type ShortcutOverrides
} from './shortcuts.logic';

const LOCAL_KEY = 'myssh-shortcuts';
const STORE_KEY = 'shortcuts';

/** Global lock held while Settings is recording a new shortcut so global listeners do not fire. */
export const shortcutRecording = writable<boolean>(false);

/** Single source of truth for whether no modal dialog or command palette currently owns the keyboard. */
export function isKeyboardFree(): boolean {
  return get(dialogs).length === 0 && !get(palette).open;
}

function isEditableTarget(target: EventTarget | null): boolean {
  const t = target as HTMLElement | null;
  return Boolean(t?.isContentEditable || /^(input|textarea|select)$/i.test(t?.tagName ?? ''));
}

function readPersistedOverrides(raw: unknown): ShortcutOverrides {
  const { overrides, droppedConflicts } = normalizeOverrides(raw, isMac);
  if (droppedConflicts.length > 0) {
    lastError.set(
      `Conflicting shortcuts were cleared on load: ${droppedConflicts.join(', ')}`
    );
  }
  return overrides;
}

const overridesStore = persisted<ShortcutOverrides>(
  LOCAL_KEY,
  STORE_KEY,
  {},
  readPersistedOverrides
);

export const shortcutOverrides = {
  subscribe: overridesStore.subscribe,
  hydrate: () => overridesStore.hydrate()
};

export const resolvedShortcuts = derived<typeof overridesStore, ResolvedShortcuts>(
  overridesStore,
  ($overrides) => resolveShortcuts($overrides, isMac)
);

export type ShortcutLabels = Record<ShortcutId, string>;

export const shortcutLabels = derived<typeof resolvedShortcuts, ShortcutLabels>(
  resolvedShortcuts,
  ($resolved) => {
    const labels = {} as ShortcutLabels;
    for (const def of SHORTCUT_REGISTRY) {
      labels[def.id] = formatChord($resolved[def.id], isMac);
    }
    return labels;
  }
);

export const shortcuts = {
  subscribe: overridesStore.subscribe,
  hydrate: () => overridesStore.hydrate(),

  check(id: ShortcutId, candidate: KeyChord): ConflictCheckResult {
    return checkShortcutConflict(id, candidate, get(resolvedShortcuts), isMac);
  },

  set(id: ShortcutId, chord: KeyChord, mode: 'normal' | 'replace' | 'swap' = 'normal'): void {
    overridesStore.update((curr) => applyShortcutChange(curr, id, chord, isMac, mode));
  },

  clear(id: ShortcutId): void {
    overridesStore.update((curr) => applyShortcutChange(curr, id, null, isMac, 'normal'));
  },

  reset(id: ShortcutId): void {
    overridesStore.update((curr) => {
      if (!Object.prototype.hasOwnProperty.call(curr, id)) return curr;
      const next = { ...curr };
      delete next[id];
      return next;
    });
  },

  resetAll(): void {
    overridesStore.set({});
  }
};

/**
 * Unified shortcut matcher used across global, terminal, dashboard, and editor handlers.
 * Enforces: recording lock -> IME composition -> modal/palette guard -> repeat -> editable target -> chord.
 */
export function matchesShortcut(
  e: KeyEventLike & { target?: EventTarget | null },
  id: ShortcutId,
  options?: { mac?: boolean; skipBlockingCheck?: boolean }
): boolean {
  if (get(shortcutRecording)) return false;
  if (e.type && e.type !== 'keydown') return false;
  if (e.isComposing || e.keyCode === 229) return false;

  const def = SHORTCUT_BY_ID[id];
  const mac = options?.mac ?? isMac;
  if (!isShortcutSupportedOnPlatform(def, mac)) return false;

  if (!options?.skipBlockingCheck && !def.allowWhenBlocked && !isKeyboardFree()) {
    return false;
  }
  if (!def.allowRepeat && e.repeat) return false;
  if (!def.allowInInput && isEditableTarget(e.target ?? null)) return false;

  const chord =
    options?.mac !== undefined
      ? resolveShortcuts(get(overridesStore), mac)[id]
      : get(resolvedShortcuts)[id];
  if (!chord) return false;

  return matchesChord(e, chord);
}

/**
 * Whether xterm's `attachCustomKeyEventHandler` should yield a keydown event to the window
 * layer by returning `false` (without calling `stopPropagation`).
 */
export function shouldTerminalYieldGlobalShortcut(
  e: KeyEventLike & { target?: EventTarget | null },
  canCyclePanes: boolean
): boolean {
  for (const def of SHORTCUT_REGISTRY) {
    if (def.scope !== 'global') continue;
    if ((def.id === 'pane.prev' || def.id === 'pane.next') && !canCyclePanes) continue;
    if (matchesShortcut(e, def.id)) return true;
  }
  return false;
}
