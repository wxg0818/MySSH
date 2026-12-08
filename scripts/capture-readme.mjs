// Capture the real desktop UI with isolated, fictional backend data.
// Run `npm run build && npm run preview -- --host 127.0.0.1 --port 4175`
// in crates/myssh-gui/ui, then `node scripts/capture-readme.mjs`.
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFile } from 'node:fs/promises';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ui = resolve(root, 'crates/myssh-gui/ui');
const require = createRequire(resolve(ui, 'package.json'));
const { chromium } = require('@playwright/test');
const url = process.env.MYSSH_SCREENSHOT_URL ?? 'http://127.0.0.1:4175/';
const terminalOrigin = 'ws://127.0.0.1:45123';

const hosts = [
  { name: 'web-01', hostname: '192.0.2.10', user: 'deploy', groupId: 'production', uptime: '21 days', osInfo: 'Ubuntu 24.04 LTS', cpu: 12, ram: 46, disk: 65 },
  { name: 'db-01', hostname: '198.51.100.20', user: 'admin', groupId: 'production', uptime: '48 days', osInfo: 'Debian GNU/Linux 12', cpu: 18, ram: 58, disk: 42 },
  { name: 'gateway', hostname: '203.0.113.30', user: 'root', groupId: 'production', uptime: '35 days', osInfo: 'Debian GNU/Linux 12', cpu: 8, ram: 31, disk: 27 },
  { name: 'staging', hostname: '192.0.2.40', user: 'deploy', groupId: 'development', uptime: '9 days', osInfo: 'Ubuntu 22.04 LTS', cpu: 6, ram: 38, disk: 36 },
  { name: 'worker-01', hostname: '198.51.100.50', user: 'deploy', groupId: 'development', uptime: '13 days', osInfo: 'Ubuntu 24.04 LTS', cpu: 24, ram: 52, disk: 48 },
  { name: 'backup', hostname: '203.0.113.60', user: 'backup', groupId: 'production', uptime: '67 days', osInfo: 'Debian GNU/Linux 12', cpu: 4, ram: 22, disk: 71 }
];
const groups = [
  { id: 'production', name: 'Production', icon: 'shield', color: 'blue' },
  { id: 'development', name: 'Development', icon: 'snippets', color: 'violet' }
];
const banner = [
  '\u001b[32mConnected to web-01\u001b[0m',
  'Ubuntu 24.04 LTS  ·  192.0.2.10',
  '',
  '\u001b[32mdeploy@web-01\u001b[0m:\u001b[34m~\u001b[0m$ uptime',
  ' 10:15:03 up 21 days,  2 users,  load average: 0.18, 0.23, 0.21',
  '',
  '\u001b[32mdeploy@web-01\u001b[0m:\u001b[34m~\u001b[0m$ ls -la /srv',
  'drwxr-xr-x  6 root   root   4096 Nov 14 10:30 .',
  'drwxr-xr-x  4 deploy deploy 4096 Nov 14 10:30 apps',
  'drwxr-xr-x  3 deploy deploy 4096 Nov 14 10:30 backups',
  'drwxr-xr-x  2 deploy deploy 4096 Nov 14 10:30 configs',
  'drwxr-xr-x  2 deploy deploy 4096 Nov 14 10:30 logs',
  'drwxr-xr-x  2 deploy deploy 4096 Nov 14 10:30 scripts',
  '-rw-r--r--  1 deploy deploy 2048 Nov 14 10:30 release-notes.txt',
  '',
  '\u001b[32mdeploy@web-01\u001b[0m:\u001b[34m~\u001b[0m$ '
].join('\r\n');

async function saveWebp(page, path) {
  const png = await page.screenshot({ type: 'png', animations: 'disabled' });
  // Encode the screenshot without resizing or changing its layout.
  const encoded = await page.evaluate(async (base64) => {
    const image = new Image();
    image.src = `data:image/png;base64,${base64}`;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    canvas.getContext('2d').drawImage(image, 0, 0);
    return canvas.toDataURL('image/webp', 0.96).split(',')[1];
  }, png.toString('base64'));
  await writeFile(path, Buffer.from(encoded, 'base64'));
}

