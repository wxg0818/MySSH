// Maps an SFTP entry's name to a distinct file-type icon (2026-12-02,
// "能否根据文件的类型(后缀.sh、.yaml) 在SFTP中展示不同的文件图标" — Plan B,
// "逐类型专属图标": each recognized category gets its own small glyph drawn in
// Icon.svelte, rather than one generic 'file' icon for everything non-directory).
//
// Reuses `detectLanguage` from previewHighlight.ts for the categories that
// already exist there (yaml/json/shell/python/dockerfile/js/markup/css/
// markdown/sql/toml/ini) — one extension→category table, not two drifting out
// of sync — then extends with a few more extension groups previewHighlight has
// no reason to know about (archives, images, logs, certs/keys: not things you'd
// ever syntax-highlight, but still worth a distinct icon in a file listing).
// Anything left over still falls back to the plain 'file' icon, exactly the
// behavior before this module existed.
import { baseName } from '$lib/stores/sftp';
import { detectLanguage } from './previewHighlight';
import type { IconName } from '$lib/theme';

/** `detectLanguage`'s language id -> which file-type icon represents it.
 *  `toml` and `ini` (previewHighlight keeps them as separate highlighting
 *  languages) share one 'fileConfig' icon here — the icon only needs to say
 *  "this is a config file", not which config dialect. `text` (the fallback
 *  `detectLanguage` returns for anything unrecognized) is deliberately absent,
 *  so it falls through to the extension checks below instead of a dead entry. */
const LANGUAGE_ICON: Partial<Record<string, IconName>> = {
  yaml: 'fileYaml',
  json: 'fileJson',
  toml: 'fileConfig',
  ini: 'fileConfig',
  shell: 'fileShell',
  python: 'filePython',
  dockerfile: 'fileDockerfile',
  js: 'fileJs',
  markup: 'fileMarkup',
  css: 'fileCss',
  markdown: 'fileMarkdown',
  sql: 'fileSql'
};

const ARCHIVE_EXT = new Set(['zip', 'tar', 'gz', 'tgz', 'bz2', 'tbz2', 'xz', 'txz', '7z', 'rar', 'zst']);
const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp', 'ico', 'avif', 'tiff']);
const LOG_EXT = new Set(['log']);
/** Certificates/keys: common on a server (`~/.ssh`, TLS material), and a
 *  distinct glyph is worth it even though, unlike the categories above, there
 *  is no syntax to highlight for these in the preview modal either way. */
const CERT_EXT = new Set(['pem', 'crt', 'cer', 'key', 'pub', 'p12', 'pfx', 'csr']);

/** Upper bound for opening a file in the online text editor (matches backend 1 MiB cap). */
export const MAX_INLINE_EDIT_BYTES = 1024 * 1024;

/** Known binary / non-text extensions that should not offer inline text editing. */
const NON_EDITABLE_EXT = new Set([
  ...ARCHIVE_EXT,
  ...IMAGE_EXT,
  'pdf',
  'exe',
  'dll',
  'so',
  'dylib',
  'dmg',
  'pkg',
  'deb',
  'rpm',
  'jar',
  'war',
  'ear',
  'class',
  'wasm',
  'o',
  'a',
  'bin',
  'iso',
  'img',
  'mp3',
  'mp4',
  'mov',
  'avi',
  'mkv',
  'wav',
  'flac',
  'ogg',
  'webm',
  'woff',
  'woff2',
  'ttf',
  'otf',
  'eot',
  'db',
  'sqlite',
  'sqlite3',
  'pyc',
  'pyo',
  'p12',
  'pfx',
  'doc',
  'docx',
  'xls',
  'xlsx',
  'ppt',
  'pptx'
]);

/** Whether an SFTP entry can be opened in the online syntax-highlighted editor.
 *  Known code/config formats always qualify (within the size limit); unknown
 *  extensions qualify unless they belong to a known binary category, with the
 *  backend still enforcing strict UTF-8 / no-NUL / 1 MiB validation on read. */
