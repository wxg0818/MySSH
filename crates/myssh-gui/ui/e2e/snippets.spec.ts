import { expect, test, type Page } from '@playwright/test';

// Snippets CRUD + execute-on-host (tech-gui.md §2.2). e2e runs against the static
// SPA; Tauri is absent, so we stub `__TAURI_INTERNALS__` at the boundary (§6.4). The
// stub is stateful: save/delete mutate an in-memory list that `list_snippets` reads
// back (so CRUD round-trips are observable), and `execute_snippet` delivers a
// `snippet-result` event per host through the same listener the app registers.
const HOSTS = [
  { name: 'web-1', hostname: 'web-1.example.com', user: 'deploy', port: 22, tags: ['prod'], source: 'manual', hasKey: true, localForwards: [], tunnelAutostart: false, forwardAgent: false },
  { name: 'db-1', hostname: 'db-1.example.com', user: 'root', port: 22, tags: [], source: 'manual', hasKey: false, localForwards: [], tunnelAutostart: false, forwardAgent: false }
];

const SNIPPETS = [
  { name: 'uptime', command: 'uptime -p', scope: 'global' },
  { name: 'restart-web', command: 'systemctl restart {{service}}', scope: 'global', params: ['service'] }
];

// Built-in templates as `list_snippet_templates` returns them.
const TEMPLATES = [
  {
    key: 'builtin:log.errors',
    category: 'logs',
    name: '本次启动的错误日志',
    nameEn: 'Errors since boot',
    description: '优先级 err 及以上',
    descriptionEn: 'Priority err and above',
    command: 'journalctl -p err -b -n {{lines}} --no-pager 2>&1',
    params: [{ name: 'lines', label: '行数', labelEn: 'Lines', default: '100' }],
    mutating: false,
    runMode: 'exec'
  },
  {
    key: 'builtin:svc.restart',
    category: 'service',
    name: '重启服务',
    nameEn: 'Restart service',
    description: 'systemctl restart',
    descriptionEn: 'systemctl restart',
    command: 'systemctl restart {{service}} 2>&1',
    params: [{ name: 'service', label: '服务名', labelEn: 'Service', default: null }],
    mutating: true,
    runMode: 'exec'
  },
  {
    key: 'builtin:ctr.follow',
    category: 'container',
    name: '容器滚动日志',
    nameEn: 'Follow container logs',
    description: '持续输出最新日志，Ctrl+C 结束',
    descriptionEn: 'Keeps printing new lines; Ctrl+C stops it',
    command: 'docker logs -f --tail {{lines}} {{container}}',
    params: [
      { name: 'lines', label: '行数', labelEn: 'Lines', default: '500' },
      { name: 'container', label: '容器名或 ID', labelEn: 'Container name or ID', default: null }
    ],
    mutating: false,
    runMode: 'terminal'
  }
];

