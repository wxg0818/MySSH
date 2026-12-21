// High-risk command classifier for multi-terminal synchronized input (M1).
// Uses lightweight shell tokenization (respecting single/double quotes and escapes)
// so harmless strings like `echo "reboot"` do not trigger false positives, while
// compound commands (`cmd1 && sudo rm -rf /`) and multi-line pastes are inspected
// segment by segment.

export type CommandRiskLevel = 'normal' | 'warning' | 'critical';

export interface CommandRisk {
  level: CommandRiskLevel;
  reasonZh: string;
  reasonEn: string;
  matchedSegment: string;
}

interface Rule {
  level: 'warning' | 'critical';
  test: (cmd: string, tokens: string[], rawSegment: string) => boolean;
  reasonZh: string;
  reasonEn: string;
}

const CRITICAL_RM_TARGETS = new Set([
  '/',
  '/*',
  '*',
  '.',
  '..',
  '~',
  '$HOME',
  '/etc',
  '/usr',
  '/var',
  '/bin',
  '/sbin',
  '/lib',
  '/lib64',
  '/boot',
  '/home',
  '/root',
  '/opt'
]);

/** Splits a shell line into compound segments separated by unquoted `;`, `|`, `&&`, `||`, or newlines. */
function splitSegments(input: string): string[] {
  const segments: string[] = [];
  let cur = '';
  let quote: "'" | '"' | null = null;
  let escaped = false;

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (escaped) {
      cur += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\' && quote !== "'") {
      cur += ch;
      escaped = true;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = null;
      cur += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === '\n' || ch === '\r' || ch === ';') {
      if (cur.trim()) segments.push(cur.trim());
      cur = '';
      continue;
    }
    if ((ch === '&' && input[i + 1] === '&') || (ch === '|' && input[i + 1] === '|')) {
      if (cur.trim()) segments.push(cur.trim());
      cur = '';
      i += 1;
      continue;
    }
    if (ch === '|') {
      if (cur.trim()) segments.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) segments.push(cur.trim());
  return segments;
}

/** Lightweight shell tokenizer: unquotes tokens and preserves arguments as words. */
function tokenize(segment: string): string[] {
  const tokens: string[] = [];
  let cur = '';
  let quote: "'" | '"' | null = null;
  let escaped = false;

  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment[i];
    if (escaped) {
      cur += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\' && quote !== "'") {
      escaped = true;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (cur.length > 0) {
        tokens.push(cur);
        cur = '';
      }
      continue;
    }
    cur += ch;
  }
  if (cur.length > 0) tokens.push(cur);
  return tokens;
}

/** Strips leading `sudo`, `env`, `nohup`, `command`, `time`, and `KEY=VAL` assignments. */
function unwrapCommand(tokens: string[]): { cmd: string; args: string[] } {
  let i = 0;
  while (i < tokens.length) {
    const t = tokens[i];
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(t)) {
      i += 1;
      continue;
    }
    const base = t.split('/').pop() ?? t;
    if (base === 'sudo' || base === 'env' || base === 'command' || base === 'nohup' || base === 'time') {
      i += 1;
      // Skip wrapper flags (e.g. `sudo -u root`, `sudo -E`)
      while (i < tokens.length && tokens[i].startsWith('-')) {
        const flag = tokens[i];
        i += 1;
        if ((flag === '-u' || flag === '-g' || flag === '-C' || flag === '-h') && i < tokens.length) {
          i += 1;
        }
      }
      continue;
    }
    return { cmd: base.toLowerCase(), args: tokens.slice(i + 1) };
  }
  return { cmd: '', args: [] };
}

function hasShortFlag(args: string[], flag: string): boolean {
  return args.some((a) => a.startsWith('-') && !a.startsWith('--') && a.slice(1).includes(flag));
}

function isDangerousRm(cmd: string, args: string[]): boolean {
  if (cmd !== 'rm') return false;
  const recursive = hasShortFlag(args, 'r') || hasShortFlag(args, 'R') || args.includes('--recursive');
  const force = hasShortFlag(args, 'f') || args.includes('--force');
  const noPreserveRoot = args.includes('--no-preserve-root');
  if (noPreserveRoot) return true;
  if (!recursive) return false;
  const targets = args.filter((a) => !a.startsWith('-'));
  if (targets.some((t) => CRITICAL_RM_TARGETS.has(t.replace(/\/+$/, '') || '/'))) return true;
  if (force && targets.some((t) => t.includes('*') || t.startsWith('$') || t.startsWith('/'))) return true;
  return force && recursive;
}

