import { describe, expect, it } from 'vitest';
import type { SnippetDto } from '$lib/bindings';
import {
  declaredParams,
  emptyForm,
  filterSnippets,
  formFromSnippet,
  formToSnippet,
  fixedHosts,
  withUsedParams,
  resolveTargets,
  type SnippetFormFields
} from './snippetForm';
import type { HostDto } from '$lib/bindings';

function fields(partial: Partial<SnippetFormFields>): SnippetFormFields {
  return { ...emptyForm(), ...partial };
}

function snippet(partial: Partial<SnippetDto>): SnippetDto {
  return { name: 'n', command: 'ls', scope: 'global', ...partial };
}

describe('formToSnippet — mirrors the TUI to_snippet', () => {
  it('rejects an empty name', () => {
    const r = formToSnippet(fields({ name: '  ', command: 'ls' }));
    expect(r).toEqual({ ok: false, error: 'nameEmpty' });
  });

  it('rejects an empty command', () => {
    const r = formToSnippet(fields({ name: 'n', command: '   ' }));
    expect(r).toEqual({ ok: false, error: 'commandEmpty' });
  });

  it('requires a host when scope is host', () => {
    const r = formToSnippet(fields({ name: 'n', command: 'ls', scope: 'host', hosts: [' '], hostTags: [] }));
    expect(r).toEqual({ ok: false, error: 'hostRequired' });
  });

  it('keeps a host provided under global scope (matches the TUI)', () => {
    const r = formToSnippet(fields({ name: 'n', command: 'ls', scope: 'global', hosts: ['web'] }));
    expect(r.ok && r.snippet.host).toBe('web');
  });

  it('trims and splits tags and params, dropping blanks', () => {
    const r = formToSnippet(fields({ name: 'n', command: 'ls', tags: 'a, b ,,', params: 'p1, p2' }));
    expect(r.ok && r.snippet.tags).toEqual(['a', 'b']);
    expect(r.ok && r.snippet.params).toEqual(['p1', 'p2']);
  });

  it('drops empty tags/params to undefined so the wire form stays sparse', () => {
    const r = formToSnippet(fields({ name: 'n', command: 'ls', tags: ' , ', params: '' }));
    expect(r.ok && r.snippet.tags).toBeUndefined();
    expect(r.ok && r.snippet.params).toBeUndefined();
  });

  it('trims the name and command', () => {
    const r = formToSnippet(fields({ name: '  deploy ', command: '  ls -la  ' }));
    expect(r.ok && r.snippet.name).toBe('deploy');
    expect(r.ok && r.snippet.command).toBe('ls -la');
  });
});

describe('formFromSnippet round-trips through formToSnippet', () => {
  it('reconstructs the same snippet from its form fields', () => {
    const original = snippet({
      name: 'restart',
      command: 'systemctl restart {{svc}}',
      scope: 'host',
      host: 'web-1',
      tags: ['ops', 'deploy'],
      params: ['svc']
    });
    const r = formToSnippet(formFromSnippet(original));
    expect(r).toEqual({ ok: true, snippet: original });
  });
});

describe('declaredParams', () => {
  it('returns the declared params or an empty list', () => {
    expect(declaredParams(snippet({ params: ['a', 'b'] }))).toEqual(['a', 'b']);
    expect(declaredParams(snippet({ params: undefined }))).toEqual([]);
  });
});

describe('filterSnippets — mirrors the TUI filter_snippets', () => {
  const list: SnippetDto[] = [
    snippet({ name: 'deploy', command: 'git pull', tags: ['ops'] }),
    snippet({ name: 'backup', command: 'pg_dump db', tags: ['db'] }),
    snippet({ name: 'restart', command: 'systemctl restart nginx' })
  ];

  it('returns everything for an empty query, order preserved', () => {
    expect(filterSnippets(list, '').map((s) => s.name)).toEqual(['deploy', 'backup', 'restart']);
  });

  it('matches on name', () => {
    expect(filterSnippets(list, 'depl').map((s) => s.name)).toEqual(['deploy']);
  });

  it('matches on command', () => {
    expect(filterSnippets(list, 'systemctl').map((s) => s.name)).toEqual(['restart']);
  });

  it('matches on a tag', () => {
    expect(filterSnippets(list, 'db').map((s) => s.name)).toEqual(['backup']);
  });

  it('is case-insensitive', () => {
    expect(filterSnippets(list, 'DEPLOY').map((s) => s.name)).toEqual(['deploy']);
  });

  it('returns nothing when there is no match', () => {
    expect(filterSnippets(list, 'zzz')).toEqual([]);
  });
});

