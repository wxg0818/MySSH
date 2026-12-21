// Input classification and paste helpers for multi-terminal synchronized input (M1).
// Filters terminal protocol responses that xterm 6 emits through `onData` so they
// are never broadcast to sibling terminals.

const BRACKETED_PASTE_START = '\x1b[200~';
const BRACKETED_PASTE_END = '\x1b[201~';

// Terminal responses emitted by xterm itself (CPR, DA1/DA2/DA3, focus reports,
// mouse reports, OSC color replies, DCS/XTVERSION replies) — must stay local.
const PROTOCOL_REPLY_RE =
  /^(?:\x1b\[\d+;\d+R|\x1b\[[?>=]?[\d;]*c|\x1b\[[IO]|\x1b\[<\d+;\d+;\d+[Mm]|\x1b\[M[\s\S]{3}|\x1b\][\s\S]*(?:\x07|\x1b\\)|\x1bP[\s\S]*\x1b\\)$/;

export type SyncInputKind = 'protocol' | 'user';

export function classifyTerminalInput(data: string): SyncInputKind {
  if (!data) return 'protocol';
  if (PROTOCOL_REPLY_RE.test(data)) return 'protocol';
  return 'user';
}

export interface UnwrappedPaste {
  isBracketed: boolean;
  text: string;
}

export function unwrapBracketedPaste(data: string): UnwrappedPaste {
  if (data.startsWith(BRACKETED_PASTE_START) && data.endsWith(BRACKETED_PASTE_END)) {
    return {
      isBracketed: true,
      text: data.slice(BRACKETED_PASTE_START.length, data.length - BRACKETED_PASTE_END.length)
    };
  }
  return { isBracketed: false, text: data };
}

export function wrapForTerminalPaste(text: string, bracketedPasteMode: boolean): string {
  return bracketedPasteMode ? `${BRACKETED_PASTE_START}${text}${BRACKETED_PASTE_END}` : text;
}

export function containsSubmitNewline(data: string): boolean {
  return data.includes('\r') || data.includes('\n');
}

export function isMultiLineText(text: string): boolean {
  const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const trimmedTrailing = normalized.replace(/\n+$/, '');
  return trimmedTrailing.includes('\n');
}
