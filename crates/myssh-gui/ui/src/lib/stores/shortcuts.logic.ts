// Pure shortcut registry, chord parsing/matching, and conflict detection.
// Kept free of Svelte stores and DOM globals so it unit-tests cleanly across platforms.

export type ShortcutScope = 'global' | 'terminal' | 'dashboard' | 'editor';
export type ShortcutPlatform = 'mac' | 'other';

export type ShortcutId =
  | 'palette.toggle'
  | 'sidebar.toggle'
  | 'streamer.toggle'
  | 'sync.toggle'
  | 'tab.close'
  | 'pane.prev'
  | 'pane.next'
  | 'terminal.search'
  | 'terminal.searchNext'
  | 'terminal.searchPrev'
  | 'terminal.copy'
  | 'dashboard.refresh'
  | 'dashboard.group'
  | 'dashboard.layoutCard'
  | 'dashboard.layoutIcon'
  | 'dashboard.layoutList'
  | 'editor.find'
  | 'editor.save';

export interface KeyChord {
  /** Canonical KeyboardEvent.code (e.g. 'KeyK', 'BracketLeft', 'ArrowLeft', 'F3', 'Digit1'). */
  code: string;
  /** Semantic key label used for Latin-layout matching and display (e.g. 'k', '[', 'ArrowLeft'). */
  key: string;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  meta: boolean;
}

export interface ShortcutDefinition {
  id: ShortcutId;
  scope: ShortcutScope;
  /** Omit for all platforms. e.g. terminal.copy is ['other'] because macOS uses native ⌘C. */
  platforms?: readonly ShortcutPlatform[];
  defaultMac: string | null;
  defaultOther: string | null;
  allowInInput: boolean;
  allowRepeat: boolean;
  /** Whether a bare non-function key (no modifiers) is permitted (only dashboard). */
  allowBareKey: boolean;
  /** Whether the shortcut may still fire when a modal dialog or command palette is open. */
  allowWhenBlocked: boolean;
}

/** Sparse user overrides persisted to settings.json: omitted = default, null = disabled. */
export type ShortcutOverrides = Partial<Record<ShortcutId, string | null>>;

export type ResolvedShortcuts = Record<ShortcutId, KeyChord | null>;

export type KeyEventLike = Pick<
  KeyboardEvent,
  'key' | 'code' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey'
> & {
  type?: string;
  repeat?: boolean;
  isComposing?: boolean;
  keyCode?: number;
};