async function boot(
  page: Page,
  snippetsFixture: Array<Record<string, unknown>> = SNIPPETS,
  hostsFixture = HOSTS,
  lang?: 'zh-CN',
  { groups = [] }: { groups?: unknown[] } = {}
): Promise<void> {
  // The interface follows the system language; Playwright's is en-US. A test that
  // wants the Chinese interface seeds the saved preference before the app boots.
  if (lang) await page.addInitScript((l) => localStorage.setItem('myssh-language', l), lang);
  await page.addInitScript(
    ({ hosts, snippets, templates, groups }) => {
      let cbid = 0;
      const listeners: Record<string, number[]> = {};
      const state: { snippets: Array<Record<string, unknown>> } = { snippets: [...snippets] };
      const win = window as unknown as Record<string, unknown>;
      // What reached the backend, for the test to read back.
      win.__savedSnippets = () => state.snippets;
      const executed: unknown[] = [];
      const rendered: unknown[] = [];
      const tpls = [...templates];
      win.__executed = executed;
      win.__rendered = rendered;

      function fire(event: string, payload: unknown): void {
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
            case 'list_snippets':
              // Return a fresh copy, as the real `list_snippets` (a freshly collected
              // Vec) does — a live-mutated reference wouldn't re-trigger the store.
              return Promise.resolve([...state.snippets]);
            case 'list_snippet_templates':
              return Promise.resolve([...tpls]);
            case 'list_host_groups':
              return Promise.resolve(groups);
            case 'save_snippet': {
              const s = args.snippet as { name: string };
              const i = state.snippets.findIndex((x) => (x as { name: string }).name === s.name);
              if (i >= 0) state.snippets[i] = s;
              else state.snippets.push(s);
              return Promise.resolve(null);
            }
            case 'delete_snippet':
              state.snippets = state.snippets.filter((x) => (x as { name: string }).name !== args.name);
              return Promise.resolve(null);
            case 'render_snippet_template': {
              rendered.push(args);
              const values = args.params as Record<string, string>;
              return Promise.resolve(
                `docker logs -f --tail '${values.lines}' '${values.container}'`
              );
            }
            case 'execute_snippet': {
              const { snippetName, hostNames } = args as { snippetName: string; hostNames: string[] };
              executed.push(args);
              setTimeout(() => {
                for (const hostName of hostNames) {
                  fire('snippet-result', { hostName, snippetName, ok: true, output: `output from ${hostName}` });
                }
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
        }
      };
    },
    { hosts: hostsFixture, snippets: snippetsFixture, templates: TEMPLATES, groups }
  );
  await page.goto('/');
  // The dashboard header total confirms the app booted and `list_hosts` resolved.
  await expect(page.getByLabel('主机统计')).toContainText(`全部主机: ${hostsFixture.length}`);
  await page.getByRole('button', { name: lang ? '命令片段' : 'Snippets', exact: true }).click();
  // The Snippets screen loads its list on mount.
  await expect(page.getByRole('heading', { name: lang ? '我的片段' : 'Snippets' })).toBeVisible();
}

test('lists the saved snippets', async ({ page }) => {
  await boot(page);
  await expect(page.getByText('uptime', { exact: true })).toBeVisible();
  await expect(page.getByText('systemctl restart {{service}}')).toBeVisible();
});

test('executes a snippet on a chosen host and shows the per-host result', async ({ page }) => {
  await boot(page);

  await page.getByRole('button', { name: 'Run uptime' }).click();
  const runner = page.getByRole('dialog', { name: 'Run snippet' });
  await expect(runner).toBeVisible();

  await runner.getByRole('checkbox', { name: 'web-1' }).click();
  await runner.getByRole('button', { name: /Run on 1 host/ }).click();

  const results = page.getByRole('dialog', { name: 'Snippet results' });
  await expect(results).toBeVisible();
  await expect(results.getByText('web-1', { exact: true })).toBeVisible();
  await expect(results.getByText('output from web-1')).toBeVisible();
});

test('prompts for declared params before executing', async ({ page }) => {
  await boot(page);

  await page.getByRole('button', { name: 'Run restart-web' }).click();
  const runner = page.getByRole('dialog', { name: 'Run snippet' });
  await expect(runner).toBeVisible();

  // The declared param is prompted for.
  const param = runner.getByRole('textbox');
  await expect(param).toBeVisible();
  await param.fill('nginx');

  await runner.getByRole('checkbox', { name: 'db-1' }).click();
  await runner.getByRole('button', { name: /Run on 1 host/ }).click();

  const results = page.getByRole('dialog', { name: 'Snippet results' });
  await expect(results.getByText('output from db-1')).toBeVisible();
});

test('adds a snippet and it appears in the list', async ({ page }) => {
  await boot(page);

  await page.getByRole('button', { name: 'New snippet' }).click();
  const editor = page.getByRole('dialog', { name: 'New snippet' });
  await expect(editor).toBeVisible();

  await editor.getByLabel('Name', { exact: true }).fill('greet');
  await editor.getByLabel('Command', { exact: true }).fill('echo hi');
  await editor.getByRole('button', { name: 'Add snippet' }).click();

  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByText('greet', { exact: true })).toBeVisible();
});

test('deletes a snippet after confirmation', async ({ page }) => {
  await boot(page);
  await expect(page.getByText('uptime', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Delete uptime' }).click();
  const confirm = page.getByRole('dialog', { name: 'Delete snippet' });
  await expect(confirm).toBeVisible();
  await confirm.getByRole('button', { name: 'Delete', exact: true }).click();

  await expect(page.getByText('uptime', { exact: true })).toHaveCount(0);
});

test('rejects a new snippet whose name already exists', async ({ page }) => {
  await boot(page);

  await page.getByRole('button', { name: 'New snippet' }).click();
  const editor = page.getByRole('dialog', { name: 'New snippet' });
  await editor.getByLabel('Name', { exact: true }).fill('uptime');
  await editor.getByLabel('Command', { exact: true }).fill('whoami');
  await editor.getByRole('button', { name: 'Add snippet' }).click();

  // The editor stays open with an inline error rather than clobbering the existing one.
  await expect(editor).toBeVisible();
  await expect(editor.getByText('A snippet named "uptime" already exists')).toBeVisible();
});

test('renders duplicate-named snippets without crashing (core never dedups names)', async ({
  page
}) => {
  await boot(page, [
    { name: 'deploy', command: 'git pull', scope: 'global' },
    { name: 'deploy', command: 'systemctl restart app', scope: 'global' }
  ]);

  // A name-keyed each would throw and blank the screen; both rows must render.
  await expect(page.getByText('git pull')).toBeVisible();
  await expect(page.getByText('systemctl restart app')).toBeVisible();
});

test('renders a snippet with a repeated tag (nothing dedups tags)', async ({ page }) => {
  await boot(page, [{ name: 'backup', command: 'pg_dump app', scope: 'global', tags: ['db', 'db'] }]);

  await expect(page.getByText('pg_dump app')).toBeVisible();
  await expect(page.getByText('db', { exact: true })).toHaveCount(2);
});

test('lists a shared host name once in the runner, as the host a run uses', async ({ page }) => {
  const twin = { ...HOSTS[0], hostname: 'web-1b.example.com', user: 'admin' };
  await boot(page, SNIPPETS, [...HOSTS, twin]);

  await page.getByRole('button', { name: 'Run uptime' }).click();
  const runner = page.getByRole('dialog', { name: 'Run snippet' });
  const web = runner.getByRole('checkbox', { name: 'web-1' });
  await expect(web).toHaveCount(1);
  await expect(web).toContainText('deploy@web-1.example.com');
  await web.click();
  await expect(web).toHaveAttribute('aria-checked', 'true');
  await expect(runner.getByText('Run on 1 of 2')).toBeVisible();
});

test('runs a built-in template with its default parameter filled in', async ({ page }) => {
  await boot(page, SNIPPETS, HOSTS, 'zh-CN');
  await page.getByRole('button', { name: /日志排查/ }).click();
  await page.getByRole('button', { name: '运行 本次启动的错误日志' }).click();
  const runner = page.getByRole('dialog', { name: '运行片段' });
  await expect(runner.getByRole('textbox')).toHaveValue('100');

  await runner.getByRole('checkbox', { name: 'web-1' }).click();
  await runner.getByRole('button', { name: '在 1 台主机上运行' }).click();

  // The panel names the template, though the run is keyed by `builtin:log.errors`.
  const results = page.getByRole('dialog', { name: '运行结果' });
  await expect(results.getByText('运行结果 — “本次启动的错误日志”')).toBeVisible();
  await expect(results.getByText('output from web-1')).toBeVisible();
});

test('a host-changing template warns, and runs only once its value is given', async ({ page }) => {
  await boot(page, SNIPPETS, HOSTS, 'zh-CN');
  await page.getByRole('button', { name: /服务管理/ }).click();
  await page.getByRole('button', { name: '运行 重启服务' }).click();
  const runner = page.getByRole('dialog', { name: '运行片段' });
  await expect(runner.getByText(/会修改主机状态/)).toBeVisible();

  await runner.getByRole('checkbox', { name: 'web-1' }).click();
  const run = runner.getByRole('button', { name: '在 1 台主机上运行' });
  await expect(run).toBeDisabled();
  await runner.getByRole('textbox').fill('nginx');
  await expect(run).toBeEnabled();
});

test('copies a template into an editable snippet of my own', async ({ page }) => {
  await boot(page, SNIPPETS, HOSTS, 'zh-CN');
  await page.getByRole('button', { name: /服务管理/ }).click();
  await page.getByRole('button', { name: '复制 重启服务 为我的片段' }).click();
  const editor = page.getByRole('dialog', { name: '新建片段' });
  await expect(editor.getByLabel('名称', { exact: true })).toHaveValue('重启服务');
  await editor.getByRole('button', { name: '添加片段' }).click();

  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: '我的片段' })).toBeVisible();
  await expect(page.getByText('重启服务', { exact: true })).toBeVisible();
});

