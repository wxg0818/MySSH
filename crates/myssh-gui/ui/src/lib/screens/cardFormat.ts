// Pure text for the dashboard card's info pills (2026-12-11 redesign).

import type { IconName } from '$lib/theme';

/** `parse_uptime`'s output in short Chinese: `31 days` → `31 天`, `3:45` → `3 小时`,
 *  `45 min` → `45 分钟`. Anything unrecognised is shown as it came. */
export function formatUptime(raw: string | undefined | null): string {
  const s = raw?.trim();
  if (!s) return '—';
  const days = /^(\d+)\s+days?\b/i.exec(s);
  if (days) return `${days[1]} 天`;
  const clock = /^(\d+):(\d{2})$/.exec(s);
  if (clock) {
    const h = Number(clock[1]);
    return h > 0 ? `${h} 小时` : `${Number(clock[2])} 分钟`;
  }
  const hours = /^(\d+)\s+(?:hrs?|hours?)\b/i.exec(s);
  if (hours) return `${hours[1]} 小时`;
  const mins = /^(\d+)\s+(?:mins?|minutes?)\b/i.exec(s);
  if (mins) return `${mins[1]} 分钟`;
  if (/^\d+\s+secs?\b/i.test(s)) return '刚启动';
  return s;
}

const LINUX = /linux|ubuntu|debian|centos|rocky|alma|fedora|red ?hat|rhel|suse|arch|alpine|kylin|uos|deepin|openeuler|anolis/i;

/** The pill's icon: a penguin for a Linux system, a monitor for anything else. */
export function osIcon(raw: string | undefined | null): IconName {
  return raw && LINUX.test(raw) ? 'penguin' : 'monitor';
}
