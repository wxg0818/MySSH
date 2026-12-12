import { describe, expect, it } from 'vitest';
import { OutputHighlighter, colorizeLine, MAX_LINE } from './terminalHighlight';

const ESC = '\x1b';
const strip = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, '');
/** `word` wrapped in the given SGR. */
const c = (sgr: string, word: string) => `${ESC}[${sgr}m${word}${ESC}[0m`;

describe('colorizeLine', () => {
  it('colours the parts of a log line and leaves the text itself as it was', () => {
    const line = '2026-12-11 17:00:00,261 INFO [Thread-17-/] o.s.m.s.h.BaseJobHandler [BaseJobHandler.java:81]';
    const out = colorizeLine(line);
    expect(strip(out)).toBe(line);
    expect(out).toContain(c('36', '2026-12-11 17:00:00,261'));
    expect(out).toContain(c('34', 'INFO'));
    expect(out).toContain(c('90', '[BaseJobHandler.java:81]'));
  });

  it('colours levels, ids, addresses, URLs, exceptions and outcomes', () => {
    expect(colorizeLine('ERROR boom')).toContain(c('1;31', 'ERROR'));
    expect(colorizeLine('WARN  slow')).toContain(c('33', 'WARN'));
    expect(colorizeLine('DEBUG x')).toContain(c('90', 'DEBUG'));
    expect(colorizeLine('job 82f99dcc-a7ee-4f5c-995d-ac0b2b24e24f')).toContain(
      c('35', '82f99dcc-a7ee-4f5c-995d-ac0b2b24e24f')
    );
    expect(colorizeLine('to 10.220.100.25:8080 ok')).toContain(c('95', '10.220.100.25:8080'));
    expect(colorizeLine('to 10.220.100.25:8080 ok')).toContain(c('32', 'ok'));
    expect(colorizeLine('java.net.ConnectException: Connection refused')).toContain(
      c('31', 'java.net.ConnectException')
    );
    expect(colorizeLine('java.net.ConnectException: Connection refused')).toContain(c('31', 'refused'));
    expect(colorizeLine('\tat com.ict.probe.ProbeClient.open(ProbeClient.java:88)')).toBe(
      c('90', '\tat com.ict.probe.ProbeClient.open(ProbeClient.java:88)')
    );
  });

  it('keeps a URL whole, an IP inside it included, and drops trailing punctuation', () => {
    const out = colorizeLine('see https://10.0.0.1:8443/probe.');
    expect(out).toContain(c('4;34', 'https://10.0.0.1:8443/probe'));
    expect(out.endsWith('.')).toBe(true);
    expect(out).not.toContain(c('95', '10.0.0.1:8443'));
  });

  it('leaves numbers, out-of-range addresses and words inside words alone', () => {
    expect(colorizeLine('took 120 ms, 3 rows')).toBe('took 120 ms, 3 rows');
    expect(colorizeLine('version 999.1.2.3')).toBe('version 999.1.2.3');
    expect(colorizeLine('INFORMATION token')).toBe('INFORMATION token');
  });
});

describe('OutputHighlighter', () => {
  it('colours complete lines and draws the unfinished one as sent', () => {
    const h = new OutputHighlighter();
    const out = h.push('INFO a\r\nroot@web:~# ');
    expect(out).toBe(`${c('34', 'INFO')} a\r\nroot@web:~# `);
  });

  it('leaves the rest of a line whose start was drawn as sent (an echoed command)', () => {
    const h = new OutputHighlighter();
    h.push('root@web:~# ');
    expect(h.push('echo ERROR\r\n')).toBe('echo ERROR\r\n');
    expect(h.push('ERROR next\r\n')).toBe(`${c('1;31', 'ERROR')} next\r\n`);
  });

  it('a line split across pushes is left as sent, the following ones coloured', () => {
    const h = new OutputHighlighter();
    expect(h.push('INF')).toBe('INF');
    expect(h.push('O a\nINFO b\n')).toBe(`O a\n${c('34', 'INFO')} b\n`);
  });

  it('never touches a line with escapes of its own, nor what a set colour runs into', () => {
    const h = new OutputHighlighter();
    expect(h.push(`${ESC}[1;34mconfig${ESC}[0m INFO\r\n`)).toBe(`${ESC}[1;34mconfig${ESC}[0m INFO\r\n`);
    expect(h.push(`${ESC}[31mstill red\r\n`)).toBe(`${ESC}[31mstill red\r\n`);
    expect(h.push('INFO while red\r\n')).toBe('INFO while red\r\n');
    h.push(`${ESC}[0m\r\n`);
    expect(h.push('INFO plain\r\n')).toBe(`${c('34', 'INFO')} plain\r\n`);
  });

  it('follows a 256-colour SGR without misreading its numbers', () => {
    const h = new OutputHighlighter();
    h.push(`${ESC}[38;5;1m${ESC}[39mx\n`);
    expect(h.plainState).toBe(true);
  });

  it('stays out of the alternate screen, even when the switch is split', () => {
    const h = new OutputHighlighter();
    h.push(`${ESC}[?10`);
    h.push(`49h`);
    expect(h.inAlternateScreen).toBe(true);
    expect(h.push('INFO in vim\n')).toBe('INFO in vim\n');
    h.push(`${ESC}[?1049l\n`);
    expect(h.push('INFO back\n')).toBe(`${c('34', 'INFO')} back\n`);
    expect(new OutputHighlighter().push('INFO x\n', true, true)).toBe('INFO x\n');
  });

  it('skips progress bars, control characters, long lines, and everything when off', () => {
    const h = new OutputHighlighter();
    expect(h.push('ERROR 10%\rERROR 20%\r\n')).toBe('ERROR 10%\rERROR 20%\r\n');
    expect(h.push('ERROR\x08 x\n')).toBe('ERROR\x08 x\n');
    const long = 'ERROR ' + 'x'.repeat(MAX_LINE) + '\n';
    expect(h.push(long)).toBe(long);
    expect(h.push('ERROR off\n', false)).toBe('ERROR off\n');
    expect(h.push('ERROR on\n')).toBe(`${c('1;31', 'ERROR')} on\n`);
  });

  it('gives back the exact text once the codes are stripped', () => {
    const h = new OutputHighlighter();
    const text = '2026-12-11 17:00:00,261 INFO [x] 任务信息：jobName=拨测任务:82f99dcc-a7ee-4f5c-995d-ac0b2b24e24f\r\nWARN 1.2.3.4\r\n';
    expect(strip(h.push(text))).toBe(text);
  });
});
