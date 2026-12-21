import { expect, test, type Page, type WebSocketRoute } from '@playwright/test';

// Use the DOM renderer so tests can inspect terminal rows and decorations.
test.use({ launchOptions: { args: ['--disable-webgl'] } });

const HOSTS = [
  {
    name: 'web-1',
    hostname: 'web-1.example.com',
    user: 'deploy',
    port: 22,
    tags: ['prod'],
    source: 'manual',
    hasKey: true,
    monitoring: 'ssh',
    localForwards: [],
    tunnelAutostart: false,
    forwardAgent: false
  },
  {
    name: 'db-1',
    hostname: 'db-1.example.com',
    user: 'root',
    port: 22,
    tags: [],
    source: 'manual',
    hasKey: false,
    monitoring: 'ssh',
    localForwards: [],
    tunnelAutostart: false,
    forwardAgent: false
  }
];

const TERMINAL_WS_ORIGIN = 'ws://127.0.0.1:45124';
const terminalState = new WeakMap<Page, { sockets: Map<number, WebSocketRoute>; writes: number[][] }>();

async function boot(page: Page, initialOutput = ''): Promise<void> {
  const sockets = new Map<number, WebSocketRoute>();
  const writes: number[][] = [];
  terminalState.set(page, { sockets, writes });

  await page.routeWebSocket((url) => url.origin === TERMINAL_WS_ORIGIN, (socket) => {
    const sessionId = Number(new URL(socket.url()).searchParams.get('session'));
    sockets.set(sessionId, socket);
    socket.onClose(() => sockets.delete(sessionId));
    socket.onMessage((data) => {
      const bytes = [...Buffer.from(data as Buffer)];
      writes.push(bytes);
    });
    if (initialOutput) socket.send(Buffer.from(initialOutput));
    socket.send(Buffer.from('myssh-ready> '));
  });

  await page.addInitScript(
    ({ hosts, wsOrigin }) => {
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
            case 'sftp_open': {
              const sid = ++nextSftp;
              setTimeout(() => {
                fireEvent('sftp-connected', { sessionId: sid, hostName: args.hostName });
                fireEvent('sftp-dir-listed', { sessionId: sid, path: '/', entries: [] });
              }, 0);
              return Promise.resolve(sid);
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
  await expect(page.getByLabel('主机统计')).toContainText('全部主机: 2');
}

async function openWeb1Terminal(page: Page): Promise<void> {
  await page.getByRole('button', { name: '快速连接 web-1' }).click();
  await expect(page.locator('.xterm-rows')).toContainText('myssh-ready');
  // Wait for the connect-progress overlay to finish its paced stages so the terminal is exposed.
  await expect(page.getByRole('dialog', { name: /SSH connection progress|SSH 连接进度/ })).toHaveCount(0);
}

async function getSearchShortcut(page: Page): Promise<string> {
  const mac = await page.evaluate(() => /Mac/.test(navigator.userAgent));
  return mac ? 'Meta+f' : 'Control+Shift+F';
}

test('opens search via shortcut, navigates matches, and restores focus on Esc without leaking input', async ({
  page
}) => {
  await boot(page, 'line1 ERROR alpha\r\nline2 INFO ok\r\nline3 ERROR beta\r\nline4 ERROR gamma\r\n');
  await openWeb1Terminal(page);

  const state = terminalState.get(page)!;
  const baselineWrites = state.writes.length;

  await page.locator('.xterm-helper-textarea').focus();
  await page.keyboard.press(await getSearchShortcut(page));

  const bar = page.locator('[data-terminal-search]');
  await expect(bar).toBeVisible();
  const input = bar.locator('input');
  await expect(input).toBeFocused();

  await input.fill('ERROR');
  await expect(bar.locator('[data-search-count]')).toHaveText('1 / 3');

  await page.keyboard.press('Enter');
  await expect(bar.locator('[data-search-count]')).toHaveText('2 / 3');

  await page.keyboard.press('Shift+Enter');
  await expect(bar.locator('[data-search-count]')).toHaveText('1 / 3');

  await page.keyboard.press('Escape');
  await expect(bar).toHaveCount(0);
  await expect(page.locator('.xterm-helper-textarea')).toBeFocused();

  // None of the search keystrokes or Esc should have reached the remote shell.
  expect(state.writes.length).toBe(baselineWrites);
});

test('supports case sensitivity, regex mode, invalid regex error, and toolbar trigger button', async ({
  page
}) => {
  await boot(page, 'first ERROR line\r\nsecond ERR line\r\n');
  await openWeb1Terminal(page);

  // Open via the single toolbar search button.
  await page.getByRole('button', { name: /Find in terminal|在终端中查找/ }).click();
  const bar = page.locator('[data-terminal-search]');
  await expect(bar).toBeVisible();
  const input = bar.locator('input');

  // Default case-insensitive: "error" matches "ERROR".
  await input.fill('error');
  await expect(bar.locator('[data-search-count]')).toHaveText('1 / 1');

  // Toggle case-sensitive ON -> cache invalidated -> no results.
  const caseBtn = bar.getByRole('button', { name: /Match case|区分大小写/ });
  await caseBtn.click();
  await expect(caseBtn).toHaveAttribute('aria-pressed', 'true');
  await expect(bar.locator('[data-search-count]')).toHaveText(/No results|无结果/);

  // Toggle case-sensitive OFF again -> match returns.
  await caseBtn.click();
  await expect(bar.locator('[data-search-count]')).toHaveText('1 / 1');

  // Enable regex mode and match both ERROR and ERR.
  const regexBtn = bar.getByRole('button', { name: /regular expression|正则表达式/ });
  await regexBtn.click();
  await input.fill('ERR(OR)?');
  await expect(bar.locator('[data-search-count]')).toHaveText('1 / 2');

  // Invalid regex displays an error and disables stepping without throwing.
  await input.fill('[');
  await expect(bar.locator('[data-search-error]')).toBeVisible();
  await expect(input).toHaveAttribute('aria-invalid', 'true');
  await expect(bar.getByRole('button', { name: /Next match|下一个/ })).toBeDisabled();
});

test('leaves plain Ctrl+F to the shell and allows searching an ended session', async ({ page }) => {
  await boot(page, 'fatal ERROR happened\r\n');
  await openWeb1Terminal(page);

  const state = terminalState.get(page)!;
  await page.locator('.xterm-helper-textarea').focus();
  await page.keyboard.press('Control+f');
  await expect(page.locator('[data-terminal-search]')).toHaveCount(0);
  expect(state.writes.some((chunk) => chunk.includes(0x06))).toBe(true);

  // End the remote session with retained output.
  await page.evaluate(() => {
    (window as unknown as { __fireTerminalExited: (id: number, hadOutput: boolean) => void }).__fireTerminalExited(
      1,
      true
    );
  });

  // Search still opens on the ended terminal and first Esc only closes search, not the tab.
  await page.locator('.xterm-helper-textarea').focus();
  await page.keyboard.press(await getSearchShortcut(page));
  const bar = page.locator('[data-terminal-search]');
  await expect(bar).toBeVisible();
  await bar.locator('input').fill('ERROR');
  await expect(bar.locator('[data-search-count]')).toHaveText('1 / 1');

  await page.keyboard.press('Escape');
  await expect(bar).toHaveCount(0);
  await expect(page.locator('.xterm')).toBeVisible();
});

test('searches huge wrapped JSON logs with CJK text and stays responsive under continuous streaming', async ({
  page
}) => {
  // 200KB single-line JSON payload (wraps >1,500 physical rows) followed by CJK NetStream logs.
  const hugeJson = `2026-12-18 10:31:05,791 INFO ${JSON.stringify({ payload: 'x'.repeat(200_000) })}\r\n`;
  const cjkLine =
    '2026-12-18 10:31:06,639 INFO NetStream 解码流量: exporterIp=10.220.254.22, srcIp=155.155.155.1\r\n';
  await boot(page, hugeJson + cjkLine + cjkLine);
  await openWeb1Terminal(page);

  await page.getByRole('button', { name: /Find in terminal|在终端中查找/ }).click();
  const bar = page.locator('[data-terminal-search]');
  await expect(bar).toBeVisible();

  const t0 = Date.now();
  await bar.locator('input').fill('NetStream 解码流量: exporterIp=');
  await expect(bar.locator('[data-search-count]')).toHaveText('1 / 2');
  expect(Date.now() - t0).toBeLessThan(3000);

  // Stream additional matching lines every 50 ms while search is open:
  // UI must keep updating output, remain clickable, and refresh count asynchronously.
  const socket = terminalState.get(page)!.sockets.get(1)!;
  let sent = 0;
  const interval = setInterval(() => {
    sent += 1;
    socket.send(Buffer.from(`stream-${sent} NetStream 解码流量: exporterIp=10.220.254.22\r\n`));
    if (sent >= 5) clearInterval(interval);
  }, 50);

  try {
    await expect(page.locator('.xterm-rows')).toContainText('stream-5');
    await expect(bar.locator('[data-search-count]')).toHaveText('1 / 7', { timeout: 3000 });
    // Stepping works immediately even after streaming.
    await bar.getByRole('button', { name: /Next match|下一个/ }).click();
    await expect(bar.locator('[data-search-count]')).toHaveText('2 / 7');
  } finally {
    clearInterval(interval);
  }
});
