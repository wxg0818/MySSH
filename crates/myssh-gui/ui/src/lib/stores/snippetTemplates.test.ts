import { describe, expect, it } from 'vitest';
import type { SnippetTemplateDto } from '$lib/bindings';
import {
  countByCategory,
  filterTemplates,
  formFromTemplate,
  requiredParams,
  templateAsSnippet,
  templateDefaults,
  templateText
} from './snippetTemplates';

function tpl(partial: Partial<SnippetTemplateDto>): SnippetTemplateDto {
  return {
    key: 'builtin:x',
    category: 'system',
    name: 'x',
    nameEn: 'x',
    description: '',
    descriptionEn: '',
    command: 'true',
    params: [],
    mutating: false,
    runMode: 'exec',
    ...partial
  };
}

const SERVICE = { name: 'service', label: '服务名', labelEn: 'Service', default: null };

const restart = tpl({
  key: 'builtin:svc.restart',
  category: 'service',
  name: '重启服务',
  nameEn: 'Restart service',
  description: 'systemctl restart',
  descriptionEn: 'systemctl restart',
  command: 'systemctl restart {{service}}',
  params: [SERVICE],
  mutating: true
});
const logs = tpl({
  key: 'builtin:log.service',
  category: 'logs',
  name: '服务日志',
  nameEn: 'Service logs',
  description: 'journalctl 最近若干行',
  descriptionEn: 'Latest journalctl lines',
  command: 'journalctl -u {{service}} -n {{lines}}',
  params: [SERVICE, { name: 'lines', label: '行数', labelEn: 'Lines', default: '100' }]
});
const disk = tpl({
  key: 'builtin:sys.disk',
  category: 'system',
  name: '磁盘使用',
  nameEn: 'Disk usage',
  command: 'df -h'
});

describe('built-in templates', () => {
  it('counts every category, zero included', () => {
    expect(countByCategory([restart, logs, disk])).toEqual({
      all: 3,
      system: 1,
      service: 1,
      logs: 1,
      network: 0,
      container: 0
    });
  });

  it('filters by category, then by either language or the command', () => {
    const all = [restart, logs, disk];
    expect(filterTemplates(all, 'service', '')).toEqual([restart]);
    expect(filterTemplates(all, 'all', 'JOURNALCTL')).toEqual([logs]);
    expect(filterTemplates(all, 'all', '磁盘')).toEqual([disk]);
    expect(filterTemplates(all, 'all', 'disk usage')).toEqual([disk]);
    expect(filterTemplates(all, 'all', 'restart')).toEqual([restart]);
    expect(filterTemplates(all, 'logs', 'df')).toEqual([]);
  });

  it('picks the display text by language', () => {
    expect(templateText(logs, 'zh-CN')).toEqual({
      name: '服务日志',
      description: 'journalctl 最近若干行',
      paramLabels: { service: '服务名', lines: '行数' }
    });
    expect(templateText(logs, 'en')).toEqual({
      name: 'Service logs',
      description: 'Latest journalctl lines',
      paramLabels: { service: 'Service', lines: 'Lines' }
    });
  });

  it('hands the run dialog a named snippet, defaults and the required params', () => {
    expect(templateAsSnippet(logs, 'en')).toEqual({
      name: 'Service logs',
      command: 'journalctl -u {{service}} -n {{lines}}',
      scope: 'global',
      params: ['service', 'lines']
    });
    expect(templateDefaults(logs)).toEqual({ service: '', lines: '100' });
    expect(requiredParams(logs)).toEqual(['service']);
  });

  it('copies into an ordinary snippet form named in the interface language', () => {
    expect(formFromTemplate(restart, 'zh-CN', '服务管理')).toEqual({
      name: '重启服务',
      command: 'systemctl restart {{service}}',
      scope: 'global',
      hosts: [],
      hostTags: [],
      tags: '服务管理',
      params: 'service'
    });
    expect(formFromTemplate(restart, 'en', 'Services').name).toBe('Restart service');
  });
});
