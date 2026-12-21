import { expect, test, type Page } from '@playwright/test';

test.use({ launchOptions: { args: ['--disable-webgl'] } });

const HOSTS = [
  {
    name: 'web-1',
    hostname: 'web-1.example.com',
    user: 'root',
    port: 22,
    tags: ['prod'],
    source: 'manual',
    hasKey: true,
    monitoring: 'ssh',
    localForwards: [],
    tunnelAutostart: false,
    forwardAgent: false
  }
];

const TERMINAL_WS_ORIGIN = 'ws://127.0.0.1:45126';

async function boot(page: Page): Promise<void> {
  await page.routeWebSocket((url) => url.origin === TERMINAL_WS_ORIGIN, (socket) => {
    let line = '';
    socket.onMessage((data) => {
      const text = Buffer.from(data as Buffer).toString('utf8');
      for (const ch of text) {
        if (ch === '\r') {
          const cmd = line.trim();
          line = '';
          if (cmd.startsWith('cd ')) {
            const target = cmd.slice(3).trim();
            socket.send(Buffer.from(`\r\nroot@web-1:${target}# `));
          } else {
            socket.send(Buffer.from('\r\nroot@web-1:/root# '));
          }
        } else {
          line += ch;
        }
      }
    });
    socket.send(Buffer.from('root@web-1:/root# '));
  });

  await page.addInitScript(
    ({ hosts, wsOrigin }) => {
      let cbid = 0;
      const win = window as unknown as Record<string, unknown>;
      const listeners: Record<string, number[]> = {};
      let nextSession = 0;
      let nextSftp = 0;
      win.__sftpListCalls = [] as string[];

      function fireEvent(event: string, payload: unknown): void {
        for (const id of listeners[event] ?? []) {
          const cb = win[`__cb${id}`] as ((e: unknown) => void) | undefined;
          cb?.({ event, id, payload });
        }
      }

      (win as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ = {
        invoke: (cmd: string, args: Record<string, unknown>) => {
          switch (cmd) {
            case 'list_hosts':
              return Promise.resolve(hosts);
            case 'plugin:path|resolve_directory':
              return Promise.resolve('/');
            case 'reload_hosts':
              return Promise.resolve(null);
            case 'terminal_open': {
              const sid = ++nextSession;
              setTimeout(
                () =>
                  fireEvent('terminal-connect-progress', {
                    sessionId: sid,
                    stage: 'ready',
                    message: 'SSH terminal ready'
                  }),
                0
              );
              return Promise.resolve({
                sessionId: sid,
                wsUrl: `${wsOrigin}/?session=${sid}&token=test`
              });
            }
            case 'terminal_resize':
            case 'terminal_close':
            case 'sftp_close':
              return Promise.resolve(null);
            case 'list_local_roots':
              return Promise.resolve(['/']);
            case 'list_local_dir':
            case 'list_snippets':
            case 'list_snippet_templates':
              return Promise.resolve([]);
            case 'load_update_config':
              return Promise.resolve({ checkOnStartup: false, skipVersion: '' });
            case 'set_tray_behavior':
              return Promise.resolve({ available: true, minimize: true });
            case 'sftp_open': {
              const sid = ++nextSftp;
              setTimeout(() => {
                fireEvent('sftp-connected', { sessionId: sid, hostName: args.hostName });
              }, 0);
              return Promise.resolve(sid);
            }
            case 'sftp_list': {
              const path = args.path as string;
              (win.__sftpListCalls as string[]).push(path);
              setTimeout(() => {
                fireEvent('sftp-dir-listed', {
                  sessionId: args.sessionId,
                  path,
                  entries: [
                    { name: '..', path: '/', isDir: true, size: 0, modified: null },
                    { name: 'logs', path: '/var/logs', isDir: true, size: 0, modified: null }
                  ]
                });
              }, 0);
              return Promise.resolve(null);
            }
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
    { hosts: HOSTS, wsOrigin: TERMINAL_WS_ORIGIN }
  );

  await page.goto('/');
  await expect(page.getByLabel('主机统计')).toContainText('全部主机: 1');
}

async function listCalls(page: Page): Promise<string[]> {
  return page.evaluate(() => (window as unknown as { __sftpListCalls: string[] }).__sftpListCalls);
}

test('is off by default, and once enabled syncs SFTP on terminal cd when expanded, skips while hidden, and catches up on re-expand', async ({
  page
}) => {
  await boot(page);
  await page.getByRole('button', { name: '快速连接 web-1' }).click();
  await expect(page.locator('.xterm-rows')).toContainText('root@web-1:/root#');
  await expect(page.getByRole('dialog', { name: /SSH connection progress|SSH 连接进度/ })).toHaveCount(0);

  const fileManager = page.getByRole('region', { name: 'File manager' });
  await expect(fileManager).toBeVisible();
  await expect(fileManager.locator('[data-sftp-breadcrumbs]')).toContainText('/');

  // 0. Default OFF: terminal `cd /tmp` must NOT trigger SFTP sync.
  const callsBeforeDefaultCd = (await listCalls(page)).length;
  await page.locator('.xterm-helper-textarea').focus();
  await page.keyboard.type('cd /tmp');
  await page.keyboard.press('Enter');
  await expect(page.locator('.xterm-rows')).toContainText('root@web-1:/tmp#');
  await page.waitForTimeout(350);
  expect((await listCalls(page)).length).toBe(callsBeforeDefaultCd);

  // Enable the setting in Settings screen.
  await page.getByRole('button', { name: /Settings|设置/ }).click();
  await page.getByRole('switch', { name: /Sync terminal directory with SFTP|终端与 SFTP 目录联动/ }).click();
  await page.getByRole('button', { name: /Terminal/ }).click();
  await expect(fileManager).toBeVisible();
  // Catch-up on returning with setting enabled: now synced to `/tmp`.
  await expect(fileManager.locator('[data-sftp-breadcrumbs]')).toContainText('tmp');

  // 1. Expanded: terminal `cd /opt/app` immediately syncs SFTP to `/opt/app`.
  await page.locator('.xterm-helper-textarea').focus();
  await page.keyboard.type('cd /opt/app');
  await page.keyboard.press('Enter');
  await expect(fileManager.locator('[data-sftp-breadcrumbs]')).toContainText('app');
  expect(await listCalls(page)).toContain('/opt/app');

  // 2. Collapse SFTP panel: terminal `cd /usr/local` must NOT trigger `sftp_list`.
  await page.locator('[data-sftp-divider]').hover();
  await page.getByRole('button', { name: 'Hide directory panel' }).click();
  await expect(fileManager).toHaveCount(0);

  const callsBeforeHiddenCd = (await listCalls(page)).length;
  await page.locator('.xterm-helper-textarea').focus();
  await page.keyboard.type('cd /usr/local');
  await page.keyboard.press('Enter');
  await expect(page.locator('.xterm-rows')).toContainText('root@web-1:/usr/local#');
  await page.waitForTimeout(350);
  expect((await listCalls(page)).length).toBe(callsBeforeHiddenCd);

  // 3. Re-expand SFTP panel: automatically catches up to `/usr/local`.
  await page.getByRole('button', { name: 'Show directory panel' }).click();
  await expect(fileManager).toBeVisible();
  await expect(fileManager.locator('[data-sftp-breadcrumbs]')).toContainText('local');
  expect((await listCalls(page)).at(-1)).toBe('/usr/local');

  // 4. Manual SFTP navigation is preserved across collapse/expand when terminal did not `cd`.
  await fileManager.getByTitle('logs', { exact: true }).click();
  await expect(fileManager.locator('[data-sftp-breadcrumbs]')).toContainText('logs');
  await page.locator('[data-sftp-divider]').hover();
  await page.getByRole('button', { name: 'Hide directory panel' }).click();
  await page.getByRole('button', { name: 'Show directory panel' }).click();
  await expect(fileManager.locator('[data-sftp-breadcrumbs]')).toContainText('logs');
});
