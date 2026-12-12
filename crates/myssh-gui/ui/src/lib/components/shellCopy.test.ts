import { describe, expect, it } from 'vitest';
import { SHELL_COPY } from './shellCopy';

// Every key in both tables, with the same kind of value (string, function arity,
// nested table), and no Chinese left behind in the English one.
function shape(value: unknown): unknown {
  if (typeof value === 'function') return `fn/${value.length}`;
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, shape(v)]));
  return typeof value;
}

function strings(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (typeof value === 'function') return [String((value as (...a: unknown[]) => unknown)(1, 1))];
  if (value && typeof value === 'object') return Object.values(value).flatMap(strings);
  return [];
}

describe('shell copy', () => {
  it('has the same keys in English and Chinese', () => {
    expect(shape(SHELL_COPY.zh)).toEqual(shape(SHELL_COPY.en));
  });

  it('keeps Chinese out of the English table and every Chinese string filled', () => {
    for (const s of strings(SHELL_COPY.en)) expect(s, s).not.toMatch(/[\u4e00-\u9fff]/);
    for (const s of strings(SHELL_COPY.zh)) expect(s.trim().length, s).toBeGreaterThan(0);
  });

  it('names the sidebar entries in Chinese', () => {
    expect(SHELL_COPY.zh.nav).toEqual({
      dashboard: '主机总览',
      snippets: '命令片段',
      hidden: '隐藏主机',
      terminal: '终端',
      settings: '设置'
    });
  });
});