export const SHORTCUT_REGISTRY: readonly ShortcutDefinition[] = [
  {
    id: 'palette.toggle',
    scope: 'global',
    defaultMac: 'Meta+KeyK',
    defaultOther: 'Ctrl+KeyK',
    allowInInput: true,
    allowRepeat: false,
    allowBareKey: false,
    allowWhenBlocked: true
  },
  {
    id: 'sidebar.toggle',
    scope: 'global',
    defaultMac: 'Meta+KeyB',
    defaultOther: 'Ctrl+KeyB',
    allowInInput: false,
    allowRepeat: false,
    allowBareKey: false,
    // Matches existing ui.ts `isCollapseChord`, which never checked dialogs/palette.
    allowWhenBlocked: true
  },
  {
    id: 'streamer.toggle',
    scope: 'global',
    defaultMac: 'Shift+Meta+KeyS',
    defaultOther: 'Ctrl+Shift+KeyS',
    allowInInput: true,
    allowRepeat: false,
    allowBareKey: false,
    allowWhenBlocked: true
  },
  {
    id: 'sync.toggle',
    scope: 'global',
    defaultMac: 'Shift+Meta+KeyY',
    defaultOther: 'Ctrl+Shift+KeyY',
    allowInInput: true,
    allowRepeat: false,
    allowBareKey: false,
    allowWhenBlocked: false
  },
  {
    id: 'tab.close',
    scope: 'global',
    defaultMac: 'Meta+KeyW',
    defaultOther: null,
    allowInInput: true,
    allowRepeat: false,
    allowBareKey: false,
    allowWhenBlocked: false
  },
  {
    id: 'pane.prev',
    scope: 'global',
    defaultMac: 'Meta+BracketLeft',
    defaultOther: 'Ctrl+Alt+ArrowLeft',
    allowInInput: true,
    allowRepeat: true,
    allowBareKey: false,
    allowWhenBlocked: false
  },
  {
    id: 'pane.next',
    scope: 'global',
    defaultMac: 'Meta+BracketRight',
    defaultOther: 'Ctrl+Alt+ArrowRight',
    allowInInput: true,
    allowRepeat: true,
    allowBareKey: false,
    allowWhenBlocked: false
  },
  {
    id: 'terminal.search',
    scope: 'terminal',
    defaultMac: 'Meta+KeyF',
    defaultOther: 'Ctrl+Shift+KeyF',
    allowInInput: true,
    allowRepeat: false,
    allowBareKey: false,
    allowWhenBlocked: false
  },
  {
    id: 'terminal.searchNext',
    scope: 'terminal',
    defaultMac: 'Meta+KeyG',
    defaultOther: 'F3',
    allowInInput: true,
    allowRepeat: true,
    allowBareKey: false,
    allowWhenBlocked: false
  },
  {
    id: 'terminal.searchPrev',
    scope: 'terminal',
    defaultMac: 'Shift+Meta+KeyG',
    defaultOther: 'Shift+F3',
    allowInInput: true,
    allowRepeat: true,
    allowBareKey: false,
    allowWhenBlocked: false
  },
  {
    id: 'terminal.copy',
    scope: 'terminal',
    platforms: ['other'],
    defaultMac: null,
    defaultOther: 'Ctrl+Shift+KeyC',
    allowInInput: true,
    allowRepeat: false,
    allowBareKey: false,
    allowWhenBlocked: false
  },
  {
    id: 'dashboard.refresh',
    scope: 'dashboard',
    defaultMac: 'KeyR',
    defaultOther: 'KeyR',
    allowInInput: false,
    allowRepeat: false,
    allowBareKey: true,
    allowWhenBlocked: false
  },
  {
    id: 'dashboard.group',
    scope: 'dashboard',
    defaultMac: 'KeyG',
    defaultOther: 'KeyG',
    allowInInput: false,
    allowRepeat: false,
    allowBareKey: true,
    allowWhenBlocked: false
  },
  {
    id: 'dashboard.layoutCard',
    scope: 'dashboard',
    defaultMac: 'Digit1',
    defaultOther: 'Digit1',
    allowInInput: false,
    allowRepeat: false,
    allowBareKey: true,
    allowWhenBlocked: false
  },
  {
    id: 'dashboard.layoutIcon',
    scope: 'dashboard',
    defaultMac: 'Digit2',
    defaultOther: 'Digit2',
    allowInInput: false,
    allowRepeat: false,
    allowBareKey: true,
    allowWhenBlocked: false
  },
  {
    id: 'dashboard.layoutList',
    scope: 'dashboard',
    defaultMac: 'Digit3',
    defaultOther: 'Digit3',
    allowInInput: false,
    allowRepeat: false,
    allowBareKey: true,
    allowWhenBlocked: false
  },
  {
    id: 'editor.find',
    scope: 'editor',
    defaultMac: 'Meta+KeyF',
    defaultOther: 'Ctrl+KeyF',
    allowInInput: true,
    allowRepeat: false,
    allowBareKey: false,
    allowWhenBlocked: true
  },
  {
    id: 'editor.save',
    scope: 'editor',
    defaultMac: 'Meta+KeyS',
    defaultOther: 'Ctrl+KeyS',
    allowInInput: true,
    allowRepeat: false,
    allowBareKey: false,
    allowWhenBlocked: true
  }
];

export const SHORTCUT_BY_ID: Record<ShortcutId, ShortcutDefinition> = Object.fromEntries(
  SHORTCUT_REGISTRY.map((d) => [d.id, d])
) as Record<ShortcutId, ShortcutDefinition>;

export function isShortcutId(value: string): value is ShortcutId {
  return Object.prototype.hasOwnProperty.call(SHORTCUT_BY_ID, value);
}

export function isShortcutSupportedOnPlatform(def: ShortcutDefinition, mac: boolean): boolean {
  if (!def.platforms) return true;
  return def.platforms.includes(mac ? 'mac' : 'other');
}

export function defaultCanonicalFor(id: ShortcutId, mac: boolean): string | null {
  const def = SHORTCUT_BY_ID[id];
  if (!isShortcutSupportedOnPlatform(def, mac)) return null;
  return mac ? def.defaultMac : def.defaultOther;
}

