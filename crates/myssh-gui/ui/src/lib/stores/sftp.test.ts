import { describe, expect, it, vi } from 'vitest';
import { get } from 'svelte/store';
import { transferHistory, filterHistory, summarizeHistory } from './transferHistory';
import type { FileEntryDto } from '$lib/bindings';
import {
  sftp,
  newSession,
  applyListing,
  directoryErrorMessage,
  toggleMark,
  markedEntries,
  mergeRefresh,
  applyProgress,
  applyOpDone,
  clearFinished,
  FINISHED_LINGER_MS,
  transferState,
  formatBytes,
  formatDate,
  dragPayload,
  clashCount,
  repeatedName,
  rootOf,
  baseName,
  isPlainName,
  CANCELLED,
  type Pane,
  type SftpSession
} from './sftp';

// The dual-pane browser's navigation/marking/transfer logic lives as pure reducers so
// it is unit-testable without a Tauri runtime (tech-gui.md §3.2, §6.4).

function entry(name: string, isDir = false, size = 0): FileEntryDto {
  return { name, path: `/srv/${name}`, size, isDir, modified: null };
}

function paneWith(entries: FileEntryDto[], marked: string[] = []): Pane {
  return { path: '/srv', entries, loading: false, marked: new Set(marked) };
}

describe('formatDate', () => {
  it('renders unknown times as an em dash', () => {
    expect(formatDate(null)).toBe('—');
    expect(formatDate(undefined)).toBe('—');
    expect(formatDate(Number.NaN)).toBe('—');
  });

  it('renders a known time with its year, short and long', () => {
    const secs = Date.UTC(2024, 5, 15, 12, 0) / 1000;
    expect(formatDate(secs)).toContain('2024');
    expect(formatDate(secs, true)).toContain('2024');
    expect(formatDate(secs, true).length).toBeGreaterThan(formatDate(secs).length);
  });
});

describe('dragPayload', () => {
  const a = entry('a.txt');
  const b = entry('b.txt');
  const dir = entry('logs', true);
  const parent = { ...entry('..', true), path: '/' };

  it('carries only the dragged file when it is not marked', () => {
    expect(dragPayload(paneWith([a, b], [b.path]), a)).toEqual([a]);
  });

  it('carries every marked entry, folders included, in listing order', () => {
    const pane = paneWith([a, dir, b], [b.path, dir.path, a.path]);
    expect(dragPayload(pane, b)).toEqual([a, dir, b]);
    expect(dragPayload(pane, dir)).toEqual([a, dir, b]);
  });

  it('carries an unmarked folder on its own', () => {
    expect(dragPayload(paneWith([a, dir], [a.path]), dir)).toEqual([dir]);
  });

  it('carries nothing for the parent row', () => {
    expect(dragPayload(paneWith([parent]), parent)).toEqual([]);
  });
});

describe('clashCount', () => {
  const listing = [{ ...entry('..', true), path: '/' }, entry('App.log'), entry('www', true)];

  it('counts the names the listing already has, files and folders alike', () => {
    expect(clashCount(['www', 'App.log', 'new.txt'], listing, false)).toBe(2);
    expect(clashCount(['new.txt'], listing, false)).toBe(0);
  });

  it('never counts the parent row', () => {
    expect(clashCount(['..'], listing, false)).toBe(0);
  });

  it('matches across case only where the file system ignores it', () => {
    expect(clashCount(['app.log', 'WWW'], listing, false)).toBe(0);
    expect(clashCount(['app.log', 'WWW'], listing, true)).toBe(2);
  });

  it('matches an accented letter composed or not where case is ignored, as macOS does', () => {
    const decomposed = [entry('cafe\u0301.txt')];
    expect(clashCount(['caf\u00e9.txt'], decomposed, true)).toBe(1);
    expect(clashCount(['caf\u00e9.txt'], decomposed, false)).toBe(0);
  });
});