describe('formToSnippet — the template prefix is reserved', () => {
  it('refuses a name that would shadow a built-in template key', () => {
    const r = formToSnippet(fields({ name: 'builtin:svc.restart', command: 'ls' }));
    expect(r).toEqual({ ok: false, error: 'reservedPrefix' });
  });

  it('accepts the word builtin anywhere else in a name', () => {
    expect(formToSnippet(fields({ name: 'my builtin:x', command: 'ls' })).ok).toBe(true);
  });
});

describe('snippet targets', () => {
  const host = (name: string, tags: string[] = []): HostDto => ({
    name,
    hostname: `${name}.example.com`,
    user: 'root',
    port: 22,
    tags,
    source: 'manual',
    hasKey: false,
    monitoring: 'ssh',
    localForwards: [],
    tunnelAutostart: false,
    forwardAgent: false
  });

  it('accepts a tag alone as the target of a host-scoped snippet', () => {
    const r = formToSnippet(fields({ name: 'n', command: 'ls', scope: 'host', hostTags: ['prod'] }));
    expect(r).toEqual({
      ok: true,
      snippet: { name: 'n', command: 'ls', scope: 'host', hostTags: ['prod'] }
    });
  });

  it('stores one host as `host`, several as `hosts`, without repeats', () => {
    const one = formToSnippet(fields({ name: 'n', command: 'ls', scope: 'host', hosts: ['web'] }));
    expect(one.ok && one.snippet).toMatchObject({ host: 'web' });
    expect(one.ok && 'hosts' in one.snippet).toBe(false);
    const many = formToSnippet(
      fields({ name: 'n', command: 'ls', scope: 'host', hosts: ['web', 'db', 'web'], hostTags: ['prod'] })
    );
    expect(many.ok && many.snippet).toMatchObject({ hosts: ['web', 'db'], hostTags: ['prod'] });
    expect(many.ok && many.snippet.host).toBeUndefined();
  });

  it('reads both target keys back into the form', () => {
    const form = formFromSnippet(snippet({ scope: 'host', host: 'web', hosts: ['db', 'web'], hostTags: ['prod'] }));
    expect(form.hosts).toEqual(['web', 'db']);
    expect(form.hostTags).toEqual(['prod']);
    expect(fixedHosts({ host: null, hosts: null })).toEqual([]);
  });

  it('resolves named hosts that still exist, then tagged ones, once each', () => {
    const known = [host('web', ['prod']), host('db', ['prod']), host('dev', ['test'])];
    const s = snippet({ scope: 'host', hosts: ['db', 'gone'], hostTags: ['prod'] });
    expect(resolveTargets(s, known)).toEqual(['db', 'web']);
    expect(resolveTargets({ ...s, scope: 'global' }, known)).toEqual([]);
  });
});

describe('withUsedParams', () => {
  it('adds the params the command uses, once each, after the listed ones', () => {
    const f = fields({ command: 'tail -n {{lines}} {{path}} {{lines}}', params: 'path' });
    expect(withUsedParams(f).params).toBe('path, lines');
  });

  it('leaves docker templates and a complete list alone', () => {
    const docker = fields({ command: "docker ps --format '{{.Names}}'", params: '' });
    expect(withUsedParams(docker)).toBe(docker);
    const done = fields({ command: 'echo {{a}}', params: 'a' });
    expect(withUsedParams(done)).toBe(done);
  });
});