// ---------------------------------------------------------------------------
// Key code <-> semantic key tables
// ---------------------------------------------------------------------------

const PUNCTUATION_CODE_TO_KEY: Record<string, string> = {
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
  Minus: '-',
  Equal: '=',
  Backquote: '`'
};

const PUNCTUATION_KEY_TO_CODE: Record<string, string> = Object.fromEntries(
  Object.entries(PUNCTUATION_CODE_TO_KEY).map(([c, k]) => [k, c])
);

const SPECIAL_CODES: Record<string, string> = {
  ArrowLeft: 'ArrowLeft',
  ArrowRight: 'ArrowRight',
  ArrowUp: 'ArrowUp',
  ArrowDown: 'ArrowDown',
  Enter: 'Enter',
  Tab: 'Tab',
  Space: ' ',
  Backspace: 'Backspace',
  Delete: 'Delete',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  Escape: 'Escape'
};

const MODIFIER_KEYS = new Set([
  'Control',
  'Shift',
  'Alt',
  'Meta',
  'ControlLeft',
  'ControlRight',
  'ShiftLeft',
  'ShiftRight',
  'AltLeft',
  'AltRight',
  'MetaLeft',
  'MetaRight',
  'OSLeft',
  'OSRight'
]);

export function keyForCode(code: string): string | null {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3).toLowerCase();
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  if (/^F([1-9]|1[0-2])$/.test(code)) return code;
  if (code in PUNCTUATION_CODE_TO_KEY) return PUNCTUATION_CODE_TO_KEY[code];
  if (code in SPECIAL_CODES) return SPECIAL_CODES[code];
  return null;
}

export function isFunctionKeyCode(code: string): boolean {
  return /^F([1-9]|1[0-2])$/.test(code);
}

/** Serialize a chord into canonical modifier order: Ctrl+Alt+Shift+Meta+<Code>. */
export function serializeChord(chord: KeyChord): string {
  const parts: string[] = [];
  if (chord.ctrl) parts.push('Ctrl');
  if (chord.alt) parts.push('Alt');
  if (chord.shift) parts.push('Shift');
  if (chord.meta) parts.push('Meta');
  parts.push(chord.code);
  return parts.join('+');
}

/** Parse a canonical chord string (e.g. "Shift+Meta+KeyS", "F3"). Returns null if invalid. */
export function parseCanonicalChord(raw: unknown): KeyChord | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const tokens = trimmed.split('+');
  const code = tokens.pop();
  if (!code) return null;
  const key = keyForCode(code);
  if (!key) return null;

  let ctrl = false;
  let alt = false;
  let shift = false;
  let meta = false;

  for (const mod of tokens) {
    switch (mod) {
      case 'Ctrl':
        if (ctrl) return null;
        ctrl = true;
        break;
      case 'Alt':
        if (alt) return null;
        alt = true;
        break;
      case 'Shift':
        if (shift) return null;
        shift = true;
        break;
      case 'Meta':
        if (meta) return null;
        meta = true;
        break;
      default:
        return null;
    }
  }

  return { code, key, ctrl, alt, shift, meta };
}

/** Derive a normalized KeyChord from a DOM KeyboardEvent, or null for modifier-only / unsupported keys. */
export function chordFromEvent(e: KeyEventLike): KeyChord | null {
  if (MODIFIER_KEYS.has(e.key) || MODIFIER_KEYS.has(e.code)) return null;

  let code: string | null = null;

  // Prefer the semantic Latin letter/digit/punctuation when available so AZERTY/Dvorak
  // layouts record the printed letter (e.g. AZERTY W -> KeyW), while non-Latin layouts
  // fall back to the physical KeyboardEvent.code.
  if (e.key && /^[a-z]$/i.test(e.key)) {
    code = `Key${e.key.toUpperCase()}`;
  } else if (e.key && /^[0-9]$/.test(e.key) && (!e.code || /^Digit[0-9]$/.test(e.code))) {
    code = `Digit${e.key}`;
  } else if (e.key && e.key in PUNCTUATION_KEY_TO_CODE) {
    code = PUNCTUATION_KEY_TO_CODE[e.key];
  } else if (e.key === ' ') {
    code = 'Space';
  } else if (e.key && (e.key in SPECIAL_CODES || isFunctionKeyCode(e.key))) {
    code = e.key;
  } else if (e.code && keyForCode(e.code) !== null) {
    code = e.code;
  }

  if (!code) return null;
  const key = keyForCode(code);
  if (!key) return null;

  return {
    code,
    key,
    ctrl: Boolean(e.ctrlKey),
    alt: Boolean(e.altKey),
    shift: Boolean(e.shiftKey),
    meta: Boolean(e.metaKey)
  };
}

