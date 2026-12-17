import { expect, test, type Page, type WebSocketRoute } from '@playwright/test';

// Stub Tauri's control commands and route terminal bytes through binary WebSocket frames.
// Use the DOM renderer so tests can inspect terminal rows and select visible text.
test.use({ launchOptions: { args: ['--disable-webgl'] } });

const HOSTS = [
  { name: 'web-1', hostname: 'web-1.example.com', user: 'deploy', port: 22, tags: ['prod'], source: 'manual', hasKey: true, monitoring: 'ssh', localForwards: [], tunnelAutostart: false, forwardAgent: false },
  { name: 'db-1', hostname: 'db-1.example.com', user: 'root', port: 22, tags: [], source: 'manual', hasKey: false, monitoring: 'ssh', localForwards: [], tunnelAutostart: false, forwardAgent: false }
];

const TERMINAL_WS_ORIGIN = 'ws://127.0.0.1:45123';
const terminalState = new WeakMap<Page, { sockets: Map<number, WebSocketRoute>; writes: number[][] }>();

async function boot(
  page: Page,
  options: {
    silent?: boolean;
    initialOutput?: string;
    remoteEntries?: Array<{ name: string; path: string; isDir: boolean; size: number; modified: number | null }>;
  } = {}
): Promise<void> {
  const sockets = new Map<number, WebSocketRoute>();
  const writes: number[][] = [];
  terminalState.set(page, { sockets, writes });
  await page.routeWebSocket((url) => url.origin === TERMINAL_WS_ORIGIN, (socket) => {
    const sessionId = Number(new URL(socket.url()).searchParams.get('session'));
    sockets.set(sessionId, socket);
    socket.onClose(() => sockets.delete(sessionId));
    socket.onMessage((data) => {
      expect(Buffer.isBuffer(data)).toBe(true);
      const bytes = [...Buffer.from(data)];
      writes.push(bytes);
      if (bytes.includes(13)) socket.send(Buffer.from('\r\nRESULT-OK\r\n'));
    });
    if (options.initialOutput) socket.send(Buffer.from(options.initialOutput));
    if (!options.silent) socket.send(Buffer.from('myssh-ready> '));
  });

  await page.addInitScript(
    ({ hosts, wsOrigin, remoteEntries }) => {
      let cbid = 0;
      const win = window as unknown as Record<string, unknown>;
      const listeners: Record<string, number[]> = {};
      let nextSession = 0;
      let nextSftp = 0;

      function fireEvent(event: string, payload: unknown): void {
        for (const id of listeners[event] ?? []) {
          const cb = win[`__cb${id}`] as ((e: unknown) => void) | undefined;
          cb?.({ event, id, payload });
        }
      }
      win.__fireEvent = fireEvent;
      win.__hasListener = (event: string) => (listeners[event]?.length ?? 0) > 0;
      // Lets a test simulate the remote shell exiting for a given backend session id.
      win.__fireTerminalExited = (sessionId: number, hadOutput: boolean) =>
        fireEvent('terminal-exited', { sessionId, hadOutput });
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
              const open = (): { sessionId: number; wsUrl: string } => {
                setTimeout(
                  () =>
                    fireEvent('terminal-connect-progress', {
                      sessionId: sid,
                      stage: 'ready',
                      message: 'SSH terminal ready'
                    }),
                  0
                );
                return { sessionId: sid, wsUrl: `${wsOrigin}/?session=${sid}&token=test` };
              };
              // A test can hold the open, as a slow connect does, until it calls __release.
              if (win.__holdOpen) return new Promise((resolve) => (win.__release = () => resolve(open())));
              return Promise.resolve(open());
            }
            case 'terminal_write':
              return Promise.reject(new Error('Terminal input should use WebSocket'));
            case 'terminal_paste':
              win.__pasted = ((win.__pasted as number | undefined) ?? 0) + 1;
              return Promise.resolve(null);
            case 'terminal_resize':
              win.__resizes = ((win.__resizes as number | undefined) ?? 0) + 1;
              return Promise.resolve(null);
            case 'terminal_close':
              ((win.__closedTerminals ??= []) as number[]).push(args.sessionId as number);
              return Promise.resolve(null);
            case 'host_password':
              if (args.name === 'web-1') return Promise.resolve('s3cr3t-web-1');
              return Promise.reject({ message: `No saved password for host '${args.name}'` });
            case 'list_local_roots':
              return Promise.resolve(['/']);
            case 'list_local_dir':
              return Promise.resolve([]);
            case 'sftp_open': {
              const sid = ++nextSftp;
              setTimeout(() => {
                fireEvent('sftp-connected', { sessionId: sid, hostName: args.hostName });
                fireEvent('sftp-dir-listed', { sessionId: sid, path: '/', entries: remoteEntries });
              }, 0);
              return Promise.resolve(sid);
            }
            case 'sftp_list':
              setTimeout(
                () =>
                  fireEvent('sftp-dir-listed', {
                    sessionId: args.sessionId,
                    path: args.path,
                    entries: remoteEntries
                  }),
                0
              );
              return Promise.resolve(null);
            case 'sftp_preview':
              setTimeout(
                () =>
                  fireEvent('file-preview', {
                    sessionId: args.sessionId,
                    path: args.path,
                    content: 'FROM alpine:3.20\nCMD ["sh"]\n'
                  }),
                0
              );
              return Promise.resolve(null);
            case 'sftp_read_file': {
              const files = (win.__remoteFileContents ??= {
                '/application-dev.yml': 'server:\n  port: 8080\n',
                '/Dockerfile': 'FROM alpine:3.20\nCMD ["sh"]\n'
              }) as Record<string, string>;
              const content = files[args.path as string];
              if (content === undefined) {
                return Promise.reject({ message: `File not found: ${args.path}` });
              }
              return Promise.resolve(content);
            }
            case 'sftp_write_file': {
              const files = (win.__remoteFileContents ??= {}) as Record<string, string>;
              files[args.path as string] = args.content as string;
              ((win.__sftpWrites ??= []) as unknown[]).push({
                path: args.path,
                content: args.content
              });
              return Promise.resolve(null);
            }
            case 'sftp_mkdir':
              ((win.__sftpOps ??= []) as unknown[]).push({ kind: 'mkdir', path: args.path });
              setTimeout(
                () => fireEvent('sftp-op-done', { sessionId: args.sessionId, ok: true, error: null }),
                0
              );
              return Promise.resolve(null);
            case 'sftp_rename':
              ((win.__sftpOps ??= []) as unknown[]).push({
                kind: 'rename',
                from: args.from,
                to: args.to
              });
              setTimeout(
                () => fireEvent('sftp-op-done', { sessionId: args.sessionId, ok: true, error: null }),
                0
              );
              return Promise.resolve(null);
            case 'sftp_delete':
              ((win.__sftpOps ??= []) as unknown[]).push({ kind: 'delete', path: args.path });
              setTimeout(
                () => fireEvent('sftp-op-done', { sessionId: args.sessionId, ok: true, error: null }),
                0
              );
              return Promise.resolve(null);
            case 'sftp_close':
              ((win.__closedSftp ??= []) as number[]).push(args.sessionId as number);
              return Promise.resolve(null);
            case 'list_snippet_templates':
              return Promise.resolve([
                {
                  key: 'builtin:sys.disk',
                  category: 'system',
                  name: '磁盘占用',
                  nameEn: 'Disk usage',
                  description: '查看各分区使用率',
                  descriptionEn: 'Usage per filesystem',
                  command: 'df -h',
                  params: [],
                  mutating: false,
                  runMode: 'exec'
                }
              ]);
            case 'list_snippets':
              return Promise.resolve([]);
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
    { hosts: HOSTS, wsOrigin: TERMINAL_WS_ORIGIN, remoteEntries: options.remoteEntries ?? [] }
  );

  await page.goto('/');
  // The header total confirms the app booted and `list_hosts` resolved.
  await expect(page.getByLabel('主机统计')).toContainText('全部主机: 2');
}

