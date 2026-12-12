import { describe, expect, it } from 'vitest';
import { formatLatency, latencyStatus } from './latency';

describe('latency readout', () => {
  it('formats a reading, a timeout and a host not measured yet', () => {
    expect(formatLatency(undefined)).toBe('—');
    expect(formatLatency(null)).toBe('超时');
    expect(formatLatency(0.4)).toBe('<1 ms');
    expect(formatLatency(4.4)).toBe('4 ms');
    expect(formatLatency(999.4)).toBe('999 ms');
    expect(formatLatency(1250)).toBe('1.3 s');
  });

  it('bands the dot by latency', () => {
    expect(latencyStatus(undefined)).toBe('unknown');
    expect(latencyStatus(null)).toBe('off');
    expect(latencyStatus(4)).toBe('ok');
    expect(latencyStatus(99.9)).toBe('ok');
    expect(latencyStatus(100)).toBe('warn');
    expect(latencyStatus(299)).toBe('warn');
    expect(latencyStatus(300)).toBe('crit');
  });
});
