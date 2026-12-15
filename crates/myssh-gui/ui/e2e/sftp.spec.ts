import { expect, test, type Locator, type Page } from '@playwright/test';
import { openHostFiles } from './helpers/dashboard';

// SFTP dual-pane vertical (tech-gui.md §3.2). e2e runs against the static SPA with
// Tauri absent, so we stub `__TAURI_INTERNALS__` at the boundary (§6.4). The stub owns
// an in-memory local + remote filesystem: `list_local_dir` returns directly, `sftp_*`
// commands fire the stamped `sftp-*` events the per-session forwarder would emit, and a
// transfer holds at a progress tick until `__completeTransfer()` fires its op-done — so
// the live progress bar is deterministically observable. Both spawn paths (a card's
// `files`, and returning to an open session via the navigator) exercise the normal UI.
const HOSTS = [
  { name: 'web-1', hostname: 'web-1.example.com', user: 'deploy', port: 22, tags: ['prod'], source: 'manual', hasKey: true, localForwards: [], tunnelAutostart: false, forwardAgent: false },
  { name: 'db-1', hostname: 'db-1.example.com', user: 'root', port: 22, tags: [], source: 'manual', hasKey: false, localForwards: [], tunnelAutostart: false, forwardAgent: false }
];

// `windows` swaps in a Windows-shaped local side: a home on C: and a second drive, D:.
// `holdProgress` keeps a transfer's first tick back until `__tick()`, as while the core
// walks a folder. `windowScale` is the window's scale factor, the page's own ratio
// unless given.
async function boot(
  page: Page,
  {
    windows = false,
    holdProgress = false,
    windowScale
  }: { windows?: boolean; holdProgress?: boolean; windowScale?: number } = {}
): Promise<void> {
  await page.addInitScript(
    ({ hosts, windows, holdProgress, windowScale }) => {
      let cbid = 0;
      const win = window as unknown as Record<string, unknown>;
      const listeners: Record<string, number[]> = {};
      let nextSession = 0;
      let nextTransfer = 0;
      // A pending transfer holds until the test fires its op-done, so the progress bar
      // is observable mid-flight (the core is sequential — one transfer at a time).
      const completions: Array<{ sessionId: number; tid: number; finish: () => void }> = [];

      type Entry = {
        name: string;
        path: string;
        size: number;
        isDir: boolean;
        modified?: number | null;
      };
      // 2024-06-15 12:00 UTC: mid-month and midday, so the year shows in any time zone.
      const JUNE_2024 = 1718452800;
      const home = windows ? 'C:\\Users\\me' : '/home/user';
      const roots = windows ? ['C:\\', 'D:\\', 'E:\\', 'Z:\\'] : ['/'];
      const local: Record<string, Entry[]> = windows
        ? {
            [home]: [{ name: 'notes.txt', path: `${home}\\notes.txt`, size: 24, isDir: false }],
            'D:\\': [{ name: 'Media', path: 'D:\\Media', size: 0, isDir: true }]
          }
        : {
            [home]: [
              {
                name: 'notes.txt',
                path: '/home/user/notes.txt',
                size: 24,
                isDir: false,
                modified: JUNE_2024
              },
              { name: 'work', path: '/home/user/work', size: 0, isDir: true }
            ]
          };
      // Where each transfer was sent, and which sessions cancelled or closed, for the
      // test to read back.
      const downloads: string[] = [];
      const uploads: string[] = [];
      const uploadSources: string[] = [];
      const remoteListings: string[] = [];
      const cancels: number[] = [];
      const closes: number[] = [];
      const deletes: string[] = [];
      (win as { __deletes?: string[] }).__deletes = deletes;
      (win as { __downloads?: string[] }).__downloads = downloads;
      (win as { __uploads?: string[] }).__uploads = uploads;
      (win as { __uploadSources?: string[] }).__uploadSources = uploadSources;
      (win as { __remoteListings?: string[] }).__remoteListings = remoteListings;
      (win as { __cancels?: number[] }).__cancels = cancels;
      (win as { __closes?: number[] }).__closes = closes;
      (win as { __fireEvent?: unknown }).__fireEvent = (event: string, payload: unknown) =>
        fireEvent(event, payload);
      const remote: Record<string, Entry[]> = {
        '/': [
          { name: 'config.yml', path: '/config.yml', size: 64, isDir: false, modified: JUNE_2024 },
          { name: 'var', path: '/var', size: 0, isDir: true }
        ],
        // A hostile server's names, each joined onto the folder as it was listed.
        '/var': [
          { name: 'a/b', path: '/var/a/b', size: 8, isDir: false },
          { name: './x', path: '/var/./x', size: 8, isDir: false },
          { name: 'ok.log', path: '/var/ok.log', size: 8, isDir: false }
        ]
      };

      function parentOf(p: string): string {
        const i = p.lastIndexOf('/');
        return i <= 0 ? '/' : p.slice(0, i);
      }
      function baseName(p: string): string {
        return p.slice(p.lastIndexOf('/') + 1);
      }
      function withParent(path: string, entries: Entry[]): Entry[] {
        if (roots.includes(path)) return entries;
        return [{ name: '..', path: parentOf(path), size: 0, isDir: true }, ...entries];
      }
      function addFile(fs: Record<string, Entry[]>, dir: string, name: string): void {
        const list = (fs[dir] ||= []);
        if (!list.some((e) => e.name === name)) {
          list.push({ name, path: dir === '/' ? `/${name}` : `${dir}/${name}`, size: 8, isDir: false });
        }
      }

      function fireEvent(event: string, payload: unknown): void {
        for (const id of listeners[event] ?? []) {
          const cb = win[`__cb${id}`] as ((e: unknown) => void) | undefined;
          cb?.({ event, id, payload });
        }
      }

      // Fire the oldest still-pending transfer's op-done (deterministic completion).
      (win as { __completeTransfer?: () => void }).__completeTransfer = () => {
        completions.shift()?.finish();
      };
      // A progress tick for the oldest pending transfer.
      function tick(done: number, total: number): void {
        const c = completions[0];
        if (!c) return;
        fireEvent('transfer-progress', { sessionId: c.sessionId, transferId: c.tid, done, total });
      }
      (win as { __tick?: typeof tick }).__tick = tick;

      (win as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ = {
        // `getCurrentWebview()` reads these to scope OS drag-drop listeners.
        metadata: {
          currentWindow: { label: 'main' },
          currentWebview: { label: 'main', windowLabel: 'main' }
        },
        invoke: (cmd: string, args: Record<string, unknown>) => {
          if (cmd.startsWith('plugin:path')) return Promise.resolve(home);
          switch (cmd) {
            case 'list_hosts':
              return Promise.resolve(hosts);
            case 'reload_hosts':
              return Promise.resolve(null);
            case 'plugin:dialog|open':
              return Promise.resolve((args.options as { defaultPath?: string }).defaultPath ?? home);
            case 'list_local_roots':
              return Promise.resolve(roots);
            case 'list_local_dir': {
              const path = args.path as string;
              if (path === 'E:\\') return Promise.reject({ message: 'The device is not ready. (os error 21)' });
              // A slow network drive, answering after the user has moved on.
              if (path === 'Z:\\') {
                const share = [{ name: 'Share', path: 'Z:\\Share', size: 0, isDir: true }];
                return new Promise((resolve) => setTimeout(() => resolve(share), 400));
              }
              return Promise.resolve(withParent(path, local[path] ?? []));
            }
            case 'sftp_open': {
              const sid = ++nextSession;
              setTimeout(() => fireEvent('sftp-connected', { sessionId: sid, hostName: args.hostName }), 0);
              return Promise.resolve(sid);
            }
            case 'sftp_list': {
              const { sessionId, path } = args as { sessionId: number; path: string };
              remoteListings.push(path);
              setTimeout(() => {
                if (path === '/myssh-missing-directory') {
                  fireEvent('sftp-disconnected', {
                    sessionId,
                    reason: `ListDir failed: read remote dir '${path}': No such file`
                  });
                } else {
                  fireEvent('sftp-dir-listed', { sessionId, path, entries: withParent(path, remote[path] ?? []) });
                }
              }, 0);
              return Promise.resolve(null);
            }
            case 'sftp_upload': {
              const { sessionId, local: source, remote: dest } = args as { sessionId: number; local: string; remote: string };
              uploadSources.push(source);
              uploads.push(dest);
              const tid = ++nextTransfer;
              if (!holdProgress) setTimeout(() => tick(4, 8), 0);
              completions.push({
                sessionId,
                tid,
                finish: () => {
                  addFile(remote, parentOf(dest), baseName(dest));
                  fireEvent('sftp-op-done', { sessionId, ok: true });
                }
              });
              return Promise.resolve(null);
            }
            case 'sftp_mkdir': {
              const { sessionId, path } = args as { sessionId: number; path: string };
              const dir = parentOf(path);
              const name = baseName(path);
              (remote[dir] ||= []).push({ name, path, size: 0, isDir: true });
              remote[path] = [];
              setTimeout(() => fireEvent('sftp-op-done', { sessionId, ok: true }), 0);
              return Promise.resolve(null);
            }
            case 'sftp_download': {
              const { sessionId, local: dest } = args as { sessionId: number; local: string };
              downloads.push(dest);
              const tid = ++nextTransfer;
              if (!holdProgress) setTimeout(() => tick(2, 8), 0);
              completions.push({
                sessionId,
                tid,
                finish: () => {
                  addFile(local, parentOf(dest), baseName(dest));
                  fireEvent('sftp-op-done', { sessionId, ok: true });
                }
              });
              return Promise.resolve(null);
            }
            case 'sftp_delete': {
              const { sessionId, path } = args as { sessionId: number; path: string };
              deletes.push(path);
              const dir = parentOf(path);
              remote[dir] = (remote[dir] ?? []).filter((e) => e.path !== path);
              setTimeout(() => fireEvent('sftp-op-done', { sessionId, ok: true }), 0);
              return Promise.resolve(null);
            }
            case 'sftp_cancel': {
              // As the core does: the session's running transfer stops and says so.
              const { sessionId } = args as { sessionId: number };
              cancels.push(sessionId);
              const i = completions.findIndex((c) => c.sessionId === sessionId);
              if (i >= 0) {
                completions.splice(i, 1);
                setTimeout(() => {
                  fireEvent('sftp-op-done', { sessionId, ok: false, error: 'Transfer cancelled' });
                }, 0);
              }
              return Promise.resolve(null);
            }
            case 'sftp_close':
              closes.push((args as { sessionId: number }).sessionId);
              return Promise.resolve(null);
            case 'plugin:window|scale_factor':
              return Promise.resolve(windowScale ?? window.devicePixelRatio);
            case 'plugin:event|listen': {
              const { event, handler } = args as { event: string; handler: number };
              (listeners[event] ||= []).push(handler);
              return Promise.resolve(cbid);
            }
            default:
              return Promise.resolve(null);
          }
        },
        transformCallback: (cb: unknown) => {
          const id = ++cbid;
          win[`__cb${id}`] = cb;
          return id;
        },
        unregisterCallback: (id: number) => {
          delete win[`__cb${id}`];
        }
      };
    },
    { hosts: HOSTS, windows, holdProgress, windowScale }
  );

  await page.goto('/');
  await expect(page.getByLabel('主机统计')).toContainText('全部主机: 2');
}

// Fire the oldest pending transfer's op-done.
async function complete(page: Page): Promise<void> {
  await page.evaluate(() => (window as unknown as { __completeTransfer: () => void }).__completeTransfer());
}

function deletes(page: Page): Promise<string[]> {
  return page.evaluate(() => (window as unknown as { __deletes: string[] }).__deletes);
}

function downloads(page: Page): Promise<string[]> {
  return page.evaluate(() => (window as unknown as { __downloads: string[] }).__downloads);
}

async function contextAction(page: Page, pane: Locator, title: string, action: string): Promise<void> {
  await pane.getByTitle(title, { exact: true }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: action, exact: true }).click();
}

