import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// 2026-12-11 (去黑块): selected states, solid buttons, toggles, progress bars and drop
// highlights use the blue `primary` family. The ink `accent` token stays for the logo
// only, so no component fills, rings or borders anything with it any more.
const SRC = fileURLToPath(new URL('../..', import.meta.url));
const ACCENT_CLASS = /(?:^|[\s'"{:])(?:[a-z-]+:)*(?:bg|text|border|ring|accent|fill|stroke|outline)-accent(?:-fg)?\b/;

describe('no black accent fills in components', () => {
  it('no .svelte file uses an accent colour class', () => {
    const files = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
      .filter((f) => f.endsWith('.svelte'))
      .map((f) => join(SRC, f));
    expect(files.length).toBeGreaterThan(0);
    const offenders: string[] = [];
    for (const file of files) {
      readFileSync(file, 'utf8')
        .split('\n')
        .forEach((line, i) => {
          if (ACCENT_CLASS.test(line)) offenders.push(`${file}:${i + 1}  ${line.trim()}`);
        });
    }
    expect(offenders).toEqual([]);
  });
});
