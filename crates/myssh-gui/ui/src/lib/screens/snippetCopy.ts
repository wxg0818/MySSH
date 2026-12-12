// User-facing strings of the Snippets screen and the dialogs it shares with the
// pane toolbar (Snippets, SnippetEditor, SnippetRunner, SnippetResults,
// PaneToolbar's quick-command menu), following `$language` like Settings and the
// SFTP view do. One file because the five share most of their words; `zh` is typed
// as `en`, so a missing key or a changed signature fails svelte-check.
//
// Values the user typed or that name real things — snippet names, tags, commands,
// host names, placeholders such as `restart-service` — are never translated.

import { derived } from 'svelte/store';
import type { TemplateCategoryDto } from '$lib/bindings';
import { language } from '$lib/stores/language';
import type { FormError } from './snippetForm';

const en = {
  // Screen
  navLabel: 'Snippet categories',
  snippetsGroup: 'Snippets',
  templatesGroup: 'Built-in templates',
  mySnippets: 'My snippets',
  allTemplates: 'All templates',
  categories: {
    system: 'System',
    service: 'Services',
    logs: 'Logs',
    network: 'Network',
    container: 'Containers'
  } as Record<TemplateCategoryDto, string>,
  snippetsTitle: 'Snippets',
  searchSnippets: 'Search snippets…',
  searchSnippetsLabel: 'Search snippets',
  searchTemplates: 'Search name, description or command',
  searchTemplatesLabel: 'Search templates',
  newSnippet: 'New snippet',
  run: 'Run',
  runNamed: (name: string) => `Run ${name}`,
  editNamed: (name: string) => `Edit ${name}`,
  deleteNamed: (name: string) => `Delete ${name}`,
  scopeGlobal: 'global',
  hostsSummary: (hosts: string[]) =>
    hosts.length <= 1 ? (hosts[0] ?? '') : `${hosts[0]} +${hosts.length - 1}`,
  tagTarget: (tag: string) => `tag · ${tag}`,
  emptyTitle: 'No snippets yet',
  emptyBody: 'Save a command to run it on your hosts in one click.',
  browseTemplates: 'Browse templates',
  noSnippetMatch: (query: string) => `No snippets match “${query}”.`,
  noTemplateMatch: (query: string) => `No templates match “${query}”.`,
  noTemplates: 'No built-in templates.',
  changesHost: 'Changes the host',
  copyToMine: 'Copy to my snippets',
  copyNamedToMine: (name: string) => `Copy ${name} to my snippets`,
  mutatingWarning: 'This command changes the host. Check the target hosts before running.',
  duplicateName: (name: string) => `A snippet named "${name}" already exists`,
  deleteTitle: 'Delete snippet',
  deleteBody: (name: string) => ({ before: `Delete “${name}”? This removes it from `, after: '.' }),
  cancel: 'Cancel',
  delete: 'Delete',

  // Editor
  newTitle: 'New snippet',
  editTitle: 'Edit snippet',
  name: 'Name',
  command: 'Command',
  scope: 'Scope',
  scopeGlobalOption: 'global',
  scopeHostOption: 'host',
  hostRequired: 'Hosts (required)',
  tags: 'Tags',
  params: 'Params',
  paramsHint: 'Comma-separated names, referenced as {{name}} in the command.',
  insertParam: 'Insert a parameter {{}}',
  addSnippet: 'Add snippet',
  save: 'Save',
  formErrors: {
    nameEmpty: 'Name cannot be empty',
    commandEmpty: 'Command cannot be empty',
    hostRequired: 'Choose at least one host or tag',
    reservedPrefix: "Name cannot start with 'builtin:'"
  } as Record<FormError, string>,

  // Host picker
  chooseHosts: 'Choose hosts…',
  chooseHostsLabel: 'Choose hosts',
  searchHosts: 'Search name, address, tag or group',
  groupsLabel: 'Groups',
  allHostsTab: 'All hosts',
  groupChip: (name: string) => `Group ${name}`,
  groupChipTitle: (name: string, picked: number, total: number) =>
    `${name}: ${picked} of ${total} selected. Click to ${picked === total ? 'clear' : 'select'} the whole group.`,
  hostTagsLabel: 'Filter by tag',
  selectShown: (count: number) => `Select all shown (${count})`,
  matchTag: (tag: string) => `Match tag “${tag}”, including hosts added later`,
  removeTarget: (name: string) => `Remove ${name}`,
  missingHost: 'no longer exists',
  noHostMatch: 'No matching hosts.',
  done: 'Done',

  // Run dialog
  runDialog: 'Run snippet',
  runTitle: (name: string) => `Run “${name}”`,
  parameters: 'Parameters',
  selectedOf: (selected: number, total: number) => `Run on ${selected} of ${total}`,
  noHosts: 'No hosts configured.',
  runOn: (count: number) => `Run on ${count} ${count === 1 ? 'host' : 'hosts'}`,
  openInTerminals: (count: number) => `Open in ${count} ${count === 1 ? 'terminal' : 'terminals'}`,
  terminalLimit: (max: number) => `Up to ${max} terminals at a time.`,
  runsInTerminalHint: 'Opens a terminal tab per host and types the command there.',

  // Results panel
  resultsDialog: 'Snippet results',
  resultsTitle: (name: string) => `Results — “${name}”`,
  runState: { running: 'running', ok: 'ok', failed: 'failed' },
  runningBody: 'Running…',
  noOutput: '(no output)',
  lineCount: (count: number) => `${count} ${count === 1 ? 'line' : 'lines'}`,
  copyOutput: 'Copy output',
  copied: 'Copied',
  close: 'Close',

  // Pane toolbar
  quickCommands: 'Quick commands',
  noSavedSnippets: 'No saved snippets',
  quickSearch: 'Search snippets or templates',
  qcFillTarget: (name: string) => `Fills into this terminal: ${name}`,
  qcNeedsParams: 'Needs values',
  qcFill: 'Fill in terminal',
  qcCopy: 'Copy command',
  qcNav: '↑↓ select',
  qcEnter: 'Enter fills (does not run)',
  qcEsc: 'Esc closes',
  qcNotConnected: 'The terminal is not connected. You can still copy a command.',
  qcAltScreen: 'A full-screen program (vim, top, less…) is running. Quit it first, or copy the command.',
  qcMultiline: 'This shell would run a multi-line command line by line. Copy it instead.',
  qcRequired: 'Fill in the required values first.',
  noQuickMatch: (query: string) => `No snippet or template matches "${query}"`,

  // Built-in templates are read-only (2026-12-11)
  lockedTemplate: 'Built-in template, read-only. Copy it to my snippets to change it.'
};

