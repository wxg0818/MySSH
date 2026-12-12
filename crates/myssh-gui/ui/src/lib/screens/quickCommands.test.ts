import { describe, expect, it } from 'vitest';
import type { SnippetDto, SnippetTemplateDto } from '$lib/bindings';
import { buildQuickItems, fillText, initialValues, missingParams, shellQuote, substituteParams } from './quickCommands';
import { prepareFill, wouldRunLines } from '$lib/stores/terminalInput';

const copy = {
  mySnippets: '我的片段',
  templatesGroup: '内置模板',
  categories: { system: '系统查询', service: '服务管理', logs: '日志排查', network: '网络查询', container: '容器运维' }
};

const tpl = (over: Partial<SnippetTemplateDto>): SnippetTemplateDto => ({
  key: 'builtin:x',
  category: 'system',
  name: '名称',
  nameEn: 'Name',
  description: '说明',
  descriptionEn: 'About',
  command: 'true',
  params: [],
  mutating: false,
  runMode: 'exec',
  ...over
});

const logs = tpl({
  key: 'builtin:ctr.logs',
  category: 'container',
  name: '容器最近日志',
  command: 'docker logs --tail {{lines}} {{container}} 2>&1',
  params: [
    { name: 'lines', label: '行数', labelEn: 'Lines', default: '500' },
    { name: 'container', label: '容器', labelEn: 'Container', default: null }
  ]
});
const disk = tpl({ key: 'builtin:sys.disk', name: '磁盘占用', command: 'df -h' });
const mine: SnippetDto = { name: 'go-resource', command: 'cd {{dir}} && ls', scope: 'global', params: ['dir'] };

describe('quick command list', () => {
  it('lists saved snippets first, then templates by category order', () => {
    const items = buildQuickItems([mine], [logs, disk], 'zh-CN', copy, '');
    expect(items.map((i) => i.id)).toEqual(['snippet:go-resource', 'builtin:sys.disk', 'builtin:ctr.logs']);
    expect(items[2].group).toBe('内置模板 · 容器运维');
    expect(items[2].params[1]).toEqual({ name: 'container', label: '容器', defaultValue: null });
  });

  it('narrows by name or command', () => {
    expect(buildQuickItems([mine], [logs, disk], 'zh-CN', copy, 'df').map((i) => i.id)).toEqual(['builtin:sys.disk']);
  });
});

describe('quick command fill text', () => {
  const [snippet, , logsItem] = buildQuickItems([mine], [logs, disk], 'zh-CN', copy, '');

  it('quotes template values like the backend, keeping a missing one as a placeholder', () => {
    expect(fillText(logsItem, initialValues(logsItem))).toBe("docker logs --tail '500' {{container}} 2>&1");
    expect(fillText(logsItem, { lines: ' ', container: "web's" })).toBe("docker logs --tail '500' 'web'\\''s' 2>&1");
    expect(missingParams(logsItem, initialValues(logsItem))).toEqual(['container']);
    expect(missingParams(logsItem, { lines: '', container: 'web' })).toEqual([]);
  });

  it('substitutes a saved snippet as typed, with no required values', () => {
    expect(fillText(snippet, { dir: '/data/app' })).toBe('cd /data/app && ls');
    expect(missingParams(snippet, {})).toEqual([]);
  });

  it('mirrors substitute_params on undeclared and unterminated tokens', () => {
    expect(substituteParams('{{a}} {{b}} {{a', ['a'], { a: 'x' })).toBe('x {{b}} {{a');
    expect(shellQuote("it's")).toBe("'it'\\''s'");
  });

  it('never ends a fill with Enter, and spots a fill that would run lines', () => {
    expect(prepareFill('df -h\n')).toBe('df -h');
    expect(wouldRunLines('a\nb', false)).toBe(true);
    expect(wouldRunLines('a\nb', true)).toBe(false);
    expect(wouldRunLines('df -h', false)).toBe(false);
  });
});