test('templates show in English under the English interface', async ({ page }) => {
  await boot(page);
  await page.getByRole('button', { name: /Services/ }).click();
  await expect(page.getByRole('heading', { name: 'Services' })).toBeVisible();
  await expect(page.getByText('Restart service', { exact: true })).toBeVisible();
  await expect(page.getByText('Changes the host')).toBeVisible();
  await expect(page.getByText('重启服务')).toHaveCount(0);
});

test('the snippets screen and its dialogs follow the Chinese interface', async ({ page }) => {
  await boot(page, SNIPPETS, HOSTS, 'zh-CN');
  await expect(page.getByText('全部主机').first()).toBeVisible();

  await page.getByRole('button', { name: '新建片段' }).click();
  const editor = page.getByRole('dialog', { name: '新建片段' });
  await expect(editor.getByLabel('命令', { exact: true })).toBeVisible();
  await expect(editor.getByText('作用范围')).toBeVisible();
  await editor.getByRole('button', { name: '添加片段' }).click();
  await expect(editor.getByText('名称不能为空')).toBeVisible();
  await editor.getByRole('button', { name: '取消' }).click();

  await page.getByRole('button', { name: '运行 uptime' }).click();
  const runner = page.getByRole('dialog', { name: '运行片段' });
  await expect(runner.getByText('已选 0 / 2 台主机')).toBeVisible();
  await expect(runner.getByRole('button', { name: '在 0 台主机上运行' })).toBeDisabled();
});

