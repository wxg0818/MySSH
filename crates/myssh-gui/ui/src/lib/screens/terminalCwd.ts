// Passive terminal working-directory tracking for terminal -> SFTP sync.
// Combines three non-invasive signals:
//   1. OSC 7 (`file://host/path`) and OSC 633 (`P;Cwd=...`) shell integration
//   2. Standard shell prompt path parsing (`user@host:/usr/local$`, `root@host:~/logs#`)
//   3. Submitted `cd` command parsing with error-output filtering

/** Normalizes a POSIX absolute path (collapses `//`, resolves `.` and `..`, trims trailing `/`). */
export function normalizePosixPath(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('/')) return null;
  const parts = trimmed.split('/');
  const stack: string[] = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      stack.pop();
    } else {
      stack.push(part);
    }
  }
  return `/${stack.join('/')}`;
}

/** Infers the default POSIX home directory from the SSH login username. */
export function defaultHomeDir(user: string | undefined): string {
  const clean = user?.trim();
  if (!clean) return '/';
  if (clean === 'root') return '/root';
  return `/home/${clean}`;
}

/** Parses OSC 7 payloads such as `file://hostname/usr/local` or `file:///var/log`. */
export function parseOsc7Path(data: string): string | null {
  const trimmed = data.trim();
  if (!trimmed.startsWith('file://')) return null;
  const withoutScheme = trimmed.slice('file://'.length);
  const slash = withoutScheme.indexOf('/');
  if (slash < 0) return null;
  const encodedPath = withoutScheme.slice(slash);
  try {
    return normalizePosixPath(decodeURIComponent(encodedPath));
  } catch {
    return normalizePosixPath(encodedPath);
  }
}

/** Parses OSC 633 `P;Cwd=/path` shell-integration properties. */
export function parseOsc633Cwd(data: string): string | null {
  if (!data.startsWith('P;')) return null;
  const prop = data.slice(2);
  if (!prop.startsWith('Cwd=')) return null;
  const raw = prop
    .slice(4)
    .replace(/\\x([0-9a-f]{2})/gi, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)))
    .replace(/\\\\/g, '\\');
  return normalizePosixPath(raw);
}

/** Extracts an explicit path from common Linux/macOS prompts:
 *  - `user@host:/usr/local$ `
 *  - `root@web-1:~/app# `
 *  - `[root@web-1 /var/log]# `
 */
export function parsePromptCwd(plainLine: string, homeDir: string): string | null {
  const line = plainLine.trimEnd();
  if (!line) return null;

  // Pattern 1: `user@host:/path$` or `user@host:~/path#`
  const colonMatch = /[^\s@]+@[^\s:]+:((?:\/[^\s#$%>❯]*|~(?:\/[^\s#$%>❯]*)?))\s*[#$%>❯]$/.exec(line);
  if (colonMatch) {
    return expandHomeAndNormalize(colonMatch[1], homeDir);
  }

  // Pattern 2: `[user@host /abs/path]#` or `[user@host ~]$`
  const bracketMatch = /\[[^\s@]+@[^\s\]]+\s+((?:\/[^\]]*|~(?:\/[^\]]*)?))\]\s*[#$%>❯]$/.exec(line);
  if (bracketMatch) {
    return expandHomeAndNormalize(bracketMatch[1].trim(), homeDir);
  }

  return null;
}

function expandHomeAndNormalize(path: string, homeDir: string): string | null {
  if (path === '~') return normalizePosixPath(homeDir);
  if (path.startsWith('~/')) {
    const base = homeDir === '/' ? '' : homeDir.replace(/\/+$/, '');
    return normalizePosixPath(`${base}/${path.slice(2)}`);
  }
  return normalizePosixPath(path);
}

/** Extracts the target argument from a submitted `cd` command, or null if not a plain `cd`
 *  (e.g. contains shell variables `$VAR` or command substitution). */
export function parseCdCommand(command: string): string | null {
  const trimmed = command.trim();
  if (!trimmed) return null;
  // Support chained commands like `cd /usr/local && ls` by inspecting the leading segment.
  const firstSegment = trimmed.split(/&&|;/, 1)[0].trim();
  if (firstSegment === 'cd') return '~';
  const match = /^cd\s+(.+)$/.exec(firstSegment);
  if (!match) return null;

  let arg = match[1].trim();
  // Strip optional `--` flag separator (`cd -- /path`).
  if (arg.startsWith('-- ')) arg = arg.slice(3).trim();
  if (!arg) return '~';

  // Unquote single or double quoted paths.
  if (
    (arg.startsWith('"') && arg.endsWith('"') && arg.length >= 2) ||
    (arg.startsWith("'") && arg.endsWith("'") && arg.length >= 2)
  ) {
    arg = arg.slice(1, -1);
  } else {
    // Unquoted argument: ignore extra arguments or dynamic shell expansions.
    if (/\s/.test(arg)) return null;
    arg = arg.replace(/\\ /g, ' ');
  }

  if (!arg) return null;
  if (arg.includes('$') || arg.includes('`') || arg.includes('*') || arg.includes('?')) {
    return null;
  }
  return arg;
}

/** Resolves a `cd` target relative to `currentCwd`, `homeDir`, and `prevCwd`. */
export function resolveCdTarget(
  currentCwd: string,
  target: string,
  homeDir: string,
  prevCwd: string | null
): string | null {
  if (target === '-') {
    return prevCwd ? normalizePosixPath(prevCwd) : null;
  }
  if (target === '~' || target.startsWith('~/')) {
    return expandHomeAndNormalize(target, homeDir);
  }
  if (target.startsWith('/')) {
    return normalizePosixPath(target);
  }
  const base = currentCwd.startsWith('/') ? currentCwd : homeDir;
  const prefix = base === '/' ? '' : base.replace(/\/+$/, '');
  return normalizePosixPath(`${prefix}/${target}`);
}

const CD_ERROR_PATTERN =
  /(?:no such file or directory|not a directory|permission denied|can't cd to|no such file|does not exist|too many arguments)/i;

/** Returns true if shell output indicates a `cd` command failed. */
export function isCdErrorOutput(plainOutput: string): boolean {
  return CD_ERROR_PATTERN.test(plainOutput);
}