describe('repeatedName', () => {
  it('finds two items that would land on one name', () => {
    expect(repeatedName(['readme.txt', 'a.png', 'readme.txt'], false)).toBe('readme.txt');
    expect(repeatedName(['readme.txt', 'a.png'], false)).toBeUndefined();
  });

  it('matches across case only where the file system ignores it', () => {
    expect(repeatedName(['A.txt', 'a.txt'], false)).toBeUndefined();
    expect(repeatedName(['A.txt', 'a.txt'], true)).toBe('a.txt');
  });
});

describe('isPlainName', () => {
  it('takes one plain component and nothing that would land elsewhere', () => {
    for (const name of ['notes.txt', '..hidden', 'a b', 'a\\b']) {
      expect(isPlainName(name, false)).toBe(true);
    }
    for (const name of ['', '.', '..', 'a/b', './x', 'x/', '.config/autostart']) {
      expect(isPlainName(name, false)).toBe(false);
    }
  });

  it('splits on a backslash only on Windows', () => {
    expect(isPlainName('a\\b', true)).toBe(false);
    expect(isPlainName('..\\x', true)).toBe(false);
    expect(isPlainName('notes.txt', true)).toBe(true);
  });
});

describe('sftp reducers', () => {
  it('starts a session connecting with both panes empty and loading', () => {
    const s = newSession('web-1');
    expect(s.status).toBe('connecting');
    expect(s.local.loading).toBe(true);
    expect(s.remote.loading).toBe(true);
    expect(s.local.entries).toEqual([]);
    expect(s.pending).toEqual([]);
  });

  it('applyListing replaces entries at a path and clears marks + loading', () => {
    const pane = paneWith([entry('a')], ['/srv/a']);
    const next = applyListing(pane, '/etc', [entry('b'), entry('c')]);
    expect(next.path).toBe('/etc');
    expect(next.entries.map((e) => e.name)).toEqual(['b', 'c']);
    expect(next.loading).toBe(false);
    // Navigating clears the previous directory's marks.
    expect(next.marked.size).toBe(0);
  });

  it('toggleMark marks and unmarks, and markedEntries keeps listing order', () => {
    let pane = paneWith([entry('a'), entry('b'), entry('c')]);
    pane = toggleMark(pane, '/srv/c');
    pane = toggleMark(pane, '/srv/a');
    expect(markedEntries(pane).map((e) => e.name)).toEqual(['a', 'c']);
    // Toggling an already-marked path removes it.
    pane = toggleMark(pane, '/srv/a');
    expect(markedEntries(pane).map((e) => e.name)).toEqual(['c']);
  });

  it('mergeRefresh widens two different sides to both', () => {
    expect(mergeRefresh(undefined, 'remote')).toBe('remote');
    expect(mergeRefresh('remote', 'remote')).toBe('remote');
    expect(mergeRefresh('local', 'remote')).toBe('both');
    expect(mergeRefresh('both', 'local')).toBe('both');
  });

  it('applyProgress binds a tick to the front pending transfer op', () => {
    const s: SftpSession = {
      ...newSession('web-1'),
      pending: [{ kind: 'upload', name: 'a.txt', refresh: 'remote' }]
    };
    const next = applyProgress(s, { sessionId: 1, transferId: 9, done: 50, total: 100 });
    expect(next.transfer).toEqual({ kind: 'upload', name: 'a.txt', done: 50, total: 100 });
  });

  it('applyProgress ignores a tick when the front op is not a transfer', () => {
    const s: SftpSession = {
      ...newSession('web-1'),
      pending: [{ kind: 'mkdir', refresh: 'remote' }]
    };
    expect(applyProgress(s, { sessionId: 1, transferId: 9, done: 1, total: 2 }).transfer).toBeUndefined();
  });

  it('applyOpDone pops the front op (FIFO), records its refresh, and keeps a finished transfer full', () => {
    const s: SftpSession = {
      ...newSession('web-1'),
      pending: [
        { kind: 'upload', name: 'a', refresh: 'remote' },
        { kind: 'mkdir', refresh: 'remote' }
      ],
      transfer: { kind: 'upload', name: 'a', done: 40, total: 100 }
    };
    const next = applyOpDone(s, true);
    expect(next.pending.map((p) => p.kind)).toEqual(['mkdir']);
    expect(next.refresh).toBe('remote');
    // It succeeded, so the strip shows it complete — even when the last tick lagged —
    // until the store clears it.
    expect(next.transfer).toEqual({ kind: 'upload', name: 'a', done: 100, total: 100, finished: true });
    expect(next.error).toBeUndefined();
  });

  it('applyOpDone clears a failed or cancelled transfer at once', () => {
    const s: SftpSession = {
      ...newSession('web-1'),
      pending: [{ kind: 'download', name: 'a', refresh: 'local' }],
      transfer: { kind: 'download', name: 'a', done: 40, total: 100 }
    };
    expect(applyOpDone(s, false, 'permission denied').transfer).toBeUndefined();
    expect(applyOpDone(s, false, CANCELLED).transfer).toBeUndefined();
  });

  it('a finished transfer gives way to the next one dispatched, and only it is cleared', () => {
    let s: SftpSession = {
      ...newSession('web-1'),
      pending: [{ kind: 'upload', name: 'a', refresh: 'remote' }],
      transfer: { kind: 'upload', name: 'a', done: 10, total: 10 }
    };
    s = applyOpDone(s, true);
    const finished = s.transfer;
    if (!finished) throw new Error('a finished transfer is kept');
    expect(transferState(s)).toMatchObject({ name: 'a', finished: true, preparing: false });

    // A new transfer queued during the linger shows as preparing straight away.
    s = { ...s, pending: [{ kind: 'download', name: 'b', refresh: 'local' }] };
    expect(transferState(s)).toMatchObject({ name: 'b', preparing: true });
    // Its op-done must not borrow the earlier transfer's size.
    const b = applyOpDone(s, true);
    expect(b.transfer).toEqual({ kind: 'download', name: 'b', done: 0, total: 0, finished: true });

    // The linger's end clears only the transfer it was set for.
    expect(clearFinished(s, finished).transfer).toBeUndefined();
    expect(clearFinished(b, finished)).toBe(b);
  });

  it('the store clears a finished transfer once its linger is over', () => {
    vi.useFakeTimers();
    try {
      sftp.open(91, 'web-1');
      sftp.pushOp(91, { kind: 'upload', name: 'a', refresh: 'remote' });
      sftp.progress(91, { sessionId: 91, transferId: 1, done: 5, total: 10 });
      sftp.opDone(91, true);
      expect(get(sftp).get(91)?.transfer).toMatchObject({ done: 10, finished: true });
      vi.advanceTimersByTime(FINISHED_LINGER_MS - 1);
      expect(get(sftp).get(91)?.transfer?.finished).toBe(true);
      vi.advanceTimersByTime(1);
      expect(get(sftp).get(91)?.transfer).toBeUndefined();
    } finally {
      sftp.remove(91);
      vi.useRealTimers();
    }
  });

  it('applyOpDone surfaces the error message on failure', () => {
    const s: SftpSession = {
      ...newSession('web-1'),
      pending: [{ kind: 'delete', name: 'x', refresh: 'remote' }]
    };
    const next = applyOpDone(s, false, 'permission denied');
    expect(next.error).toBe('permission denied');
    expect(next.pending).toEqual([]);
  });

  it('applyOpDone keeps a prior op error on a later success (no mid-batch masking)', () => {
    // A batch of [delete non-empty folder (fails), delete sibling (ok)] must not let the
    // sibling's success hide the folder's failure — the error persists.
    let s: SftpSession = {
      ...newSession('web-1'),
      pending: [
        { kind: 'delete', name: 'logs', refresh: 'remote' },
        { kind: 'delete', name: 'notes.txt', refresh: 'remote' }
      ]
    };
    s = applyOpDone(s, false, 'directory not empty');
    expect(s.error).toBe('directory not empty');
    s = applyOpDone(s, true);
    expect(s.error).toBe('directory not empty');
    expect(s.pending).toEqual([]);
  });

  it('keeps each failure in transfer history when a later upload is cancelled or retried', () => {
    const backend = 781;
    const session = 123;
    sftp.open(backend, 'web-1');
    transferHistory.bindBackend(backend, session);
    function upload(name: string, reuseId?: string) {
      sftp.pushOp(backend, { kind: 'upload', name, refresh: 'remote' });
      return transferHistory.startRecord(session, {
        kind: 'upload', name, localPath: `/local/${name}`, remotePath: `/srv/${name}`, reuseId
      });
    }
    const records = () => get(transferHistory).get(session) ?? [];
    try {
      const denied = "open 'a.txt': Permission denied";
      upload('a.txt');
      sftp.opDone(backend, false, denied);
      const retryId = upload('b.txt');
      sftp.opDone(backend, false, CANCELLED);
      expect(get(sftp).get(backend)?.error).toBeUndefined();
      expect(filterHistory(records(), 'failed')).toMatchObject([
        { name: 'a.txt', status: 'failed', error: denied }
      ]);
      expect(filterHistory(records(), 'cancelled')).toMatchObject([
        { name: 'b.txt', status: 'cancelled', error: CANCELLED }
      ]);
      upload('b.txt', retryId);
      sftp.opDone(backend, true);
      expect(summarizeHistory(records())).toEqual({
        total: 2,
        success: 1,
        failed: 1,
        cancelled: 0,
        active: false
      });
      transferHistory.clearCompleted(session);
      expect(records()).toMatchObject([{ name: 'a.txt', status: 'failed', error: denied }]);
    } finally {
      sftp.remove(backend);
      transferHistory.removeSession(session);
    }
  });

  it('correlates a two-file batch by FIFO order across progress + op-done', () => {
    // The core is sequential, so the front pending op is always the one running: A's
    // progress shows A; A's op-done pops it; then B's progress shows B (§3.2/§4.3).
    let s: SftpSession = {
      ...newSession('web-1'),
      pending: [
        { kind: 'upload', name: 'A', refresh: 'remote' },
        { kind: 'upload', name: 'B', refresh: 'remote' }
      ]
    };
    s = applyProgress(s, { sessionId: 1, transferId: 1, done: 5, total: 10 });
    expect(s.transfer?.name).toBe('A');
    s = applyOpDone(s, true);
    expect(s.transfer).toBeUndefined();
    s = applyProgress(s, { sessionId: 1, transferId: 2, done: 3, total: 3 });
    expect(s.transfer?.name).toBe('B');
    s = applyOpDone(s, true);
    expect(s.pending).toEqual([]);
    expect(s.refresh).toBe('remote');
  });

  it('transferState shows a dispatched transfer as preparing until its first tick', () => {
    const idle = newSession('web-1');
    expect(transferState(idle)).toBeUndefined();
    const mkdir: SftpSession = { ...idle, pending: [{ kind: 'mkdir', refresh: 'remote' }] };
    expect(transferState(mkdir)).toBeUndefined();

    let s: SftpSession = {
      ...idle,
      pending: [{ kind: 'download', name: 'logs', refresh: 'local' }]
    };
    expect(transferState(s)).toEqual({
      kind: 'download',
      name: 'logs',
      done: 0,
      total: 0,
      preparing: true
    });
    // A folder of empty files still ticks once planned: 0 of 0, no longer preparing.
    s = applyProgress(s, { sessionId: 1, transferId: 3, done: 0, total: 0 });
    expect(transferState(s)).toEqual({
      kind: 'download',
      name: 'logs',
      done: 0,
      total: 0,
      preparing: false
    });
    // Done: shown complete for a moment, nothing left to cancel.
    expect(transferState(applyOpDone(s, true))).toEqual({
      kind: 'download',
      name: 'logs',
      done: 0,
      total: 0,
      finished: true,
      preparing: false
    });
  });

  it('optimistically updates remote entries when rename completes so old name stops clashing', () => {
    const base = newSession('prod');
    const withFile: SftpSession = {
      ...base,
      remote: applyListing(base.remote, '/srv', [
        { name: 'app.jar', path: '/srv/app.jar', isDir: false, size: 128, modified: null }
      ]),
      pending: [
        {
          kind: 'rename',
          refresh: 'remote',
          rename: { from: '/srv/app.jar', to: '/srv/app.jar.bak', newName: 'app.jar.bak' }
        }
      ]
    };
    const after = applyOpDone(withFile, true);
    expect(after.remote.entries[0]).toMatchObject({ name: 'app.jar.bak', path: '/srv/app.jar.bak' });
    expect(clashCount(['app.jar'], after.remote.entries, false)).toBe(0);
    expect(clashCount(['app.jar.bak'], after.remote.entries, false)).toBe(1);
  });

  it('formatBytes is human readable', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(2048)).toBe('2.0 KB');
    expect(formatBytes(5 * 1024 * 1024)).toBe('5.0 MB');
  });
});