async function contextMarkedAction(page: Page, pane: Locator, action: string): Promise<void> {
  const marked = pane.locator('button[role="checkbox"][aria-checked="true"]').first();
  const label = await marked.getAttribute('aria-label');
  if (!label) throw new Error('expected a marked SFTP entry');
  await contextAction(page, pane, label.replace(/^Mark /, ''), action);
}

test('host-first: a card’s files opens SFTP and browses both sides', async ({ page }) => {
  await boot(page);

  // Host-first spawn — a Dashboard card's `files`, no picker (tech-gui.md §2, §3.2).
  await openHostFiles(page, 'web-1');

  await expect(page.getByRole('button', { name: 'web-1 · sftp', exact: true })).toBeVisible();
  const localPane = page.getByRole('region', { name: 'Local' });
  const remotePane = page.getByRole('region', { name: 'web-1' });

  // Both panes list their own filesystem, from distinct commands (local direct, remote event).
  await expect(localPane.getByText('notes.txt')).toBeVisible();
  await expect(remotePane.getByText('config.yml')).toBeVisible();
  await expect(remotePane.getByRole('button', { name: 'Upload files' })).toHaveCount(0);
  await expect(remotePane.getByRole('button', { name: 'New folder' })).toHaveCount(0);
  const pathRow = remotePane.getByRole('button', { name: '编辑目录路径' }).locator('..');
  const refresh = pathRow.getByRole('button', { name: 'Refresh remote' });
  await expect(refresh).toBeVisible();
  const before = await page.evaluate(() => (window as unknown as { __remoteListings: string[] }).__remoteListings.length);
  await refresh.click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __remoteListings: string[] }).__remoteListings.length)).toBe(before + 1);
  expect(await page.evaluate(() => (window as unknown as { __remoteListings: string[] }).__remoteListings.at(-1))).toBe('/');
  await expect(remotePane.getByRole('button', { name: '上传文件或文件夹' })).toBeVisible();
});

test('an invalid directory is reported beside the path and a successful retry clears it', async ({ page }) => {
  await boot(page);
  await openHostFiles(page, 'web-1');
  const remote = page.getByRole('region', { name: 'web-1' });
  await expect(remote.getByText('config.yml')).toBeVisible();

  await remote.getByRole('button', { name: '编辑目录路径' }).click();
  await remote.getByRole('textbox', { name: '当前目录' }).fill('/myssh-missing-directory');
  await remote.getByRole('textbox', { name: '当前目录' }).press('Enter');

  await expect(remote.locator('header').getByRole('alert')).toHaveText('目录不存在');
  await expect(remote.getByRole('button', { name: '编辑目录路径' })).toHaveText('/');
  await expect(remote.getByText('config.yml')).toBeVisible();
  await expect(page.getByText('目录不存在')).toHaveCount(1);

  await remote.getByRole('button', { name: '编辑目录路径' }).click();
  await remote.getByRole('textbox', { name: '当前目录' }).fill('/var');
  await remote.getByRole('textbox', { name: '当前目录' }).press('Enter');
  await expect(remote.getByRole('button', { name: '编辑目录路径' })).toHaveText('/var');
  await expect(remote.getByText('ok.log')).toBeVisible();
  await expect(remote.getByRole('alert')).toHaveCount(0);
});

test('the path follows folder and parent navigation after editing is opened', async ({ page }) => {
  await boot(page);
  await openHostFiles(page, 'web-1');
  const remote = page.getByRole('region', { name: 'web-1' });
  const path = remote.getByRole('button', { name: '编辑目录路径' });
  const input = remote.getByRole('textbox', { name: '当前目录' });
  await expect(path).toHaveText('/');

  await path.click();
  await input.fill('/unsubmitted');
  await remote.getByTitle('var', { exact: true }).click();
  await expect(remote.getByText('ok.log')).toBeVisible();
  await expect(path).toHaveText('/var');
  await expect(input).toHaveCount(0);

  await path.click();
  await expect(input).toHaveValue('/var');
  await remote.getByTitle('..', { exact: true }).click();
  await expect(remote.getByText('config.yml')).toBeVisible();
  await expect(path).toHaveText('/');
});

test('a directory listing arriving while the path is focused updates the displayed path', async ({ page }) => {
  await boot(page);
  await openHostFiles(page, 'web-1');
  const remote = page.getByRole('region', { name: 'web-1' });
  const path = remote.getByRole('button', { name: '编辑目录路径' });
  await path.click();
  const input = remote.getByRole('textbox', { name: '当前目录' });
  await input.fill('/unsubmitted');
  await expect(input).toBeFocused();

  await page.evaluate(() => {
    const fire = (window as unknown as { __fireEvent: (event: string, payload: unknown) => void }).__fireEvent;
    fire('sftp-dir-listed', { sessionId: 1, path: '/var', entries: [] });
  });
  await expect(path).toHaveText('/var');
  await path.click();
  await expect(input).toHaveValue('/var');
});