// The DOM renderer keeps terminal text selectable for screenshot assertions.
const browser = await chromium.launch({ headless: true, args: ['--disable-webgl'] });
try {
  const context = await browser.newContext({
    viewport: { width: 1152, height: 820 },
    deviceScaleFactor: 2,
    timezoneId: 'UTC',
    userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0.0.0 Safari/537.36'
  });
  const page = await context.newPage();
  await page.routeWebSocket((socketUrl) => socketUrl.origin === terminalOrigin, (socket) => {
    socket.send(Buffer.from(banner));
  });
  await page.addInitScript(({ examples, groups, terminalOrigin }) => {
    localStorage.setItem('myssh-theme', 'light');
    localStorage.setItem('myssh-language', 'en');
    let callbackId = 0;
    let nextSession = 0;
    const listeners = {};
    const hostDtos = examples.map(({ name, hostname, user, groupId }) => ({
      name, hostname, user, port: 22, tags: [], source: 'manual', hasKey: true,
      groupId, monitoring: 'ssh', localForwards: [], tunnelAutostart: false, forwardAgent: false
    }));

    function fire(event, payload) {
      for (const id of listeners[event] ?? []) window[`__cb${id}`]?.({ event, id, payload });
    }
    window.__readmeFire = fire;
    window.__readmeHasListener = (event) => (listeners[event]?.length ?? 0) > 0;
    const entries = [
      { name: '..', path: '/', isDir: true, size: 0 },
      { name: 'apps', path: '/srv/apps', isDir: true, size: 0 },
      { name: 'backups', path: '/srv/backups', isDir: true, size: 0 },
      { name: 'configs', path: '/srv/configs', isDir: true, size: 0 },
      { name: 'logs', path: '/srv/logs', isDir: true, size: 0 },
      { name: 'scripts', path: '/srv/scripts', isDir: true, size: 0 },
      { name: 'release-notes.txt', path: '/srv/release-notes.txt', isDir: false, size: 2048 }
    ].map((entry) => ({ ...entry, modified: 1731580200 }));

    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main', windowLabel: 'main' } },
      invoke: (command, args = {}) => {
        switch (command) {
          case 'list_hosts': return Promise.resolve(hostDtos);
          case 'list_host_groups': return Promise.resolve(groups);
          case 'plugin:path|resolve_directory': return Promise.resolve('/home/demo');
          case 'list_local_roots': return Promise.resolve(['/']);
          case 'list_local_dir': return Promise.resolve([]);
          case 'terminal_open': {
            const sessionId = ++nextSession;
            setTimeout(() => fire('terminal-connect-progress', {
              sessionId, stage: 'ready', message: 'SSH terminal ready'
            }), 0);
            return Promise.resolve({ sessionId, wsUrl: `${terminalOrigin}/?session=${sessionId}` });
          }
          case 'sftp_open': {
            const id = ++nextSession;
            setTimeout(() => fire('sftp-connected', { sessionId: id, hostName: args.hostName }), 0);
            return Promise.resolve(id);
          }
          case 'sftp_list':
            setTimeout(() => fire('sftp-dir-listed', {
              sessionId: args.sessionId,
              path: args.path,
              entries: args.path === '/srv' ? entries : []
            }), 0);
            return Promise.resolve(null);
          case 'plugin:event|listen':
            (listeners[args.event] ??= []).push(args.handler);
            return Promise.resolve(callbackId);
          default: return Promise.resolve(null);
        }
      },
      transformCallback: (callback) => {
        const id = ++callbackId;
        window[`__cb${id}`] = callback;
        return id;
      },
      unregisterCallback: (id) => { delete window[`__cb${id}`]; }
    };
  }, { examples: hosts, groups, terminalOrigin });

  await page.goto(url);
  await page.getByRole('button', { name: '快速连接 web-01' }).waitFor();
  await page.waitForFunction(() => window.__readmeHasListener?.('metrics-updated'));
  await page.evaluate((examples) => {
    for (const host of examples) {
      window.__readmeFire('host-status-changed', { hostName: host.name, status: { kind: 'connected' } });
      window.__readmeFire('metrics-updated', {
        hostName: host.name,
        metrics: {
          cpuPercent: host.cpu, ramPercent: host.ram, diskPercent: host.disk,
          uptime: host.uptime, osInfo: host.osInfo, topProcesses: [], ageSeconds: 0
        }
      });
    }
  }, hosts);
  await page.getByText('up 21 days', { exact: true }).waitFor();
  await page.getByText('4 online', { exact: true }).waitFor();
  await page.getByText('2 alert', { exact: true }).waitFor();
  await page.mouse.move(0, 0);
  await saveWebp(page, resolve(root, 'assets/gui.webp'));

  await page.setViewportSize({ width: 1380, height: 700 });
  await page.getByRole('button', { name: '快速连接 web-01' }).click();
  const pane = page.getByRole('region', { name: 'File manager' });
  await pane.getByRole('button', { name: '编辑目录路径' }).click();
  await pane.getByRole('textbox', { name: '当前目录' }).fill('/srv');
  await pane.getByRole('textbox', { name: '当前目录' }).press('Enter');
  await pane.getByText('release-notes.txt').waitFor();
  await page.getByRole('button', { name: '调整文件浏览器宽度' }).press('Home');
  await page.locator('.xterm-rows').getByText(/Connected to web-01/).waitFor();
  await page.getByRole('dialog', { name: 'SSH connection progress' }).waitFor({ state: 'hidden' });
  await page.locator('.xterm-helper-textarea').focus();
  await page.mouse.move(0, 0);
  await saveWebp(page, resolve(root, 'assets/terminal.webp'));
  console.log('Captured assets/gui.webp and assets/terminal.webp using example data.');
} finally {
  await browser.close();
}
