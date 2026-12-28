import { expect, test, type Page } from '@playwright/test';
import { openHostActions, selectHostAction } from './helpers/dashboard';

// Host management CRUD (tech-gui.md §4.1). e2e runs against the static SPA; Tauri is
// absent, so we stub `__TAURI_INTERNALS__` at the boundary (§6.4). The stub is
// stateful: save/delete mutate an in-memory list, and `reload_hosts` replays it as a
// `hosts-loaded` event through the same listener the app registers — so a save/delete
// round-trips into the dashboard grid exactly as the real backend would drive it.
const HOSTS = [
  { name: 'web-1', hostname: 'web-1.example.com', user: 'deploy', port: 22, tags: ['prod'], source: 'manual', hasKey: true, localForwards: [], tunnelAutostart: false, forwardAgent: false },
  { name: 'imported', hostname: 'imported.example.com', user: 'root', port: 22, tags: [], source: 'sshConfig', hasKey: false, localForwards: [], tunnelAutostart: false, forwardAgent: false },
  { name: 'api-1', hostname: 'api-1.example.com', user: 'deploy', port: 22, tags: ['prod', 'api'], source: 'manual', hasKey: true, localForwards: [], tunnelAutostart: false, forwardAgent: false }
];

type Group = { id: string; name: string; icon: string; color: string };

async function boot(
  page: Page,
  seed: Array<Record<string, unknown>> = HOSTS,
  groups: Group[] = []
): Promise<void> {
  await page.addInitScript(
    ({ hosts, groups }) => {
      let cbid = 0;
      const listeners: Record<string, number[]> = {};
      const storageKey = 'test-hosts-config';
      const state: { hosts: Array<Record<string, unknown>>; groups: Group[] } = JSON.parse(
        localStorage.getItem(storageKey) ?? JSON.stringify({ hosts, groups })
      );
      const persist = () => localStorage.setItem(storageKey, JSON.stringify(state));
      const win = window as unknown as Record<string, unknown>;
      win.__testInputs = [];
      win.__testConnectionError = null;

      function fire(event: string, payload: unknown): void {
        for (const id of listeners[event] ?? []) {
          const cb = win[`__cb${id}`] as ((e: unknown) => void) | undefined;
          cb?.({ event, id, payload });
        }
      }

      win.__fireHostStatus = (hostName: string, status: unknown) =>
        fire('host-status-changed', { hostName, status });
      win.__fireHostMetrics = (hostName: string, metrics: unknown) =>
        fire('metrics-updated', { hostName, metrics });

      (win as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ = {
        invoke: (cmd: string, args: Record<string, unknown>) => {
          switch (cmd) {
            case 'list_hosts':
              return Promise.resolve([...state.hosts]);
            case 'list_host_groups':
              return Promise.resolve([...state.groups]);
            case 'set_tray_behavior':
              return Promise.resolve({ available: true, minimize: true });
            case 'save_host_group': {
              const group = args.group as Group;
              const index = state.groups.findIndex(({ id }) => id === group.id);
              if (index >= 0) state.groups[index] = group;
              else state.groups.push(group);
              persist();
              return Promise.resolve([...state.groups]);
            }
            case 'delete_host_group':
              state.groups = state.groups.filter(({ id }) => id !== args.id);
              for (const host of state.hosts) {
                if (host.groupId === args.id) delete host.groupId;
              }
              persist();
              return Promise.resolve([...state.groups]);
            case 'host_password':
              return Promise.reject({ message: 'No saved password' });
            case 'reload_hosts':
              // The real command reloads + restarts pollers, then broadcasts the list.
              setTimeout(() => fire('hosts-loaded', [...state.hosts]), 0);
              return Promise.resolve(null);
            case 'save_host': {
              // Upsert by name as a manual host. A rename replaces the previous record
              // in place, mirroring the backend's preservation of secrets and metadata.
              const h = args.input as Record<string, unknown> & { name: string; identityFile?: string };
              const previousName = args.previousName as string | undefined;
              const view = {
                name: h.name,
                hostname: h.hostname,
                user: h.user,
                port: h.port,
                tags: (h.tags as string[]) ?? [],
                groupId: h.groupId,
                notes: h.notes,
                source: 'manual',
                hasKey: !!h.identityFile,
                localForwards: h.localForwards,
                tunnelAutostart: h.tunnelAutostart,
                forwardAgent: h.forwardAgent
              };
              const previousIndex = previousName
                ? state.hosts.findIndex((x) => (x as { name: string }).name === previousName)
                : -1;
              const i = previousIndex >= 0
                ? previousIndex
                : state.hosts.findIndex((x) => (x as { name: string }).name === view.name);
              if (i >= 0) state.hosts[i] = { ...state.hosts[i], ...view };
              else state.hosts.push(view);
              persist();
              return Promise.resolve(null);
            }
            case 'test_host_connection': {
              (win.__testInputs as Array<Record<string, unknown>>).push(
                args.input as Record<string, unknown>
              );
              if (win.__testConnectionError) {
                return Promise.reject({ message: win.__testConnectionError });
              }
              return Promise.resolve(null);
            }
            case 'delete_host':
              state.hosts = state.hosts.filter((x) => (x as { name: string }).name !== args.name);
              persist();
              return Promise.resolve(null);
            case 'list_snippets':
              return Promise.resolve((win.__snippets as unknown[] | undefined) ?? []);
            case 'set_host_meta': {
              const { name, groupId, tags } = args as { name: string; groupId: string | null; tags: string[] };
              const host = state.hosts.find((x) => (x as { name: string }).name === name);
              if (host) {
                if (groupId) host.groupId = groupId;
                else delete host.groupId;
                host.tags = tags;
              }
              persist();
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
        }
      };
    },
    { hosts: seed, groups }
  );
  await page.goto('/');
  // The dashboard is the default screen; the seeded cards confirm the app booted.
  await expect(page.getByText(String(seed[0].name), { exact: true }).first()).toBeVisible();
}

test('adds a host and it appears as a card', async ({ page }) => {
  await boot(page);

  await page.getByRole('button', { name: '添加主机' }).click();
  const editor = page.getByRole('dialog', { name: 'Add host' });
  await expect(editor).toBeVisible();

  await editor.getByLabel('主机别名', { exact: true }).fill('db-1');
  await editor.getByLabel('Hostname / IP').fill('db-1.example.com');
  await editor.getByLabel('User').fill('postgres');
  await editor.getByRole('button', { name: 'Add host' }).click();

  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByText('db-1', { exact: true })).toBeVisible();
  await expect(page.getByText('postgres@db-1.example.com:22')).toBeVisible();
});

test('lays out the toolbar, groups, and hosts in separate columns and filters by group', async ({ page }) => {
  await page.setViewportSize({ width: 880, height: 560 });
  const prod = { id: 'prod', name: '生产环境', icon: 'shield', color: 'green' };
  const staging = { id: 'staging', name: '预发布', icon: 'terminal', color: 'blue' };
  await boot(page, [{ ...HOSTS[0], groupId: prod.id }, ...HOSTS.slice(1)], [prod, staging]);
  const nav = page.getByRole('navigation', { name: '主机分组' });
  const [toolbarBounds, groupBounds, cardBounds] = await Promise.all([
    page.getByRole('complementary').boundingBox(),
    nav.boundingBox(),
    page.locator('[data-card]').first().boundingBox()
  ]);
  if (!toolbarBounds || !groupBounds || !cardBounds) throw new Error('Missing Dashboard column');
  expect(toolbarBounds.x + toolbarBounds.width).toBeLessThanOrEqual(groupBounds.x);
  expect(groupBounds.x + groupBounds.width).toBeLessThan(cardBounds.x);
  const search = page.getByRole('textbox', { name: '搜索主机', exact: true });
  await expect(search).toBeInViewport({ ratio: 1 });
  await search.press('Escape');

  const all = nav.getByRole('button', { name: '全部主机', exact: true });
  const production = nav.getByRole('button', { name: prod.name, exact: true });
  const preprod = nav.getByRole('button', { name: staging.name, exact: true });
  await expect(nav.getByRole('button', { name: '未分组', exact: true })).toHaveCount(0);
  await expect(all).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('[data-card]')).toHaveCount(3);
  await expect(production).toContainText('1');
  await production.click();
  const groupPill = nav.locator('[data-group-fluid-pill]');
  await expect(groupPill).toBeVisible();
  const prodPillTransform = await groupPill.evaluate((el) => getComputedStyle(el).transform);
  await expect(page.locator('[data-card]')).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Move web-1' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Move api-1' })).toHaveCount(0);

  await selectHostAction(page, 'web-1', '编辑');
  const editor = page.getByRole('dialog', { name: 'Edit host' });
  const picker = editor.getByRole('combobox', { name: '分组', exact: true });
  await expect(picker).toHaveValue(prod.id);
  await picker.selectOption({ label: staging.name });
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('「生产环境」中还没有主机')).toBeVisible();
  await preprod.click();
  await expect
    .poll(() => groupPill.evaluate((el) => getComputedStyle(el).transform))
    .not.toBe(prodPillTransform);
  await expect(page.getByRole('button', { name: 'Move web-1' })).toBeVisible();
  await page.reload();
  await expect(all).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('[data-card]')).toHaveCount(3);
  await preprod.click();
  await expect(page.locator('[data-card]')).toHaveCount(1);
});

