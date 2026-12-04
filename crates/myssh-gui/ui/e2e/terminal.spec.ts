import { expect, test, type Page } from '@playwright/test';

// Terminal streaming vertical (tech-gui.md §3.1). e2e runs against the static SPA with
// Tauri absent, so we stub `__TAURI_INTERNALS__` at the boundary (§6.4). The stub is
// channel-aware: `terminal_open` captures the per-session output Channel and streams a
// prompt through it (proving raw output renders); `terminal_write` echoes a canned line
// on Enter (proving input round-trips). The host-first path (a Dashboard card's quick connect,
// no picker) is the load-bearing flow the stage requires.
const HOSTS = [
  { name: 'web-1', hostname: 'web-1.example.com', user: 'deploy', port: 22, tags: ['prod'], source: 'manual', hasKey: true, monitoring: 'ssh', localForwards: [], tunnelAutostart: false, forwardAgent: false },
  { name: 'db-1', hostname: 'db-1.example.com', user: 'root', port: 22, tags: [], source: 'manual', hasKey: false, monitoring: 'ssh', localForwards: [], tunnelAutostart: false, forwardAgent: false }
];

async function boot(page: Page): Promise<void> {
  await page.addInitScript(
    ({ hosts }) => {
      let cbid = 0;
      const win = window as unknown as Record<string, unknown>;
      const listeners: Record<string, number[]> = {};
      // Per-channel outgoing index — the real Channel enforces message ordering.
      const chIndex: Record<number, number> = {};
      // Backend session id -> its output channel id, so terminal_write can echo.
      const sessionChannel: Record<number, number> = {};
      let nextSession = 0;
      let nextSftp = 0;

      function sendToChannel(chId: number, text: string): void {
        const cb = win[`__cb${chId}`] as ((m: unknown) => void) | undefined;
        const index = chIndex[chId] ?? 0;
        chIndex[chId] = index + 1;
        // The raw path delivers an ArrayBuffer; mirror that so xterm's Uint8Array wrap works.
        cb?.({ message: new TextEncoder().encode(text).buffer, index });
      }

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
      // ...and output the backend streams to it (the end line, a late chunk); `false`
      // while the session is not open yet.
      win.__sendOutput = (sessionId: number, text: string) => {
        const chId = sessionChannel[sessionId];
        if (chId == null) return false;
        sendToChannel(chId, text);
        return true;
      };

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
              const chId = (args.onOutput as { id: number }).id;
              const sid = ++nextSession;
              sessionChannel[sid] = chId;
              const open = (): number => {
                setTimeout(
                  () =>
                    fireEvent('terminal-connect-progress', {
                      sessionId: sid,
                      stage: 'ready',
                      message: 'SSH terminal ready'
                    }),
                  0
                );
                // A shell prompt proves the streamed output renders.
                if (!win.__silent) setTimeout(() => sendToChannel(chId, 'myssh-ready> '), 0);
                return sid;
              };
              // A test can hold the open, as a slow connect does, until it calls __release.
              if (win.__holdOpen) return new Promise((resolve) => (win.__release = () => resolve(open())));
              return Promise.resolve(open());
            }
            case 'terminal_write': {
              const { sessionId, data } = args as { sessionId: number; data: number[] };
              // Every byte the shell would get, for tests that assert what a key sent.
              ((win.__writes ??= []) as number[][]).push(data);
              const chId = sessionChannel[sessionId];
              // Echo a canned result once Enter (\r == 13) arrives, so output is assertable.
              if (chId != null && data.includes(13)) {
                setTimeout(() => sendToChannel(chId, '\r\nRESULT-OK\r\n'), 0);
              }
              return Promise.resolve(null);
            }
            case 'terminal_paste':
              win.__pasted = ((win.__pasted as number | undefined) ?? 0) + 1;
              return Promise.resolve(null);
            case 'terminal_resize':
              win.__resizes = ((win.__resizes as number | undefined) ?? 0) + 1;
              return Promise.resolve(null);
            case 'terminal_close':
              ((win.__closedTerminals ??= []) as number[]).push(args.sessionId as number);
              return Promise.resolve(null);
            case 'list_local_roots':
              return Promise.resolve(['/']);
            case 'list_local_dir':
              return Promise.resolve([]);
            case 'sftp_open': {
              const sid = ++nextSftp;
              setTimeout(() => {
                fireEvent('sftp-connected', { sessionId: sid, hostName: args.hostName });
                fireEvent('sftp-dir-listed', { sessionId: sid, path: '/', entries: [] });
              }, 0);
              return Promise.resolve(sid);
            }
            case 'sftp_list':
              setTimeout(
                () =>
                  fireEvent('sftp-dir-listed', {
                    sessionId: args.sessionId,
                    path: args.path,
                    entries: []
                  }),
                0
              );
              return Promise.resolve(null);
            case 'sftp_close':
              ((win.__closedSftp ??= []) as number[]).push(args.sessionId as number);
              return Promise.resolve(null);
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
    { hosts: HOSTS }
  );

  await page.goto('/');
  // The status-bar total confirms the app booted and `list_hosts` resolved.
  await expect(page.getByText('2 hosts')).toBeVisible();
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
  await expect(card.getByText('up 31 days')).toBeVisible();
  await expect(card.getByText('Debian GNU/Linux 11 (bullseye)')).toHaveCSS('white-space', 'normal');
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
  await expect(page.getByRole('region', { name: '文件管理器' })).toBeVisible();
  await page.locator('[data-sftp-divider]').hover();
  await page.getByRole('button', { name: 'Hide directory panel' }).click();
  await expect(page.getByRole('region', { name: '文件管理器' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Show directory panel' }).click();
  await expect(page.getByRole('region', { name: '文件管理器' })).toBeVisible();

  // Run a command: focus the terminal input, type, press Enter -> canned output streams back.
  await page.locator('.xterm-helper-textarea').focus();
  await page.keyboard.type('hi');
  await page.keyboard.press('Enter');
  await expect(page.locator('.xterm-rows')).toContainText('RESULT-OK');

  // Closing the tab tears the terminal down.
  await page.getByRole('button', { name: 'Close web-1' }).click();
  await expect(page.locator('.xterm')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'web-1 · terminal', exact: true })).toHaveCount(0);
  await expect(page.getByRole('region', { name: '文件管理器' })).toHaveCount(0);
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
  await expect(connections.getByText('web-1', { exact: true })).toHaveCount(0);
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
  const getWrites = () =>
    page.evaluate(() => (window as unknown as { __writes?: number[][] }).__writes ?? []);
  await input.focus();
  await page.keyboard.type('ll');
  const history = page.getByRole('listbox', { name: '历史命令提示' });
  await expect(history).toBeVisible();
  await expect(history.getByRole('option', { name: 'll -la' })).toHaveAttribute('aria-selected', 'false');

  // Enter without history navigation goes straight to the remote shell.
  await page.keyboard.press('Enter');
  await expect(page.locator('.xterm-rows')).toContainText('RESULT-OK');
  expect((await getWrites()).flat()).not.toContain(21);

  // Arrow navigation selects a history row. Its first Enter only replaces the line.
  await page.keyboard.type('ll -');
  await expect(history).toBeVisible();
  await page.keyboard.press('ArrowUp');
  await expect(history.getByRole('option', { name: 'll -la' })).toHaveAttribute('aria-selected', 'true');
  const beforeCompletion = (await getWrites()).length;
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await getWrites()).length).toBeGreaterThan(beforeCompletion);
  const afterCompletion = await getWrites();
  expect(afterCompletion.slice(beforeCompletion).flat()).toEqual([21, 108, 108, 32, 45, 108, 97]);

  // The next Enter is the actual shell submission.
  await page.keyboard.press('Enter');
  await expect(page.locator('.xterm-rows')).toContainText('RESULT-OK');
  expect((await getWrites()).slice(-1)[0]).toEqual([13]);
});