test('the compact server card shows uptime, system and a blue quick-connect action', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('myssh-theme', 'light'));
  await boot(page);
  await page.waitForFunction(() =>
    (window as unknown as { __hasListener: (event: string) => boolean }).__hasListener('metrics-updated')
  );
  await page.evaluate(() => {
    const fire = (window as unknown as { __fireEvent: (event: string, payload: unknown) => void }).__fireEvent;
    fire('host-status-changed', { hostName: 'web-1', status: { kind: 'connected' } });
    fire('metrics-updated', {
      hostName: 'web-1',
      metrics: { cpuPercent: 95, ramPercent: 25, diskPercent: 12, uptime: '31 days', osInfo: 'Debian GNU/Linux 11 (bullseye)', topProcesses: [], ageSeconds: 0 }
    });
  });

  const card = page.locator('[data-card]').filter({ has: page.getByTitle('web-1', { exact: true }) });
  const reorder = card.getByRole('button', { name: 'Move web-1' });
  await expect(reorder).toHaveText('web-1');
  await expect(reorder.locator('svg')).toHaveCount(0);
  await expect(card.getByText('deploy@web-1.example.com:22')).toBeVisible();
  await expect(card.getByText('运行: 31 天')).toBeVisible();
  // The system has a line of its own, with its whole name.
  await expect(card.getByLabel('系统信息')).toHaveText('Debian GNU/Linux 11 (bullseye)');
  await expect(card.getByRole('img', { name: 'web-1 status: connected' })).toHaveCSS('background-color', 'rgb(30, 130, 76)');
  for (const metric of ['CPU', 'RAM', 'Disk']) await expect(card.getByText(metric, { exact: true })).toHaveCount(0);

  const connect = card.getByRole('button', { name: '快速连接 web-1' });
  await expect(connect).toHaveCSS('border-color', 'rgb(186, 210, 245)');
  await expect(connect).toHaveCSS('background-color', 'rgb(240, 246, 255)');
  await connect.hover();
  await expect(connect).toHaveCSS('background-color', 'rgb(209, 228, 255)');

  await card.getByRole('button', { name: '主机操作' }).click();
  await expect(card.getByRole('menuitem', { name: '文件管理 web-1' })).toBeVisible();
  await card.getByRole('button', { name: '主机操作' }).click();
  await connect.click();
  await expect(page.getByRole('button', { name: 'web-1 · terminal', exact: true })).toBeVisible();
  await expect(page.locator('.xterm-rows')).toContainText('myssh-ready');
});

test('host-first: spawn a terminal from a card, run a command, see output, then close', async ({
  page
}) => {
  await boot(page);

  // Host-first spawn — the Dashboard card's quick connect, no picker.
  await page.getByRole('button', { name: '快速连接 web-1' }).click();

  // The tab row appears and the terminal renders the streamed prompt.
  await expect(page.getByRole('button', { name: 'web-1 · terminal', exact: true })).toBeVisible();
  await expect(page.locator('.xterm')).toBeVisible();
  await expect(page.locator('.xterm-rows')).toContainText('myssh-ready');
  await expect(page.getByRole('region', { name: 'File manager' })).toBeVisible();
  await page.locator('[data-sftp-divider]').hover();
  await page.getByRole('button', { name: 'Hide directory panel' }).click();
  await expect(page.getByRole('region', { name: 'File manager' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Show directory panel' }).click();
  await expect(page.getByRole('region', { name: 'File manager' })).toBeVisible();

  // Run a command: focus the terminal input, type, press Enter -> canned output streams back.
  await page.locator('.xterm-helper-textarea').focus();
  await page.keyboard.type('hi');
  await page.keyboard.press('Enter');
  await expect(page.locator('.xterm-rows')).toContainText('RESULT-OK');

  // Closing the tab tears the terminal down.
  await page.getByRole('button', { name: 'Close web-1' }).click();
  await expect(page.locator('.xterm')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'web-1 · terminal', exact: true })).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'File manager' })).toHaveCount(0);
});

test('shows open connection details above the terminal', async ({ page }) => {
  await boot(page);
  await page.getByRole('button', { name: '快速连接 web-1' }).click();
  await expect(page.locator('.xterm-rows')).toContainText('myssh-ready');

  const connections = page.getByRole('navigation', { name: 'Connections' });
  await expect(connections).toBeVisible();
  const connection = connections.getByRole('button', { name: 'web-1 · terminal', exact: true });
  await expect(connection).toBeVisible();
  await expect(connections.getByText('deploy@web-1.example.com:22', { exact: true })).toHaveCount(0);
  await expect(connection).toHaveText('web-1');
  await connection.hover();
  const tooltip = page.getByRole('tooltip');
  await expect(tooltip).toBeVisible();
  await expect(tooltip).toContainText('web-1 · terminal');
  await expect(tooltip).toContainText('deploy@web-1.example.com:22');
  await expect(page.locator('aside').getByRole('button', { name: 'web-1 · terminal', exact: true })).toHaveCount(0);

  const connectionBar = connections.locator('..');
  await expect(connectionBar).toHaveCSS('border-bottom-width', '1px');
  const connectionBox = await connections.boundingBox();
  const terminalBox = await page.locator('.xterm').boundingBox();
  expect(connectionBox).not.toBeNull();
  expect(terminalBox).not.toBeNull();
  expect(connectionBox!.y + connectionBox!.height).toBeLessThanOrEqual(terminalBox!.y);
});

test('history suggestions require an arrow before Enter completes a command', async ({ page }) => {
  await page.addInitScript(() => {
    const scope = JSON.stringify(['web-1', 'deploy', 'web-1.example.com', 22]);
    localStorage.setItem(
      'myssh-terminal-history-v1',
      JSON.stringify({
        [scope]: [{ command: 'll -la', lastUsed: 2 }]
      })
    );
  });
  await boot(page);
  await page.getByRole('button', { name: '快速连接 web-1' }).click();
  await expect(page.locator('.xterm-rows')).toContainText('myssh-ready');

  const input = page.locator('.xterm-helper-textarea');
  const getWrites = () => writes(page);
  await input.focus();
  await page.keyboard.type('ll');
  const history = page.getByRole('listbox', { name: '历史命令提示' });
  await expect(history).toBeVisible();
  await expect(history.getByRole('option', { name: 'll -la' })).toHaveAttribute('aria-selected', 'false');

  // Enter without history navigation goes straight to the remote shell.
  await page.keyboard.press('Enter');
  await expect(page.locator('.xterm-rows')).toContainText('RESULT-OK');
  expect(getWrites().flat()).not.toContain(21);

  // Arrow navigation selects a history row. Its first Enter only replaces the line.
  await page.keyboard.type('ll -');
  await expect(history).toBeVisible();
  await page.keyboard.press('ArrowUp');
  await expect(history.getByRole('option', { name: 'll -la' })).toHaveAttribute('aria-selected', 'true');
  const beforeCompletion = getWrites().length;
  await page.keyboard.press('Enter');
  await expect.poll(() => getWrites().slice(beforeCompletion).flat())
    .toEqual([21, 108, 108, 32, 45, 108, 97]);

  // The next Enter is the actual shell submission.
  await page.keyboard.press('Enter');
  await expect(page.locator('.xterm-rows')).toContainText('RESULT-OK');
  await expect.poll(() => getWrites().slice(-1)[0]).toEqual([13]);
});

test('Tab reaches the shell unless a history suggestion was selected', async ({ page }) => {
  await page.addInitScript(() => {
    const scope = JSON.stringify(['web-1', 'deploy', 'web-1.example.com', 22]);
    localStorage.setItem('myssh-terminal-history-v1', JSON.stringify({
      [scope]: [{ command: 'cd /var/log', lastUsed: 2 }]
    }));
  });
  await boot(page);
  await page.getByRole('button', { name: '快速连接 web-1' }).click();
  await expect(page.locator('.xterm-rows')).toContainText('myssh-ready');
  await page.locator('.xterm-helper-textarea').focus();
  const history = page.getByRole('listbox', { name: '历史命令提示' });
  await page.keyboard.type('cd /v');
  await expect(history).toBeVisible();
  await page.keyboard.press('Tab');
  await expect.poll(() => writes(page).flat().at(-1)).toBe(9);
  await expect(history).toBeHidden();
  await page.keyboard.press('Enter');
  await expect(page.locator('.xterm-rows')).toContainText('RESULT-OK');
  await page.keyboard.type('cd /var/');
  await expect(history).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await expect(history.getByRole('option', { name: 'cd /var/log' })).toHaveAttribute('aria-selected', 'true');
  const before = writes(page).flat().length;
  await page.keyboard.press('Tab');
  await expect.poll(() => writes(page).flat().slice(before))
    .toEqual([21, ...new TextEncoder().encode('cd /var/log')]);
});

