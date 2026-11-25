/** A command previously accepted by the shell in one terminal scope. */
export interface HistoryEntry {
  command: string;
  lastUsed: number;
}

export const MAX_HISTORY_ENTRIES = 500;
export const MAX_COMMAND_LENGTH = 4096;

/** Keep only single-line printable commands suitable for a suggestion row. */
export function normaliseCommand(raw: string): string | null {
  const command = raw.trim();
  if (!command || command.length > MAX_COMMAND_LENGTH) return null;
  if (/[\u0000-\u001f\u007f\u0080-\u009f]/.test(command)) return null;
  return command;
}

/** Merge duplicate entries, retaining the latest use of each command. */
export function mergeHistory(entries: readonly HistoryEntry[]): HistoryEntry[] {
  const latest = new Map<string, HistoryEntry>();
  for (const entry of entries) {
    const command = normaliseCommand(entry.command);
    if (!command || !Number.isFinite(entry.lastUsed)) continue;
    const current = latest.get(command);
    if (!current || entry.lastUsed >= current.lastUsed) {
      latest.set(command, { command, lastUsed: entry.lastUsed });
    }
  }
  return [...latest.values()]
    .sort((a, b) => b.lastUsed - a.lastUsed || a.command.localeCompare(b.command))
    .slice(0, MAX_HISTORY_ENTRIES);
}

/** Record one accepted command, moving an existing command to the newest position. */
export function recordHistory(
  entries: readonly HistoryEntry[],
  raw: string,
  lastUsed = Date.now()
): HistoryEntry[] {
  const command = normaliseCommand(raw);
  if (!command) return [...entries];
  return mergeHistory([{ command, lastUsed }, ...entries]);
}

/**
 * Match the current editable line. Prefix matches win over substring matches;
 * ties use the most recently accepted command.
 */
export function suggestHistory(
  entries: readonly HistoryEntry[],
  input: string,
  limit = 8
): HistoryEntry[] {
  const query = input.trim().toLocaleLowerCase();
  if (!query || limit <= 0) return [];

  return entries
    .filter((entry) => entry.command.toLocaleLowerCase().includes(query))
    .sort(
      (a, b) =>
        Number(b.command.toLocaleLowerCase().startsWith(query)) -
          Number(a.command.toLocaleLowerCase().startsWith(query)) ||
        b.lastUsed - a.lastUsed ||
        a.command.localeCompare(b.command)
    )
    .slice(0, limit);
}

/** The persisted scope includes the login identity, not just the display alias. */
export function historyScope(parts: {
  name: string;
  user?: string;
  hostname?: string;
  port?: number;
}): string {
  return JSON.stringify([parts.name, parts.user ?? '', parts.hostname ?? '', parts.port ?? 0]);
}

export interface CommandLineState {
  text: string;
  cursor: number;
  /** False after an editing sequence we cannot model safely, such as shell history. */
  known: boolean;
  /** True while a hidden password/passphrase prompt is active. */
  sensitive: boolean;
}

export interface CommandLineInputResult {
  state: CommandLineState;
  submitted: string[];
  cancelled: boolean;
}

export function emptyCommandLine(): CommandLineState {
  return { text: '', cursor: 0, known: true, sensitive: false };
}

function insert(state: CommandLineState, value: string): void {
  state.text = state.text.slice(0, state.cursor) + value + state.text.slice(state.cursor);
  state.cursor += value.length;
}

function eraseBackward(state: CommandLineState): void {
  if (state.cursor === 0) return;
  state.text = state.text.slice(0, state.cursor - 1) + state.text.slice(state.cursor);
  state.cursor -= 1;
}

function eraseWord(state: CommandLineState): void {
  const before = state.text.slice(0, state.cursor);
  const kept = before.replace(/\s+\S*$/, '').replace(/\s+$/, '');
  state.text = kept + state.text.slice(state.cursor);
  state.cursor = kept.length;
}

function escapeSequenceAt(data: string, offset: number): string | null {
  const match = /^\x1b(?:\[[0-?]*[ -/]*[@-~]|O[0-9A-Z])/.exec(data.slice(offset));
  return match?.[0] ?? null;
}

function applyEscape(state: CommandLineState, sequence: string): void {
  if (sequence === '\x1b[D' || sequence === '\x1bOD') state.cursor = Math.max(0, state.cursor - 1);
  else if (sequence === '\x1b[C' || sequence === '\x1bOC') {
    state.cursor = Math.min(state.text.length, state.cursor + 1);
  } else if (sequence === '\x1b[H' || sequence === '\x1bOH' || sequence === '\x1b[1~') {
    state.cursor = 0;
  } else if (sequence === '\x1b[F' || sequence === '\x1bOF' || sequence === '\x1b[4~') {
    state.cursor = state.text.length;
  } else if (sequence === '\x1b[3~') {
    state.text = state.text.slice(0, state.cursor) + state.text.slice(state.cursor + 1);
  } else {
    // Up/down history, Tab completion and vi sequences change the remote editor's
    // buffer in ways the local tracker cannot reproduce.
    state.known = false;
  }
}

/** Apply the bytes xterm sent to the shell and collect accepted command lines. */
export function applyCommandLineInput(
  initial: CommandLineState,
  data: string
): CommandLineInputResult {
  const state: CommandLineState = { ...initial };
  const submitted: string[] = [];
  let cancelled = false;
  let sawLineBreak = false;
  let multilineInput = false;

  for (let i = 0; i < data.length; ) {
    const code = data.charCodeAt(i);
    const char = data[i];

    if (char === '\x1b') {
      const sequence = escapeSequenceAt(data, i);
      if (sequence) {
        applyEscape(state, sequence);
        i += sequence.length;
      } else {
        state.known = false;
        i += 1;
      }
      continue;
    }

    if (char === '\r' || char === '\n') {
      if (sawLineBreak || /[^\r\n]/.test(data.slice(i + 1))) multilineInput = true;
      if (!multilineInput && state.known && !state.sensitive && state.text.trim()) {
        submitted.push(state.text);
      }
      sawLineBreak = true;
      state.text = '';
      state.cursor = 0;
      state.known = true;
      state.sensitive = false;
      i += 1;
      continue;
    }

    if (code === 3 || code === 4) {
      state.text = '';
      state.cursor = 0;
      state.known = true;
      state.sensitive = false;
      cancelled = true;
      i += 1;
      continue;
    }
    if (code === 1) {
      state.cursor = 0;
      i += 1;
      continue;
    }
    if (code === 5) {
      state.cursor = state.text.length;
      i += 1;
      continue;
    }
    if (code === 8 || code === 127) {
      eraseBackward(state);
      i += 1;
      continue;
    }
    if (code === 21) {
      state.text = state.text.slice(state.cursor);
      state.cursor = 0;
      i += 1;
      continue;
    }
    if (code === 23) {
      eraseWord(state);
      i += 1;
      continue;
    }
    if (code === 9 || code < 0x20) {
      state.known = false;
      i += 1;
      continue;
    }

    const point = data.codePointAt(i) ?? code;
    const value = String.fromCodePoint(point);
    insert(state, value);
    i += value.length;
  }

  return { state, submitted: multilineInput ? [] : submitted, cancelled };
}

export function setSensitivePrompt(state: CommandLineState, sensitive: boolean): CommandLineState {
  return { ...state, sensitive };
}