async function saved(page: Page, name: string): Promise<Record<string, unknown> | undefined> {
  return page.evaluate(
    (n) =>
      (window as unknown as { __savedSnippets: () => Array<Record<string, unknown>> })
        .__savedSnippets()
        .find((s) => s.name === n),
    name
  );
}

async function newHostSnippet(page: Page, name: string): Promise<ReturnType<Page['getByRole']>> {
  await page.getByRole('button', { name: '新建片段' }).click();
  const editor = page.getByRole('dialog', { name: '新建片段' });
  await editor.getByLabel('名称', { exact: true }).fill(name);
  await editor.getByLabel('命令', { exact: true }).fill('hostname');
  await editor.getByLabel('作用范围').selectOption('host');
  await editor.getByRole('button', { name: '选择主机' }).click();
  return editor;
}

test('a host-scoped snippet picks several hosts from a searchable list', async ({ page }) => {
  await boot(page, SNIPPETS, HOSTS, 'zh-CN');
  const editor = await newHostSnippet(page, 'who');
  await editor.getByRole('searchbox').fill('db');
  await expect(editor.getByRole('checkbox', { name: 'web-1' })).toHaveCount(0);
  await editor.getByRole('checkbox', { name: 'db-1' }).click();
  await editor.getByRole('searchbox').fill('');
  await editor.getByRole('checkbox', { name: 'web-1' }).click();
  await editor.getByRole('button', { name: '添加片段' }).click();

  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByText('db-1 等 2 台')).toBeVisible();
  expect(await saved(page, 'who')).toMatchObject({ scope: 'host', hosts: ['db-1', 'web-1'] });

  await page.getByRole('button', { name: '运行 who' }).click();
  const runner = page.getByRole('dialog', { name: '运行片段' });
  await expect(runner.getByRole('checkbox', { name: 'web-1' })).toHaveAttribute('aria-checked', 'true');
  await expect(runner.getByRole('checkbox', { name: 'db-1' })).toHaveAttribute('aria-checked', 'true');
});