test('the collapsed sidebar closes only the requested session and its paired SFTP', async ({ page }) => {
  await boot(page);
  await page.getByRole('button', { name: '快速连接 web-1' }).click();
  await expect(page.locator('.xterm-rows')).toContainText('myssh-ready');
  await expect(page.getByRole('region', { name: 'File manager' })).toBeVisible();
  await page.getByRole('button', { name: 'Dashboard' }).click();
  await page.getByRole('button', { name: '快速连接 db-1' }).click();
  await page.getByRole('button', { name: 'Collapse sidebar' }).click();

  await page.getByRole('button', { name: 'Close web-1 · terminal', exact: true }).click();
  await expect(page.getByRole('button', { name: 'web-1 · terminal', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'db-1 · terminal', exact: true }))
    .toHaveAttribute('aria-current', 'true');
  await expect
    .poll(() =>
      page.evaluate(() => {
        const win = window as unknown as { __closedTerminals?: number[]; __closedSftp?: number[] };
        return { terminal: win.__closedTerminals, sftp: win.__closedSftp };
      })
    )
    .toEqual({ terminal: [1], sftp: [1] });

  const closeActive = page.getByRole('button', { name: 'Close db-1 · terminal', exact: true });
  await closeActive.focus();
  await closeActive.press('Enter');
  await expect(page.getByRole('button', { name: 'Dashboard' })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('button', { name: 'Expand sidebar' })).toBeVisible();
});

test('the paired file browser starts at 22% and its divider clamps drags to 18–35%', async ({ page }) => {
  await boot(page);
  await page.getByRole('button', { name: '快速连接 web-1' }).click();
  await expect(page.locator('.xterm')).toBeVisible();
  const divider = page.locator('[data-sftp-divider]');
  const panel = page.getByRole('region', { name: 'File manager' });
  await expect(panel).toBeVisible();
  await expect(divider).toHaveAttribute('style', /right:\s*22%/);
  await expect(divider).toHaveAttribute('style', /top:/);

  const workspace = divider.locator('..');
  const rect = await workspace.boundingBox();
  const grip = await divider.boundingBox();
  if (!rect || !grip) throw new Error('workspace or divider is not visible');
  const y = rect.y + Math.min(100, rect.height / 4);

  await page.mouse.move(grip.x + grip.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(rect.x, y);
  await page.mouse.up();
  await expect(divider).toHaveAttribute('style', /right:\s*35%/);

  const moved = await divider.boundingBox();
  if (!moved) throw new Error('divider disappeared');
  await page.mouse.move(moved.x + moved.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(rect.x + rect.width, y);
  await page.mouse.up();
  await expect(divider).toHaveAttribute('style', /right:\s*18%/);
});

test('resource cards share the width and the selectable path follows the disk card', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 720 });
  await boot(page);
  await page.waitForFunction(() =>
    (window as unknown as { __hasListener: (event: string) => boolean }).__hasListener('metrics-updated')
  );
  await page.getByRole('button', { name: '快速连接 web-1' }).click();

  const fileManager = page.getByRole('region', { name: 'File manager' });
  const panel = page.getByRole('region', { name: '服务器资源' });
  const cpu = panel.getByRole('region', { name: 'CPU利用率' });
  const memory = panel.getByRole('region', { name: '内存利用率' });
  const disk = panel.getByRole('region', { name: '磁盘利用率' });
  const path = fileManager.getByRole('button', { name: '编辑目录路径' });
  const divider = page.getByRole('button', { name: '调整文件浏览器宽度' });
  await expect(panel).toBeVisible();
  await expect(fileManager.getByRole('heading', { name: 'File manager' })).toHaveCount(0);
  await expect(path.locator('..').getByRole('button', { name: 'Refresh remote' })).toBeVisible();
  await expect(fileManager.getByRole('button', { name: 'Upload files' })).toHaveCount(0);
  await expect(fileManager.getByRole('button', { name: 'New folder' })).toHaveCount(0);

  await page.evaluate(() => {
    const fire = (window as unknown as { __fireEvent: (event: string, payload: unknown) => void }).__fireEvent;
    fire('metrics-updated', {
      hostName: 'web-1',
      metrics: { cpuPercent: 100, ramPercent: 100, diskPercent: 100, topProcesses: [], ageSeconds: 0 }
    });
  });
  await expect(cpu.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '100');

  async function verifyLayout(): Promise<number> {
    const cpuBox = await cpu.boundingBox();
    const memoryBox = await memory.boundingBox();
    const diskBox = await disk.boundingBox();
    const pathBox = await path.boundingBox();
    if (!cpuBox || !memoryBox || !diskBox || !pathBox) throw new Error('resource cards are not visible');
    expect(Math.abs(cpuBox.y - memoryBox.y)).toBeLessThanOrEqual(1);
    expect(Math.abs(cpuBox.width - memoryBox.width)).toBeLessThanOrEqual(1);
    expect(Math.abs(cpuBox.x - diskBox.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(memoryBox.x + memoryBox.width - diskBox.x - diskBox.width)).toBeLessThanOrEqual(1);
    expect(diskBox.y).toBeGreaterThanOrEqual(cpuBox.y + cpuBox.height - 1);
    expect(pathBox.y).toBeGreaterThanOrEqual(diskBox.y + diskBox.height - 1);
    for (const [card, box] of [[cpu, cpuBox], [memory, memoryBox]] as const) {
      const value = await card.getByText('100%', { exact: true }).boundingBox();
      if (!value) throw new Error('resource percentage is not visible');
      expect(value.y).toBeGreaterThanOrEqual(box.y);
      expect(value.y + value.height).toBeLessThanOrEqual(box.y + box.height + 1);
    }
    return cpuBox.width;
  }

  const defaultWidth = await verifyLayout();
  await divider.press('End');
  await expect(page.locator('[data-sftp-divider]')).toHaveAttribute('style', /right:\s*18%/);
  const narrowWidth = await verifyLayout();
  await divider.press('Home');
  await expect(page.locator('[data-sftp-divider]')).toHaveAttribute('style', /right:\s*35%/);
  const wideWidth = await verifyLayout();
  expect(narrowWidth).toBeLessThan(defaultWidth);
  expect(defaultWidth).toBeLessThan(wideWidth);

  // Clicking the path selects its full value for copying and still permits navigation.
  await path.click();
  const pathInput = fileManager.getByRole('textbox', { name: '当前目录' });
  await expect(pathInput).toHaveValue('/');
  expect(await pathInput.evaluate((el: HTMLInputElement) => el.value.slice(el.selectionStart ?? 0, el.selectionEnd ?? 0))).toBe('/');
  await pathInput.fill('/srv/logs');
  await pathInput.press('Enter');
  await expect(path).toHaveText('/srv/logs');
  await path.click();
  expect(await pathInput.evaluate((el: HTMLInputElement) => el.value.slice(el.selectionStart ?? 0, el.selectionEnd ?? 0))).toBe('/srv/logs');
});

test('the narrow terminal file manager refreshes beside the path and uploads a chosen folder', async ({ page }) => {
  await page.setViewportSize({ width: 880, height: 560 });
  await boot(page);
  await page.getByRole('button', { name: '快速连接 web-1' }).click();
  await page.getByRole('button', { name: '调整文件浏览器宽度' }).press('End');
  const fileManager = page.getByRole('region', { name: 'File manager' });
  await expect(fileManager).toHaveAttribute('aria-busy', 'false');

  await page.evaluate(() => {
    const win = window as unknown as {
      __TAURI_INTERNALS__: { invoke: (cmd: string, args: Record<string, unknown>) => Promise<unknown> };
      __fileManagerCalls: Array<{ cmd: string; args: Record<string, unknown> }>;
    };
    const invoke = win.__TAURI_INTERNALS__.invoke;
    win.__fileManagerCalls = [];
    win.__TAURI_INTERNALS__.invoke = (cmd, args) => {
      if (cmd === 'plugin:dialog|open' || cmd === 'sftp_list' || cmd === 'sftp_upload') {
        win.__fileManagerCalls.push({ cmd, args });
      }
      if (cmd === 'plugin:dialog|open') return Promise.resolve(['/tmp/photos']);
      return invoke(cmd, args);
    };
  });

  const pathRow = fileManager.getByRole('button', { name: '编辑目录路径' }).locator('..');
  await pathRow.getByRole('button', { name: 'Refresh remote' }).click();
  await expect(fileManager).toHaveAttribute('aria-busy', 'false');
  await fileManager.getByRole('button', { name: '上传文件或文件夹' }).click();
  const menu = fileManager.getByRole('menu', { name: '选择上传内容' });
  await expect(menu).toBeVisible();
  const [menuBox, paneBox] = await Promise.all([menu.boundingBox(), fileManager.boundingBox()]);
  if (!menuBox || !paneBox) throw new Error('upload menu is not visible');
  expect(menuBox.x).toBeGreaterThanOrEqual(paneBox.x);
  expect(menuBox.x + menuBox.width).toBeLessThanOrEqual(paneBox.x + paneBox.width);
  await menu.getByRole('menuitem', { name: '选择文件夹' }).click();
  await expect.poll(() => page.evaluate(() =>
    (window as unknown as { __fileManagerCalls: Array<{ cmd: string }> }).__fileManagerCalls
      .some((call) => call.cmd === 'sftp_upload')
  )).toBe(true);
  const calls = await page.evaluate(() =>
    (window as unknown as { __fileManagerCalls: Array<{ cmd: string; args: Record<string, unknown> }> }).__fileManagerCalls
  );
  expect(calls).toEqual(expect.arrayContaining([
    expect.objectContaining({ cmd: 'sftp_list', args: expect.objectContaining({ path: '/' }) }),
    expect.objectContaining({ cmd: 'plugin:dialog|open', args: expect.objectContaining({
      options: expect.objectContaining({ directory: true, recursive: true })
    }) }),
    expect.objectContaining({ cmd: 'sftp_upload', args: expect.objectContaining({ local: '/tmp/photos', remote: '/photos' }) })
  ]));
});