test('the dashboard header counts only the visible hosts in the selected group', async ({ page }) => {
  const prod = { id: 'prod', name: '生产环境', icon: 'shield', color: 'green' };
  const staging = { id: 'staging', name: '预发布', icon: 'terminal', color: 'blue' };
  await boot(page, [
    { ...HOSTS[0], groupId: prod.id, monitoring: 'ssh' },
    { ...HOSTS[1], groupId: staging.id, monitoring: 'ssh' },
    { ...HOSTS[2], groupId: prod.id, monitoring: 'ssh' },
    { ...HOSTS[0], name: 'retired', groupId: prod.id, monitoring: 'ssh' }
  ], [prod, staging]);
  await page.evaluate(() => {
    const win = window as unknown as {
      __fireHostStatus: (name: string, status: unknown) => void;
      __fireHostMetrics: (name: string, metrics: unknown) => void;
    };
    win.__fireHostStatus('web-1', { kind: 'connected' });
    win.__fireHostStatus('api-1', { kind: 'connected' });
    win.__fireHostMetrics('api-1', { cpuPercent: 90, topProcesses: [], ageSeconds: 0 });
    win.__fireHostStatus('retired', { kind: 'failed', message: 'Connection refused' });
  });

  // The header counts the scope shown; online includes the hosts in alert.
  const status = page.getByLabel('主机统计');
  const nav = page.getByRole('navigation', { name: '主机分组' });
  const all = nav.getByRole('button', { name: '全部主机', exact: true });
  const production = nav.getByRole('button', { name: prod.name, exact: true });
  const preprod = nav.getByRole('button', { name: staging.name, exact: true });
  await expect(status).toContainText(/全部主机: 4\s*\|\s*在线: 2\s*\|\s*告警: 1\s*\|\s*离线: 2/);
  await production.click();
  await expect(status).toContainText(/全部主机: 3\s*\|\s*在线: 2\s*\|\s*告警: 1\s*\|\s*离线: 1/);

  await selectHostAction(page, 'retired', '隐藏');
  await expect(production).toContainText('2');
  await expect(status).toContainText(/全部主机: 2\s*\|\s*在线: 2\s*\|\s*告警: 1\s*\|\s*离线: 0/);
  await preprod.click();
  await expect(status).toContainText(/全部主机: 1\s*\|\s*在线: 0\s*\|\s*离线: 1/);
  await all.click();
  await expect(status).toContainText(/全部主机: 3\s*\|\s*在线: 2\s*\|\s*告警: 1\s*\|\s*离线: 1/);

  await page.getByRole('button', { name: 'Hidden hosts', exact: true }).click();
  await expect(nav).toHaveCount(0);
  await page.getByRole('button', { name: 'Restore retired' }).click();
  await page.getByRole('button', { name: 'Dashboard', exact: true }).click();
  await expect(status).toContainText(/全部主机: 4\s*\|\s*在线: 2\s*\|\s*告警: 1\s*\|\s*离线: 2/);
});