describe('rootOf', () => {
  const drives = ['C:\\', 'D:\\'];

  it('finds the drive a local path is on, whatever the letter case', () => {
    expect(rootOf('C:\\Users\\me', drives)).toBe('C:\\');
    expect(rootOf('d:\\Media', drives)).toBe('D:\\');
    expect(rootOf('D:\\', drives)).toBe('D:\\');
  });

  it('has no root for a network share or an unknown drive', () => {
    expect(rootOf('\\\\nas\\share', drives)).toBe('');
    expect(rootOf('E:\\x', drives)).toBe('');
  });

  it('puts every path under / on a single-root system', () => {
    expect(rootOf('/home/me', ['/'])).toBe('/');
  });
});

describe('baseName', () => {
  it('takes the last component of a dropped path', () => {
    expect(baseName('/tmp/album/')).toBe('album');
    expect(baseName('/home/me/back\\slash.txt')).toBe('back\\slash.txt');
    expect(baseName('C:\\Users\\me\\photo.png')).toBe('photo.png');
  });

  it('has no name for a root', () => {
    expect(baseName('/')).toBe('');
    expect(baseName('C:\\')).toBe('');
    expect(baseName('d:')).toBe('');
    expect(baseName('\\\\server\\share')).toBe('');
    expect(baseName('\\\\server\\share\\')).toBe('');
    expect(baseName('\\\\?\\C:\\')).toBe('');
    expect(baseName('\\\\?\\Volume{0b1c}\\')).toBe('');
    expect(baseName('\\\\?\\UNC\\server\\share\\')).toBe('');
  });

  it('names what lies on a share or behind a long path', () => {
    expect(baseName('\\\\server\\share\\album')).toBe('album');
    expect(baseName('\\\\?\\C:\\Users\\me\\photo.png')).toBe('photo.png');
    expect(baseName('\\\\?\\UNC\\server\\share\\album\\')).toBe('album');
  });
});

