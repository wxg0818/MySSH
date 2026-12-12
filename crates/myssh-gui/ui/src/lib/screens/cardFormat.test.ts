import { describe, expect, it } from 'vitest';
import { formatUptime, osIcon } from './cardFormat';

describe('card pills', () => {
  it('shortens the uptime', () => {
    expect(formatUptime('31 days')).toBe('31 天');
    expect(formatUptime('1 day')).toBe('1 天');
    expect(formatUptime('3:45')).toBe('3 小时');
    expect(formatUptime('0:07')).toBe('7 分钟');
    expect(formatUptime('45 min')).toBe('45 分钟');
    expect(formatUptime('2 hrs')).toBe('2 小时');
    expect(formatUptime('12 secs')).toBe('刚启动');
    expect(formatUptime(undefined)).toBe('—');
    expect(formatUptime('a while')).toBe('a while');
  });

  it('picks a penguin for Linux', () => {
    expect(osIcon('Ubuntu 22.04')).toBe('penguin');
    expect(osIcon('Linux')).toBe('penguin');
    expect(osIcon('macOS 14.2')).toBe('monitor');
    expect(osIcon(undefined)).toBe('monitor');
  });
});
