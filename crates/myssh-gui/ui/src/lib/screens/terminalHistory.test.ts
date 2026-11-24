import { describe, expect, it } from 'vitest';
import {
  applyCommandLineInput,
  emptyCommandLine,
  historyScope,
  recordHistory,
  suggestHistory,
  type HistoryEntry
} from './terminalHistory';

describe('terminal history suggestions', () => {
  const entries: HistoryEntry[] = [
    { command: 'less /var/log/syslog', lastUsed: 3 },
    { command: 'passwd', lastUsed: 2 },
    { command: 'ssh -p 22 root@example', lastUsed: 4 },
    { command: 'ss -tunlp', lastUsed: 1 }
  ];

  it('prioritises prefix matches before substring matches', () => {
    expect(suggestHistory(entries, 'ss').map((entry) => entry.command)).toEqual([
      'ssh -p 22 root@example',
      'ss -tunlp',
      'less /var/log/syslog',
      'passwd'
    ]);
  });

  it('deduplicates a command and keeps its newest timestamp', () => {
    const result = recordHistory(entries, 'ss -tunlp', 10);
    expect(result.filter((entry) => entry.command === 'ss -tunlp')).toEqual([
      { command: 'ss -tunlp', lastUsed: 10 }
    ]);
  });

  it('keeps host identity components in the scope', () => {
    expect(historyScope({ name: 'web', user: 'root', hostname: '10.0.0.2', port: 22 })).not.toBe(
      historyScope({ name: 'web', user: 'deploy', hostname: '10.0.0.2', port: 22 })
    );
  });
});

describe('command line tracking', () => {
  it('collects a printable command and submits it on Enter', () => {
    const result = applyCommandLineInput(emptyCommandLine(), 'ss -tunlp\r');
    expect(result.submitted).toEqual(['ss -tunlp']);
    expect(result.state.text).toBe('');
  });

  it('tracks cursor movement and backspace without touching the remote output', () => {
    const result = applyCommandLineInput(emptyCommandLine(), 'abcd\x1b[D\x7f');
    expect(result.state.text).toBe('abd');
    expect(result.state.cursor).toBe(2);
  });

  it('does not record shell history or control sequences as commands', () => {
    const result = applyCommandLineInput(emptyCommandLine(), 'ss\x1b[A\r');
    expect(result.submitted).toEqual([]);
  });

  it('does not record a hidden password prompt', () => {
    const result = applyCommandLineInput(
      { ...emptyCommandLine(), sensitive: true },
      'secret\r'
    );
    expect(result.submitted).toEqual([]);
  });

  it('does not treat a multiline paste as separate shell commands', () => {
    const result = applyCommandLineInput(emptyCommandLine(), 'echo one\necho two');
    expect(result.submitted).toEqual([]);
  });
});