const RULES: Rule[] = [
  {
    level: 'critical',
    test: (cmd, args) => isDangerousRm(cmd, args),
    reasonZh: '递归强制删除文件/目录，可能导致不可逆的数据丢失。',
    reasonEn: 'Recursive forced deletion may permanently destroy files across all synced hosts.'
  },
  {
    level: 'critical',
    test: (cmd) => cmd.startsWith('mkfs'),
    reasonZh: '格式化文件系统会清空目标分区的所有数据。',
    reasonEn: 'Formatting a filesystem will erase all data on the target partition.'
  },
  {
    level: 'critical',
    test: (cmd, args) => cmd === 'dd' && args.some((a) => /^of=\/dev\//i.test(a)),
    reasonZh: '直接向块设备写入数据（dd of=/dev/...），可能破坏磁盘分区。',
    reasonEn: 'Direct raw disk write via dd may overwrite partitions.'
  },
  {
    level: 'critical',
    test: (cmd) => cmd === 'fdisk' || cmd === 'parted' || cmd === 'wipefs',
    reasonZh: '磁盘分区或签名擦除命令，可能导致系统无法启动或数据丢失。',
    reasonEn: 'Disk partitioning or signature wiping may cause data loss.'
  },
  {
    level: 'critical',
    test: (cmd, args) =>
      (cmd === 'chmod' || cmd === 'chown') &&
      (hasShortFlag(args, 'R') || args.includes('--recursive')) &&
      args.some((a) => !a.startsWith('-') && CRITICAL_RM_TARGETS.has(a.replace(/\/+$/, '') || '/')),
    reasonZh: '对系统关键目录递归修改权限/属主，可能破坏系统服务与 SSH 登录。',
    reasonEn: 'Recursive permission/ownership change on system directories may break the host.'
  },
  {
    level: 'critical',
    test: (cmd, args) =>
      cmd === 'shutdown' ||
      cmd === 'poweroff' ||
      cmd === 'halt' ||
      (cmd === 'init' && (args[0] === '0' || args[0] === '6')),
    reasonZh: '关机/停机命令将导致目标服务器断开连接并中断业务。',
    reasonEn: 'Shutdown/halt will disconnect servers and interrupt running services.'
  },
  {
    level: 'critical',
    test: (_cmd, _args, raw) =>
      /\b(?:drop\s+(?:database|table|schema)|truncate\s+table|flushall|flushdb)\b/i.test(raw),
    reasonZh: '检测到数据库/缓存清空指令（DROP / TRUNCATE / FLUSH），可能导致数据丢失。',
    reasonEn: 'Destructive database/cache command detected (DROP / TRUNCATE / FLUSH).'
  },
  {
    level: 'critical',
    test: (_cmd, _args, raw) => /:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/.test(raw),
    reasonZh: '检测到 Fork 炸弹，会耗尽服务器进程资源。',
    reasonEn: 'Fork bomb detected; will exhaust host process resources.'
  },
  {
    level: 'warning',
    test: (cmd) => cmd === 'reboot',
    reasonZh: '该命令将重启服务器，可能导致业务和 SSH 连接中断。',
    reasonEn: 'This command will reboot the target servers and drop connections.'
  },
  {
    level: 'warning',
    test: (cmd, args) =>
      (cmd === 'systemctl' && ['stop', 'restart', 'disable', 'mask', 'poweroff', 'reboot'].includes(args[0] ?? '')) ||
      (cmd === 'service' && ['stop', 'restart'].includes(args[1] ?? '')),
    reasonZh: '停止或重启系统服务，可能影响线上业务可用性。',
    reasonEn: 'Stopping or restarting system services may disrupt active workloads.'
  },
  {
    level: 'warning',
    test: (cmd, args) =>
      (cmd === 'iptables' && (hasShortFlag(args, 'F') || args.includes('--flush'))) ||
      (cmd === 'ufw' && (args[0] === 'disable' || args[0] === 'reset')),
    reasonZh: '清空或关闭防火墙规则，可能导致网络策略失效或连接中断。',
    reasonEn: 'Flushing or disabling firewall rules may disrupt network access.'
  },
  {
    level: 'warning',
    test: (cmd, args) =>
      cmd === 'killall' ||
      (cmd === 'pkill' && hasShortFlag(args, '9')) ||
      (cmd === 'kill' && args.includes('-1')),
    reasonZh: '批量终止进程操作，可能误杀关键守护进程。',
    reasonEn: 'Bulk process termination may stop critical services.'
  },
  {
    level: 'warning',
    test: (cmd, args) =>
      (cmd === 'docker' &&
        ((args[0] === 'system' && args[1] === 'prune') ||
          (args[0] === 'rm' && hasShortFlag(args.slice(1), 'f')) ||
          args[0] === 'stop' ||
          args[0] === 'kill')) ||
      (cmd === 'kubectl' && (args[0] === 'delete' || args[0] === 'drain')),
    reasonZh: '容器/集群破坏性操作，可能中断线上容器或 Pod。',
    reasonEn: 'Destructive container/cluster operation may disrupt running workloads.'
  }
];

/** Evaluates a command string (single or multi-line) and returns the highest detected risk. */
export function assessCommandRisk(commandText: string): CommandRisk | null {
  const segments = splitSegments(commandText);
  let highest: CommandRisk | null = null;

  for (const segment of segments) {
    const tokens = tokenize(segment);
    if (tokens.length === 0) continue;
    const { cmd, args } = unwrapCommand(tokens);
    if (!cmd) continue;

    for (const rule of RULES) {
      if (rule.test(cmd, args, segment)) {
        const risk: CommandRisk = {
          level: rule.level,
          reasonZh: rule.reasonZh,
          reasonEn: rule.reasonEn,
          matchedSegment: segment
        };
        if (risk.level === 'critical') return risk;
        if (!highest) highest = risk;
      }
    }
  }
  return highest;
}