test('the upload area chooses files or folders and queues the selected paths', async ({
  page
}) => {
  await boot(page);
  await openHostFiles(page, 'web-1');
  const remotePane = page.getByRole('region', { name: 'web-1' });
  await expect(remotePane.getByText('config.yml')).toBeVisible();

  await page.evaluate(() => {
    const internals = (window as unknown as {
      __TAURI_INTERNALS__: { invoke: (cmd: string, args: Record<string, unknown>) => Promise<unknown> };
    }).__TAURI_INTERNALS__;
    const invoke = internals.invoke;
    const win = window as unknown as { __dialogOptions: unknown[] };
    win.__dialogOptions = [];
    internals.invoke = (cmd, args) => {
      if (cmd !== 'plugin:dialog|open') return invoke(cmd, args);
      const options = args.options as { directory: boolean };
      win.__dialogOptions.push(options);
      return Promise.resolve(options.directory ? ['/home/user/work'] : ['/home/user/notes.txt']);
    };
  });

  const uploadArea = remotePane.getByRole('button', { name: '上传文件或文件夹' });
  await uploadArea.click();
  const menu = remotePane.getByRole('menu', { name: '选择上传内容' });
  await expect(menu.getByRole('menuitem', { name: '选择文件', exact: true })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(menu.getByRole('menuitem', { name: '选择文件夹', exact: true })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(uploadArea).toBeFocused();
  await uploadArea.click();
  await menu.getByRole('menuitem', { name: '选择文件', exact: true }).click();
  await expect(page.getByLabel('transfer progress')).toBeVisible();
  expect(await uploads(page)).toEqual(['/notes.txt']);
  await complete(page);
  await expect(remotePane.getByText('notes.txt')).toBeVisible();

  await uploadArea.click();
  await menu.getByRole('menuitem', { name: '选择文件夹', exact: true }).click();
  await expect(page.getByLabel('transfer progress')).toBeVisible();
  expect(await uploads(page)).toEqual(['/notes.txt', '/work']);
  expect(await page.evaluate(() => (window as unknown as { __uploadSources: string[] }).__uploadSources)).toEqual([
    '/home/user/notes.txt', '/home/user/work'
  ]);
  expect(await page.evaluate(() => (window as unknown as { __dialogOptions: unknown[] }).__dialogOptions)).toEqual([
    expect.objectContaining({ multiple: true, directory: false }),
    expect.objectContaining({ multiple: true, directory: true, recursive: true })
  ]);
  await complete(page);
  await expect(page.getByLabel('transfer progress')).toHaveCount(0);

  await page.evaluate(() => {
    const internals = (window as unknown as {
      __TAURI_INTERNALS__: { invoke: (cmd: string, args: Record<string, unknown>) => Promise<unknown> };
    }).__TAURI_INTERNALS__;
    const invoke = internals.invoke;
    internals.invoke = (cmd, args) => cmd === 'plugin:dialog|open' ? Promise.resolve(null) : invoke(cmd, args);
  });
  await uploadArea.click();
  await menu.getByRole('menuitem', { name: '选择文件夹', exact: true }).click();
  await expect(menu).toHaveCount(0);
  await expect(page.getByLabel('transfer progress')).toHaveCount(0);
  expect(await uploads(page)).toEqual(['/notes.txt', '/work']);
});

test('dropping onto the upload area uploads without opening the chooser', async ({ page }) => {
  await boot(page);
  await openHostFiles(page, 'web-1');
  const local = page.getByRole('region', { name: 'Local' });
  const remote = page.getByRole('region', { name: 'web-1' });
  const uploadArea = remote.getByRole('button', { name: '上传文件或文件夹' });
  await expect(local.getByText('notes.txt')).toBeVisible();
  await expect(uploadArea).toBeVisible();

  await dragOnto(page, local.getByTitle('notes.txt', { exact: true }), uploadArea);
  await expect(page.getByLabel('transfer progress')).toBeVisible();
  await expect(remote.getByRole('menu', { name: '选择上传内容' })).toHaveCount(0);
  expect(await uploads(page)).toEqual(['/notes.txt']);
  await complete(page);
  await expect(page.getByLabel('transfer progress')).toHaveCount(0);

  await osDrop(page, ['/tmp/album'], await centre(uploadArea));
  await expect(page.getByLabel('transfer progress')).toBeVisible();
  await expect(remote.getByRole('menu', { name: '选择上传内容' })).toHaveCount(0);
  expect(await uploads(page)).toEqual(['/notes.txt', '/album']);
  await complete(page);
});

test('an empty remote directory can still create a folder from its context menu', async ({ page }) => {
  await boot(page);
  await openHostFiles(page, 'web-1');
  const remote = page.getByRole('region', { name: 'web-1' });
  await remote.getByRole('button', { name: '编辑目录路径' }).click();
  await remote.getByRole('textbox', { name: '当前目录' }).fill('/empty');
  await remote.getByRole('textbox', { name: '当前目录' }).press('Enter');
  await expect(remote.getByRole('button', { name: '编辑目录路径' })).toHaveText('/empty');

  const list = remote.getByRole('region', { name: '远程文件列表' });
  await list.focus();
  await list.press('Shift+F10');
  const menu = page.getByRole('menu', { name: 'File actions' });
  await expect(menu.getByRole('menuitem', { name: 'New folder' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(list).toBeFocused();

  await list.click({ button: 'right', position: { x: 10, y: 80 } });
  await menu.getByRole('menuitem', { name: 'New folder' }).click();
  const dialog = page.getByRole('dialog', { name: 'New folder' });
  await dialog.getByRole('textbox', { name: 'Folder name' }).fill('logs');
  await dialog.getByRole('button', { name: 'Create' }).click();
  await expect(remote.getByTitle('logs', { exact: true })).toBeVisible();
});

// 2026-12-11: a folder has a blue icon and reads 「文件夹」 in the size column; the
// header is Chinese; a marked row's checkbox is blue, not the black accent.
test('folders stand out in the file list, under a Chinese header', async ({ page }) => {
  await boot(page);
  await openHostFiles(page, 'web-1');
  const remote = page.getByRole('region', { name: 'web-1' });
  await expect(remote.getByText('config.yml')).toBeVisible();
  await expect(remote.getByText('名称', { exact: true })).toBeVisible();
  await expect(remote.getByText('大小', { exact: true })).toBeVisible();

  const folder = remote.getByTitle('var', { exact: true });
  await expect(folder).toContainText('文件夹');
  await expect(folder.locator('span.text-primary').first()).toBeVisible();
  const file = remote.getByTitle('config.yml', { exact: true });
  await expect(file).not.toContainText('文件夹');

  const mark = remote.getByRole('checkbox', { name: 'Mark var' });
  await mark.click();
  await expect(mark).toHaveClass(/bg-primary/);
  await expect(mark).not.toHaveClass(/bg-accent/);
});

test('Download chooses a local folder for selected files and folders', async ({ page }) => {
  await boot(page);
  await openHostFiles(page, 'web-1');
  const local = page.getByRole('region', { name: 'Local' });
  const remote = page.getByRole('region', { name: 'web-1' });
  await expect(local.getByText('notes.txt')).toBeVisible();
  await expect(remote.getByText('config.yml')).toBeVisible();

  await page.evaluate(() => {
    const win = window as unknown as {
      __TAURI_INTERNALS__: { invoke: (cmd: string, args: Record<string, unknown>) => Promise<unknown> };
      __downloadDialogOptions: unknown[];
    };
    const invoke = win.__TAURI_INTERNALS__.invoke;
    win.__downloadDialogOptions = [];
    win.__TAURI_INTERNALS__.invoke = (cmd, args) => {
      if (cmd !== 'plugin:dialog|open') return invoke(cmd, args);
      win.__downloadDialogOptions.push(args.options);
      return Promise.resolve('/home/user/work');
    };
  });

  await remote.getByRole('checkbox', { name: 'Mark config.yml' }).click();
  await remote.getByRole('checkbox', { name: 'Mark var' }).click();
  await contextMarkedAction(page, remote, 'Download');
  await expect.poll(() => downloads(page)).toEqual(['/home/user/work/config.yml']);
  await complete(page);
  await expect.poll(() => downloads(page)).toEqual(['/home/user/work/config.yml', '/home/user/work/var']);
  await complete(page);
  await expect(page.getByLabel('transfer progress')).toHaveCount(0);
  await expect(local.getByRole('button', { name: '编辑目录路径' })).toHaveText('/home/user');
  expect(await page.evaluate(() => (window as unknown as { __downloadDialogOptions: unknown[] }).__downloadDialogOptions))
    .toEqual([expect.objectContaining({
      title: '选择下载目录', directory: true, multiple: false, recursive: true, defaultPath: '/home/user'
    })]);
});

test('a chosen folder with a matching local item asks before replacing it', async ({ page }) => {
  await boot(page);
  await openHostFiles(page, 'web-1');
  const remote = page.getByRole('region', { name: 'web-1' });
  await expect(remote.getByText('config.yml')).toBeVisible();
  await page.evaluate(() => {
    const internals = (window as unknown as {
      __TAURI_INTERNALS__: { invoke: (cmd: string, args: Record<string, unknown>) => Promise<unknown> };
    }).__TAURI_INTERNALS__;
    const invoke = internals.invoke;
    internals.invoke = (cmd, args) => {
      if (cmd === 'plugin:dialog|open') return Promise.resolve('/tmp/chosen');
      if (cmd === 'list_local_dir' && args.path === '/tmp/chosen') {
        return Promise.resolve([{ name: 'config.yml', path: '/tmp/chosen/config.yml', size: 12, isDir: false }]);
      }
      return invoke(cmd, args);
    };
  });

  await contextAction(page, remote, 'config.yml', 'Download');
  const confirm = page.getByRole('dialog', { name: 'Replace existing items' });
  await expect(confirm).toContainText('1 item(s) already exist in /tmp/chosen');
  await confirm.getByRole('button', { name: 'Cancel' }).click();
  expect(await downloads(page)).toEqual([]);

  await contextAction(page, remote, 'config.yml', 'Download');
  await confirm.getByRole('button', { name: 'Replace' }).click();
  await expect.poll(() => downloads(page)).toEqual(['/tmp/chosen/config.yml']);
  await complete(page);
});

test('Delete asks first, and Cancel keeps the file', async ({ page }) => {
  await boot(page);
  await openHostFiles(page, 'web-1');
  const remote = page.getByRole('region', { name: 'web-1' });
  await expect(remote.getByText('config.yml')).toBeVisible();

  await contextAction(page, remote, 'config.yml', 'Delete');
  const confirm = page.getByRole('dialog', { name: 'Delete from the server?' });
  await expect(confirm).toContainText('This deletes web-1 → config.yml. It cannot be undone.');
  // Cancel holds the focus, so a stray Enter keeps the file.
  await expect(confirm.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(confirm).toHaveCount(0);
  expect(await deletes(page)).toEqual([]);

  await contextAction(page, remote, 'config.yml', 'Delete');
  await confirm.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect.poll(() => deletes(page)).toEqual(['/config.yml']);
});

test('deleting several items lists them once and notes the folder limit', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('myssh-language', 'zh-CN'));
  await boot(page);
  await openHostFiles(page, 'web-1');
  const remote = page.getByRole('region', { name: 'web-1' });
  await expect(remote.getByText('config.yml')).toBeVisible();

  await remote.getByRole('checkbox', { name: 'Mark config.yml' }).click();
  await remote.getByRole('checkbox', { name: 'Mark var' }).click();
  await contextMarkedAction(page, remote, '删除');
  const confirm = page.getByRole('dialog', { name: '确认删除远程文件' });
  await expect(confirm).toContainText('将从 web-1 删除以下 2 项，此操作无法撤销。');
  await expect(confirm.getByText('config.yml')).toBeVisible();
  await expect(confirm.getByText('var', { exact: true })).toBeVisible();
  await expect(confirm).toContainText('只能删除空文件夹');

  await confirm.getByRole('button', { name: '删除', exact: true }).click();
  await expect.poll(() => deletes(page)).toEqual(['/config.yml', '/var']);
});

test('cancelling the folder chooser or failing to inspect it starts no download', async ({ page }) => {
  await boot(page);
  await openHostFiles(page, 'web-1');
  const remote = page.getByRole('region', { name: 'web-1' });
  await expect(remote.getByText('config.yml')).toBeVisible();
  await page.evaluate(() => {
    const win = window as unknown as {
      __TAURI_INTERNALS__: { invoke: (cmd: string, args: Record<string, unknown>) => Promise<unknown> };
      __downloadSelection: string | null;
    };
    const invoke = win.__TAURI_INTERNALS__.invoke;
    win.__downloadSelection = null;
    win.__TAURI_INTERNALS__.invoke = (cmd, args) => {
      if (cmd === 'plugin:dialog|open') return Promise.resolve(win.__downloadSelection);
      if (cmd === 'list_local_dir' && args.path === '/blocked') return Promise.reject({ message: 'Permission denied' });
      return invoke(cmd, args);
    };
  });

  await contextAction(page, remote, 'config.yml', 'Download');
  await expect(page.getByLabel('transfer progress')).toHaveCount(0);
  expect(await downloads(page)).toEqual([]);
  await page.evaluate(() => { (window as unknown as { __downloadSelection: string }).__downloadSelection = '/blocked'; });
  await contextAction(page, remote, 'config.yml', 'Download');
  await expect(page.getByText('Permission denied')).toBeVisible();
  await expect(page.getByLabel('transfer progress')).toHaveCount(0);
  expect(await downloads(page)).toEqual([]);
});

test('a folder choice is discarded if its SFTP tab was hidden while the chooser was open', async ({ page }) => {
  await boot(page);
  await openHostFiles(page, 'web-1');
  const remote = page.getByRole('region', { name: 'web-1' });
  await expect(remote.getByText('config.yml')).toBeVisible();
  await page.evaluate(() => {
    const win = window as unknown as {
      __TAURI_INTERNALS__: { invoke: (cmd: string, args: Record<string, unknown>) => Promise<unknown> };
      __finishDownloadChoice?: () => void;
    };
    const invoke = win.__TAURI_INTERNALS__.invoke;
    win.__TAURI_INTERNALS__.invoke = (cmd, args) => {
      if (cmd !== 'plugin:dialog|open') return invoke(cmd, args);
      return new Promise((resolve) => { win.__finishDownloadChoice = () => resolve('/tmp/chosen'); });
    };
  });

  await contextAction(page, remote, 'config.yml', 'Download');
  await expect.poll(() => page.evaluate(() =>
    typeof (window as unknown as { __finishDownloadChoice?: unknown }).__finishDownloadChoice
  )).toBe('function');
  await page.getByRole('button', { name: 'Dashboard', exact: true }).click();
  await expect(remote).toBeHidden();
  await page.keyboard.press('Control+k');
  await page
    .getByRole('dialog', { name: 'Command palette' })
    .getByRole('textbox')
    .fill('web-1');
  await page.keyboard.press('Enter');
  await page.evaluate(async () => {
    (window as unknown as { __finishDownloadChoice: () => void }).__finishDownloadChoice();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  await expect(page.getByLabel('transfer progress')).toHaveCount(0);
  expect(await downloads(page)).toEqual([]);
});

test('round-trip: upload a local file to the remote, then download a remote file', async ({
  page
}) => {
  await boot(page);
  await openHostFiles(page, 'web-1');

  const localPane = page.getByRole('region', { name: 'Local' });
  const remotePane = page.getByRole('region', { name: 'web-1' });
  await expect(localPane.getByText('notes.txt')).toBeVisible();
  await expect(remotePane.getByText('config.yml')).toBeVisible();

  // Upload: mark the local file, click Upload — the live progress bar shows mid-flight.
  await localPane.getByRole('checkbox', { name: 'Mark notes.txt' }).click();
  await contextMarkedAction(page, localPane, 'Upload');
  await expect(page.getByLabel('transfer progress')).toBeVisible();

  // Complete it: op-done drains the batch, the remote pane re-lists with the new file.
  await page.evaluate(() => (window as unknown as { __completeTransfer: () => void }).__completeTransfer());
  await expect(remotePane.getByText('notes.txt')).toBeVisible();
  await expect(page.getByLabel('transfer progress')).toHaveCount(0);

  // Download: mark a remote file, click Download, complete — the local pane re-lists it.
  await remotePane.getByRole('checkbox', { name: 'Mark config.yml' }).click();
  await contextMarkedAction(page, remotePane, 'Download');
  await expect(page.getByLabel('transfer progress')).toBeVisible();
  await page.evaluate(() => (window as unknown as { __completeTransfer: () => void }).__completeTransfer());
  await expect(localPane.getByText('config.yml')).toBeVisible();
});

test('Cancel stops the running transfer and drops the queued ones', async ({ page }) => {
  await boot(page);
  await openHostFiles(page, 'web-1');
  const localPane = page.getByRole('region', { name: 'Local' });
  const remotePane = page.getByRole('region', { name: 'web-1' });
  await expect(localPane.getByText('notes.txt')).toBeVisible();
  await expect(remotePane.getByText('config.yml')).toBeVisible();

  // A file, then a folder queued behind it.
  await localPane.getByRole('checkbox', { name: 'Mark notes.txt' }).click();
  await localPane.getByRole('checkbox', { name: 'Mark work' }).click();
  await contextMarkedAction(page, localPane, 'Upload');
  const strip = page.getByLabel('transfer progress');
  await expect(strip).toBeVisible();

  await page.getByRole('button', { name: 'Transfer history' }).click();
  const history = page.getByRole('region', { name: 'Transfer history' });
  await history.getByRole('button', { name: 'Cancel' }).click();
  await expect(strip).toHaveCount(0);
  await expect(history.getByText('Cancelled')).toBeVisible();
  const sent = await page.evaluate(() => {
    const w = window as unknown as { __uploads: string[]; __cancels: number[] };
    return { uploads: w.__uploads, cancels: w.__cancels };
  });
  expect(sent).toEqual({ uploads: ['/notes.txt'], cancels: [1] });
  await history.getByRole('button', { name: 'Retry' }).click();
  await expect(strip).toBeVisible();
  expect(await uploads(page)).toEqual(['/notes.txt', '/notes.txt']);
  await complete(page);
  await expect(history.getByText('Succeeded', { exact: true }).last()).toBeVisible();
  await history.getByRole('button', { name: 'Clear completed' }).click();
  await expect(history.getByText('notes.txt')).toHaveCount(0);
});

test('closing the tab mid-transfer closes its session, which stops the transfer', async ({
  page
}) => {
  await boot(page);
  await openHostFiles(page, 'web-1');
  const localPane = page.getByRole('region', { name: 'Local' });
  await expect(localPane.getByText('notes.txt')).toBeVisible();
  await localPane.getByRole('checkbox', { name: 'Mark notes.txt' }).click();
  await contextMarkedAction(page, localPane, 'Upload');
  await expect(page.getByLabel('transfer progress')).toBeVisible();

  await page.getByRole('button', { name: /^Close web-1/ }).click();
  await expect(page.getByLabel('transfer progress')).toHaveCount(0);
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __closes: number[] }).__closes))
    .toEqual([1]);
});

test('a transfer shows as preparing until its first tick, a folder of empty files too', async ({
  page
}) => {
  await boot(page, { holdProgress: true });
  await openHostFiles(page, 'web-1');
  const localPane = page.getByRole('region', { name: 'Local' });
  const remotePane = page.getByRole('region', { name: 'web-1' });
  await expect(localPane.getByText('work')).toBeVisible();
  await expect(remotePane.getByText('config.yml')).toBeVisible();

  await localPane.getByRole('checkbox', { name: 'Mark work' }).click();
  await contextMarkedAction(page, localPane, 'Upload');
  await page.getByRole('button', { name: 'Transfer history' }).click();
  const history = page.getByRole('region', { name: 'Transfer history' });
  await expect(history).toContainText('Preparing');
  await expect(history.getByRole('progressbar', { name: 'work' })).toBeVisible();
  await expect(history.getByRole('button', { name: 'Cancel' })).toBeVisible();

  // Planned, and nothing in it has a byte: the core's first tick is 0 of 0.
  await page.evaluate(() => {
    (window as unknown as { __tick: (done: number, total: number) => void }).__tick(0, 0);
  });
  await expect(history).toContainText('Transferring 0%');
  await expect(history).toContainText('0 B');

  await complete(page);
  await expect(history.getByRole('progressbar')).toHaveCount(0);
  await expect(remotePane.getByText('work')).toBeVisible();
});

test('a burst of ticks keeps the bar on the count, and history records success', async ({
  page
}) => {
  await boot(page, { holdProgress: true });
  await openHostFiles(page, 'web-1');
  const localPane = page.getByRole('region', { name: 'Local' });
  await expect(localPane.getByText('notes.txt')).toBeVisible();
  await localPane.getByRole('checkbox', { name: 'Mark notes.txt' }).click();
  await contextMarkedAction(page, localPane, 'Upload');
  await page.getByRole('button', { name: 'Transfer history' }).click();
  const history = page.getByRole('region', { name: 'Transfer history' });
  await expect(history).toContainText('Preparing');

  // Hundreds of ticks at once, as a fast link sent them: the strip takes the last.
  await page.evaluate(() => {
    const tick = (window as unknown as { __tick: (done: number, total: number) => void }).__tick;
    for (let done = 0; done <= 400; done += 1) tick(done, 1000);
  });
  const bar = history.getByRole('progressbar', { name: 'notes.txt' });
  await expect(bar).toHaveAttribute('aria-valuenow', '40');

  await complete(page);
  await expect(history.getByRole('button', { name: /Succeeded\s*1/ })).toBeVisible();
  await expect(bar).toHaveCount(0);
  await expect(history.getByRole('button', { name: 'Cancel' })).toHaveCount(0);
  await expect(page.getByLabel('transfer progress')).toHaveCount(0);
});

test('the remote path and parent directory work while a download is running', async ({ page }) => {
  await boot(page);
  await openHostFiles(page, 'web-1');
  const localPane = page.getByRole('region', { name: 'Local' });
  const remotePane = page.getByRole('region', { name: 'web-1' });
  await expect(remotePane.getByText('config.yml')).toBeVisible();

  await remotePane.getByRole('checkbox', { name: 'Mark config.yml' }).click();
  await contextMarkedAction(page, remotePane, 'Download');
  const progress = page.getByLabel('transfer progress');
  await expect(progress).toBeVisible();
  await page.getByRole('button', { name: 'Transfer history' }).click();
  await expect(page.getByRole('progressbar', { name: 'config.yml' })).toBeVisible();
  await page.keyboard.press('Escape');

  const path = remotePane.getByRole('button', { name: '编辑目录路径' });
  await path.click();
  const editor = remotePane.getByRole('textbox', { name: '当前目录' });
  await editor.fill('/var');
  await editor.press('Enter');
  await expect(path).toHaveText('/var');
  await expect(remotePane.getByText('ok.log')).toBeVisible();
  await expect(progress).toBeVisible();

  await remotePane.getByTitle('..', { exact: true }).click();
  await expect(path).toHaveText('/');
  await expect(progress).toBeVisible();
  await complete(page);
  await expect(progress).toHaveCount(0);
  await expect(localPane.getByText('config.yml')).toBeVisible();
  await expect(path).toHaveText('/');
});

test('a transfer that would replace items asks first, once for the batch', async ({ page }) => {
  await boot(page);
  await openHostFiles(page, 'web-1');
  const localPane = page.getByRole('region', { name: 'Local' });
  const remotePane = page.getByRole('region', { name: 'web-1' });
  await expect(localPane.getByText('notes.txt')).toBeVisible();
  await expect(remotePane.getByText('config.yml')).toBeVisible();

  await localPane.getByRole('checkbox', { name: 'Mark notes.txt' }).click();
  await contextMarkedAction(page, localPane, 'Upload');
  await complete(page);
  await expect(remotePane.getByText('notes.txt')).toBeVisible();

  // notes.txt is on the server now; the folder ticked beside it is not.
  await localPane.getByRole('checkbox', { name: 'Mark work' }).click();
  await contextMarkedAction(page, localPane, 'Upload');
  const ask = page.getByRole('dialog', { name: 'Replace existing items' });
  await expect(ask).toContainText(
    '1 item(s) already exist in /. Folders are merged and files with the same name are replaced.'
  );
  await ask.getByRole('button', { name: 'Cancel' }).click();
  await expect(ask).toHaveCount(0);
  expect(await uploads(page)).toEqual(['/notes.txt']);

  await contextMarkedAction(page, localPane, 'Upload');
  await ask.getByRole('button', { name: 'Replace' }).click();
  await expect(ask).toHaveCount(0);
  await expect(page.getByLabel('transfer progress')).toBeVisible();
  await complete(page);
  await expect.poll(() => uploads(page)).toEqual(['/notes.txt', '/notes.txt', '/work']);
});

test('a Replace prompt left for another tab is dropped, not brought back', async ({ page }) => {
  await boot(page);
  await openHostFiles(page, 'web-1');
  await expect(page.getByRole('region', { name: 'web-1' }).getByText('config.yml')).toBeVisible();
  await page.getByRole('button', { name: 'Dashboard', exact: true }).click();
  await openHostFiles(page, 'db-1');
  await expect(page.getByRole('region', { name: 'db-1' }).getByText('config.yml')).toBeVisible();
  await page.getByRole('button', { name: 'web-1 · sftp', exact: true }).click();

  const localPane = page.getByRole('region', { name: 'Local' });
  const remotePane = page.getByRole('region', { name: 'web-1' });
  await remotePane.getByRole('checkbox', { name: 'Mark config.yml' }).click();
  await contextMarkedAction(page, remotePane, 'Download');
  await complete(page);
  await expect(localPane.getByText('config.yml')).toBeVisible();

  await contextMarkedAction(page, remotePane, 'Download');
  const ask = page.getByRole('dialog', { name: 'Replace existing items' });
  await expect(ask).toBeVisible();
  await page.keyboard.press('Control+k');
  await page.getByRole('dialog', { name: 'Command palette' }).getByRole('textbox').fill('db-1');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('region', { name: 'db-1' })).toBeVisible();
  await expect(ask).toHaveCount(0);

  await page.getByRole('button', { name: 'web-1 · sftp', exact: true }).click();
  await expect(page.getByRole('region', { name: 'web-1' })).toBeVisible();
  await expect(ask).toHaveCount(0);
  const downloads = await page.evaluate(() => (window as unknown as { __downloads: string[] }).__downloads);
  expect(downloads).toEqual(['/home/user/config.yml']);
});

test('a listed name that is not one plain name is refused, the rest downloads', async ({
  page
}) => {
  await page.addInitScript(() => localStorage.setItem('myssh-show-hidden-files', 'true'));
  await boot(page);
  await openHostFiles(page, 'web-1');
  const remotePane = page.getByRole('region', { name: 'web-1' });
  await remotePane.getByTitle('var', { exact: true }).click();
  await expect(remotePane.getByText('ok.log')).toBeVisible();

  for (const name of ['a/b', './x', 'ok.log']) {
    await remotePane.getByRole('checkbox', { name: `Mark ${name}` }).click();
  }
  await contextMarkedAction(page, remotePane, 'Download');
  await expect(page.getByText("'a/b' is not a name that can be created here.")).toBeVisible();
  await expect(page.getByLabel('transfer progress')).toBeVisible();
  const downloads = await page.evaluate(() => (window as unknown as { __downloads: string[] }).__downloads);
  expect(downloads).toEqual(['/home/user/ok.log']);
});

test('a drop on a folder row does not ask: that folder is not on show', async ({ page }) => {
  await boot(page);
  await openHostFiles(page, 'web-1');
  const localPane = page.getByRole('region', { name: 'Local' });
  const remotePane = page.getByRole('region', { name: 'web-1' });
  await expect(localPane.getByText('notes.txt')).toBeVisible();
  await localPane.getByRole('checkbox', { name: 'Mark notes.txt' }).click();
  await contextMarkedAction(page, localPane, 'Upload');
  await complete(page);
  await expect(remotePane.getByText('notes.txt')).toBeVisible();

  // The local pane shows a notes.txt, but the drop goes into work/.
  await dragOnto(
    page,
    remotePane.getByTitle('notes.txt', { exact: true }),
    localPane.getByTitle('work', { exact: true })
  );
  await expect(page.getByLabel('transfer progress')).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Replace existing items' })).toHaveCount(0);
  const downloads = await page.evaluate(() => (window as unknown as { __downloads: string[] }).__downloads);
  expect(downloads).toEqual(['/home/user/work/notes.txt']);
});

test('the panes show modification times', async ({ page }) => {
  await boot(page);
  await openHostFiles(page, 'web-1');
  const localPane = page.getByRole('region', { name: 'Local' });
  const remotePane = page.getByRole('region', { name: 'web-1' });
  await expect(localPane.getByText('notes.txt')).toBeVisible();
  await expect(remotePane.getByText('config.yml')).toBeVisible();

  await expect(localPane.getByTitle(/^Modified .*2024/)).toBeVisible();
  await expect(remotePane.getByTitle(/^Modified .*2024/)).toBeVisible();
  await expect(page.getByText('Created')).toHaveCount(0);
});

test('a date stays on one line, and the column gives way in a narrow window', async ({ page }) => {
  await boot(page);
  await openHostFiles(page, 'web-1');
  const remotePane = page.getByRole('region', { name: 'web-1' });
  const date = remotePane.getByTitle(/^Modified /);
  await expect(date).toBeVisible();

  // As under GDK_SCALE=2 with GDK_DPI_SCALE=0.5: the rem the column is sized in shrinks,
  // the text it holds does not.
  await page.addStyleTag({
    content: 'html { font-size: 8px } [title^="Modified "] { font-size: 12px; line-height: 16px }'
  });
  const box = await date.boundingBox();
  expect(box?.height).toBeLessThan(24);

  await page.setViewportSize({ width: 900, height: 720 });
  await expect(date).toBeHidden();
  await expect(remotePane.getByText('修改时间', { exact: true })).toBeHidden();
});

async function centre(locator: Locator): Promise<{ x: number; y: number }> {
  const box = await locator.boundingBox();
  if (!box) throw new Error('not laid out');
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

// Press on `from` and move past the drag threshold, holding the button.
async function startDrag(page: Page, from: Locator): Promise<void> {
  const a = await centre(from);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(a.x + 20, a.y, { steps: 4 });
}

async function dragOnto(
  page: Page,
  from: Locator,
  to: Locator | { x: number; y: number }
): Promise<void> {
  await startDrag(page, from);
  // Several steps, so the drag tracks the target.
  const b = 'x' in to ? to : await centre(to);
  await page.mouse.move(b.x, b.y, { steps: 8 });
  await page.mouse.up();
}

test('drag and drop: a local file dropped on the remote pane uploads there', async ({ page }) => {
  await boot(page);
  await openHostFiles(page, 'web-1');
  const localPane = page.getByRole('region', { name: 'Local' });
  const remotePane = page.getByRole('region', { name: 'web-1' });
  await expect(remotePane.getByText('config.yml')).toBeVisible();

  await dragOnto(page, localPane.getByTitle('notes.txt', { exact: true }), remotePane.getByText('config.yml'));
  await expect(page.getByLabel('transfer progress')).toBeVisible();
  const uploads = await page.evaluate(() => (window as unknown as { __uploads: string[] }).__uploads);
  expect(uploads).toEqual(['/notes.txt']);
  // The drag ended away from the row it started on, so nothing was previewed.
  await expect(page.getByRole('dialog', { name: 'File preview' })).toHaveCount(0);

  await page.evaluate(() => (window as unknown as { __completeTransfer: () => void }).__completeTransfer());
  await expect(remotePane.getByText('notes.txt')).toBeVisible();
});

test('drag and drop: a remote file dropped on a local folder downloads into it', async ({ page }) => {
  await boot(page);
  await openHostFiles(page, 'web-1');
  const localPane = page.getByRole('region', { name: 'Local' });
  const remotePane = page.getByRole('region', { name: 'web-1' });
  await expect(localPane.getByText('work')).toBeVisible();

  await dragOnto(page, remotePane.getByTitle('config.yml', { exact: true }), localPane.getByTitle('work', { exact: true }));
  await expect(page.getByLabel('transfer progress')).toBeVisible();
  const downloads = await page.evaluate(() => (window as unknown as { __downloads: string[] }).__downloads);
  expect(downloads).toEqual(['/home/user/work/config.yml']);
});

test('drag and drop: dropping back on the same pane transfers nothing', async ({ page }) => {
  await boot(page);
  await openHostFiles(page, 'web-1');
  const localPane = page.getByRole('region', { name: 'Local' });
  await expect(localPane.getByText('work')).toBeVisible();

  await dragOnto(page, localPane.getByTitle('notes.txt', { exact: true }), localPane.getByTitle('work', { exact: true }));
  await expect(page.getByLabel('transfer progress')).toHaveCount(0);
  const uploads = await page.evaluate(() => (window as unknown as { __uploads: string[] }).__uploads);
  expect(uploads).toEqual([]);
});

test('drag and drop: Escape drops the drag, and the release after it clicks nothing', async ({
  page
}) => {
  await boot(page);
  await openHostFiles(page, 'web-1');
  const remotePane = page.getByRole('region', { name: 'web-1' });
  const folder = remotePane.getByTitle('var', { exact: true });
  await expect(folder).toBeVisible();

  await startDrag(page, folder);
  const named = page.getByText('var', { exact: true }).filter({ visible: true });
  await expect(named).toHaveCount(2); // the row and the ghost
  await page.keyboard.press('Escape');
  await expect(named).toHaveCount(1);

  // Back on the row it started from: no click, so the pane stays where it was.
  const back = await centre(folder);
  await page.mouse.move(back.x, back.y, { steps: 4 });
  await page.mouse.up();
  await page.waitForTimeout(100);
  await expect(remotePane.getByText('config.yml')).toBeVisible();
  const downloads = await page.evaluate(() => (window as unknown as { __downloads: string[] }).__downloads);
  expect(downloads).toEqual([]);
});

test('drag and drop: `..` dragged away and back does not go up, like any row', async ({ page }) => {
  await boot(page);
  await openHostFiles(page, 'web-1');
  const localPane = page.getByRole('region', { name: 'Local' });
  await localPane.getByTitle('work', { exact: true }).click();
  await expect(localPane.getByRole('button', { name: '编辑目录路径' })).toHaveText('/home/user/work');

  const parent = localPane.getByTitle('..', { exact: true });
  const at = await centre(parent);
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.mouse.move(at.x, at.y + 200, { steps: 6 });
  await page.mouse.move(at.x, at.y, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(100);
  await expect(localPane.getByRole('button', { name: '编辑目录路径' })).toHaveText('/home/user/work');
});

test('drag and drop: queue a download at the bottom of the local pane during an upload', async ({ page }) => {
  await boot(page);
  await openHostFiles(page, 'web-1');
  const localPane = page.getByRole('region', { name: 'Local' });
  const remotePane = page.getByRole('region', { name: 'web-1' });
  await expect(localPane.getByText('notes.txt')).toBeVisible();
  await expect(remotePane.getByText('config.yml')).toBeVisible();

  await localPane.getByRole('checkbox', { name: 'Mark notes.txt' }).click();
  await contextMarkedAction(page, localPane, 'Upload');
  const strip = page.getByLabel('transfer progress');
  await expect(strip).toBeVisible();

  // The panes now extend all the way down to the status bar.
  const x = (await centre(localPane)).x;
  const y = await localPane.evaluate((pane) => pane.getBoundingClientRect().bottom - 8);
  await dragOnto(page, remotePane.getByTitle('config.yml', { exact: true }), { x, y });
  await complete(page);
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __downloads: string[] }).__downloads))
    .toEqual(['/home/user/config.yml']);
});

