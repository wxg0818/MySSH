import { afterEach, describe, expect, it } from 'vitest';
import { get } from 'svelte/store';
import { language } from '$lib/stores/language';
import { SNIPPET_COPY, snippetCopy } from './snippetCopy';

/** Every key path, functions and nested tables included, so a key missing on
 *  one side (or a nested table out of step) shows up by name. */
function keyPaths(value: unknown, prefix = ''): string[] {
  if (value === null || typeof value !== 'object') return [prefix];
  return Object.entries(value as Record<string, unknown>)
    .flatMap(([key, v]) => keyPaths(v, prefix ? `${prefix}.${key}` : key))
    .sort();
}

describe('snippet copy', () => {
  afterEach(() => language.set('en'));

  it('has the same keys in both languages', () => {
    expect(keyPaths(SNIPPET_COPY.zh)).toEqual(keyPaths(SNIPPET_COPY.en));
  });

  it('names every template category in both languages', () => {
    for (const table of [SNIPPET_COPY.en, SNIPPET_COPY.zh]) {
      expect(Object.keys(table.categories).sort()).toEqual(
        ['container', 'logs', 'network', 'service', 'system']
      );
      expect(Object.values(table.categories).every((label) => label.length > 0)).toBe(true);
    }
  });

  it('follows the interface language', () => {
    language.set('zh-CN');
    expect(get(snippetCopy).newSnippet).toBe('新建片段');
    expect(get(snippetCopy).runOn(2)).toBe('在 2 台主机上运行');
    language.set('en');
    expect(get(snippetCopy).newSnippet).toBe('New snippet');
    expect(get(snippetCopy).runOn(1)).toBe('Run on 1 host');
  });
});