test('the terminal file manager downloads to a chosen local folder', async ({ page }) => {
  await boot(page);
  await page.getByRole('button', { name: '快速连接 web-1' }).click();
  const fileManager = page.getByRole('region', { name: 'File manager' });
  await expect(fileManager).toHaveAttribute('aria-busy', 'false');
  await page.evaluate(() => {
    const win = window as unknown as {
      __fireEvent: (event: string, payload: unknown) => void;
      __TAURI_INTERNALS__: { invoke: (cmd: string, args: Record<string, unknown>) => Promise<unknown> };
      __chosenDownloads: Array<Record<string, unknown>>;
    };
    win.__fireEvent('sftp-dir-listed', {
      sessionId: 1,
      path: '/',
      entries: [{ name: 'install.sh', path: '/install.sh', size: 128, isDir: false }]
    });
    const invoke = win.__TAURI_INTERNALS__.invoke;
    win.__chosenDownloads = [];
    win.__TAURI_INTERNALS__.invoke = (cmd, args) => {
      if (cmd === 'plugin:dialog|open') return Promise.resolve('/tmp/my-downloads');
      if (cmd === 'sftp_download') win.__chosenDownloads.push(args);
      return invoke(cmd, args);
    };
  });

  await fileManager.getByTitle('install.sh', { exact: true }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Download', exact: true }).press('Enter');
  await expect.poll(() => page.evaluate(() =>
    (window as unknown as { __chosenDownloads: Array<Record<string, unknown>> }).__chosenDownloads
  )).toEqual([expect.objectContaining({ local: '/tmp/my-downloads/install.sh', remote: '/install.sh' })]);
});

test('the file manager always shows live resource cards for its connected host', async ({ page }) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await page.setViewportSize({ width: 880, height: 560 });
  await boot(page);
  await page.waitForFunction(() =>
    (window as unknown as { __hasListener: (event: string) => boolean }).__hasListener('metrics-updated')
  );
  await page.getByRole('button', { name: '快速连接 web-1' }).click();
  await page.getByRole('button', { name: '调整文件浏览器宽度' }).press('End');
  await expect(page.locator('[data-sftp-divider]')).toHaveAttribute('style', /right:\s*18%/);
  const fileManager = page.getByRole('region', { name: 'File manager' });
  const panel = page.getByRole('region', { name: '服务器资源' });
  await expect(panel).toBeVisible();
  await expect(fileManager.getByRole('button', { name: '服务器资源', exact: true })).toHaveCount(0);
  await expect(panel.getByText('暂无资源数据')).toBeVisible();
  await expect(panel.getByRole('progressbar', { name: 'CPU利用率' })).toHaveAttribute('aria-valuetext', '暂无数据');

  await page.evaluate(() => {
    const fire = (window as unknown as { __fireEvent: (event: string, payload: unknown) => void }).__fireEvent;
    fire('metrics-updated', {
      hostName: 'db-1',
      metrics: { cpuPercent: 91, ramPercent: 82, diskPercent: 73, topProcesses: [], ageSeconds: 0 }
    });
  });
  await expect(panel.getByText('暂无资源数据')).toBeVisible();

  await page.evaluate(() => {
    const fire = (window as unknown as { __fireEvent: (event: string, payload: unknown) => void }).__fireEvent;
    fire('metrics-updated', {
      hostName: 'web-1',
      metrics: { cpuPercent: 10, ramPercent: 66, diskPercent: 59, uptime: '31 days', osInfo: 'Debian 11 on web-1.example.com', topProcesses: [], ageSeconds: 0 }
    });
  });
  await expect(panel.getByRole('progressbar', { name: 'CPU利用率' })).toHaveAttribute('aria-valuenow', '10');
  await expect(panel.getByRole('progressbar', { name: '内存利用率' })).toHaveAttribute('aria-valuenow', '66');
  await expect(panel.getByRole('progressbar', { name: '磁盘利用率' })).toHaveAttribute('aria-valuenow', '59');
  await expect(panel.getByText('31 days')).toBeVisible();
  await expect(panel.getByText(/Debian 11/)).toBeVisible();
  await page.keyboard.press('Control+Shift+S');
  await expect(panel).not.toContainText('web-1.example.com');
  await expect(panel.locator('[title*="web-1.example.com"]')).toHaveCount(0);
  await page.keyboard.press('Control+Shift+S');
  await expect(panel).toContainText('web-1.example.com');

  await page.evaluate(() => {
    const fire = (window as unknown as { __fireEvent: (event: string, payload: unknown) => void }).__fireEvent;
    fire('metrics-updated', {
      hostName: 'web-1',
      metrics: { cpuPercent: 22, topProcesses: [], ageSeconds: 0 }
    });
  });
  await expect(panel.getByRole('progressbar', { name: 'CPU利用率' })).toHaveAttribute('aria-valuenow', '22');
  await expect(panel.getByRole('progressbar', { name: '内存利用率' })).toHaveAttribute('aria-valuenow', '66');

  // At the narrowest panel width the cards remain inside the file manager, and the
  // directory listing starts below them instead of being covered by a floating popup.
  await expect(fileManager).toHaveAttribute('aria-busy', 'false');
  await page.evaluate(() => {
    const fire = (window as unknown as { __fireEvent: (event: string, payload: unknown) => void }).__fireEvent;
    fire('sftp-dir-listed', {
      sessionId: 1,
      path: '/',
      entries: [{ name: 'logs', path: '/logs', size: 0, isDir: true, modified: null }]
    });
  });
  const folder = fileManager.getByTitle('logs', { exact: true });
  await expect(folder).toBeVisible();
  await expect(folder).toBeInViewport();
  await expect(fileManager.getByText('点击或拖放上传')).toBeVisible();
  const panelRect = await panel.boundingBox();
  const fileManagerRect = await fileManager.boundingBox();
  const folderRect = await folder.boundingBox();
  const folderNameRect = await folder.getByText('logs', { exact: true }).boundingBox();
  if (!panelRect || !fileManagerRect || !folderRect || !folderNameRect) throw new Error('file manager content is not visible');
  expect(panelRect.y + panelRect.height).toBeLessThanOrEqual(fileManagerRect.y);
  expect(folderNameRect.width).toBeGreaterThan(10);
  const mark = fileManager.getByRole('checkbox', { name: 'Mark logs' });
  await mark.click();
  await expect(mark).toHaveAttribute('aria-checked', 'true');
  await fileManager.getByRole('button', { name: '编辑目录路径' }).click();
  await expect(fileManager.getByRole('textbox', { name: '当前目录' })).toBeFocused();
  await folder.click();
  await expect(fileManager.getByRole('button', { name: '编辑目录路径' })).toHaveText('/logs');
  await expect(panel).toBeVisible();

  // Ordinary terminal input and temporarily hiding the file pane do not dismiss the cards.
  await page.locator('.xterm-helper-textarea').focus();
  await page.locator('.xterm-screen').click({ position: { x: 20, y: 20 } });
  await expect(panel).toBeVisible();
  await page.locator('[data-sftp-divider]').hover();
  await page.getByRole('button', { name: 'Hide directory panel' }).click();
  await expect(panel).toHaveCount(0);
  await page.getByRole('button', { name: 'Show directory panel' }).click();
  await expect(panel).toBeVisible();
  await expect(panel.getByRole('progressbar', { name: 'CPU利用率' })).toHaveAttribute('aria-valuenow', '22');

  // Switching sessions shows the new host's own sample without another click.
  await page.getByRole('button', { name: 'Dashboard', exact: true }).click();
  await expect(panel).toHaveCount(0);
  await page.getByRole('button', { name: '快速连接 db-1' }).click();
  await expect(panel).toBeVisible();
  await expect(panel.getByRole('progressbar', { name: 'CPU利用率' })).toHaveAttribute('aria-valuenow', '91');
  await expect(panel.getByRole('progressbar', { name: '内存利用率' })).toHaveAttribute('aria-valuenow', '82');
  await expect(panel.getByRole('progressbar', { name: '磁盘利用率' })).toHaveAttribute('aria-valuenow', '73');
  expect(pageErrors).toEqual([]);
});