test('drag and drop: a remote folder dropped on the local pane downloads it whole', async ({ page }) => {
  await boot(page);
  await openHostFiles(page, 'web-1');
  const localPane = page.getByRole('region', { name: 'Local' });
  const remotePane = page.getByRole('region', { name: 'web-1' });
  await expect(localPane.getByText('notes.txt')).toBeVisible();
  await expect(remotePane.getByText('var')).toBeVisible();

  await dragOnto(page, remotePane.getByTitle('var', { exact: true }), localPane.getByTitle('notes.txt', { exact: true }));
  await expect(page.getByLabel('transfer progress')).toBeVisible();
  const downloads = await page.evaluate(() => (window as unknown as { __downloads: string[] }).__downloads);
  expect(downloads).toEqual(['/home/user/var']);
  // The press on the folder row did not navigate into it.
  await expect(remotePane.getByText('config.yml')).toBeVisible();
});

// A drop from the OS file manager, as Tauri delivers it: the drag comes in, then drops.
async function osDrop(
  page: Page,
  paths: string[],
  position: { x: number; y: number }
): Promise<void> {
  for (const event of ['tauri://drag-enter', 'tauri://drag-drop']) {
    await page.evaluate(
      ({ event, paths, position }) => {
        const fire = (window as unknown as { __fireEvent: (e: string, p: unknown) => void }).__fireEvent;
        fire(event, { paths, position });
      },
      { event, paths, position }
    );
  }
}