describe('sftp store', () => {
  it('matches previews to the requested pane and path before exposing them to the editor', () => {
    const id = 19;
    const path = '/srv/config.yml';
    sftp.open(id, 'web-1');
    try {
      sftp.beginPreview(id, 'remote', path, 36);
      sftp.beginPreview(id, 'local', path, 24);
      sftp.setPreview(id, { side: 'remote', path, content: 'remote' });
      expect(get(sftp).get(id)?.preview).toBeUndefined();
      sftp.setPreview(id, { side: 'local', path: '/srv/stale.yml', content: 'stale' });
      expect(get(sftp).get(id)?.preview).toBeUndefined();
      sftp.setPreview(id, { side: 'local', path, content: 'local' });
      expect(get(sftp).get(id)?.preview).toEqual({ side: 'local', path, content: 'local', size: 24 });
      sftp.setPreview(id, { side: 'remote', path, content: 'late' });
      expect(get(sftp).get(id)?.preview?.content).toBe('local');
    } finally {
      sftp.remove(id);
    }
  });
  it('keeps concurrent sessions isolated and prunes on close', () => {
    sftp.open(1, 'web-1');
    sftp.open(2, 'db-1');
    sftp.listing(1, 'remote', '/a', [entry('one')]);
    sftp.listing(2, 'remote', '/b', [entry('two'), entry('three')]);

    expect(get(sftp).get(1)?.remote.path).toBe('/a');
    expect(get(sftp).get(1)?.remote.entries).toHaveLength(1);
    // A listing for tab 1 never leaks into tab 2 — the store is keyed by session id.
    expect(get(sftp).get(2)?.remote.path).toBe('/b');
    expect(get(sftp).get(2)?.remote.entries).toHaveLength(2);

    sftp.remove(1);
    expect(get(sftp).has(1)).toBe(false);
    expect(get(sftp).has(2)).toBe(true);
    sftp.remove(2);
  });

  it('ignores mutations targeting an unknown (closed) session', () => {
    sftp.listing(999, 'remote', '/gone', [entry('x')]);
    expect(get(sftp).has(999)).toBe(false);
  });

  it('clearError drops a lingering batch error when a new batch is enqueued', () => {
    sftp.open(1, 'web-1');
    sftp.pushOp(1, { kind: 'delete', name: 'logs', refresh: 'remote' });
    sftp.opDone(1, false, 'directory not empty');
    expect(get(sftp).get(1)?.error).toBe('directory not empty');
    sftp.clearError(1);
    expect(get(sftp).get(1)?.error).toBeUndefined();
    sftp.remove(1);
  });

  it('keeps a failed remote listing beside its path without hiding prior contents or transfer errors', () => {
    sftp.open(1, 'web-1');
    sftp.listing(1, 'remote', '/srv', [entry('logs', true)]);
    sftp.pushOp(1, { kind: 'delete', name: 'logs', refresh: 'remote' });
    sftp.opDone(1, false, 'Permission denied');
    sftp.beginLoading(1, 'remote');
    sftp.beginLoading(1, 'local');
    sftp.sessionError(1, "ListDir failed: read remote dir '/missing': No such file");
    const s = get(sftp).get(1);
    expect(s?.error).toBe('Permission denied');
    expect(s?.remote.error).toContain('No such file');
    expect(directoryErrorMessage(s!.remote.error!)).toBe('目录不存在');
    expect(s?.remote.path).toBe('/srv');
    expect(s?.remote.entries.map((entry) => entry.name)).toEqual(['logs']);
    expect(s?.remote.loading).toBe(false);
    // A remote failure must not drop a legitimately in-flight local listing's spinner.
    expect(s?.local.loading).toBe(true);

    sftp.beginLoading(1, 'remote');
    expect(get(sftp).get(1)?.remote.error).toBeUndefined();
    expect(get(sftp).get(1)?.error).toBe('Permission denied');
    sftp.listing(1, 'remote', '/etc', [entry('hosts')]);
    expect(get(sftp).get(1)?.remote.path).toBe('/etc');
    sftp.remove(1);
  });

  it('preserves the actual reason for non-missing directory errors', () => {
    expect(directoryErrorMessage('ListDir failed: Permission denied')).toBe(
      'ListDir failed: Permission denied'
    );
    expect(directoryErrorMessage('Not a directory')).toBe('目录不存在');
  });
});