test('action-first: the Terminal home opens a host picker, then a live terminal', async ({
  page
}) => {
  await boot(page);

  // Action-first spawn — the sidebar Terminal entry opens the terminal home.
  await page.getByRole('button', { name: 'Terminal', exact: true }).click();
  await page.getByRole('button', { name: '选择主机并创建会话', exact: true }).click();
  await page.getByRole('dialog').getByText('web-1', { exact: true }).click();

  await expect(page.getByRole('button', { name: 'web-1 · terminal', exact: true })).toBeVisible();
  await expect(page.locator('.xterm-rows')).toContainText('myssh-ready');
});

test('dismissing the host picker hands the keyboard back to the terminal', async ({ page }) => {
  await boot(page);
  await page.getByRole('button', { name: 'Terminal', exact: true }).click();
  await page.getByRole('button', { name: '选择主机并创建会话', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Pick a host' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await page.getByRole('button', { name: 'Dashboard', exact: true }).click();
  await page.getByRole('button', { name: '快速连接 web-1' }).click();
  await expect(page.locator('.xterm-rows')).toContainText('myssh-ready');
  await expect(page.locator('.xterm-helper-textarea')).toBeFocused();

  // Clicking the tab that is already active takes the keyboard to it as well.
  await page.getByRole('button', { name: 'web-1 · terminal', exact: true }).click();
  await expect(page.locator('.xterm-helper-textarea')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('.xterm-rows')).toContainText('RESULT-OK');
});

test('a terminal that opens under the palette leaves the keyboard to it', async ({ page }) => {
  await boot(page);
  await page.evaluate(() => ((window as unknown as Record<string, unknown>).__holdOpen = true));
  await page.getByRole('button', { name: '快速连接 web-1' }).click();
  await page.waitForFunction(
    () => typeof (window as unknown as Record<string, unknown>).__release === 'function'
  );
  await page.keyboard.press('Control+k');
  const query = page.getByRole('dialog', { name: 'Command palette' }).getByRole('textbox');
  await expect(query).toBeFocused();

  await page.evaluate(() => (window as unknown as { __release: () => void }).__release());
  await expect(page.locator('.xterm-rows')).toContainText('myssh-ready');
  // Two frames, so the terminal's own focus pass has run.
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

  await page.keyboard.type('db');
  await expect(query).toBeFocused();
  await expect(query).toHaveValue('db');
  expect(writes(page)).toEqual([]);
});

test('toggling the theme re-themes a live terminal (§5.1)', async ({ page }) => {
  await boot(page);
  await page.getByRole('button', { name: '快速连接 web-1' }).click();
  await expect(page.locator('.xterm-rows')).toContainText('myssh-ready');

  // xterm paints its scrollable viewport inline with theme.background; find that
  // element's computed colour rather than assume a class (robust across versions).
  const paintedBg = () =>
    page.evaluate(() => {
      const root = document.querySelector('.xterm');
      const els = root ? Array.from(root.querySelectorAll<HTMLElement>('*')) : [];
      const painted = els.find((el) => el.style.backgroundColor);
      return painted ? getComputedStyle(painted).backgroundColor : '';
    });

  // App defaults to dark → the dark surface (#212121).
  await expect.poll(paintedBg).toBe('rgb(33, 33, 33)');

  // The #1 theme-regression guard: flipping the store re-themes the OPEN terminal.
  await page.getByTitle('Switch to light theme').click();
  await expect.poll(paintedBg).toBe('rgb(255, 255, 255)');
});

type ExitStub = {
  __fireTerminalExited: (id: number, hadOutput: boolean) => void;
  __resizes?: number;
};

const fireExited = (page: Page, id: number, hadOutput: boolean) =>
  page.evaluate(([id, hadOutput]) => {
    (window as unknown as ExitStub).__fireTerminalExited(id, hadOutput);
  }, [id, hadOutput] as const);
function sendOutput(page: Page, id: number, text: string): boolean {
  const socket = terminalState.get(page)!.sockets.get(id);
  if (!socket) return false;
  socket.send(Buffer.from(text));
  return true;
}
const resizes = (page: Page) =>
  page.evaluate(() => (window as unknown as ExitStub).__resizes ?? 0);
const terminalTab = (page: Page) =>
  page.getByRole('button', { name: 'web-1 · terminal', exact: true });

test('renders the first binary output sent as soon as the WebSocket opens', async ({ page }) => {
  await boot(page, { initialOutput: 'early output 日志\r\n' });
  await page.getByRole('button', { name: '快速连接 web-1' }).click();

  const rows = page.locator('.xterm-rows > div');
  await expect(rows.nth(0)).toHaveText('early output 日志');
  await expect(rows.nth(1)).toHaveText('myssh-ready>');
});

// Output highlighting (2026-12-11): plain log lines are coloured locally, on by default,
// and the Settings switch turns it off. xterm's DOM renderer marks palette colours
// as `xterm-fg-N` classes (4 = blue, 1 = red), which is what these read.
const LOG_LINES =
  '2026-12-11 17:00:00,261 INFO [Thread-17-/] o.s.m.s.h.BaseJobHandler [BaseJobHandler.java:81]\r\n' +
  '2026-12-11 17:00:02,507 ERROR probe failed\r\n';

test('plain log lines are highlighted, with the text left as sent', async ({ page }) => {
  await boot(page, { initialOutput: LOG_LINES });
  await page.getByRole('button', { name: '快速连接 web-1' }).click();
  const rows = page.locator('.xterm-rows > div');
  await expect(rows.nth(0)).toHaveText(
    '2026-12-11 17:00:00,261 INFO [Thread-17-/] o.s.m.s.h.BaseJobHandler [BaseJobHandler.java:81]'
  );
  await expect(rows.nth(0).locator('span.xterm-fg-4', { hasText: 'INFO' })).toHaveCount(1);
  // Bold red: xterm may draw bold palette colours bright (fg-9), so either counts.
  await expect(rows.nth(1).locator('span[class*="xterm-fg-"]', { hasText: 'ERROR' })).toHaveClass(
    /xterm-fg-(1|9)\b/
  );
  // The prompt line (no newline yet) is drawn as sent.
  await expect(rows.nth(2)).toHaveText('myssh-ready>');
  await expect(rows.nth(2).locator('span[class*="xterm-fg-"]')).toHaveCount(0);
});

test('with highlighting off in Settings, log lines stay plain', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('myssh-output-highlight', 'false'));
  await boot(page, { initialOutput: LOG_LINES });
  await page.getByRole('button', { name: '快速连接 web-1' }).click();
  const rows = page.locator('.xterm-rows > div');
  await expect(rows.nth(0)).toContainText('INFO');
  await expect(rows.nth(0).locator('span[class*="xterm-fg-"]')).toHaveCount(0);
  await expect(rows.nth(1).locator('span[class*="xterm-fg-"]')).toHaveCount(0);
});