/** Match a KeyboardEvent against a resolved KeyChord (modifiers + key / non-Latin code fallback). */
export function matchesChord(e: KeyEventLike, chord: KeyChord): boolean {
  if (
    Boolean(e.ctrlKey) !== chord.ctrl ||
    Boolean(e.altKey) !== chord.alt ||
    Boolean(e.shiftKey) !== chord.shift ||
    Boolean(e.metaKey) !== chord.meta
  ) {
    return false;
  }

  const eventKey = e.key ?? '';
  if (eventKey && eventKey.toLowerCase() === chord.key.toLowerCase()) {
    return true;
  }

  // BracketLeft / BracketRight can also match by physical code on non-Latin layouts.
  if (e.code && e.code === chord.code) {
    // Allow physical-key fallback when the layout reports no Latin letter or printable ASCII
    // character (non-Latin script, dead key, or WebKitGTK Unidentified), but never hijack
    // another Latin character (e.g. AZERTY ⌘Z on physical KeyW, or diacritic ç on KeyC).
    if (
      !eventKey ||
      eventKey === 'Unidentified' ||
      (!/^[\x21-\x7e]$/.test(eventKey) && !/\p{Script=Latin}/u.test(eventKey))
    ) {
      return true;
    }
  }

  return false;
}

const DISPLAY_KEY_MAC: Record<string, string> = {
  ArrowLeft: '←',
  ArrowRight: '→',
  ArrowUp: '↑',
  ArrowDown: '↓',
  Enter: '↵',
  Tab: '⇥',
  Space: 'Space',
  Backspace: '⌫',
  Delete: '⌦',
  Escape: 'Esc'
};

const DISPLAY_KEY_OTHER: Record<string, string> = {
  ArrowLeft: '←',
  ArrowRight: '→',
  ArrowUp: '↑',
  ArrowDown: '↓',
  Enter: 'Enter',
  Tab: 'Tab',
  Space: 'Space',
  Backspace: 'Backspace',
  Delete: 'Del',
  Escape: 'Esc'
};

function formatMainKey(chord: KeyChord, mac: boolean): string {
  const map = mac ? DISPLAY_KEY_MAC : DISPLAY_KEY_OTHER;
  if (chord.code in map) return map[chord.code];
  if (chord.code.startsWith('Key')) return chord.code.slice(3);
  if (chord.code.startsWith('Digit')) return chord.code.slice(5);
  return chord.key.length === 1 ? chord.key.toUpperCase() : chord.key;
}

/** Human-readable shortcut label matching platform conventions (⌘⇧S on macOS, Ctrl+Shift+S elsewhere). */
export function formatChord(chord: KeyChord | null, mac: boolean): string {
  if (!chord) return '';
  const main = formatMainKey(chord, mac);
  if (mac) {
    let prefix = '';
    if (chord.ctrl) prefix += '⌃';
    if (chord.alt) prefix += '⌥';
    if (chord.meta) prefix += '⌘';
    if (chord.shift) prefix += '⇧';
    return `${prefix}${main}`;
  }
  const parts: string[] = [];
  if (chord.ctrl) parts.push('Ctrl');
  if (chord.alt) parts.push('Alt');
  if (chord.shift) parts.push('Shift');
  if (chord.meta) parts.push('Meta');
  parts.push(main);
  return parts.join('+');
}

// ---------------------------------------------------------------------------
// Reserved keys & 3-tier conflict detection
// ---------------------------------------------------------------------------

/** Explicit Tauri menu accelerators in `crates/myssh-gui/src/menu.rs`. */
export const TAURI_MENU_RESERVED_MAC = ['Meta+KeyQ', 'Shift+Meta+KeyW'] as const;
export const TAURI_MENU_RESERVED_OTHER = ['Ctrl+KeyQ', 'Ctrl+Shift+KeyW'] as const;