export function isEditableFile(name: string, isDir: boolean, size?: number): boolean {
  if (isDir) return false;
  if (size != null && size > MAX_INLINE_EDIT_BYTES) return false;
  if (detectLanguage(name) !== 'text') return true;
  const ext = extensionOf(name);
  return !NON_EDITABLE_EXT.has(ext);
}

function extensionOf(name: string): string {
  const base = baseName(name).toLowerCase();
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot + 1) : '';
}

/** The icon name an SFTP listing row should use. `isDir` short-circuits to
 *  'folder' before any name inspection, matching the existing
 *  `entry.isDir ? 'folder' : 'file'` ternary this function replaces the second
 *  half of. */
export function fileIconName(name: string, isDir: boolean): IconName {
  if (isDir) return 'folder';
  const lang = detectLanguage(name);
  const byLanguage = LANGUAGE_ICON[lang];
  if (byLanguage) return byLanguage;
  const ext = extensionOf(name);
  if (ARCHIVE_EXT.has(ext)) return 'fileArchive';
  if (IMAGE_EXT.has(ext)) return 'fileImage';
  if (LOG_EXT.has(ext)) return 'fileLog';
  if (CERT_EXT.has(ext)) return 'fileCert';
  return 'file';
}

// Color per file-type icon (2026-12-02, "新图标加好了 也给新图标分配上颜色吧"):
// reuses the app's existing semantic tokens (tailwind.config.ts's `colors` map,
// resolved from app.css's per-theme CSS variables) rather than inventing new
// swatches -- the 5 hues actually distinct in that palette (status-ok/green,
// status-warn/amber, status-crit/red, connect/blue, status-off/grey) are reused
// across loose categories below, same as `accent` already doing double duty
// elsewhere in the app for unrelated UI states. `folder` and the generic 'file'
// fallback are deliberately absent, so both keep inheriting whatever text color
// their row already uses (muted, or fg on hover) -- unchanged from before this
// feature existed. A caller renders this as a wrapping `<span class={...}>`
// around `<Icon>` (the same pattern HostResources.svelte already uses to tint a
// borrowed icon per-row, since Icon.svelte itself has no color prop and draws
// in `currentColor`).
const ICON_COLOR: Partial<Record<IconName, string>> = {
  // Runnable/buildable: shell scripts, Python, and the file that builds a
  // container image all read as "this executes something" -> green.
  fileShell: 'text-status-ok',
  filePython: 'text-status-ok',
  fileDockerfile: 'text-status-ok',
  // Structured data a program reads, not a human-authored script -> blue.
  fileYaml: 'text-connect',
  fileJson: 'text-connect',
  fileSql: 'text-connect',
  fileConfig: 'text-connect',
  // Front-end/application code -> amber.
  fileJs: 'text-status-warn',
  fileMarkup: 'text-status-warn',
  fileCss: 'text-status-warn',
  // Security-sensitive material (private keys, certs) warrants the one color
  // in this palette that otherwise means "something needs attention" -> red.
  fileCert: 'text-status-crit',
  // Plain content and bundles -- nothing to run or configure -> neutral grey.
  fileMarkdown: 'text-status-off',
  fileArchive: 'text-status-off',
  fileImage: 'text-status-off',
  fileLog: 'text-status-off'
};

/** The Tailwind text-color class `fileIconName`'s icon should render in, or
 *  `''` for `folder`/the generic `'file'` fallback -- both keep inheriting the
 *  row's own color (muted, or fg on hover) exactly as before this feature. */
export function fileIconColorClass(name: string, isDir: boolean): string {
  // Folders are blue (2026-12-11) so they stand apart from files at a glance; the
  // name keeps its dark bold, so it never reads as a link.
  if (isDir) return 'text-primary';
  return ICON_COLOR[fileIconName(name, isDir)] ?? '';
}
