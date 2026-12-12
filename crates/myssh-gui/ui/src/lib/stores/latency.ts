import { writable } from 'svelte/store';
import type { Status } from '$lib/theme';

/**
 * Latest round-trip latency per host in ms, keyed by host name (tech-gui.md §3.5).
 * `null`: the last probe got no answer. No entry: not measured yet.
 */
export const latencies = writable<Map<string, number | null>>(new Map());

// Bands for the latency dot. A LAN answers in single digits; past these a shell
// starts to feel sluggish.
const OK_BELOW_MS = 100;
const WARN_BELOW_MS = 300;

export function latencyStatus(ms: number | null | undefined): Status {
  if (ms === undefined) return 'unknown';
  if (ms === null) return 'off';
  return ms < OK_BELOW_MS ? 'ok' : ms < WARN_BELOW_MS ? 'warn' : 'crit';
}

export function formatLatency(ms: number | null | undefined): string {
  if (ms === undefined) return '—';
  if (ms === null) return '超时';
  if (ms < 1) return '<1 ms';
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
}