function uploads(page: Page): Promise<string[]> {
  return page.evaluate(() => (window as unknown as { __uploads: string[] }).__uploads);
}

// Each webview reports the drop position in its own pixels and Tauri passes it on as is:
// physical on Windows (WebView2), logical on macOS (WKWebView) and Linux (WebKitGTK).
const PLATFORMS = [
  {
    name: 'Windows',
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0 Safari/537.36',
    physical: true
  },
  {
    name: 'macOS',
    userAgent:
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)',
    physical: false
  },
  {
    name: 'Linux',
    userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko)',
    physical: false
  }
];

for (const platform of PLATFORMS) {
  test.describe(`on ${platform.name} at 2x`, () => {
    test.use({ userAgent: platform.userAgent, deviceScaleFactor: 2 });

    test('files and folders dropped from the OS onto the remote pane upload', async ({ page }) => {
      await boot(page);
      await openHostFiles(page, 'web-1');
      const remotePane = page.getByRole('region', { name: 'web-1' });
      await expect(remotePane.getByText('config.yml')).toBeVisible();

      const at = await centre(remotePane.getByText('config.yml'));
      const scale = platform.physical ? 2 : 1;
      await osDrop(page, ['/tmp/photo.png', '/tmp/album/'], { x: at.x * scale, y: at.y * scale });

      // One transfer at a time: the folder goes once the file is done.
      await expect(page.getByLabel('transfer progress')).toBeVisible();
      expect(await uploads(page)).toEqual(['/photo.png']);
      await complete(page);
      await expect.poll(() => uploads(page)).toEqual(['/photo.png', '/album']);
    });
  });
}