test('a tag kept as a target runs on whatever hosts carry it', async ({ page }) => {
  await boot(page, SNIPPETS, HOSTS, 'zh-CN');
  const editor = await newHostSnippet(page, 'prod-only');
  await editor.getByRole('group', { name: '按标签筛选' }).getByRole('button', { name: 'prod' }).click();
  await expect(editor.getByRole('checkbox', { name: 'db-1' })).toHaveCount(0);
  await editor.getByRole('checkbox', { name: /按标签“prod”动态匹配/ }).click();
  await editor.getByRole('button', { name: '添加片段' }).click();

  await expect(page.getByText('标签 · prod')).toBeVisible();
  expect(await saved(page, 'prod-only')).toMatchObject({ scope: 'host', hostTags: ['prod'] });

  await page.getByRole('button', { name: '运行 prod-only' }).click();
  const runner = page.getByRole('dialog', { name: '运行片段' });
  await expect(runner.getByRole('checkbox', { name: 'web-1' })).toHaveAttribute('aria-checked', 'true');
  await expect(runner.getByRole('checkbox', { name: 'db-1' })).toHaveAttribute('aria-checked', 'false');
});

test('a single-host snippet from before keeps its old shape when edited', async ({ page }) => {
  const legacy = { name: 'web-only', command: 'hostname', scope: 'host', host: 'web-1' };
  await boot(page, [...SNIPPETS, legacy], HOSTS, 'zh-CN');
  await page.getByRole('button', { name: '编辑 web-only' }).click();
  const editor = page.getByRole('dialog', { name: '编辑片段' });
  await expect(editor.getByText('web-1', { exact: true })).toBeVisible();
  await editor.getByRole('button', { name: '保存' }).click();

  await expect(page.getByRole('dialog')).toHaveCount(0);
  const back = await saved(page, 'web-only');
  expect(back).toMatchObject({ host: 'web-1' });
  expect(back).not.toHaveProperty('hosts');
});

test('the follow-logs template opens a terminal instead of running one-shot', async ({ page }) => {
  await boot(page, SNIPPETS, HOSTS, 'zh-CN');
  await page.getByRole('button', { name: /容器运维/ }).click();
  await page.getByRole('button', { name: '运行 容器滚动日志' }).click();
  const runner = page.getByRole('dialog', { name: '运行片段' });
  const fields = runner.getByRole('textbox');
  await expect(fields.first()).toHaveValue('500');
  await fields.nth(1).fill('nginx');
  await runner.getByRole('checkbox', { name: 'web-1' }).click();
  await runner.getByRole('button', { name: '在 1 个终端中打开' }).click();

  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __rendered: unknown[] }).__rendered))
    .toEqual([{ key: 'builtin:ctr.follow', params: { lines: '500', container: 'nginx' } }]);
  expect(await page.evaluate(() => (window as unknown as { __executed: unknown[] }).__executed)).toEqual([]);
});

// Built-in templates are read-only in every build (2026-12-11): a lock on each card,
// no edit/delete, no "new template", no edit-mode banner — only run and copy.
test('built-in templates are read-only, with a lock on each card', async ({ page }) => {
  await boot(page, SNIPPETS, HOSTS, 'zh-CN');
  await page.getByRole('button', { name: /服务管理/ }).click();
  await expect(page.getByText('重启服务', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '编辑模板 重启服务' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '删除模板 重启服务' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '新建模板' })).toHaveCount(0);
  await expect(page.getByRole('note')).toHaveCount(0);

  const card = page.getByRole('listitem').filter({ hasText: '重启服务' });
  await expect(card.getByRole('img', { name: '内置模板，不可编辑。可复制为我的片段后修改' })).toBeVisible();
  await expect(card.getByRole('button', { name: '运行 重启服务' })).toBeVisible();
  await expect(card.getByRole('button', { name: '复制 重启服务 为我的片段' })).toBeVisible();

  // My own snippets carry no lock.
  const categories = page.getByRole('navigation', { name: '片段分类' });
  await categories.getByRole('button', { name: /^我的片段/ }).click();
  await expect(page.getByTestId('template-lock')).toHaveCount(0);
});