export type SnippetCopy = typeof en;

const zh: SnippetCopy = {
  navLabel: '片段分类',
  snippetsGroup: '命令片段',
  templatesGroup: '内置模板',
  mySnippets: '我的片段',
  allTemplates: '全部模板',
  categories: {
    system: '系统查询',
    service: '服务管理',
    logs: '日志排查',
    network: '网络查询',
    container: '容器运维'
  },
  snippetsTitle: '我的片段',
  searchSnippets: '搜索片段名称、命令或标签',
  searchSnippetsLabel: '搜索片段',
  searchTemplates: '搜索模板名称、说明或命令',
  searchTemplatesLabel: '搜索模板',
  newSnippet: '新建片段',
  run: '运行',
  runNamed: (name) => `运行 ${name}`,
  editNamed: (name) => `编辑 ${name}`,
  deleteNamed: (name) => `删除 ${name}`,
  scopeGlobal: '全部主机',
  hostsSummary: (hosts) => (hosts.length <= 1 ? (hosts[0] ?? '') : `${hosts[0]} 等 ${hosts.length} 台`),
  tagTarget: (tag) => `标签 · ${tag}`,
  emptyTitle: '还没有片段',
  emptyBody: '保存一条命令，之后一键在主机上运行。',
  browseTemplates: '浏览内置模板',
  noSnippetMatch: (query) => `没有匹配“${query}”的片段。`,
  noTemplateMatch: (query) => `没有匹配“${query}”的模板。`,
  noTemplates: '暂无内置模板。',
  changesHost: '会修改主机',
  copyToMine: '复制为我的片段',
  copyNamedToMine: (name) => `复制 ${name} 为我的片段`,
  mutatingWarning: '该命令会修改主机状态，请确认目标主机后再运行。',
  duplicateName: (name) => `已存在名为“${name}”的片段`,
  deleteTitle: '删除片段',
  deleteBody: (name) => ({ before: `确定删除“${name}”？它会从 `, after: ' 中移除。' }),
  cancel: '取消',
  delete: '删除',

  newTitle: '新建片段',
  editTitle: '编辑片段',
  name: '名称',
  command: '命令',
  scope: '作用范围',
  scopeGlobalOption: '全部主机',
  scopeHostOption: '指定主机',
  hostRequired: '主机（必选）',
  tags: '标签（逗号分隔）',
  params: '参数（逗号分隔）',
  paramsHint: '多个参数用逗号分隔，在命令里写成 {{name}} 引用。',
  insertParam: '插入参数 {{}}',
  addSnippet: '添加片段',
  save: '保存',
  formErrors: {
    nameEmpty: '名称不能为空',
    commandEmpty: '命令不能为空',
    hostRequired: '至少选择一台主机或一个标签',
    reservedPrefix: '名称不能以 builtin: 开头'
  },

  chooseHosts: '选择主机…',
  chooseHostsLabel: '选择主机',
  searchHosts: '搜索主机名、地址、标签或分组',
  groupsLabel: '分组',
  allHostsTab: '全部主机',
  groupChip: (name) => `分组 ${name}`,
  groupChipTitle: (name, picked, total) =>
    `${name}：已选 ${picked} / ${total} 台，点击${picked === total ? '取消' : '选择'}整个分组`,
  hostTagsLabel: '按标签筛选',
  selectShown: (count) => `全选当前结果（${count}）`,
  matchTag: (tag) => `按标签“${tag}”动态匹配，之后新增的主机也包含`,
  removeTarget: (name) => `移除 ${name}`,
  missingHost: '已不存在',
  noHostMatch: '没有匹配的主机。',
  done: '完成',

  runDialog: '运行片段',
  runTitle: (name) => `运行“${name}”`,
  parameters: '参数',
  selectedOf: (selected, total) => `已选 ${selected} / ${total} 台主机`,
  noHosts: '还没有配置主机。',
  runOn: (count) => `在 ${count} 台主机上运行`,
  openInTerminals: (count) => `在 ${count} 个终端中打开`,
  terminalLimit: (max) => `一次最多打开 ${max} 个终端。`,
  runsInTerminalHint: '每台主机打开一个终端标签，并在其中输入这条命令。',

  resultsDialog: '运行结果',
  resultsTitle: (name) => `运行结果 — “${name}”`,
  runState: { running: '运行中', ok: '成功', failed: '失败' },
  runningBody: '正在运行…',
  noOutput: '（无输出）',
  lineCount: (count) => `${count} 行`,
  copyOutput: '复制输出',
  copied: '已复制',
  close: '关闭',

  quickCommands: '快捷指令',
  noSavedSnippets: '没有已保存的快捷指令',
  quickSearch: '搜索片段或模板',
  qcFillTarget: (name: string) => `填入当前终端：${name}`,
  qcNeedsParams: '需填参数',
  qcFill: '填入终端',
  qcCopy: '复制命令',
  qcNav: '↑↓ 选择',
  qcEnter: '回车 填入（不执行）',
  qcEsc: 'Esc 关闭',
  qcNotConnected: '终端未连接，只能复制命令。',
  qcAltScreen: '终端正在运行全屏程序（vim、top、less 等），请先退出，或复制命令。',
  qcMultiline: '当前 shell 会逐行执行多行命令，请复制后自行粘贴。',
  qcRequired: '请先填写必填参数。',
  noQuickMatch: (query: string) => `没有匹配“${query}”的片段或模板`,

  lockedTemplate: '内置模板，不可编辑。可复制为我的片段后修改'
};

/** Both tables, for the key-parity test. */
export const SNIPPET_COPY = { en, zh };

/** The table for the current interface language. */
export const snippetCopy = derived(language, (l) => (l === 'zh-CN' ? zh : en));