test.describe('on Linux with the page at 1x in a 2x window', () => {
  // As WebKitGTK does under GDK_SCALE=2 with GDK_DPI_SCALE=0.5: it still reports the
  // window's logical pixels, now half a CSS pixel each.
  test.use({ userAgent: PLATFORMS[2].userAgent, deviceScaleFactor: 1 });

  test('a file dropped from the OS onto the remote pane uploads', async ({ page }) => {
    await boot(page, { windowScale: 2 });
    await openHostFiles(page, 'web-1');
    const remotePane = page.getByRole('region', { name: 'web-1' });
    await expect(remotePane.getByText('config.yml')).toBeVisible();

    const at = await centre(remotePane.getByText('config.yml'));
    await osDrop(page, ['/tmp/photo.png'], { x: at.x / 2, y: at.y / 2 });
    await expect(page.getByLabel('transfer progress')).toBeVisible();
    expect(await uploads(page)).toEqual(['/photo.png']);
  });
});

test('drag and drop: a drive or volume dropped from the OS is refused, the rest uploads', async ({
  page
}) => {
  await boot(page);
  await openHostFiles(page, 'web-1');
  const remotePane = page.getByRole('region', { name: 'web-1' });
  await expect(remotePane.getByText('config.yml')).toBeVisible();

  const at = await centre(remotePane.getByText('config.yml'));
  await osDrop(page, ['/', 'D:\\', '/tmp/photo.png'], at);
  await expect(page.getByText('A drive or volume cannot be uploaded.')).toBeVisible();
  await expect(page.getByLabel('transfer progress')).toBeVisible();
  expect(await uploads(page)).toEqual(['/photo.png']);
});