/** OS / PredefinedMenuItem reserved chords (Edit menu, Hide/Minimize/Fullscreen, Alt+F4). */
export const OS_RESERVED_MAC = [
  'Meta+KeyC',
  'Meta+KeyV',
  'Meta+KeyX',
  'Meta+KeyA',
  'Meta+KeyZ',
  'Shift+Meta+KeyZ',
  'Meta+KeyH',
  'Meta+KeyM',
  'Ctrl+Meta+KeyF'
] as const;
export const OS_RESERVED_OTHER = ['Alt+F4'] as const;

const RESERVED_MAC_SET = new Set<string>([...TAURI_MENU_RESERVED_MAC, ...OS_RESERVED_MAC]);
const RESERVED_OTHER_SET = new Set<string>([...TAURI_MENU_RESERVED_OTHER, ...OS_RESERVED_OTHER]);

export function isReservedSystemChord(chord: KeyChord, mac: boolean): boolean {
  const canonical = serializeChord(chord);
  return mac ? RESERVED_MAC_SET.has(canonical) : RESERVED_OTHER_SET.has(canonical);
}

const SHELL_CONTROL_HINTS: Record<string, string> = {
  KeyC: '^C (interrupt)',
  KeyD: '^D (EOF / exit)',
  KeyZ: '^Z (suspend)',
  KeyR: '^R (reverse search)',
  KeyL: '^L (clear screen)',
  KeyW: '^W (delete word)',
  KeyU: '^U (clear line)',
  KeyA: '^A (start of line)',
  KeyE: '^E (end of line)',
  BracketLeft: '^[ (Esc)',
  Backslash: '^\\ (SIGQUIT)',
  BracketRight: '^] (telnet/escape)'
};

export function shellControlHint(chord: KeyChord): string | null {
  if (!chord.ctrl || chord.alt || chord.shift || chord.meta) return null;
  if (chord.code in SHELL_CONTROL_HINTS) return SHELL_CONTROL_HINTS[chord.code];
  if (/^Key[A-Z]$/.test(chord.code)) return `^${chord.code.slice(3)}`;
  return null;
}

export function scopesOverlap(a: ShortcutScope, b: ShortcutScope): boolean {
  if (a === 'global' || b === 'global') return true;
  return a === b;
}

export type ConflictCheckResult =
  | { kind: 'ok' }
  | {
      kind: 'error';
      reason: 'reserved_system' | 'reserved_escape' | 'bare_key_disallowed';
    }
  | {
      kind: 'conflict';
      conflicts: ShortcutId[];
      canSwap: boolean;
    }
  | {
      kind: 'warning';
      reason: 'shell_control_chord';
      shellHint: string;
    };

export function checkShortcutConflict(
  targetId: ShortcutId,
  candidate: KeyChord,
  resolved: ResolvedShortcuts,
  mac: boolean
): ConflictCheckResult {
  const def = SHORTCUT_BY_ID[targetId];

  if (candidate.code === 'Escape') {
    return { kind: 'error', reason: 'reserved_escape' };
  }
  if (isReservedSystemChord(candidate, mac)) {
    return { kind: 'error', reason: 'reserved_system' };
  }

  const hasModifier = candidate.ctrl || candidate.alt || candidate.shift || candidate.meta;
  if (!def.allowBareKey && !hasModifier && !isFunctionKeyCode(candidate.code)) {
    return { kind: 'error', reason: 'bare_key_disallowed' };
  }

  const candidateCanonical = serializeChord(candidate);
  const conflicts: ShortcutId[] = [];
  for (const other of SHORTCUT_REGISTRY) {
    if (other.id === targetId) continue;
    if (!isShortcutSupportedOnPlatform(other, mac)) continue;
    if (!scopesOverlap(def.scope, other.scope)) continue;
    const existing = resolved[other.id];
    if (existing && serializeChord(existing) === candidateCanonical) {
      conflicts.push(other.id);
    }
  }

  if (conflicts.length > 0) {
    const canSwap = conflicts.length === 1 && resolved[targetId] !== null;
    return { kind: 'conflict', conflicts, canSwap };
  }

  if (def.scope === 'global' || def.scope === 'terminal') {
    const hint = shellControlHint(candidate);
    if (hint) {
      return { kind: 'warning', reason: 'shell_control_chord', shellHint: hint };
    }
  }

  return { kind: 'ok' };
}