test('creates a styled group from Add host, renames it, and unassigns its hosts when deleted', async ({ page }) => {
  await boot(page);
  const nav = page.getByRole('navigation', { name: '主机分组' });
  await page.getByRole('button', { name: '添加主机', exact: true }).click();
  const hostEditor = page.getByRole('dialog', { name: 'Add host' });
  await hostEditor.getByLabel('主机别名', { exact: true }).fill('db-1');
  await hostEditor.getByLabel('Hostname / IP').fill('db-1.example.com');
  await hostEditor.getByRole('button', { name: '新建分组' }).click();
  const create = page.getByRole('dialog', { name: '新建分组' });
  await create.getByLabel('分组名称').fill('数据库');
  await create.getByRole('button', { name: '存储', exact: true }).click();
  await create.getByRole('button', { name: '紫色', exact: true }).click();
  await create.getByRole('button', { name: '保存分组' }).click();
  await expect(create).toHaveCount(0);
  await expect(hostEditor.getByLabel('主机别名', { exact: true })).toHaveValue('db-1');
  await expect(hostEditor.getByRole('option', { name: '数据库' })).toHaveJSProperty('selected', true);
  await hostEditor.getByRole('button', { name: 'Add host' }).click();
  await expect(hostEditor).toHaveCount(0);
  await nav.getByRole('button', { name: '数据库', exact: true }).click();
  await expect(page.locator('[data-card]')).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Move db-1' })).toBeVisible();

  await page.getByRole('button', { name: '添加主机', exact: true }).click();
  await expect(hostEditor.getByRole('option', { name: '数据库' })).toHaveJSProperty('selected', true);
  await hostEditor.getByRole('button', { name: 'Cancel' }).click();
  await nav.getByRole('button', { name: '管理分组' }).click();
  const manager = page.getByRole('dialog', { name: '管理分组' });
  await manager.getByRole('button', { name: '编辑分组 数据库' }).click();
  const edit = page.getByRole('dialog', { name: '编辑分组' });
  await expect(edit.getByRole('button', { name: '存储', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(edit.getByRole('button', { name: '紫色', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await edit.getByLabel('分组名称').fill('数据库集群');
  await edit.getByRole('button', { name: '保存分组' }).click();
  await manager.getByRole('button', { name: '关闭' }).click();
  const renamed = nav.getByRole('button', { name: '数据库集群', exact: true });
  await expect(renamed).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('[data-card]')).toHaveCount(1);
  await nav.getByRole('button', { name: '管理分组' }).click();
  await manager.getByRole('button', { name: '删除分组 数据库集群' }).click();
  await page.getByRole('dialog', { name: '删除分组' }).getByRole('button', { name: '确认删除分组' }).click();
  await manager.getByRole('button', { name: '关闭' }).click();
  await expect(renamed).toHaveCount(0);
  await expect(nav.getByRole('button', { name: '全部主机', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(nav.getByRole('button', { name: '未分组', exact: true })).toHaveCount(0);
  await expect(page.locator('[data-card]')).toHaveCount(4);
});

test('tests an unsaved host and reports success or failure in the editor', async ({ page }) => {
  await boot(page);

  await page.getByRole('button', { name: '添加主机' }).click();
  const editor = page.getByRole('dialog', { name: 'Add host' });
  await editor.getByLabel('主机别名', { exact: true }).fill('probe-1');
  await editor.getByLabel('Hostname / IP').fill('probe.example.com');

  const testButton = editor.getByRole('button', { name: 'Test Connection' });
  const before = await testButton.boundingBox();
  await testButton.click();
  const success = editor.getByRole('button', { name: 'Success' });
  await expect(success).toBeVisible();
  await expect(success).toHaveText('Success', { exact: true });
  const after = await success.boundingBox();
  expect(before).not.toBeNull();
  expect(after).not.toBeNull();
  expect(after!.width).toBeCloseTo(before!.width, 1);
  expect(after!.x).toBeCloseTo(before!.x, 1);
  await expect(editor).toBeVisible();
  expect(
    await page.evaluate(() => (window as unknown as { __testInputs: unknown[] }).__testInputs)
  ).toEqual([
    expect.objectContaining({ name: 'probe-1', hostname: 'probe.example.com', port: 22 })
  ]);

  await editor.getByLabel('Hostname / IP').fill('changed.example.com');
  await expect(editor.getByRole('button', { name: 'Test Connection' })).toBeVisible();

  await page.evaluate(() => {
    (window as unknown as { __testConnectionError: string }).__testConnectionError =
      'SSH connection failed: Connection refused';
  });
  await editor.getByRole('button', { name: 'Test Connection' }).click();
  await expect(editor.getByText('SSH connection failed: Connection refused')).toBeVisible();
  await expect(editor).toBeVisible();
});

test('hides a failed host and restores it from the hidden-host page', async ({ page }) => {
  await boot(page);
  await page.evaluate(() => {
    (window as unknown as { __fireHostStatus: (name: string, status: unknown) => void }).__fireHostStatus(
      'web-1',
      { kind: 'failed', message: 'SSH connection failed: Connection refused' }
    );
  });

  const card = page.locator('[data-card]').filter({ hasText: 'web-1' });
  await openHostActions(page, 'web-1');
  await expect(card.getByRole('menuitem', { name: '隐藏' })).toBeVisible();
  await card.getByRole('menuitem', { name: '隐藏' }).click();
  await expect(page.locator('[data-card]').filter({ hasText: 'web-1' })).toHaveCount(0);

  await page.getByRole('button', { name: 'Hidden hosts', exact: true }).click();
  await expect(page.getByText('web-1', { exact: true })).toBeVisible();
  await expect(page.getByText('SSH connection failed: Connection refused')).toBeVisible();
  await page.getByRole('button', { name: 'Restore web-1' }).click();

  await page.getByRole('button', { name: 'Dashboard', exact: true }).click();
  await expect(page.getByText('web-1', { exact: true })).toBeVisible();
});

// The 隐藏主机 switch (2026-12-11): on by default. Off hides the sidebar page and the
// card's 隐藏 action, while a host already hidden stays hidden; back on restores both.
test('the hidden-hosts switch hides the page and the hide action, keeping hidden hosts hidden', async ({ page }) => {
  await boot(page);
  await page.evaluate(() => {
    (window as unknown as { __fireHostStatus: (name: string, status: unknown) => void }).__fireHostStatus(
      'web-1',
      { kind: 'failed', message: 'SSH connection failed: Connection refused' }
    );
  });
  const sidebarEntry = page.getByRole('button', { name: 'Hidden hosts', exact: true });
  await expect(sidebarEntry).toBeVisible();
  await selectHostAction(page, 'web-1', '隐藏');
  await expect(page.locator('[data-card]').filter({ hasText: 'web-1' })).toHaveCount(0);

  // The header's 已隐藏 N 台 leads to the page.
  const hiddenButton = page.getByRole('button', { name: /^已隐藏 1 台主机/ });
  await expect(hiddenButton).toHaveText(/已隐藏\s*1\s*台/);
  await hiddenButton.click();
  await expect(page.getByRole('heading', { name: 'Hidden hosts' })).toBeVisible();

  // On the page itself when it is switched off: back to the Dashboard.
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const toggle = page.getByRole('switch', { name: /^(显示「隐藏主机」|Show "Hidden hosts")$/ });
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  await expect(page.getByRole('status').filter({ hasText: /1/ })).toBeVisible();
  await expect(sidebarEntry).toHaveCount(0);
  // Only Dashboard, Snippets and Terminal remain in the sidebar's entries.
  for (const name of ['Dashboard', 'Snippets', 'Terminal']) {
    await expect(page.getByRole('button', { name, exact: true })).toBeVisible();
  }

  await page.getByRole('button', { name: 'Dashboard', exact: true }).click();
  await expect(page.locator('[data-card]').filter({ hasText: 'web-1' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^已隐藏 \d+ 台主机/ })).toHaveCount(0);
  await page.evaluate(() => {
    (window as unknown as { __fireHostStatus: (name: string, status: unknown) => void }).__fireHostStatus(
      'api-1',
      { kind: 'failed', message: 'SSH connection failed: Connection refused' }
    );
  });
  const api = page.locator('[data-card]').filter({ hasText: 'api-1' });
  await openHostActions(page, 'api-1');
  await expect(api.getByRole('menuitem', { name: '隐藏' })).toHaveCount(0);
  await page.keyboard.press('Escape');

  // Back on: the page returns with web-1 still in it.
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await toggle.click();
  await sidebarEntry.click();
  await expect(page.getByText('web-1', { exact: true })).toBeVisible();
});

// The shell follows the interface language (2026-12-11): sidebar, page titles, theme
// toggle, support dialog.
test('the sidebar and shell read in Chinese under the Chinese interface', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('myssh-language', 'zh-CN'));
  await boot(page);
  await expect(page.getByRole('heading', { name: '主机总览' })).toBeVisible();
  for (const name of ['主机总览', '命令片段', '隐藏主机', '终端', '设置']) {
    await expect(page.getByRole('button', { name, exact: true })).toBeVisible();
  }
  await expect(page.getByRole('button', { name: 'Dashboard', exact: true })).toHaveCount(0);
  await expect(page.getByTitle(/^切换到(浅色|深色)主题$/)).toBeVisible();
  await expect(page.getByTitle(/^收起侧边栏/)).toBeVisible();

  await page.getByRole('button', { name: '隐藏主机', exact: true }).click();
  await expect(page.getByRole('heading', { name: '隐藏主机' })).toBeVisible();

  await page.getByTitle('支持 MySSH').click();
  const about = page.getByRole('dialog', { name: '支持 MySSH' });
  await expect(about).toContainText('两件小事能帮它成长');
  await expect(about.getByRole('button', { name: /在 GitHub 上点个 Star/ })).toBeVisible();
  await about.getByRole('button', { name: '关闭', exact: true }).click();
  await expect(about).toHaveCount(0);
});

test('edits a manual host in place', async ({ page }) => {
  await boot(page);

  await selectHostAction(page, 'web-1', '编辑');
  const editor = page.getByRole('dialog', { name: 'Edit host' });
  await expect(editor).toBeVisible();
  await expect(editor.getByRole('button', { name: 'Test Connection' })).toBeVisible();

  const name = editor.getByLabel('主机别名', { exact: true });
  await expect(name).not.toHaveAttribute('readonly', '');
  await name.fill('web-renamed');

  const hostname = editor.getByLabel('Hostname / IP');
  await hostname.fill('web-1b.example.com');
  await editor.getByRole('button', { name: 'Save' }).click();

  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByText('web-1', { exact: true })).toHaveCount(0);
  await expect(page.getByText('web-renamed', { exact: true })).toBeVisible();
  await expect(page.getByText('deploy@web-1b.example.com:22')).toBeVisible();
});

test.describe('on Linux', () => {
  test.use({ userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko)' });

  test('agent forwarding is off until switched on, and stays on', async ({ page }) => {
    await boot(page);

    await selectHostAction(page, 'web-1', '编辑');
    let editor = page.getByRole('dialog', { name: 'Edit host' });
    const agent = editor.getByRole('switch', { name: 'Forward SSH agent' });
    await expect(agent).toHaveAttribute('aria-checked', 'false');
    await agent.click();
    await editor.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);

    await selectHostAction(page, 'web-1', '编辑');
    editor = page.getByRole('dialog', { name: 'Edit host' });
    await expect(editor.getByRole('switch', { name: 'Forward SSH agent' })).toHaveAttribute(
      'aria-checked',
      'true'
    );
  });
});

// The Desktop Chrome device reports a Windows user agent.
test('agent forwarding says it is not on Windows yet', async ({ page }) => {
  await boot(page);

  await selectHostAction(page, 'web-1', '编辑');
  const editor = page.getByRole('dialog', { name: 'Edit host' });
  await expect(editor.getByRole('switch', { name: 'Forward SSH agent' })).toBeDisabled();
  await expect(editor.getByText('Not available on Windows yet.')).toBeVisible();
});

test('deletes a manual host after confirmation', async ({ page }) => {
  await boot(page);
  await expect(page.getByText('web-1', { exact: true })).toBeVisible();

  await selectHostAction(page, 'web-1', '删除');
  const confirm = page.getByRole('dialog', { name: '删除主机' });
  await expect(confirm).toBeVisible();
  await confirm.getByRole('button', { name: '删除', exact: true }).click();

  await expect(page.getByText('web-1', { exact: true })).toHaveCount(0);
});

test('an SSH-config host is adopted by editing it', async ({ page }) => {
  await boot(page);

  // An import has no delete action: it lives in ~/.ssh/config, which this app never writes.
  const card = await openHostActions(page, 'imported');
  await expect(card.getByRole('menuitem', { name: '删除' })).toHaveCount(0);
  await card.getByRole('menuitem', { name: '编辑' }).click();
  const editor = page.getByRole('dialog', { name: 'Edit host' });
  await expect(editor).toBeVisible();
  // The form states what saving does, since the SSH config file itself does not change.
  await expect(editor.getByText(/never written/)).toBeVisible();

  await editor.getByLabel('Hostname / IP').fill('adopted.example.com');
  await editor.getByRole('button', { name: 'Save' }).click();

  // Saved as a manual copy, so its menu now offers delete.
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByText('root@adopted.example.com:22')).toBeVisible();
  await openHostActions(page, 'imported');
  await expect(card.getByRole('menuitem', { name: '删除' })).toBeVisible();
});

test('View options groups hosts under their first tag', async ({ page }) => {
  await boot(page);
  const trigger = page.getByRole('button', { name: '视图选项' });
  const dot = trigger.locator('span.bg-primary');
  await expect(dot).toHaveCount(0);

  await trigger.focus();
  await page.keyboard.press('Enter');
  const panel = page.getByRole('dialog', { name: '视图选项' });
  // Opaque: with no scrim, cards behind must not show through where blur isn't drawn.
  expect(await panel.evaluate((el) => getComputedStyle(el).backgroundColor)).toMatch(/^rgb\(/);
  const grouping = panel.getByRole('switch', { name: '按标签分组' });
  await expect(grouping).toBeFocused();
  await page.keyboard.press('Space');
  await expect(grouping).toHaveAttribute('aria-checked', 'true');
  await expect(dot).toHaveCount(1);

  // api-1 is tagged "prod, api": one card, under its first tag only.
  const prod = page.getByRole('region', { name: 'prod 主机' });
  await expect(prod.getByText('api-1', { exact: true })).toBeVisible();
  await expect(prod.getByText('web-1', { exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'api 主机' })).toHaveCount(0);
  await expect(page.getByText('api-1', { exact: true })).toHaveCount(1);
  const tagSections = page.getByRole('region', { name: / 主机$/ });
  await expect(tagSections.getByRole('heading', { level: 2 })).toHaveText([/prod/, /无标签/]);

  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await expect(trigger).toBeFocused();

  // A press outside closes it too.
  await trigger.click();
  await expect(panel).toBeVisible();
  await page.getByRole('heading', { name: 'Dashboard' }).click();
  await expect(panel).toHaveCount(0);

  // `g` switches grouping back off.
  await page.keyboard.press('g');
  await expect(prod).toHaveCount(0);
  await expect(dot).toHaveCount(0);
});

test('folded sections stay folded across navigation and reload', async ({ page }) => {
  await boot(page);
  await page.keyboard.press('g');
  const header = () =>
    page.getByRole('region', { name: 'prod 主机' }).getByRole('button', { name: /^prod/ });

  await header().click();
  await expect(header()).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByText('web-1', { exact: true })).toBeHidden();
  await expect(page.getByText('imported', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Snippets', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Snippets' })).toBeVisible();
  await page.getByRole('button', { name: 'Dashboard', exact: true }).click();
  await expect(header()).toHaveAttribute('aria-expanded', 'false');

  await page.reload();
  await expect(header()).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByText('web-1', { exact: true })).toBeHidden();

  // A search shows matches inside a folded section, and the fold returns once it clears.
  const search = page.getByRole('textbox', { name: '搜索主机' });
  await search.fill('web');
  await expect(page.getByText('web-1', { exact: true })).toBeVisible();
  await expect(header()).toBeDisabled();
  await search.press('Escape');
  await expect(page.getByText('web-1', { exact: true })).toBeHidden();

  await header().focus();
  await page.keyboard.press('Enter');
  await expect(header()).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByText('web-1', { exact: true })).toBeVisible();
});

test('a host with a repeated tag renders once', async ({ page }) => {
  const errors: Error[] = [];
  page.on('pageerror', (e) => errors.push(e));
  await boot(page);

  await selectHostAction(page, 'web-1', '编辑');
  const editor = page.getByRole('dialog', { name: 'Edit host' });
  await expect(editor.getByText('The first tag groups the host on the dashboard.')).toBeVisible();
  await editor.getByLabel('Tags').fill('prod, prod');
  await editor.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await page.keyboard.press('g');
  const prod = page.getByRole('region', { name: 'prod 主机' });
  await expect(prod.getByText('web-1', { exact: true })).toHaveCount(1);
  await expect(prod.getByText('api-1', { exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});

test('g is ignored under a modal and while typing', async ({ page }) => {
  await boot(page);
  const grouped = page.getByRole('region', { name: '无标签 主机' });

  // The Support dialog is not the dashboard's own: g must not regroup the grid behind it.
  await page.getByRole('button', { name: 'Support MySSH' }).click();
  await expect(page.getByRole('dialog', { name: 'Support MySSH' })).toBeVisible();
  await page.keyboard.press('g');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);

  // Nor behind the command palette, even with focus off its input.
  await page.keyboard.press('Control+k');
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  await palette.getByText('esc close').click();
  await page.keyboard.press('g');
  await expect(grouped).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(palette).toHaveCount(0);

  await page.getByRole('textbox', { name: '搜索主机' }).press('g');
  await expect(page.getByRole('textbox', { name: '搜索主机' })).toHaveValue('g');
  await expect(grouped).toHaveCount(0);

  // Away from both, the same key groups.
  await page.getByRole('textbox', { name: '搜索主机' }).press('Escape');
  await page.keyboard.press('g');
  await expect(grouped).toBeVisible();
});

// Card order as the name buttons identify it, top-left to bottom-right.
async function cardOrder(page: Page): Promise<string[]> {
  const grips = page.getByRole('button', { name: /^Move / });
  return (await grips.evaluateAll((els) => els.map((el) => el.getAttribute('aria-label') ?? ''))).map(
    (label) => label.slice('Move '.length)
  );
}

// Drags a card by its name onto the left half of another card, in small steps.
async function dragOnto(page: Page, host: string, onto: string): Promise<void> {
  await page.getByText(host, { exact: true }).hover();
  const grip = await page.getByRole('button', { name: `Move ${host}` }).boundingBox();
  const target = await page.getByText(onto, { exact: true }).boundingBox();
  if (!grip || !target) throw new Error('card not on screen');
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(target.x + 2, target.y + target.height / 2, { steps: 12 });
  await page.mouse.up();
}

test('View options sorts by name and status with the arrow keys', async ({ page }) => {
  await boot(page);
  await expect.poll(() => cardOrder(page)).toEqual(['web-1', 'imported', 'api-1']);

  await page.getByRole('button', { name: '视图选项' }).click();
  const sort = page.getByRole('radiogroup', { name: '排序' });
  await expect(sort.getByRole('radio', { name: '自定义' })).toHaveAttribute('aria-checked', 'true');
  await sort.getByRole('radio', { name: '自定义' }).focus();
  await page.keyboard.press('ArrowRight');
  const byName = sort.getByRole('radio', { name: '名称' });
  await expect(byName).toHaveAttribute('aria-checked', 'true');
  await expect(byName).toBeFocused();
  await expect.poll(() => cardOrder(page)).toEqual(['api-1', 'imported', 'web-1']);

  await page.keyboard.press('ArrowRight');
  await expect(sort.getByRole('radio', { name: '状态' })).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('ArrowRight');
  await expect(sort.getByRole('radio', { name: '自定义' })).toHaveAttribute('aria-checked', 'true');

  await byName.click();
  await page.reload();
  await expect.poll(() => cardOrder(page)).toEqual(['api-1', 'imported', 'web-1']);
});

test('dragging a card by its name reorders the grid and persists', async ({ page }) => {
  await boot(page);
  await dragOnto(page, 'api-1', 'web-1');
  await expect.poll(() => cardOrder(page)).toEqual(['api-1', 'web-1', 'imported']);
  await expect(page.locator('[aria-live="polite"]', { hasText: 'api-1 moved to position 1 of 3' })).toHaveCount(1);

  await page.reload();
  await expect.poll(() => cardOrder(page)).toEqual(['api-1', 'web-1', 'imported']);

  // Escape mid-drag, or a release outside the grid, changes nothing.
  const grip = await page.getByRole('button', { name: 'Move imported' }).boundingBox();
  if (!grip) throw new Error('grip not on screen');
  await page.mouse.move(grip.x + 5, grip.y + 5);
  await page.mouse.down();
  await page.mouse.move(grip.x - 300, grip.y + 5, { steps: 8 });
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await page.mouse.move(grip.x + 5, grip.y + 5);
  await page.mouse.down();
  await page.mouse.move(grip.x + 5, 10, { steps: 8 });
  await page.mouse.up();
  await expect.poll(() => cardOrder(page)).toEqual(['api-1', 'web-1', 'imported']);
});

test('a drag while sorted by name starts from the name order', async ({ page }) => {
  await boot(page);
  const options = page.getByRole('button', { name: '视图选项' });
  await options.click();
  await page.getByRole('radio', { name: '名称' }).click();
  await page.keyboard.press('Escape');
  await expect.poll(() => cardOrder(page)).toEqual(['api-1', 'imported', 'web-1']);

  // A cancelled drag leaves the sort as it was.
  const grip = await page.getByRole('button', { name: 'Move web-1' }).boundingBox();
  if (!grip) throw new Error('grip not on screen');
  await page.mouse.move(grip.x + 5, grip.y + 5);
  await page.mouse.down();
  await page.mouse.move(grip.x - 300, grip.y + 5, { steps: 8 });
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await options.click();
  await expect(page.getByRole('radio', { name: '名称' })).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('Escape');

  await dragOnto(page, 'web-1', 'imported');
  await expect.poll(() => cardOrder(page)).toEqual(['api-1', 'web-1', 'imported']);
  await options.click();
  await expect(page.getByRole('radio', { name: '自定义' })).toHaveAttribute('aria-checked', 'true');
});

test('the name button moves a card with the keyboard, within its section when grouped', async ({ page }) => {
  await boot(page);
  const grip = page.getByRole('button', { name: 'Move web-1' });
  await grip.focus();
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => cardOrder(page)).toEqual(['imported', 'web-1', 'api-1']);
  await expect(grip).toBeFocused();
  await expect(page.locator('[aria-live="polite"]')).toHaveText('web-1 moved to position 2 of 3');
  await page.keyboard.press('End');
  await expect.poll(() => cardOrder(page)).toEqual(['imported', 'api-1', 'web-1']);
  await page.keyboard.press('Home');
  await expect.poll(() => cardOrder(page)).toEqual(['web-1', 'imported', 'api-1']);
  await expect(grip).toBeFocused();

  // Grouped, prod holds web-1 and api-1: End moves web-1 to the end of prod only. The
  // regroup rebuilds the cards but keeps focus on the same grip.
  await page.keyboard.press('g');
  await expect.poll(() => cardOrder(page)).toEqual(['web-1', 'api-1', 'imported']);
  await expect(page.getByRole('button', { name: 'Move web-1' })).toBeFocused();
  await page.keyboard.press('End');
  await expect.poll(() => cardOrder(page)).toEqual(['api-1', 'web-1', 'imported']);
  await expect(page.locator('[aria-live="polite"]')).toHaveText('web-1 moved to position 2 of 2');

  // A drag into another section is outside the run, so it does nothing.
  await dragOnto(page, 'web-1', 'imported');
  await expect.poll(() => cardOrder(page)).toEqual(['api-1', 'web-1', 'imported']);
});

test('holding a drag past the bottom edge scrolls and drops at the end', async ({ page }) => {
  await page.setViewportSize({ width: 600, height: 560 });
  await boot(page);
  await page.getByText('web-1', { exact: true }).hover();
  const grip = await page.getByRole('button', { name: 'Move web-1' }).boundingBox();
  if (!grip) throw new Error('grip not on screen');
  await page.mouse.move(grip.x + 5, grip.y + 5);
  await page.mouse.down();
  // The very bottom row of the window sits below the scrolling grid.
  await page.mouse.move(grip.x + 5, 559, { steps: 10 });
  const marker = page.locator('.pointer-events-none.fixed.bg-primary');
  await expect(marker).toBeVisible();
  // Let the auto-scroll run to the end of the grid.
  const scrolled = () =>
    page.evaluate(() => {
      let p = document.querySelector('[data-cards]')?.parentElement;
      while (p && !/auto|scroll/.test(getComputedStyle(p).overflowY)) p = p.parentElement;
      return p?.scrollTop ?? 0;
    });
  await expect
    .poll(async () => {
      const before = await scrolled();
      await page.waitForTimeout(150);
      return before > 0 && (await scrolled()) === before;
    })
    .toBe(true);
  await page.mouse.up();
  await expect.poll(() => cardOrder(page)).toEqual(['imported', 'api-1', 'web-1']);
});

test('same-named hosts keep their places while a drag starts', async ({ page }) => {
  const twin = HOSTS[1];
  await boot(page, [
    { ...twin, name: 'dup', hostname: 'dup-a.example.com' },
    { ...twin, name: 'x', hostname: 'x.example.com' },
    { ...twin, name: 'dup', hostname: 'dup-b.example.com' }
  ]);
  const addresses = () =>
    page.getByText(/^root@.*:22$/).evaluateAll((els) => els.map((el) => el.textContent?.trim()));
  const before = ['root@dup-a.example.com:22', 'root@x.example.com:22', 'root@dup-b.example.com:22'];
  await expect.poll(addresses).toEqual(before);

  await page.getByText('x', { exact: true }).hover();
  const grip = await page.getByRole('button', { name: 'Move x' }).boundingBox();
  if (!grip) throw new Error('grip not on screen');
  await page.mouse.move(grip.x + 5, grip.y + 5);
  await page.mouse.down();
  await page.mouse.move(grip.x + 15, grip.y + 5, { steps: 3 });
  await expect(page.locator('[data-card].z-20')).toHaveCount(1);
  expect(await addresses()).toEqual(before);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect.poll(addresses).toEqual(before);
});

test('moving one of two same-named hosts moves just that card', async ({ page }) => {
  const twin = HOSTS[1];
  await boot(page, [
    { ...twin, name: 'dup', hostname: 'dup-a.example.com', tags: ['web'] },
    { ...twin, name: 'x', hostname: 'x.example.com', tags: ['web'] },
    { ...twin, name: 'dup', hostname: 'dup-b.example.com', tags: ['web'] },
    { ...twin, name: 'y', hostname: 'y.example.com' },
    { ...twin, name: 'dup', hostname: 'dup-c.example.com' }
  ]);
  const addresses = () =>
    page
      .getByText(/^root@.*:22$/)
      .evaluateAll((els) => els.map((el) => el.textContent?.trim().replace(/^root@|\.example\.com:22$/g, '')));
  const card = (hostname: string) => page.locator('[data-card]', { hasText: hostname });

  // Drag dup-b onto the left half of dup-a.
  await card('dup-b.example.com').hover();
  const grip = await card('dup-b.example.com').getByRole('button', { name: 'Move dup' }).boundingBox();
  const target = await card('dup-a.example.com').boundingBox();
  if (!grip || !target) throw new Error('card not on screen');
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(target.x + 2, target.y + target.height / 2, { steps: 12 });
  await page.mouse.up();
  await expect.poll(addresses).toEqual(['dup-b', 'dup-a', 'x', 'y', 'dup-c']);

  // Grouped, moving the untagged dup leaves its namesakes under web where they are.
  await page.keyboard.press('g');
  await card('dup-c.example.com').getByRole('button', { name: 'Move dup' }).focus();
  await page.keyboard.press('Home');
  await expect.poll(addresses).toEqual(['dup-b', 'dup-a', 'x', 'dup-c', 'y']);

  await page.reload();
  await expect.poll(addresses).toEqual(['dup-b', 'dup-a', 'x', 'dup-c', 'y']);
});

test('rejects a new host whose name already exists', async ({ page }) => {
  await boot(page);

  await page.getByRole('button', { name: '添加主机' }).click();
  const editor = page.getByRole('dialog', { name: 'Add host' });
  await editor.getByLabel('主机别名', { exact: true }).fill('web-1');
  await editor.getByLabel('Hostname / IP').fill('dupe.example.com');
  await editor.getByRole('button', { name: 'Add host' }).click();

  // The editor stays open with an inline error rather than clobbering the existing host.
  await expect(editor).toBeVisible();
  await expect(editor.getByText('A host named "web-1" already exists')).toBeVisible();
});

test('a card copies its address and sets its group and tags from "+"', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await boot(page, HOSTS, [{ id: 'db', name: '数据库', icon: 'disk', color: 'green' }]);
  const card = page.locator('[data-card]').filter({ has: page.getByTitle('web-1', { exact: true }) });
  await expect(card.getByText('未分组')).toBeVisible();
  await expect(card.getByText('prod', { exact: true })).toBeVisible();

  await card.getByRole('button', { name: '复制 web-1 的地址' }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('deploy@web-1.example.com:22');

  await card.getByRole('button', { name: '设置 web-1 的分组和标签' }).click();
  const pop = page.getByRole('dialog', { name: '设置 web-1 的分组和标签' });
  await pop.getByRole('radio', { name: '数据库' }).click();
  const tag = pop.getByRole('textbox', { name: '添加标签' });
  await tag.fill('core');
  await tag.press('Enter');
  await pop.getByRole('button', { name: '完成' }).click();

  await expect(pop).toHaveCount(0);
  await expect(card.getByLabel('分组 数据库')).toBeVisible();
  await expect(card.getByText('core', { exact: true })).toBeVisible();
  await expect(card.getByText('未分组')).toHaveCount(0);
});

test('a card has quick connect alone, and no quick-command button', async ({ page }) => {
  await boot(page);
  const card = page.locator('[data-card]').filter({ has: page.getByTitle('web-1', { exact: true }) });
  await expect(card.getByRole('button', { name: '快速连接 web-1' })).toBeVisible();
  await expect(card.getByRole('button', { name: /快捷指令/ })).toHaveCount(0);
});

test('the header counts hosts and shows search, filter, refresh and Add host', async ({ page }) => {
  await boot(page);
  await expect(page.getByLabel('主机统计')).toContainText('全部主机: 3');
  await expect(page.getByLabel('主机统计')).toContainText('离线: 3');
  const search = page.getByRole('textbox', { name: '搜索主机' });
  await search.fill('api');
  await expect(page.locator('[data-card]')).toHaveCount(1);
  await search.press('Escape');
  await expect(search).toHaveValue('');
  await expect(page.getByRole('button', { name: '视图选项' })).toBeVisible();
  await expect(page.getByRole('button', { name: '刷新' })).toBeVisible();
  await expect(page.getByRole('button', { name: '添加主机', exact: true })).toBeVisible();
});

test('switches between Card, Icon, and List views, persists layout, and uses click-select + right-click menu in Icon view', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await boot(page);

  const switcher = page.getByRole('radiogroup', { name: '视图模式' });
  await expect(switcher.getByRole('radio', { name: '卡片视图' })).toHaveAttribute('aria-checked', 'true');
  const fluidPill = switcher.locator('[data-fluid-pill]');
  await expect(fluidPill).toBeVisible();
  const cardPillTransform = await fluidPill.evaluate((el) => getComputedStyle(el).transform);

  // Switch to Icon view: fluid pill glides right, click selects without connecting, right-click opens full menu.
  await switcher.getByRole('radio', { name: '图标视图' }).click();
  await expect(switcher.getByRole('radio', { name: '图标视图' })).toHaveAttribute('aria-checked', 'true');
  await expect
    .poll(() => fluidPill.evaluate((el) => getComputedStyle(el).transform))
    .not.toBe(cardPillTransform);
  const slider = page.getByRole('slider', { name: '图标缩放' });
  await expect(slider).toBeVisible();
  await expect(slider).toHaveAttribute('aria-valuenow', '45');

  // Liquid slider: step button & direct track click update value and floating numeric bubble in sync.
  await page.getByRole('button', { name: '放大图标' }).click();
  await expect(slider).toHaveAttribute('aria-valuenow', '60');
  await expect(slider.locator('[data-liquid-bubble]')).toHaveText('60');
  const sliderBox = await slider.boundingBox();
  if (!sliderBox) throw new Error('LiquidSlider missing');
  await page.mouse.click(sliderBox.x + sliderBox.width * 0.85, sliderBox.y + sliderBox.height / 2);
  await expect
    .poll(async () => Number(await slider.getAttribute('aria-valuenow')))
    .toBeGreaterThanOrEqual(75);

  const webTile = page.locator('[data-card] button[data-grip]', { hasText: 'web-1' });
  await webTile.click();
  await expect(webTile).toHaveAttribute('aria-pressed', 'true');
  // Single-click must stay on the dashboard (not spawn a terminal session).
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();

  await webTile.click({ button: 'right' });
  const menu = page.getByRole('menu', { name: 'web-1 操作' });
  await expect(menu).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: '快速连接 web-1' })).toBeVisible();
  await menu.getByRole('menuitem', { name: '复制 web-1 的地址' }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('deploy@web-1.example.com:22');
  await expect(menu).toHaveCount(0);

  // Right-click -> Edit opens the host editor cleanly from Icon view.
  await webTile.click({ button: 'right' });
  await page.getByRole('menu', { name: 'web-1 操作' }).getByRole('menuitem', { name: '编辑' }).click();
  const editDialog = page.getByRole('dialog', { name: 'Edit host' });
  await expect(editDialog).toBeVisible();
  await editDialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(editDialog).toHaveCount(0);

  // Switch to List view: sortable column headers and zebra rows persist across reload.
  await switcher.getByRole('radio', { name: '列表视图' }).click();
  await expect(slider).toHaveCount(0);
  const grid = page.getByRole('grid', { name: '主机列表' });
  await expect(grid).toBeVisible();

  const nameHeader = grid.getByRole('columnheader', { name: '名称' });
  await nameHeader.getByRole('button', { name: '名称' }).click();
  await expect(nameHeader).toHaveAttribute('aria-sort', 'ascending');
  const rowNames = () => grid.locator('[data-card] button[data-grip]').allTextContents();
  await expect.poll(rowNames).toEqual(['api-1', 'imported', 'web-1']);

  await nameHeader.getByRole('button', { name: '名称' }).click();
  await expect(nameHeader).toHaveAttribute('aria-sort', 'descending');
  await expect.poll(rowNames).toEqual(['web-1', 'imported', 'api-1']);

  await page.reload();
  await expect(switcher.getByRole('radio', { name: '列表视图' })).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByRole('grid', { name: '主机列表' })).toBeVisible();

  // Keyboard hotkey `1` returns to Card view.
  await page.keyboard.press('1');
  await expect(switcher.getByRole('radio', { name: '卡片视图' })).toHaveAttribute('aria-checked', 'true');
});