test('two dropped items of one name are refused, not uploaded over each other', async ({
  page
}) => {
  await boot(page);
  await openHostFiles(page, 'web-1');
  const remotePane = page.getByRole('region', { name: 'web-1' });
  await expect(remotePane.getByText('config.yml')).toBeVisible();

  const at = await centre(remotePane.getByText('config.yml'));
  await osDrop(page, ['/tmp/a/readme.txt', '/tmp/b/readme.txt'], at);
  await expect(page.getByText("Two of the items would both be 'readme.txt' in /.")).toBeVisible();
  await expect(page.getByLabel('transfer progress')).toHaveCount(0);
  expect(await uploads(page)).toEqual([]);
});

test('an OS drop reaches only the tab on show (§2 exactly-one-active)', async ({ page }) => {
  await boot(page);
  await openHostFiles(page, 'web-1');
  await expect(page.getByRole('region', { name: 'web-1' }).getByText('config.yml')).toBeVisible();
  await page.getByRole('button', { name: 'Dashboard', exact: true }).click();
  await openHostFiles(page, 'db-1');
  const dbRemote = page.getByRole('region', { name: 'db-1' });
  await expect(dbRemote.getByText('config.yml')).toBeVisible();

  // The hidden web-1 tab hears the drop too, and must leave it to db-1.
  await osDrop(page, ['/tmp/photo.png'], await centre(dbRemote.getByText('config.yml')));
  await expect(page.getByLabel('transfer progress')).toBeVisible();
  expect(await uploads(page)).toEqual(['/photo.png']);
  await page.getByRole('button', { name: 'web-1 · sftp', exact: true }).click();
  await expect(page.getByRole('region', { name: 'web-1' })).toBeVisible();
  await expect(page.getByLabel('transfer progress').filter({ visible: true })).toHaveCount(0);
});