// My own highlight rules (2026-12-11, 第二期): seeded as Settings stores them. xterm
// marks palette colours as `xterm-fg-N` (3 = yellow, 1 = red, 9 = bright red).
test('my own highlight rules colour the output, and a switched-off group stays plain', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem(
      'myssh-highlight-rules',
      JSON.stringify([
        { id: 'a', name: '拨测', pattern: '拨测任务', color: 'yellow', bold: false, underline: false, ignoreCase: false, wholeLine: false, enabled: true },
        { id: 'b', name: 'OOM', pattern: 'OutOfMemory', color: 'red', bold: false, underline: false, ignoreCase: false, wholeLine: true, enabled: true }
      ])
    );
    localStorage.setItem('myssh-highlight-builtins', JSON.stringify({ level: false }));
  });
  await boot(page, {
    initialOutput: 'job 拨测任务 started\r\njava.lang.OutOfMemoryError: heap\r\nINFO plain level\r\n'
  });
  await page.getByRole('button', { name: '快速连接 web-1' }).click();
  const rows = page.locator('.xterm-rows > div');
  await expect(rows.nth(0).locator('span.xterm-fg-3', { hasText: '拨测任务' })).toHaveCount(1);
  await expect(rows.nth(1).locator('span[class*="xterm-fg-"]').first()).toHaveClass(/xterm-fg-(1|9)\b/);
  await expect(rows.nth(1).locator('span[class*="xterm-fg-"]').first()).toContainText('java.lang.OutOfMemoryError');
  await expect(rows.nth(2).locator('span[class*="xterm-fg-"]')).toHaveCount(0);
});

// What the backend writes under a session's last output when it ends.
const END_LINE =
  '\r\n\x1b[2m[Connection closed. Press Enter to close this tab.]\x1b[0m\x1b[?25l\x1b[?9;1000;1002;1003l';

test('a remote exit before any output (terminal-exited) tears the tab down', async ({ page }) => {
  await boot(page, { silent: true });
  await page.getByRole('button', { name: '快速连接 web-1' }).click();
  await expect(terminalTab(page)).toBeVisible();
  await expect(page.locator('.xterm')).toBeVisible();

  // The connection failed: the backend emits terminal-exited for session id 1, no output.
  await fireExited(page, 1, false);

  await expect(terminalTab(page)).toHaveCount(0);
  await expect(page.locator('.xterm')).toHaveCount(0);
});

// A server that refuses the shell says why, then ends the session. The tab
// keeps that message on screen until the user closes it.
test('a remote exit after output keeps the tab, takes no input, and Enter closes it', async ({
  page
}) => {
  await bootWithClipboard(page);
  // The session also left mouse reporting on, as htop or tmux would when cut off.
  expect(sendOutput(page, 1, '\x1b[?1000h\r\nPermission denied, please try again.')).toBe(true);
  expect(sendOutput(page, 1, END_LINE)).toBe(true);
  await fireExited(page, 1, true);

  await expect(page.locator('.xterm-rows')).toContainText('Permission denied, please try again.');
  await expect(page.locator('.xterm-rows')).toContainText('Press Enter to close this tab.');
  await expect(terminalTab(page).locator('[role="img"]')).toHaveAttribute('aria-label', 'off');

  // Nothing reaches the ended session: keys, ^C, a paste, or a resize.
  await page.locator('.xterm-helper-textarea').focus();
  await page.keyboard.type('ls');
  await page.keyboard.press('Control+C');
  await page.locator('.xterm-helper-textarea').evaluate((el) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', 'uptime');
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
  });
  const before = await resizes(page);
  await page.setViewportSize({ width: 900, height: 640 });
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
  );
  expect(await resizes(page)).toBe(before);
  expect(writes(page)).toEqual([]);

  // What the screen shows can still be copied.
  await selectPrompt(page);
  await page.keyboard.press('Control+Shift+C');
  await expect.poll(() => copied(page)).toEqual(['myssh-ready>']);

  // Tab keeps the keyboard on the terminal, so Enter still closes the tab.
  await page.keyboard.press('Tab');
  await expect(page.locator('.xterm-helper-textarea')).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(page.locator('.xterm-helper-textarea')).toBeFocused();

  await page.keyboard.press('Enter');
  await expect(terminalTab(page)).toHaveCount(0);
  await expect(page.locator('.xterm')).toHaveCount(0);
  expect(writes(page)).toEqual([]);
});

// WebSocket output crosses a separate transport, so the first output can land after the
// exit event: it still renders, and does not bring the tab back to life.
test('output arriving after the exit renders without reviving the tab; Esc closes it', async ({
  page
}) => {
  await boot(page, { silent: true });
  await page.getByRole('button', { name: '快速连接 web-1' }).click();
  await expect(terminalTab(page)).toBeVisible();
  await expect(terminalTab(page).locator('[role="img"]')).toHaveAttribute('aria-label', 'ok');

  await fireExited(page, 1, true);
  await expect.poll(() => sendOutput(page, 1, 'Permission denied, please try again.')).toBe(true);

  await expect(page.locator('.xterm-rows')).toContainText('Permission denied, please try again.');
  await expect(terminalTab(page).locator('[role="img"]')).toHaveAttribute('aria-label', 'off');

  await page.locator('.xterm-helper-textarea').focus();
  await page.keyboard.press('Escape');
  await expect(terminalTab(page)).toHaveCount(0);
  expect(writes(page)).toEqual([]);
});

// Windows and Linux copy with Ctrl+Shift+C. The Desktop Chrome device reports a Windows
// user agent, so this is the path those platforms take; the clipboard is stubbed at the
// boundary like the IPC, which also keeps parallel runs apart.
async function bootWithClipboard(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const win = window as unknown as { __copied: string[] };
    win.__copied = [];
    navigator.clipboard.writeText = (text: string) => {
      win.__copied.push(text);
      return Promise.resolve();
    };
  });
  await boot(page);
  await page.getByRole('button', { name: '快速连接 web-1' }).click();
  await expect(page.locator('.xterm-rows')).toContainText('myssh-ready');
  await expect(page.getByRole('dialog', { name: /^(SSH connection progress|SSH 连接进度)$/ })).toBeHidden();
}

const copied = (page: Page) =>
  page.evaluate(() => (window as unknown as { __copied: string[] }).__copied);
const writes = (page: Page) => [...terminalState.get(page)!.writes];

/** Double-clicks the first word of the first row, as a user selects it. */
async function selectPrompt(page: Page): Promise<void> {
  const row = (await page.locator('.xterm-rows > div').first().boundingBox())!;
  await page.mouse.dblclick(row.x + 20, row.y + row.height / 2);
}

test('Ctrl+Shift+C copies the selection and sends the shell nothing', async ({ page }) => {
  await bootWithClipboard(page);
  await selectPrompt(page);

  await page.keyboard.press('Control+Shift+C');
  await expect.poll(() => copied(page)).toEqual(['myssh-ready>']);
  expect(writes(page)).toEqual([]);

  // Bare Ctrl+C stays the interrupt, selection or not.
  await page.keyboard.press('Control+C');
  await expect.poll(() => writes(page)).toEqual([[3]]);
  expect(await copied(page)).toEqual(['myssh-ready>']);

  // Ctrl+Shift+V is the webview's own paste; xterm must not turn it into ^V or a V.
  await page.keyboard.press('Control+Shift+V');
  expect(writes(page)).toEqual([[3]]);
});

test('Ctrl+Shift+C with nothing selected copies nothing', async ({ page }) => {
  await bootWithClipboard(page);
  await page.locator('.xterm-helper-textarea').focus();

  await page.keyboard.press('Control+Shift+C');
  expect(await copied(page)).toEqual([]);
  expect(writes(page)).toEqual([]);
});

test('Ctrl+Shift+S toggles streamer mode and sends the shell no ^S', async ({ page }) => {
  await bootWithClipboard(page);
  await page.locator('.xterm-helper-textarea').focus();

  await page.keyboard.press('Control+Shift+S');
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem('myssh-streamer-mode')))
    .toBe('true');
  expect(writes(page)).toEqual([]);
});

// WebKitGTK under a Russian layout reports keyCode 0 for letter keys, which is also
// what a synthetic keydown carries unless told otherwise — so this is the key event
// xterm gets there: without the fallback, Ctrl+C would send nothing at all.
test('under a non-Latin layout Ctrl+C still interrupts and Ctrl+Shift+V still pastes', async ({
  page
}) => {
  await bootWithClipboard(page);
  const press = (code: string, shiftKey: boolean, keyCode = 0) =>
    page.locator('.xterm-helper-textarea').evaluate(
      (el, init) => {
        el.dispatchEvent(new KeyboardEvent('keydown', { ...init, ctrlKey: true, bubbles: true }));
      },
      { key: '\u0441', code, shiftKey, keyCode }
    );

  await press('KeyC', false);
  await expect.poll(() => writes(page)).toEqual([[3]]);

  // Where the webview does report the key (WebView2 under the same layout), xterm
  // sends ^C itself and the fallback stays out: one ^C, not two.
  await press('KeyC', false, 67);
  await expect.poll(() => writes(page)).toEqual([[3], [3]]);

  await press('KeyV', true);
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __pasted?: number }).__pasted))
    .toBe(1);
  expect(writes(page)).toEqual([[3], [3]]);
});

