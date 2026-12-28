import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clampInterval, driveMetricsRefresh, refreshInterval } from './settings';

describe('clampInterval', () => {
  it('accepts positive numbers and rounds them', () => {
    expect(clampInterval(30)).toBe(30);
    expect(clampInterval('60')).toBe(60);
    expect(clampInterval(12.7)).toBe(13);
  });

  it('falls back to the default for junk or non-positive values', () => {
    expect(clampInterval('abc')).toBe(30);
    expect(clampInterval(0)).toBe(30);
    expect(clampInterval(-5)).toBe(30);
    expect(clampInterval(Number.NaN)).toBe(30);
  });
});

describe('driveMetricsRefresh', () => {
  beforeEach(() => refreshInterval.set(30));

  it('arms on the current interval, re-arms when it changes, and disposes cleanly', () => {
    const refresh = vi.fn();
    let nextId = 1;
    const cleared: number[] = [];
    const armed: Array<{ ms: number; id: number }> = [];
    const fakeSet = ((_fn: () => void, ms?: number) => {
      const id = nextId++;
      armed.push({ ms: ms ?? 0, id });
      return id;
    }) as unknown as typeof setInterval;
    const fakeClear = ((id?: number) => {
      if (id !== undefined) cleared.push(id);
    }) as unknown as typeof clearInterval;

    refreshInterval.set(30);
    const stop = driveMetricsRefresh(refresh, fakeSet, fakeClear);
    // Subscribing arms immediately at the current interval.
    expect(armed.at(-1)?.ms).toBe(30_000);
    const firstTimer = armed.at(-1)!.id;

    // Changing the interval clears the old timer and re-arms at the new one.
    refreshInterval.set(10);
    expect(cleared).toContain(firstTimer);
    expect(armed.at(-1)?.ms).toBe(10_000);

    // Disposing clears the live timer.
    const lastTimer = armed.at(-1)!.id;
    stop();
    expect(cleared).toContain(lastTimer);
  });

  it('invokes the provided refresh callback as the timer body', () => {
    const refresh = vi.fn();
    let body: (() => void) | undefined;
    const fakeSet = ((fn: () => void) => {
      body = fn;
      return 1;
    }) as unknown as typeof setInterval;
    const fakeClear = (() => {}) as unknown as typeof clearInterval;

    const stop = driveMetricsRefresh(refresh, fakeSet, fakeClear);
    body?.();
    expect(refresh).toHaveBeenCalledTimes(1);
    stop();
  });
});

describe('download settings stores', () => {
  it('defaults directDownload to true and toggles cleanly', async () => {
    const { get } = await import('svelte/store');
    const { directDownload } = await import('./settings');
    expect(get(directDownload)).toBe(true);
    directDownload.toggle();
    expect(get(directDownload)).toBe(false);
    directDownload.set(true);
    expect(get(directDownload)).toBe(true);
  });

  it('trims custom defaultDownloadDir and resets back to system default', async () => {
    const { get } = await import('svelte/store');
    const { defaultDownloadDir } = await import('./settings');
    defaultDownloadDir.set('  /tmp/myssh-downloads  ');
    expect(get(defaultDownloadDir)).toBe('/tmp/myssh-downloads');
    defaultDownloadDir.reset();
    expect(get(defaultDownloadDir)).toBe('');
  });
});

describe('server resource settings stores', () => {
  it('clamps topProcessCount to 1..6 and falls back to 3 for invalid input', async () => {
    const { clampTopProcessCount, TOP_PROCESS_MIN, TOP_PROCESS_MAX } = await import('./settings');
    expect(TOP_PROCESS_MIN).toBe(1);
    expect(TOP_PROCESS_MAX).toBe(6);
    expect(clampTopProcessCount(1)).toBe(1);
    expect(clampTopProcessCount(6)).toBe(6);
    expect(clampTopProcessCount('4')).toBe(4);
    expect(clampTopProcessCount(99)).toBe(6);
    expect(clampTopProcessCount(0)).toBe(3);
    expect(clampTopProcessCount(-2)).toBe(3);
    expect(clampTopProcessCount('abc')).toBe(3);
  });

  it('defaults resourceDetailsDefaultOpen to false and topProcessCount to 3', async () => {
    const { get } = await import('svelte/store');
    const { resourceDetailsDefaultOpen, topProcessCount } = await import('./settings');
    expect(get(resourceDetailsDefaultOpen)).toBe(false);
    resourceDetailsDefaultOpen.toggle();
    expect(get(resourceDetailsDefaultOpen)).toBe(true);
    resourceDetailsDefaultOpen.set(false);
    expect(get(resourceDetailsDefaultOpen)).toBe(false);

    expect(get(topProcessCount)).toBe(3);
    topProcessCount.set(5);
    expect(get(topProcessCount)).toBe(5);
    topProcessCount.set(3);
  });
});
