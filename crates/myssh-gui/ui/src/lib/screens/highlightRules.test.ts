import { describe, expect, it } from 'vitest';
import {
  ALL_BUILTINS_ON,
  colorizeLine,
  compileRules,
  ruleProblem,
  MAX_PATTERN,
  type HighlightRule
} from './terminalHighlight';
import { previewLines } from './highlightView';
import { exportRules, importRules, readRule } from '$lib/stores/highlightRules';

const ESC = '\x1b';
const c = (sgr: string, word: string) => `${ESC}[${sgr}m${word}${ESC}[0m`;
const rule = (over: Partial<HighlightRule>): HighlightRule => ({
  id: 'a',
  name: '规则',
  pattern: 'x',
  color: 'yellow',
  bold: false,
  underline: false,
  ignoreCase: false,
  wholeLine: false,
  enabled: true,
  ...over
});

describe('rule validation', () => {
  it('names the first problem', () => {
    expect(ruleProblem(rule({ name: ' ' }))?.kind).toBe('nameRequired');
    expect(ruleProblem(rule({ pattern: '' }))?.kind).toBe('patternRequired');
    expect(ruleProblem(rule({ pattern: 'a'.repeat(MAX_PATTERN + 1) }))?.kind).toBe('patternTooLong');
    expect(ruleProblem(rule({ pattern: '(abc' }))?.kind).toBe('invalid');
    expect(ruleProblem(rule({ pattern: 'a*' }))?.kind).toBe('matchesEmpty');
    expect(ruleProblem(rule({ pattern: '拨测任务:[0-9a-f-]+' }))).toBeNull();
  });
});

describe('compiled rules', () => {
  it('puts my rules first, so they win over a built-in on the same text', () => {
    const rules = compileRules([rule({ pattern: 'INFO', color: 'green', bold: true })], ALL_BUILTINS_ON);
    expect(colorizeLine('a INFO b', rules)).toBe(`a ${c('1;32', 'INFO')} b`);
  });

  it('honours order among my rules, case folding, and disabled or invalid ones', () => {
    const rules = compileRules(
      [
        rule({ id: '1', pattern: 'job', color: 'red', ignoreCase: true }),
        rule({ id: '2', pattern: 'JOB', color: 'blue' }),
        rule({ id: '3', pattern: 'off', enabled: false }),
        rule({ id: '4', pattern: '(bad' })
      ],
      ALL_BUILTINS_ON
    );
    expect(colorizeLine('JOB off', rules)).toBe(`${c('31', 'JOB')} off`);
  });

  it('colours a whole line, and nothing else in it, when a whole-line rule matches', () => {
    const rules = compileRules([rule({ pattern: 'OutOfMemory', color: 'red', bold: true, wholeLine: true })], ALL_BUILTINS_ON);
    const line = 'java.lang.OutOfMemoryError: Java heap space';
    expect(colorizeLine(line, rules)).toBe(c('1;31', line));
    expect(colorizeLine('INFO fine', rules)).toBe(`${c('34', 'INFO')} fine`);
  });

  it('leaves a built-in group out when it is switched off', () => {
    const rules = compileRules([], { ...ALL_BUILTINS_ON, level: false });
    expect(colorizeLine('INFO 10.0.0.1', rules)).toBe(`INFO ${c('95', '10.0.0.1')}`);
  });
});

describe('preview', () => {
  it('splits text into coloured pieces as the terminal would', () => {
    const rules = compileRules([rule({ pattern: '拨测任务', color: 'yellow', underline: true })], ALL_BUILTINS_ON);
    const [line] = previewLines('job 拨测任务 INFO', rules);
    expect(line).toEqual([
      { text: 'job ', cls: '' },
      { text: '拨测任务', cls: 'text-hl-yellow underline' },
      { text: ' ', cls: '' },
      { text: 'INFO', cls: 'text-hl-blue' }
    ]);
    expect(previewLines('', rules)).toEqual([[{ text: '', cls: '' }]]);
  });
});

describe('import and export', () => {
  it('round-trips, skipping duplicates and invalid rules', () => {
    const mine = [rule({ id: '1', pattern: 'job' })];
    const text = exportRules([...mine, rule({ id: '2', name: '另一条', pattern: 'probe', color: 'cyan' })]);
    expect(text).not.toContain('"id"');
    const result = importRules(mine, text);
    expect(result.added).toBe(1);
    expect(result.skipped).toBe(1);
    expect(result.rules.map((r) => r.pattern)).toEqual(['job', 'probe']);
    expect(result.rules[1].id).not.toBe('2');

    const bare = importRules([], JSON.stringify([{ name: 'n', pattern: 'a*' }, { name: 'm', pattern: 'ok' }]));
    expect(bare.added).toBe(1);
    expect(bare.skipped).toBe(1);
    expect(() => importRules([], '{"nope":1}')).toThrow();
    expect(() => importRules([], 'not json')).toThrow();
  });

  it('reads a stored rule defensively', () => {
    expect(readRule({ name: 'n', pattern: 'p', color: 'chartreuse' })).toMatchObject({
      color: 'yellow',
      bold: false,
      enabled: true
    });
    expect(readRule({ name: 1 })).toBeNull();
  });
});