test.describe('on macOS', () => {
  test.use({
    userAgent:
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)'
  });

  test('Ctrl+Shift+C is left alone — Cmd+C copies there', async ({ page }) => {
    await bootWithClipboard(page);
    await selectPrompt(page);

    await page.keyboard.press('Control+Shift+C');
    expect(await copied(page)).toEqual([]);
  });
});

test('terminal tab context menu copies the saved password after confirmation', async ({ page }) => {
  await bootWithClipboard(page);

  await terminalTab(page).click({ button: 'right' });
  const menu = page.getByRole('menu', { name: '标签操作' });
  await expect(menu.getByRole('menuitem', { name: '复制密码', exact: true })).toBeVisible();
  await menu.getByRole('menuitem', { name: '复制密码', exact: true }).click();

  const confirm = page.getByRole('dialog', { name: '确认复制密码' });
  await expect(confirm).toBeVisible();
  await expect(confirm).toContainText('web-1');
  await confirm.getByRole('button', { name: '取消', exact: true }).click();
  await expect(confirm).toHaveCount(0);
  expect(await copied(page)).toEqual([]);

  await terminalTab(page).click({ button: 'right' });
  await page.getByRole('menuitem', { name: '复制密码', exact: true }).click();
  await page.getByRole('dialog', { name: '确认复制密码' }).getByRole('button', { name: '复制密码', exact: true }).click();

  await expect.poll(() => copied(page)).toEqual(['s3cr3t-web-1']);
});

test('docked SFTP side panel context menu and modals remain interactive', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('myssh-language', 'zh-CN'));
  await boot(page, {
    remoteEntries: [
      { name: 'Dockerfile', path: '/Dockerfile', isDir: false, size: 128, modified: null }
    ]
  });

  await page.getByRole('button', { name: '快速连接 web-1' }).click();
  await expect(page.locator('.xterm-rows')).toContainText('myssh-ready');
  await expect(page.getByRole('dialog', { name: /^(SSH connection progress|SSH 连接进度)$/ })).toBeHidden();

  const fileRow = page.getByRole('region', { name: '远程文件列表' }).getByTitle('Dockerfile', { exact: true });
  await expect(fileRow).toBeVisible();
  await fileRow.click();
  await expect(page.getByRole('dialog', { name: '文件预览' })).toHaveCount(0);

  // Online preview via context menu + close button on the preview modal.
  await fileRow.click({ button: 'right' });
  const menu = page.getByRole('menu', { name: 'File actions' });
  await expect(menu).toBeVisible();
  await menu.getByRole('menuitem', { name: '在线预览', exact: true }).click();
  const previewModal = page.getByRole('dialog', { name: '文件预览' });
  await expect(previewModal).toContainText('FROM alpine:3.20');
  await previewModal.getByRole('button', { name: '关闭', exact: true }).click();
  await expect(previewModal).toHaveCount(0);

  // New folder via context menu + modal submit.
  await fileRow.click({ button: 'right' });
  await page.getByRole('menuitem', { name: '新建文件夹', exact: true }).click();
  const mkdirModal = page.getByRole('dialog', { name: '新建文件夹' });
  await mkdirModal.getByLabel('文件夹名称').fill('deploy');
  await mkdirModal.getByRole('button', { name: '创建', exact: true }).click();
  await expect(mkdirModal).toHaveCount(0);

  // Rename via context menu + modal submit.
  await fileRow.click({ button: 'right' });
  await page.getByRole('menuitem', { name: '重命名', exact: true }).click();
  const renameModal = page.getByRole('dialog', { name: '重命名' });
  await renameModal.getByLabel('新名称').fill('Dockerfile.prod');
  await renameModal.getByRole('button', { name: '重命名', exact: true }).click();
  await expect(renameModal).toHaveCount(0);

  // Delete via context menu and confirm the pending operation.
  await fileRow.click({ button: 'right' });
  await page.getByRole('menuitem', { name: '删除', exact: true }).click();
  await page.getByRole('dialog', { name: '确认删除远程文件' })
    .getByRole('button', { name: '删除', exact: true }).click();

  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __sftpOps?: unknown[] }).__sftpOps))
    .toEqual([
      { kind: 'mkdir', path: '/deploy' },
      { kind: 'rename', from: '/Dockerfile', to: '/Dockerfile.prod' },
      { kind: 'delete', path: '/Dockerfile' }
    ]);
});

// 2026-12-11: terminal panes carry a header instead of the floating pane toolbar. A
// lone pane's header has no buttons (new connection, 快捷指令 and split live in the
// session bar); a split pane's header has only 「关闭此窗格」.
test('pane headers keep only the close button, and only inside a split', async ({ page }) => {
  await boot(page);
  await page.getByRole('button', { name: '快速连接 web-1' }).click();
  await expect(page.locator('.xterm-rows')).toContainText('myssh-ready');
  await expect(page.getByRole('dialog', { name: /^(SSH connection progress|SSH 连接进度)$/ })).toBeHidden();

  const single = page.getByRole('group', { name: '窗格 web-1', exact: true });
  for (const name of ['新建连接', '向右分屏', '上下分屏', '关闭此窗格']) {
    await expect(single.getByRole('button', { name, exact: true })).toHaveCount(0);
  }
  await expect(single.getByRole('button', { name: /快捷指令|Quick commands/ })).toHaveCount(0);
  await expect(page.getByRole('toolbar', { name: '面板操作' })).toHaveCount(0);

  // The session bar's action zone has them, 快捷指令 included.
  const sessionBar = page.getByRole('region', { name: '会话栏' });
  await expect(sessionBar.getByRole('button', { name: '新建连接', exact: true })).toBeVisible();
  const quick = sessionBar.getByRole('button', { name: /快捷指令|Quick commands/ });
  await expect(quick).toBeVisible();
  await quick.click();
  await expect(quick).toHaveAttribute('aria-expanded', 'true');
  // The menu reads the built-in templates too, and fills the focused terminal: the
  // command lands at the prompt with no Enter, and nothing asks for hosts (2026-12-11).
  const menu = page.getByRole('dialog', { name: /快捷指令|Quick commands/ });
  const disk = menu.getByRole('button', { name: /^(磁盘占用|Disk usage)$/ });
  await expect(menu).toContainText(/web-1/);
  await expect(disk).toBeVisible();
  await menu.getByRole('searchbox').fill('nomatch-xyz');
  await expect(disk).toHaveCount(0);
  await menu.getByRole('searchbox').fill('df');
  const before = writes(page).length;
  await disk.click();
  await expect(menu).toHaveCount(0);
  await expect(page.getByRole('dialog', { name: /运行|Run/ })).toHaveCount(0);
  await expect.poll(() => String.fromCharCode(...writes(page).slice(before).flat())).toBe('df -h');
  expect(writes(page).slice(before).flat()).not.toContain(13);

  await sessionBar.getByRole('button', { name: '向右分屏', exact: true }).click();
  await page.getByRole('button', { name: /db-1/ }).first().click();
  for (const name of ['窗格 web-1', '窗格 db-1']) {
    const header = page.getByRole('group', { name, exact: true });
    await expect(header.getByRole('button', { name: '关闭此窗格', exact: true })).toBeVisible();
    await expect(header.getByRole('button', { name: '向右分屏', exact: true })).toHaveCount(0);
    await expect(header.getByRole('button', { name: '上下分屏', exact: true })).toHaveCount(0);
  }

  // Closing one pane returns to a lone pane with no close button.
  await page
    .getByRole('group', { name: '窗格 db-1', exact: true })
    .getByRole('button', { name: '关闭此窗格', exact: true })
    .click();
  await expect(page.getByRole('group', { name: '窗格 db-1', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '关闭此窗格', exact: true })).toHaveCount(0);
});

test('the pane header copies the real address', async ({ page }) => {
  await bootWithClipboard(page);
  await page
    .getByRole('group', { name: '窗格 web-1', exact: true })
    .getByRole('button', { name: '复制 web-1 的地址' })
    .click();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __copied: string[] }).__copied))
    .toContain('deploy@web-1.example.com:22');
});

