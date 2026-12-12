// Strings of the output-highlight settings (2026-12-11), following `$language`.
// `zh` is typed as `en`, so a missing key fails svelte-check.

import { derived } from 'svelte/store';
import { language } from '$lib/stores/language';
import type { BuiltinCategory, HighlightColor, RuleProblem } from './terminalHighlight';

const en = {
  builtinTitle: 'Built-in rules',
  builtinHint: 'Each group can be turned off; the rules themselves cannot be edited.',
  mineTitle: 'My rules',
  mineHint: 'Matched before the built-in rules, top to bottom.',
  categories: {
    level: 'Log levels',
    time: 'Timestamps',
    id: 'UUIDs / hashes',
    address: 'IPs and ports',
    url: 'URLs',
    java: 'Java locations and stack',
    exception: 'Exceptions',
    outcome: 'Outcome words'
  } satisfies Record<BuiltinCategory, string>,
  colors: {
    red: 'Red',
    green: 'Green',
    yellow: 'Yellow',
    blue: 'Blue',
    magenta: 'Magenta',
    cyan: 'Cyan',
    gray: 'Gray',
    pink: 'Bright magenta'
  } satisfies Record<HighlightColor, string>,
  addRule: 'Add rule',
  limitReached: (max: number) => `Up to ${max} rules`,
  importRules: 'Import',
  exportRules: 'Export',
  exported: 'Rules copied to the clipboard as JSON',
  noRules: 'No rules of your own yet. Add one to colour the words you care about with a regular expression.',
  sample: 'Sample',
  wholeLineTag: 'Whole line',
  ignoreCaseTag: 'Ignore case',
  enableRule: (name: string) => `Enable ${name}`,
  moveUp: (name: string) => `Move ${name} up`,
  moveDown: (name: string) => `Move ${name} down`,
  editRule: (name: string) => `Edit ${name}`,
  deleteRule: (name: string) => `Delete ${name}`,
  toggleBuiltin: (name: string) => `Built-in: ${name}`,
  preview: 'Preview',
  addTitle: 'Add rule',
  editTitle: 'Edit rule',
  name: 'Name',
  namePlaceholder: 'e.g. Probe jobs',
  pattern: 'Regular expression',
  patternHint: 'JavaScript syntax, without the / /',
  patternPlaceholder: 'e.g. 拨测任务:[0-9a-f-]+',
  color: 'Colour',
  style: 'Style and options',
  bold: 'Bold',
  underline: 'Underline',
  ignoreCase: 'Ignore case',
  scope: 'Colour',
  scopeMatch: 'Matched text',
  scopeLine: 'Whole line',
  sampleText: 'Test text',
  sampleHint: 'Paste a log of your own; the preview follows as you type',
  slowRule: 'This rule is slow on the test text and may slow the terminal down.',
  problems: {
    nameRequired: 'Give the rule a name.',
    patternRequired: 'Enter a regular expression.',
    patternTooLong: (max: number) => `At most ${max} characters.`,
    invalid: (message: string) => `Not a valid regular expression: ${message}`,
    matchesEmpty: 'This expression matches empty text, so it would colour everything. Change it.'
  },
  cancel: 'Cancel',
  save: 'Save',
  importTitle: 'Import rules',
  importHint: 'Paste JSON exported from MySSH. Rules are added after yours; duplicates and invalid ones are skipped.',
  importButton: 'Import',
  importBad: 'This is not a MySSH rule export.',
  imported: (added: number, skipped: number) =>
    skipped ? `Imported ${added}, skipped ${skipped}` : `Imported ${added}`
};

export type HighlightCopy = typeof en;

const zh: HighlightCopy = {
  builtinTitle: '内置规则',
  builtinHint: '每类可单独关闭，规则本身不能编辑。',
  mineTitle: '我的规则',
  mineHint: '排在内置规则前面，从上到下依次匹配。',
  categories: {
    level: '日志级别',
    time: '时间戳',
    id: 'UUID / 哈希',
    address: 'IP 与端口',
    url: '网址',
    java: 'Java 位置与堆栈',
    exception: '异常',
    outcome: '结果关键词'
  },
  colors: {
    red: '红',
    green: '绿',
    yellow: '黄',
    blue: '蓝',
    magenta: '紫',
    cyan: '青',
    gray: '灰',
    pink: '亮紫'
  },
  addRule: '添加规则',
  limitReached: (max) => `最多 ${max} 条规则`,
  importRules: '导入',
  exportRules: '导出',
  exported: '规则已以 JSON 复制到剪贴板',
  noRules: '还没有自己的规则。点「添加规则」，用正则匹配你关心的关键词。',
  sample: '示例文字',
  wholeLineTag: '整行',
  ignoreCaseTag: '忽略大小写',
  enableRule: (name) => `启用 ${name}`,
  moveUp: (name) => `上移 ${name}`,
  moveDown: (name) => `下移 ${name}`,
  editRule: (name) => `编辑 ${name}`,
  deleteRule: (name) => `删除 ${name}`,
  toggleBuiltin: (name) => `内置规则：${name}`,
  preview: '预览',
  addTitle: '添加规则',
  editTitle: '编辑规则',
  name: '名称',
  namePlaceholder: '例如：拨测任务',
  pattern: '正则表达式',
  patternHint: 'JavaScript 语法，不用写 / /',
  patternPlaceholder: '例如：拨测任务:[0-9a-f-]+',
  color: '颜色',
  style: '样式与选项',
  bold: '加粗',
  underline: '下划线',
  ignoreCase: '忽略大小写',
  scope: '范围',
  scopeMatch: '只匹配文字',
  scopeLine: '整行',
  sampleText: '测试文本',
  sampleHint: '可粘贴自己的日志，下面实时预览',
  slowRule: '这条规则在测试文本上较慢，可能拖慢终端。',
  problems: {
    nameRequired: '请填写名称。',
    patternRequired: '请填写正则表达式。',
    patternTooLong: (max) => `最多 ${max} 个字符。`,
    invalid: (message) => `正则有误：${message}`,
    matchesEmpty: '这条正则能匹配空字符串，会导致到处都被着色，请修改。'
  },
  cancel: '取消',
  save: '保存',
  importTitle: '导入规则',
  importHint: '粘贴从 MySSH 导出的 JSON。规则加在已有规则后面，重复的和无效的会跳过。',
  importButton: '导入',
  importBad: '这不是 MySSH 导出的规则。',
  imported: (added, skipped) => (skipped ? `已导入 ${added} 条，跳过 ${skipped} 条` : `已导入 ${added} 条`)
};

export const HIGHLIGHT_COPY = { en, zh };

export const highlightCopy = derived(language, (l) => (l === 'zh-CN' ? zh : en));

/** A rule problem in the current language. */
export function problemText(copy: HighlightCopy, p: RuleProblem, maxPattern: number): string {
  switch (p.kind) {
    case 'nameRequired':
      return copy.problems.nameRequired;
    case 'patternRequired':
      return copy.problems.patternRequired;
    case 'patternTooLong':
      return copy.problems.patternTooLong(maxPattern);
    case 'invalid':
      return copy.problems.invalid(p.message);
    case 'matchesEmpty':
      return copy.problems.matchesEmpty;
  }
}