test('an inactive tab’s modal never overlays another entity (§2 exactly-one-active)', async ({
  page
}) => {
  await boot(page);
  await openHostFiles(page, 'web-1');
  await expect(page.getByRole('region', { name: 'web-1' })).toBeVisible();
  // Return to the Dashboard (a session hides it) to open a second SFTP session.
  await page.getByRole('button', { name: 'Dashboard', exact: true }).click();
  await openHostFiles(page, 'db-1');
  await expect(page.getByRole('region', { name: 'db-1' })).toBeVisible();

  // Open db-1's New-folder modal. The modal scrim traps the sidebar, so the ⌘K
  // navigator is the reachable way to switch entity while a modal is open.
  await contextAction(page, page.getByRole('region', { name: 'db-1' }), 'config.yml', 'New folder');
  await expect(page.getByRole('dialog', { name: 'New folder' })).toBeVisible();
  await page.keyboard.press('Control+k');
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  await palette.getByRole('textbox').fill('web-1');
  await page.keyboard.press('Enter');

  // Activating the web-1 session must fully hide db-1's modal — never two at once.
  await expect(page.getByRole('region', { name: 'web-1' })).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'New folder' })).toHaveCount(0);
});

test('a drag lets go when its tab is hidden (§2 exactly-one-active)', async ({ page }) => {
  await boot(page);
  await openHostFiles(page, 'web-1');
  await expect(page.getByRole('region', { name: 'web-1' }).getByText('config.yml')).toBeVisible();
  await page.getByRole('button', { name: 'Dashboard', exact: true }).click();
  await openHostFiles(page, 'db-1');
  const dbRemote = page.getByRole('region', { name: 'db-1' });
  await expect(dbRemote.getByText('config.yml')).toBeVisible();
  await page.getByRole('button', { name: 'web-1 · sftp', exact: true }).click();

  // A drag in web-1, and db-1 brought up with the keyboard while the button is held.
  const localPane = page.getByRole('region', { name: 'Local' });
  await startDrag(page, localPane.getByTitle('notes.txt', { exact: true }));
  const named = page.getByText('notes.txt', { exact: true }).filter({ visible: true });
  await expect(named).toHaveCount(2); // the row and the ghost
  await page.keyboard.press('Control+k');
  await page.getByRole('dialog', { name: 'Command palette' }).getByRole('textbox').fill('db-1');
  await page.keyboard.press('Enter');
  await expect(dbRemote).toBeVisible();

  // No ghost over db-1, and a release on its remote pane sends nothing.
  await expect(named).toHaveCount(1);
  const over = await centre(dbRemote.getByText('config.yml'));
  await page.mouse.move(over.x, over.y, { steps: 4 });
  await page.mouse.up();
  await page.waitForTimeout(100);
  const uploads = await page.evaluate(() => (window as unknown as { __uploads: string[] }).__uploads);
  expect(uploads).toEqual([]);
  await expect(page.getByLabel('transfer progress')).toHaveCount(0);
});

test('the command palette returns to an open SFTP session and keeps its directory', async ({
  page
}) => {
  await boot(page);
  await openHostFiles(page, 'web-1');
  const remote = page.getByRole('region', { name: 'web-1' });
  await remote.getByTitle('var', { exact: true }).click();
  await expect(remote.getByText('ok.log')).toBeVisible();

  await page.getByRole('button', { name: 'Dashboard', exact: true }).click();
  await expect(remote).toBeHidden();
  await page.keyboard.press('Control+k');
  await page
    .getByRole('dialog', { name: 'Command palette' })
    .getByRole('textbox')
    .fill('web-1');
  await page.keyboard.press('Enter');

  await expect(page.getByRole('button', { name: 'web-1 · sftp', exact: true })).toHaveAttribute('aria-current', 'true');
  await expect(remote.getByText('ok.log')).toBeVisible();
});

test('Windows: the local pane switches drives, and downloads land on the chosen one', async ({
  page
}) => {
  await boot(page, { windows: true });
  await openHostFiles(page, 'web-1');

  const localPane = page.getByRole('region', { name: 'Local' });
  const remotePane = page.getByRole('region', { name: 'web-1' });
  await expect(localPane.getByText('notes.txt')).toBeVisible();
  const drive = localPane.getByRole('combobox', { name: 'Local drive' });
  await expect(drive).toHaveValue('C:\\');

  await drive.selectOption('D:\\');
  await expect(localPane.getByText('Media')).toBeVisible();
  await expect(drive).toHaveValue('D:\\');

  await remotePane.getByRole('checkbox', { name: 'Mark config.yml' }).click();
  await contextMarkedAction(page, remotePane, 'Download');
  await expect(page.getByLabel('transfer progress')).toBeVisible();
  const downloads = await page.evaluate(() => (window as unknown as { __downloads: string[] }).__downloads);
  expect(downloads).toEqual(['D:\\config.yml']);
});

test('Windows: the chosen download folder receives the remote file', async ({ page }) => {
  await boot(page, { windows: true });
  await openHostFiles(page, 'web-1');
  const remote = page.getByRole('region', { name: 'web-1' });
  await expect(remote.getByText('config.yml')).toBeVisible();
  await page.evaluate(() => {
    const internals = (window as unknown as {
      __TAURI_INTERNALS__: { invoke: (cmd: string, args: Record<string, unknown>) => Promise<unknown> };
    }).__TAURI_INTERNALS__;
    const invoke = internals.invoke;
    internals.invoke = (cmd, args) =>
      cmd === 'plugin:dialog|open' ? Promise.resolve('D:\\Media') : invoke(cmd, args);
  });
  await contextAction(page, remote, 'config.yml', 'Download');
  await expect.poll(() => downloads(page)).toEqual(['D:\\Media\\config.yml']);
  await complete(page);
});

test('Windows: a drive that fails to list says why, and the selector stays on the pane’s drive', async ({
  page
}) => {
  await boot(page, { windows: true });
  await openHostFiles(page, 'web-1');
  const localPane = page.getByRole('region', { name: 'Local' });
  const drive = localPane.getByRole('combobox', { name: 'Local drive' });
  await expect(drive).toHaveValue('C:\\');

  await drive.selectOption('E:\\');
  await expect(localPane.getByText('The device is not ready')).toBeVisible();
  await expect(drive).toHaveValue('C:\\');

  // Another drive still opens.
  await drive.selectOption('D:\\');
  await expect(localPane.getByText('Media')).toBeVisible();
});

test('a single-root system shows no drive switch', async ({ page }) => {
  await boot(page);
  await openHostFiles(page, 'web-1');
  const localPane = page.getByRole('region', { name: 'Local' });
  await expect(localPane.getByText('notes.txt')).toBeVisible();
  await expect(localPane.getByRole('combobox', { name: 'Local drive' })).toHaveCount(0);
});

test('Windows: a slow drive opened during a download stays open once it is done', async ({
  page
}) => {
  await boot(page, { windows: true });
  await openHostFiles(page, 'web-1');
  const localPane = page.getByRole('region', { name: 'Local' });
  const remotePane = page.getByRole('region', { name: 'web-1' });
  await expect(localPane.getByText('notes.txt')).toBeVisible();
  await remotePane.getByRole('checkbox', { name: 'Mark config.yml' }).click();
  await contextMarkedAction(page, remotePane, 'Download');
  await expect(page.getByLabel('transfer progress')).toBeVisible();

  // Z: is still listing when the download ends.
  await localPane.getByRole('combobox', { name: 'Local drive' }).selectOption('Z:\\');
  await complete(page);
  await expect(localPane.getByText('Share')).toBeVisible();
  await expect(localPane.getByText('notes.txt')).toHaveCount(0);
});

test('Windows: a slow drive left for another does not take the pane back', async ({ page }) => {
  await boot(page, { windows: true });
  await openHostFiles(page, 'web-1');
  const localPane = page.getByRole('region', { name: 'Local' });
  const drive = localPane.getByRole('combobox', { name: 'Local drive' });
  await expect(localPane.getByText('notes.txt')).toBeVisible();

  await drive.selectOption('Z:\\');
  await drive.selectOption('D:\\');
  await expect(localPane.getByText('Media')).toBeVisible();
  await page.waitForTimeout(600);
  await expect(localPane.getByText('Media')).toBeVisible();
  await expect(localPane.getByText('Share')).toHaveCount(0);
  await expect(drive).toHaveValue('D:\\');
});
