import type { FileEntryDto } from '$lib/bindings';

export type SortField = 'name' | 'size' | 'modified';
export type SortDirection = 'asc' | 'desc';

export interface BreadcrumbSegment {
  label: string;
  path: string;
}

/** Splits a POSIX (`/var/log/nginx`) or Windows (`C:\Users\me`) path into clickable
 *  breadcrumb segments, each carrying the full directory path up to that segment. */
export function pathBreadcrumbs(rawPath: string): BreadcrumbSegment[] {
  const path = rawPath.trim();
  if (!path) return [];

  // Windows drive path (e.g. C:\Users\demo or C:/Users/demo)
  const winMatch = /^([A-Za-z]:)(?:[\\/](.*))?$/.exec(path);
  if (winMatch) {
    const drive = winMatch[1];
    const rest = (winMatch[2] ?? '').split(/[\\/]+/).filter(Boolean);
    const segments: BreadcrumbSegment[] = [{ label: `${drive}\\`, path: `${drive}\\` }];
    let acc = drive;
    for (const part of rest) {
      acc = `${acc}\\${part}`;
      segments.push({ label: part, path: acc });
    }
    return segments;
  }

  // POSIX path
  const isAbs = path.startsWith('/');
  const parts = path.split('/').filter(Boolean);
  const segments: BreadcrumbSegment[] = isAbs ? [{ label: '/', path: '/' }] : [];
  let acc = isAbs ? '' : '';
  for (const part of parts) {
    acc = isAbs ? `${acc}/${part}` : acc ? `${acc}/${part}` : part;
    segments.push({ label: part, path: acc });
  }
  return segments;
}

/** Sorts SFTP directory entries while keeping `..` pinned first and directories grouped
 *  ahead of regular files. */
export function sortFileEntries(
  entries: readonly FileEntryDto[],
  field: SortField,
  direction: SortDirection
): FileEntryDto[] {
  const factor = direction === 'asc' ? 1 : -1;
  return [...entries].sort((a, b) => {
    if (a.name === '..' && b.name !== '..') return -1;
    if (b.name === '..' && a.name !== '..') return 1;
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;

    let cmp = 0;
    if (field === 'name') {
      cmp = a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
    } else if (field === 'size') {
      cmp = (a.size ?? 0) - (b.size ?? 0);
    } else {
      cmp = (a.modified ?? 0) - (b.modified ?? 0);
    }
    if (cmp !== 0) return cmp * factor;
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
  });
}

const BINARY_EXTENSIONS = new Set([
  'jar', 'war', 'ear', 'class', 'zip', 'tar', 'gz', 'tgz', 'bz2', 'xz', '7z', 'rar', 'zst',
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico', 'icns', 'tiff', 'avif',
  'mp3', 'wav', 'flac', 'ogg', 'm4a', 'mp4', 'mov', 'avi', 'mkv', 'webm',
  'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx',
  'exe', 'dll', 'so', 'dylib', 'bin', 'o', 'a', 'wasm', 'pyc', 'pyo',
  'dmg', 'iso', 'img', 'deb', 'rpm', 'apk', 'msi', 'pkg',
  'ttf', 'otf', 'woff', 'woff2', 'eot', 'db', 'sqlite', 'sqlite3'
]);

/** Heuristic for double-click behavior: text/config/code files open in the online editor;
 *  known archives, images, executables, and `.jar` binaries open the info/download dialog. */
export function isLikelyTextFile(name: string): boolean {
  const lower = name.toLowerCase();
  const dot = lower.lastIndexOf('.');
  if (dot <= 0 || dot === lower.length - 1) return true;
  const ext = lower.slice(dot + 1);
  return !BINARY_EXTENSIONS.has(ext);
}
