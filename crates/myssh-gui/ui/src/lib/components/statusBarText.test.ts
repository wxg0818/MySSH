import { describe, expect, it } from 'vitest';
import { paneSummary, SESSION_STATUS_TEXT } from './statusBarText';

describe('status bar focused-pane text', () => {
  it('shows the pane index only inside a split, then SFTP once it is ready', () => {
    expect(paneSummary(null, false)).toBe('');
    expect(paneSummary({ index: 1, total: 1 }, true)).toBe('SFTP 就绪');
    expect(paneSummary({ index: 2, total: 3 }, false)).toBe('窗格 2/3');
    expect(paneSummary({ index: 1, total: 2 }, true)).toBe('窗格 1/2 · SFTP 就绪');
  });

  it('names every session state in Chinese', () => {
    expect(SESSION_STATUS_TEXT.connected).toBe('已连接');
    expect(SESSION_STATUS_TEXT.connecting).toBe('正在连接');
    expect(SESSION_STATUS_TEXT.closed).toBe('已断开');
  });
});