// Two hosts in one dashboard group and one in none, for the picker's group row.
const GROUPED_HOSTS = [
  { ...HOSTS[0], groupId: 'zg' },
  { ...HOSTS[0], name: 'web-2', hostname: 'web-2.example.com', groupId: 'zg' },
  HOSTS[1]
];
const GROUPS = [{ id: 'zg', name: '资管', icon: 'folder', color: 'blue' }];

test('the picker opens on all hosts, and a group tab selects its hosts', async ({ page }) => {
  await boot(page, SNIPPETS, GROUPED_HOSTS, 'zh-CN', { groups: GROUPS });
  const editor = await newHostSnippet(page, 'zg-only');
  const all = editor.getByRole('tab', { name: '全部主机' });
  const group = editor.getByRole('tab', { name: '分组 资管' });
  const web1 = editor.getByRole('checkbox', { name: 'web-1' });
  const web2 = editor.getByRole('checkbox', { name: 'web-2' });
  const db1 = editor.getByRole('checkbox', { name: 'db-1' });

  // Opens on "all hosts": every host listed, the ungrouped one too, none selected.
  await expect(all).toHaveAttribute('aria-selected', 'true');
  await expect(all).toContainText('3');
  await expect(db1).toHaveAttribute('aria-checked', 'false');
  await expect(web1).toHaveAttribute('aria-checked', 'false');
  await expect(editor.getByRole('tab', { name: /未分组/ })).toHaveCount(0);

  // A group tab lists only its hosts and selects them.
  await group.click();
  await expect(group).toHaveAttribute('aria-selected', 'true');
  await expect(db1).toHaveCount(0);
  await expect(web1).toHaveAttribute('aria-checked', 'true');
  await expect(web2).toHaveAttribute('aria-checked', 'true');

  // Removing one host leaves the tab partly selected; a click then fills it again.
  await web2.click();
  await expect(group).toContainText('1/2');
  await group.click();
  await expect(web2).toHaveAttribute('aria-checked', 'true');

  // On the tab shown, a click on a full group clears it.
  await group.click();
  await expect(web1).toHaveAttribute('aria-checked', 'false');
  await expect(web2).toHaveAttribute('aria-checked', 'false');

  // Back on "all hosts", a selection made in a group stays.
  await group.click();
  await all.click();
  await expect(db1).toHaveAttribute('aria-checked', 'false');
  await expect(web1).toHaveAttribute('aria-checked', 'true');
  await expect(all).toContainText('2/3');

  await editor.getByRole('button', { name: '添加片段' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(await saved(page, 'zg-only')).toMatchObject({ scope: 'host', hosts: ['web-1', 'web-2'] });
});

test('a selected host and a fully selected group are light blue', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('myssh-theme', 'light'));
  await boot(page, SNIPPETS, GROUPED_HOSTS, 'zh-CN', { groups: GROUPS });
  const editor = await newHostSnippet(page, 'blue');
  await editor.getByRole('tab', { name: '分组 资管' }).click();

  // --primary-soft in the light theme: #e8f0fe.
  const lightBlue = 'rgb(232, 240, 254)';
  const row = editor.getByRole('checkbox', { name: 'web-1' });
  await expect(row).toHaveCSS('background-color', lightBlue);
  await expect(row).toHaveCSS('box-shadow', 'none');
  await expect(editor.getByRole('tab', { name: '分组 资管' })).toHaveCSS('background-color', lightBlue);
});
