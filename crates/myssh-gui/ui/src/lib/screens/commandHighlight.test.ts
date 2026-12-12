import { describe, expect, it } from 'vitest';
import { highlightCommand } from './commandHighlight';

const kinds = (s: string) => highlightCommand(s).map((x) => [x.kind, x.text]);

describe('command highlight', () => {
  it('marks the command word and the params', () => {
    expect(kinds('systemctl restart {{service}}')).toEqual([
      ['cmd', 'systemctl'],
      ['plain', ' restart '],
      ['param', '{{service}}']
    ]);
  });

  it('starts a new command after each operator, past assignments', () => {
    expect(kinds('LC_ALL=C ps aux | head -11; uptime')).toEqual([
      ['plain', 'LC_ALL=C '],
      ['cmd', 'ps'],
      ['plain', ' aux | '],
      ['cmd', 'head'],
      ['plain', ' -11; '],
      ['cmd', 'uptime']
    ]);
  });

  it('reads 2>&1 as a redirect, not a new command', () => {
    expect(kinds('docker logs {{container}} 2>&1')).toEqual([
      ['cmd', 'docker'],
      ['plain', ' logs '],
      ['param', '{{container}}'],
      ['plain', ' 2>&1']
    ]);
  });

  it('keeps every character, odd braces included', () => {
    for (const s of ["docker ps --format '{{.Names}}'", 'echo {{a', 'ss sport = :{{port}} 2>&1', '']) {
      expect(highlightCommand(s).map((x) => x.text).join('')).toBe(s);
    }
  });
});
