// Drawing highlight rules outside the terminal (2026-12-11): the Settings preview
// and swatches. Class names are spelled out so Tailwind keeps them.

import type { HighlightColor, Rule } from './terminalHighlight';
import { highlightSpans, MAX_LINE } from './terminalHighlight';

export const HL_TEXT: Record<HighlightColor, string> = {
  red: 'text-hl-red',
  green: 'text-hl-green',
  yellow: 'text-hl-yellow',
  blue: 'text-hl-blue',
  magenta: 'text-hl-magenta',
  cyan: 'text-hl-cyan',
  gray: 'text-hl-gray',
  pink: 'text-hl-pink'
};

export const HL_BG: Record<HighlightColor, string> = {
  red: 'bg-hl-red',
  green: 'bg-hl-green',
  yellow: 'bg-hl-yellow',
  blue: 'bg-hl-blue',
  magenta: 'bg-hl-magenta',
  cyan: 'bg-hl-cyan',
  gray: 'bg-hl-gray',
  pink: 'bg-hl-pink'
};

/** The classes for one look. */
export function lookClass(look: { color: HighlightColor; bold?: boolean; underline?: boolean }): string {
  return [HL_TEXT[look.color], look.bold ? 'font-bold' : '', look.underline ? 'underline' : '']
    .filter(Boolean)
    .join(' ');
}

export interface PreviewPiece {
  text: string;
  /** Empty for uncoloured text. */
  cls: string;
}

export const PREVIEW_MAX_LINES = 40;

/** `text` split into lines and coloured by `rules`, as the terminal would. */
export function previewLines(text: string, rules: readonly Rule[]): PreviewPiece[][] {
  return text
    .split(/\r?\n/)
    .slice(0, PREVIEW_MAX_LINES)
    .map((line) => {
      if (line.length > MAX_LINE) return [{ text: line, cls: '' }];
      const pieces: PreviewPiece[] = [];
      let at = 0;
      for (const s of highlightSpans(line, rules)) {
        if (s.start > at) pieces.push({ text: line.slice(at, s.start), cls: '' });
        pieces.push({ text: line.slice(s.start, s.end), cls: lookClass(s.rule) });
        at = s.end;
      }
      if (at < line.length || pieces.length === 0) pieces.push({ text: line.slice(at), cls: '' });
      return pieces;
    });
}

export const SAMPLE_LOG = [
  '2026-12-11 17:00:00,261 INFO [Thread-17-/] o.s.m.s.h.BaseJobHandler [BaseJobHandler.java:81]',
  '                    任务信息：jobName=拨测任务:82f99dcc-a7ee-4f5c-995d-ac0b2b24e24f, jobType=PROBE_JOB_SCHEDULED, xxlJobId=219',
  '2026-12-11 17:00:01,042 WARN  [probe-7] retry 2/3 for 185.104.177.43:502, last: timeout',
  '2026-12-11 17:00:02,507 ERROR [probe-7] probe failed, see https://wiki.example.com/probe',
  'java.lang.OutOfMemoryError: Java heap space',
  '\tat com.ict.probe.ProbeClient.open(ProbeClient.java:88)'
].join('\n');