// ---------------------------------------------------------------------------
// Resolution & startup normalization
// ---------------------------------------------------------------------------

export function resolveShortcuts(overrides: ShortcutOverrides, mac: boolean): ResolvedShortcuts {
  const out = {} as ResolvedShortcuts;
  for (const def of SHORTCUT_REGISTRY) {
    if (!isShortcutSupportedOnPlatform(def, mac)) {
      out[def.id] = null;
      continue;
    }
    const raw = Object.prototype.hasOwnProperty.call(overrides, def.id)
      ? overrides[def.id]
      : defaultCanonicalFor(def.id, mac);
    out[def.id] = raw === null ? null : parseCanonicalChord(raw);
  }
  return out;
}

export interface NormalizedOverridesResult {
  overrides: ShortcutOverrides;
  droppedConflicts: ShortcutId[];
}

/**
 * Sanitize untrusted persisted overrides (e.g. hand-edited settings.json):
 * - drop unknown ids, malformed chords, or Level 1 reserved/disallowed chords;
 * - resolve overlapping-scope duplicates in registry order (keep first, clear later).
 */
export function normalizeOverrides(raw: unknown, mac: boolean): NormalizedOverridesResult {
  const cleaned: ShortcutOverrides = {};
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
      if (!isShortcutId(key)) continue;
      const def = SHORTCUT_BY_ID[key];
      if (!isShortcutSupportedOnPlatform(def, mac)) continue;
      if (val === null) {
        if (defaultCanonicalFor(key, mac) !== null) cleaned[key] = null;
        continue;
      }
      const parsed = parseCanonicalChord(val);
      if (!parsed) continue;
      if (parsed.code === 'Escape' || isReservedSystemChord(parsed, mac)) continue;
      const hasMod = parsed.ctrl || parsed.alt || parsed.shift || parsed.meta;
      if (!def.allowBareKey && !hasMod && !isFunctionKeyCode(parsed.code)) continue;
      const canonical = serializeChord(parsed);
      if (canonical !== defaultCanonicalFor(key, mac)) {
        cleaned[key] = canonical;
      }
    }
  }

  // Keep-first pass over the resolved table to eliminate any overlapping duplicates.
  const resolved = resolveShortcuts(cleaned, mac);
  const seen: { id: ShortcutId; scope: ShortcutScope; canonical: string }[] = [];
  const droppedConflicts: ShortcutId[] = [];

  for (const def of SHORTCUT_REGISTRY) {
    const chord = resolved[def.id];
    if (!chord) continue;
    const canonical = serializeChord(chord);
    const dup = seen.find((s) => s.canonical === canonical && scopesOverlap(s.scope, def.scope));
    if (dup) {
      cleaned[def.id] = null;
      droppedConflicts.push(def.id);
    } else {
      seen.push({ id: def.id, scope: def.scope, canonical });
    }
  }

  return { overrides: cleaned, droppedConflicts };
}

/** Compute next overrides after setting `targetId` to `chord` (with optional replace/swap). */
export function applyShortcutChange(
  overrides: ShortcutOverrides,
  targetId: ShortcutId,
  chord: KeyChord | null,
  mac: boolean,
  mode: 'normal' | 'replace' | 'swap' = 'normal'
): ShortcutOverrides {
  const next: ShortcutOverrides = { ...overrides };
  const resolved = resolveShortcuts(overrides, mac);
  const prevTarget = resolved[targetId];

  const writeSlot = (id: ShortcutId, value: KeyChord | null): void => {
    const canonical = value ? serializeChord(value) : null;
    if (canonical === defaultCanonicalFor(id, mac)) {
      delete next[id];
    } else {
      next[id] = canonical;
    }
  };

  if (chord && (mode === 'replace' || mode === 'swap')) {
    const check = checkShortcutConflict(targetId, chord, resolved, mac);
    if (check.kind === 'conflict') {
      if (mode === 'swap' && check.canSwap && check.conflicts.length === 1) {
        writeSlot(check.conflicts[0], prevTarget);
      } else {
        for (const cid of check.conflicts) {
          writeSlot(cid, null);
        }
      }
    }
  }

  writeSlot(targetId, chord);
  return next;
}
