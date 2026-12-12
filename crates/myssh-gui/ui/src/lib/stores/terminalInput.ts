// Typing text into a live terminal from outside it (2026-12-11): the session bar's
// 快捷指令 menu fills a command into the focused pane without running it. Each
// TerminalView registers a sink for its session; a fill goes through xterm's own
// paste, so it lands at the cursor after whatever is already typed and uses
// bracketed paste when the remote shell asked for it. Nothing here sends Enter.
// (Session.pendingInput is the other path: typed once, with Enter, into a new tab.)

import { writable } from 'svelte/store';

export type PasteResult = 'ok' | 'unavailable' | 'multiline';
type Sink = (text: string) => PasteResult;

const sinks = new Map<number, Sink>();

/** Terminal sessions currently showing the alternate screen (vim, top, less…). */
export const alternateScreens = writable<Set<number>>(new Set());

export function setAlternateScreen(id: number, on: boolean): void {
  alternateScreens.update((set) => {
    if (set.has(id) === on) return set;
    const next = new Set(set);
    if (on) next.add(id);
    else next.delete(id);
    return next;
  });
}

export function registerTerminalSink(id: number, sink: Sink): () => void {
  sinks.set(id, sink);
  return () => {
    if (sinks.get(id) === sink) sinks.delete(id);
  };
}

/** Fills `text` into terminal `id`'s prompt. 'unavailable' when it is not live. */
export function pasteIntoTerminal(id: number, text: string): PasteResult {
  const sink = sinks.get(id);
  return sink ? sink(text) : 'unavailable';
}

/** The text as it is filled: trailing whitespace and newlines dropped, so a fill can
 *  never press Enter by itself. */
export function prepareFill(text: string): string {
  return text.replace(/\s+$/, '');
}

/** Whether a fill would run lines on its own: a multi-line command where the shell
 *  has not turned bracketed paste on, so every newline would act as Enter. */
export function wouldRunLines(text: string, bracketedPaste: boolean): boolean {
  return !bracketedPaste && /[\r\n]/.test(text);
}
