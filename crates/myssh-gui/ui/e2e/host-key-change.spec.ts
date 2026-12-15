import { expect, test, type Page } from '@playwright/test';

test.use({ launchOptions: { args: ['--disable-webgl'] } });

const FP_OLD = 'SHA256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const FP_NEW = 'SHA256:47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU';
const FP_WRONG = 'SHA256:BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB';
const CHANGE_ID = '0123456789abcdef0123456789abcdef';

const HOSTS = [
  {
    name: 'vm-a',
    hostname: '192.0.2.10',
    user: 'ops',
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

const HOST_KEY_CHANGE = {
  changeId: CHANGE_ID,
  targetName: 'vm-a',
  host: '192.0.2.10',
  port: 22,
  isJump: false,
  hopIndex: 0,
  keyType: 'RSA',
  newFingerprint: FP_NEW,
  savedKeys: [{ keyType: 'RSA', fingerprint: FP_OLD }],
  oldFingerprint: FP_OLD,
  file: '/home/test/.ssh/known_hosts',
  writeFile: '/home/test/.ssh/known_hosts',
  legacy: false,
  verifyCommand: 'ssh-keygen -lf /etc/ssh/ssh_host_rsa_key.pub',
  action: 'replace',
  reason: null,
  remainingMs: 300000
};

async function bootApp(page: Page, opts: { failFirstTerminal?: boolean } = {}): Promise<void> {
  await page.addInitScript(
    ({ hosts, hostKeyChange, failFirstTerminal }) => {
      let cbid = 0;
      let nextSession = 0;
      const win = window as unknown as Record<string, unknown>;
      const listeners: Record<string, number[]> = {};
      const trustCalls: unknown[] = [];
      win.__trustCalls = trustCalls;
      win.__terminalOpens = 0;

      function fireEvent(event: string, payload: unknown): void {
        for (const id of listeners[event] ?? []) {
          const cb = win[`__cb${id}`] as ((e: unknown) => void) | undefined;
          cb?.({ event, id, payload });
        }
      }
      win.__fireEvent = fireEvent;

      (win as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ = {
        invoke: (cmd: string, args: Record<string, unknown>) => {
          switch (cmd) {
            case 'list_hosts':
              return Promise.resolve(hosts);
            case 'list_host_groups':
            case 'list_snippets':
            case 'list_snippet_templates':
            case 'list_local_dir':
              return Promise.resolve([]);
            case 'list_local_roots':
            case 'plugin:path|resolve_directory':
              return Promise.resolve(cmd === 'list_local_roots' ? ['/'] : '/');
            case 'reload_hosts':
            case 'refresh_metrics':
            case 'refresh_host_metrics':
            case 'terminal_close':
            case 'sftp_close':
            case 'set_tray_behavior':
              return Promise.resolve(cmd === 'set_tray_behavior' ? { available: false, minimize: false } : null);
            case 'load_update_config':
              return Promise.resolve({ checkOnStartup: false });
            case 'terminal_open': {
              const sid = ++nextSession;
              win.__terminalOpens = (win.__terminalOpens as number) + 1;
              if (failFirstTerminal && sid === 1) {
                setTimeout(() => {
                  fireEvent('terminal-connect-progress', {
                    sessionId: sid,
                    stage: 'failed',
                    message: 'Host key of 192.0.2.10 has changed',
                    hostKey: hostKeyChange
                  });
                  fireEvent('terminal-exited', {
                    sessionId: sid,
                    hadOutput: false,
                    connectError: 'Host key of 192.0.2.10 has changed',
                    hostKey: hostKeyChange
                  });
                }, 15);
              } else {
                setTimeout(() => {
                  fireEvent('terminal-connect-progress', {
                    sessionId: sid,
                    stage: 'ready',
                    message: 'SSH terminal ready',
                    hostKey: null
                  });
                }, 15);
              }
              return Promise.resolve({ sessionId: sid, wsUrl: '' });
            }
            case 'sftp_open':
              return Promise.reject({
                message: 'Host key of 192.0.2.10 has changed',
                hostKey: hostKeyChange
              });
            case 'trust_changed_host_key':
              trustCalls.push(args.input);
              return Promise.resolve({
                changeId: hostKeyChange.changeId,
                outcome: 'applied',
                backupPath: '/home/test/.ssh/known_hosts.myssh.abc.bak',
                retryTargets: ['vm-a']
              });
            case 'plugin:event|listen': {
              const event = args.event as string;
              const handler = args.handler as number;
              (listeners[event] ??= []).push(handler);
              return Promise.resolve(handler);
            }
            case 'plugin:event|unlisten':
              return Promise.resolve(null);
            default:
              return Promise.resolve(null);
          }
        },
        transformCallback: (fn: unknown) => {
          const id = ++cbid;
          win[`__cb${id}`] = fn;
          return id;
        },
        unregisterCallback: () => {},
        metadata: {
          currentWindow: { label: 'main' },
          currentWebview: { label: 'main', windowLabel: 'main' }
        }
      };
    },
    {
      hosts: HOSTS,
      hostKeyChange: HOST_KEY_CHANGE,
      failFirstTerminal: opts.failFirstTerminal ?? true
    }
  );

  await page.goto('/');
  await expect(page.getByText('vm-a')).toBeVisible();
}

test('terminal host key change: cancel writes 0, wrong paste blocks submit, valid confirm writes once & reconnects', async ({
  page
}) => {
  await bootApp(page, { failFirstTerminal: true });

  // Open terminal for vm-a from dashboard.
  await page.getByRole('button', { name: '快速连接 vm-a' }).click();

  // Verification modal auto-opens with both old and new fingerprints.
  const dialog = page.getByRole('dialog', { name: /主机密钥已变更|Host key changed/ });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(FP_OLD);
  await expect(dialog).toContainText(FP_NEW);

  // Cancel closes modal and keeps failure panel with 0 writes.
  await dialog.getByRole('button', { name: /取消|Cancel/ }).click();
  await expect(dialog).toBeHidden();
  expect(await page.evaluate(() => (window as unknown as { __trustCalls: unknown[] }).__trustCalls.length)).toBe(0);

  // Reopen from terminal failure panel's "核验主机密钥" button.
  await page.getByRole('alert').getByRole('button', { name: '核验主机密钥' }).click();
  await expect(dialog).toBeVisible();

  const submitBtn = dialog.getByRole('button', { name: /更新密钥并重连|Update key and reconnect/ });
  await expect(submitBtn).toBeDisabled();

  // Expand help & paste wrong fingerprint: even with checkbox checked, submit stays disabled!
  await dialog.getByRole('button', { name: /如何核验主机指纹|How to verify/ }).click();
  const pasteInput = dialog.getByPlaceholder('SHA256:...');
  const checkbox = dialog.getByRole('checkbox');
  await pasteInput.fill(FP_WRONG);
  await checkbox.check();
  await expect(submitBtn).toBeDisabled();
  await expect(dialog).toContainText(/指纹不一致|Fingerprint mismatch/);

  // Paste exact ssh-keygen -lf output -> submit becomes enabled!
  await pasteInput.fill(`3072 ${FP_NEW} root@vm-a (RSA)`);
  await expect(submitBtn).toBeEnabled();

  // Clicking submit invokes trust_changed_host_key once and triggers reconnect!
  await submitBtn.click();
  await expect(dialog).toBeHidden();

  const calls = await page.evaluate(() => (window as unknown as { __trustCalls: Array<Record<string, unknown>> }).__trustCalls);
  expect(calls).toHaveLength(1);
  expect(calls[0].changeId).toBe(CHANGE_ID);
  expect(calls[0].oldFingerprint).toBe(FP_OLD);
  expect(calls[0].newFingerprint).toBe(FP_NEW);

  // Reconnect opened a second terminal session.
  await expect.poll(() => page.evaluate(() => (window as unknown as { __terminalOpens: number }).__terminalOpens)).toBe(2);
});

test('dashboard monitor host key change does not auto-open modal and opens from card button without spawning terminal', async ({
  page
}) => {
  await bootApp(page, { failFirstTerminal: false });

  // Emit monitor HostStatusChanged with hostKey.
  await page.evaluate((hk) => {
    (window as unknown as { __fireEvent: (e: string, p: unknown) => void }).__fireEvent(
      'host-status-changed',
      {
        hostName: 'vm-a',
        status: { kind: 'failed', message: 'Host key of 192.0.2.10 has changed' },
        hostKey: hk
      }
    );
  }, HOST_KEY_CHANGE);

  // Modal must NOT auto-open for background monitor failure.
  await expect(page.getByRole('dialog', { name: /主机密钥已变更|Host key changed/ })).toBeHidden();

  // Card shows standalone "核验主机密钥" button; clicking opens modal without opening a terminal.
  const verifyBtn = page.getByRole('button', { name: '核验主机密钥' }).first();
  await expect(verifyBtn).toBeVisible();
  await verifyBtn.click();

  await expect(page.getByRole('dialog', { name: /主机密钥已变更|Host key changed/ })).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { __terminalOpens: number }).__terminalOpens)).toBe(0);
});