test('keeps the two-row header aligned without stair-step wrapping across narrow and wide viewports', async ({ page }) => {
  await boot(page);

  for (const width of [880, 1180]) {
    await page.setViewportSize({ width, height: 640 });
    const [titleBox, importBox, addBox, switcherBox, filterBox, refreshBox] = await Promise.all([
      page.getByRole('heading', { name: 'Dashboard' }).boundingBox(),
      page.getByRole('button', { name: '导入' }).boundingBox(),
      page.getByRole('button', { name: '添加主机', exact: true }).boundingBox(),
      page.getByRole('radiogroup', { name: '视图模式' }).boundingBox(),
      page.getByRole('button', { name: '视图选项' }).boundingBox(),
      page.getByRole('button', { name: '刷新' }).boundingBox()
    ]);
    if (!titleBox || !importBox || !addBox || !switcherBox || !filterBox || !refreshBox) {
      throw new Error(`Missing header control at width ${width}`);
    }
    // Row 1: Title, Import, and Add Host stay aligned on the top row.
    expect(Math.abs(importBox.y - addBox.y)).toBeLessThanOrEqual(2);
    expect(addBox.y).toBeLessThan(switcherBox.y);
    // Row 2: View Switcher, Filter, and Refresh stay aligned on one single toolbar row.
    expect(Math.abs(switcherBox.y - filterBox.y)).toBeLessThanOrEqual(2);
    expect(Math.abs(filterBox.y - refreshBox.y)).toBeLessThanOrEqual(2);
  }
});
