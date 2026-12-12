import type { SessionStatus } from '$lib/stores/sessions';
import type { Status } from '$lib/theme';

// Pure text for the status bar's focused-pane summary (2026-12-11, 多开识别).

export const SESSION_STATUS_TEXT: Record<SessionStatus, string> = {
  connecting: '正在连接',
  connected: '已连接',
  unsupported: '不支持',
  failed: '连接失败',
  closed: '已断开',
  unknown: '状态未知'
};

/** The right-hand side: `窗格 i/n` inside a split, then `SFTP 就绪` once the pane's
 *  paired file browser is connected; empty when neither applies. */
export function paneSummary(pane: { index: number; total: number } | null, sftpReady: boolean): string {
  const parts: string[] = [];
  if (pane && pane.total > 1) parts.push(`窗格 ${pane.index}/${pane.total}`);
  if (sftpReady) parts.push('SFTP 就绪');
  return parts.join(' · ');
}

/** The latency text colour, on the same bands as the dashboard's latency pill. */
export const LATENCY_TEXT: Record<Status, string> = {
  ok: 'text-status-ok',
  warn: 'text-status-warn',
  crit: 'text-status-crit',
  off: 'text-status-off',
  unknown: 'text-muted'
};