test('the collapsed sidebar closes only the requested session and its paired SFTP', async ({ page }) => {
  await boot(page);
  await page.getByRole('button', { name: '快速连接 web-1' }).click();
  await expect(page.locator('.xterm-rows')).toContainText('myssh-ready');
  await expect(page.getByRole('region', { name: '文件管理器' })).toBeVisible();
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
  const panel = page.getByRole('region', { name: '文件管理器' });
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

  const fileManager = page.getByRole('region', { name: '文件管理器' });
  const panel = page.getByRole('region', { name: '服务器资源' });
  const cpu = panel.getByRole('region', { name: 'CPU利用率' });
  const memory = panel.getByRole('region', { name: '内存利用率' });
  const disk = panel.getByRole('region', { name: '磁盘利用率' });
  const path = fileManager.getByRole('button', { name: '编辑目录路径' });
  const divider = page.getByRole('button', { name: '调整文件浏览器宽度' });
  await expect(panel).toBeVisible();
  await expect(fileManager.getByRole('heading', { name: '文件管理器' })).toHaveCount(0);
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
  const fileManager = page.getByRole('region', { name: '文件管理器' });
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
  const fileManager = page.getByRole('region', { name: '文件管理器' });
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
  await page.getByRole('menuitem', { name: 'Download', exact: true }).click();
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
  const fileManager = page.getByRole('region', { name: '文件管理器' });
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
  await page.getByTitle('Command palette (⌘K)').click();
  const query = page.getByRole('dialog', { name: 'Command palette' }).getByRole('textbox');
  await expect(query).toBeFocused();

  await page.evaluate(() => (window as unknown as { __release: () => void }).__release());
  await expect(page.locator('.xterm-rows')).toContainText('myssh-ready');
  // Two frames, so the terminal's own focus pass has run.
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

  await page.keyboard.type('db');
  await expect(query).toBeFocused();
  await expect(query).toHaveValue('db');
  expect(await page.evaluate(() => (window as unknown as { __writes?: unknown }).__writes)).toBeUndefined();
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
  __sendOutput: (id: number, text: string) => boolean;
  __resizes?: number;
};

const fireExited = (page: Page, id: number, hadOutput: boolean) =>
  page.evaluate(([id, hadOutput]) => {
    (window as unknown as ExitStub).__fireTerminalExited(id, hadOutput);
  }, [id, hadOutput] as const);
const sendOutput = (page: Page, id: number, text: string) =>
  page.evaluate(
    ([id, text]) => (window as unknown as ExitStub).__sendOutput(id, text),
    [id, text] as const
  );
const resizes = (page: Page) =>
  page.evaluate(() => (window as unknown as ExitStub).__resizes ?? 0);
const terminalTab = (page: Page) =>
  page.getByRole('button', { name: 'web-1 · terminal', exact: true });

// What the backend writes under a session's last output when it ends.
const END_LINE =
  '\r\n\x1b[2m[Connection closed. Press Enter to close this tab.]\x1b[0m\x1b[?25l\x1b[?9;1000;1002;1003l';

test('a remote exit before any output (terminal-exited) tears the tab down', async ({ page }) => {
  await boot(page);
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
  await sendOutput(page, 1, '\x1b[?1000h\r\nPermission denied, please try again.');
  await sendOutput(page, 1, END_LINE);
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
  expect(await writes(page)).toEqual([]);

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
  expect(await writes(page)).toEqual([]);
});

// A large chunk crosses the IPC asynchronously, so the first output can land after the
// exit event: it still renders, and does not bring the tab back to life.
test('output arriving after the exit renders without reviving the tab; Esc closes it', async ({
  page
}) => {
  await page.addInitScript(() => {
    (window as unknown as { __silent: boolean }).__silent = true;
  });
  await boot(page);
  await page.getByRole('button', { name: '快速连接 web-1' }).click();
  await expect(terminalTab(page)).toBeVisible();

  await fireExited(page, 1, true);
  await expect.poll(() => sendOutput(page, 1, 'Permission denied, please try again.')).toBe(true);

  await expect(page.locator('.xterm-rows')).toContainText('Permission denied, please try again.');
  await expect(terminalTab(page).locator('[role="img"]')).toHaveAttribute('aria-label', 'off');

  await page.locator('.xterm-helper-textarea').focus();
  await page.keyboard.press('Escape');
  await expect(terminalTab(page)).toHaveCount(0);
  expect(await writes(page)).toEqual([]);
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
}

const copied = (page: Page) =>
  page.evaluate(() => (window as unknown as { __copied: string[] }).__copied);
const writes = (page: Page) =>
  page.evaluate(() => (window as unknown as { __writes?: number[][] }).__writes ?? []);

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
  expect(await writes(page)).toEqual([]);

  // Bare Ctrl+C stays the interrupt, selection or not.
  await page.keyboard.press('Control+C');
  await expect.poll(() => writes(page)).toEqual([[3]]);
  expect(await copied(page)).toEqual(['myssh-ready>']);

  // Ctrl+Shift+V is the webview's own paste; xterm must not turn it into ^V or a V.
  await page.keyboard.press('Control+Shift+V');
  expect(await writes(page)).toEqual([[3]]);
});

test('Ctrl+Shift+C with nothing selected copies nothing', async ({ page }) => {
  await bootWithClipboard(page);
  await page.locator('.xterm-helper-textarea').focus();

  await page.keyboard.press('Control+Shift+C');
  expect(await copied(page)).toEqual([]);
  expect(await writes(page)).toEqual([]);
});

test('Ctrl+Shift+S toggles streamer mode and sends the shell no ^S', async ({ page }) => {
  await bootWithClipboard(page);
  await page.locator('.xterm-helper-textarea').focus();

  await page.keyboard.press('Control+Shift+S');
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem('myssh-streamer-mode')))
    .toBe('true');
  expect(await writes(page)).toEqual([]);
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
  expect(await writes(page)).toEqual([[3], [3]]);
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