test('active tab and sidebar entry are light blue, not the black accent block', async ({ page }) => {
  await boot(page);
  await page.getByRole('button', { name: '快速连接 web-1' }).click();
  const tab = page.getByRole('region', { name: '会话栏' }).getByRole('group', { name: 'web-1 · terminal' });
  await expect(tab).toHaveAttribute('data-active', 'true');
  await expect(tab).not.toHaveClass(/bg-accent/);
  await expect(tab).toHaveClass(/bg-surface/);
  const entry = page.getByRole('button', { name: 'Terminal', exact: true });
  await expect(entry).toHaveClass(/bg-primary-soft/);
  await expect(entry).not.toHaveClass(/bg-accent/);
});

test('a split shows which pane has the keyboard, and the pane chord moves it without reaching the shell', async ({
  page
}) => {
  await boot(page);
  await page.getByRole('button', { name: '快速连接 web-1' }).click();
  await expect(page.locator('.xterm-rows')).toContainText('myssh-ready');
  await expect(page.getByRole('dialog', { name: /^(SSH connection progress|SSH 连接进度)$/ })).toBeHidden();

  // A lone pane: a one-line header and no focus frame; the status bar names it.
  await expect(page.getByRole('group', { name: '窗格 web-1', exact: true })).toBeVisible();
  await expect(page.locator('[data-pane-focused]')).toHaveCount(0);
  const status = page.getByRole('contentinfo');
  await expect(status).toContainText('已连接 · web-1');
  await expect(status).not.toContainText('窗格 1/');

  const sessionBar = page.getByRole('region', { name: '会话栏' });
  await sessionBar.getByRole('button', { name: '向右分屏', exact: true }).click();
  await page.getByRole('button', { name: /db-1/ }).first().click();
  const splitTab = sessionBar.getByRole('button', { name: 'web-1 · terminal', exact: true });
  await expect(splitTab.getByText('分屏 2', { exact: true })).toBeVisible();

  // The new pane takes the focus: blue frame, light-blue header, and the status bar follows.
  const focused = page.locator('[data-pane-focused="true"]');
  await expect(focused).toHaveCount(1);
  await expect(focused.getByRole('group', { name: '窗格 db-1' })).toBeVisible();
  await expect(status).toContainText('db-1');
  await expect(status).toContainText('窗格 2/2');

  // Clicking the other pane moves the frame and the status bar with it.
  await page.getByRole('group', { name: '窗格 web-1', exact: true }).click();
  await expect(focused.getByRole('group', { name: '窗格 web-1' })).toBeVisible();
  await expect(status).toContainText('窗格 1/2');

  // The pane chord walks to the next pane and sends nothing to either shell.
  const mac = await page.evaluate(() => /Mac/.test(navigator.userAgent));
  const before = writes(page).length;
  await page.keyboard.press(mac ? 'Meta+BracketRight' : 'Control+Alt+ArrowRight');
  await expect(focused.getByRole('group', { name: '窗格 db-1' })).toBeVisible();
  await expect(status).toContainText('窗格 2/2');
  await page.keyboard.press(mac ? 'Meta+BracketLeft' : 'Control+Alt+ArrowLeft');
  await expect(focused.getByRole('group', { name: '窗格 web-1' })).toBeVisible();
  expect(writes(page).slice(before)).toEqual([]);
});

test('a second session to the same host is numbered, and the sidebar counts connected terminals', async ({ page }) => {
  await boot(page);
  await page.getByRole('button', { name: '快速连接 web-1' }).click();
  await expect(page.getByRole('dialog', { name: /^(SSH connection progress|SSH 连接进度)$/ })).toBeHidden();
  const badge = page.getByTestId('terminal-count');
  await expect(badge).toHaveText('1');

  await page.getByRole('button', { name: 'Dashboard', exact: true }).click();
  await page.getByRole('button', { name: '快速连接 web-1' }).click();
  const sessionBar = page.getByRole('region', { name: '会话栏' });
  await expect(sessionBar.getByRole('group', { name: 'web-1 #2 · terminal' })).toBeVisible();
  await expect(sessionBar.getByRole('group', { name: 'web-1 · terminal' })).toBeVisible();
  await expect(page.getByRole('group', { name: '窗格 web-1 #2' })).toBeVisible();
  await expect(page.getByRole('dialog', { name: /^(SSH connection progress|SSH 连接进度)$/ })).toBeHidden();
  await expect(badge).toHaveText('2');

  // Closing #1 leaves #2 as it is.
  await sessionBar.getByRole('button', { name: 'Close web-1 · terminal', exact: true }).click();
  await expect(sessionBar.getByRole('group', { name: 'web-1 #2 · terminal' })).toBeVisible();
  await expect(badge).toHaveText('1');
});

test('docked SFTP panel orders context menu actions and edits files online with syntax highlighting', async ({
  page
}) => {
  await page.addInitScript(() => localStorage.setItem('myssh-language', 'zh-CN'));
  await boot(page, {
    remoteEntries: [
      { name: 'application-dev.yml', path: '/application-dev.yml', isDir: false, size: 2300, modified: null },
      { name: 'agent-server_ga25.tar', path: '/agent-server_ga25.tar', isDir: false, size: 8192, modified: null }
    ]
  });

  await page.getByRole('button', { name: '快速连接 web-1' }).click();
  await expect(page.locator('.xterm-rows')).toContainText('myssh-ready');
  await expect(page.getByRole('dialog', { name: /^(SSH connection progress|SSH 连接进度)$/ })).toBeHidden();

  const remoteList = page.getByRole('region', { name: '远程文件列表' });

  // Binary archives omit "在线编辑" while preserving the reordered menu.
  await remoteList.getByTitle('agent-server_ga25.tar', { exact: true }).click({ button: 'right' });
  const binaryMenu = page.getByRole('menu', { name: 'File actions' });
  await expect(binaryMenu.getByRole('menuitem')).toHaveText([
    '在线预览',
    '下载',
    '重命名',
    '新建文件夹',
    '删除'
  ]);

  // Editable YAML file shows "在线编辑" right under "在线预览" in the reordered menu.
  await remoteList.getByTitle('application-dev.yml', { exact: true }).click({ button: 'right' });
  const yamlMenu = page.getByRole('menu', { name: 'File actions' });
  await expect(yamlMenu.getByRole('menuitem')).toHaveText([
    '在线预览',
    '在线编辑',
    '下载',
    '重命名',
    '新建文件夹',
    '删除'
  ]);

  // Open online editor, verify YAML badge & syntax-highlighted tokens, edit and save.
  await yamlMenu.getByRole('menuitem', { name: '在线编辑', exact: true }).click();
  const editorModal = page.getByRole('dialog', { name: '在线编辑' });
  await expect(editorModal).toBeVisible();
  await expect(editorModal).toContainText('/application-dev.yml');
  await expect(editorModal).toContainText('YAML');
  await expect(editorModal.locator('.tok-key').first()).toContainText('server');

  // The docked SFTP resize divider must sit underneath the modal, never painting across it.
  const hitDividerOverModal = await page.evaluate(() => {
    const divider = document.querySelector<HTMLElement>('[data-sftp-divider]');
    const dialog = document.querySelector<HTMLElement>('[role="dialog"][aria-label="在线编辑"]');
    if (!divider || !dialog) return null;
    const dRect = divider.getBoundingClientRect();
    const mRect = dialog.getBoundingClientRect();
    const x = dRect.left + dRect.width / 2;
    const y = mRect.top + mRect.height / 2;
    const topEl = document.elementFromPoint(x, y);
    return {
      withinDialog: Boolean(topEl && dialog.contains(topEl)),
      hitDivider: Boolean(topEl && divider.contains(topEl))
    };
  });
  expect(hitDividerOverModal).toEqual({ withinDialog: true, hitDivider: false });

  const textarea = editorModal.getByRole('textbox', { name: '在线编辑' });
  await expect(textarea).toHaveValue('server:\n  port: 8080\n');
  const saveBtn = editorModal.getByRole('button', { name: '保存', exact: true });
  await expect(saveBtn).toBeDisabled();

  await textarea.fill('server:\n  port: 9090\n');
  await expect(editorModal).toContainText('未保存');
  await expect(saveBtn).toBeEnabled();
  await saveBtn.click();
  await expect(editorModal).toHaveCount(0);

  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __sftpWrites?: unknown[] }).__sftpWrites))
    .toEqual([{ path: '/application-dev.yml', content: 'server:\n  port: 9090\n' }]);
});
