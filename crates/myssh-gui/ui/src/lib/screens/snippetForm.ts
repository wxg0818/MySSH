// Pure snippet form + list logic (tech-gui.md §2.2), kept free of Svelte components
// so it is unit-testable; `Snippets.svelte`/`SnippetEditor.svelte` render it. The
// validation mirrors the TUI's `SnippetForm::to_snippet` so both frontends produce
// the same `snippets.toml` shape.

import type { HostDto, SnippetDto, SnippetScopeDto } from '$lib/bindings';

/** The editable form fields (tags/params are comma-separated raw text; the target
 *  hosts and host tags are picked, not typed). */
export interface SnippetFormFields {
  name: string;
  command: string;
  scope: SnippetScopeDto;
  hosts: string[];
  hostTags: string[];
  tags: string;
  params: string;
}

export function emptyForm(): SnippetFormFields {
  return { name: '', command: '', scope: 'global', hosts: [], hostTags: [], tags: '', params: '' };
}

export function formFromSnippet(s: SnippetDto): SnippetFormFields {
  return {
    name: s.name,
    command: s.command,
    scope: s.scope,
    hosts: fixedHosts(s),
    hostTags: [...(s.hostTags ?? [])],
    tags: (s.tags ?? []).join(', '),
    params: (s.params ?? []).join(', ')
  };
}

function distinct(values: readonly string[]): string[] {
  const out: string[] = [];
  for (const v of values.map((x) => x.trim())) if (v && !out.includes(v)) out.push(v);
  return out;
}

/** The hosts a snippet names outright (`host` and `hosts`), in order, once each —
 *  `Snippet::fixed_hosts` in the core. */
export function fixedHosts(s: Pick<SnippetDto, 'host' | 'hosts'>): string[] {
  return distinct([...(s.host ? [s.host] : []), ...(s.hosts ?? [])]);
}

/** The hosts a host-scoped snippet runs on now: the named ones that still exist, then
 *  every host carrying one of its tags, in host-list order, once each —
 *  `Snippet::target_hosts` in the core. A global snippet names none. */
export function resolveTargets(s: SnippetDto, known: readonly HostDto[]): string[] {
  if (s.scope !== 'host') return [];
  const out: string[] = [];
  for (const name of fixedHosts(s)) {
    if (known.some((h) => h.name === name) && !out.includes(name)) out.push(name);
  }
  const tags = s.hostTags ?? [];
  for (const h of known) {
    if (h.tags.some((t) => tags.includes(t)) && !out.includes(h.name)) out.push(h.name);
  }
  return out;
}

/** The sparse wire shape of a target set, as `Snippet::set_targets` stores it: one
 *  host and no tag is the single `host` key older versions read. */
function targetFields(hosts: string[], hostTags: string[]): Pick<SnippetDto, 'host' | 'hosts' | 'hostTags'> {
  const h = distinct(hosts);
  const t = distinct(hostTags);
  if (h.length === 1 && t.length === 0) return { host: h[0] };
  return {
    ...(h.length ? { hosts: h } : {}),
    ...(t.length ? { hostTags: t } : {})
  };
}

function splitCsv(raw: string): string[] {
  return raw
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean);
}

/** Wire-key prefix of the built-in templates (`TEMPLATE_PREFIX` in the core). */
export const TEMPLATE_PREFIX = 'builtin:';
export const RESERVED_PREFIX = TEMPLATE_PREFIX;

/** Why a form did not validate; the editor shows it in the interface language. */
export type FormError = 'nameEmpty' | 'commandEmpty' | 'hostRequired' | 'reservedPrefix';

export type FormResult = { ok: true; snippet: SnippetDto } | { ok: false; error: FormError };

/** Validate + build a `SnippetDto`, or return an error code. Mirrors the TUI's
 *  `to_snippet`: name and command are required; at least one host or host tag is
 *  required when scope is 'host' (kept if provided under 'global'); tags/params are
 *  split, trimmed, and dropped to `undefined` when empty (so the wire form stays
 *  sparse, §4.1). */
export function formToSnippet(f: SnippetFormFields): FormResult {
  const name = f.name.trim();
  if (!name) return { ok: false, error: 'nameEmpty' };
  // `builtin:` keys the read-only templates; the backend refuses it too.
  if (name.startsWith(RESERVED_PREFIX)) {
    return { ok: false, error: 'reservedPrefix' };
  }
  const command = f.command.trim();
  if (!command) return { ok: false, error: 'commandEmpty' };
  const scope: SnippetScopeDto = f.scope === 'host' ? 'host' : 'global';
  const targets = targetFields(f.hosts, f.hostTags);
  if (scope === 'host' && !targets.host && !targets.hosts && !targets.hostTags) {
    return { ok: false, error: 'hostRequired' };
  }
  const tags = splitCsv(f.tags);
  const params = splitCsv(f.params);
  return {
    ok: true,
    snippet: {
      name,
      command,
      scope,
      ...targets,
      tags: tags.length ? tags : undefined,
      params: params.length ? params : undefined
    }
  };
}

/** The form with every `{{name}}` the command uses added to its params, once each,
 *  after the ones already listed. Only plain names count, so docker's `{{.Names}}`
 *  stays a literal. */
export function withUsedParams(f: SnippetFormFields): SnippetFormFields {
  const listed = splitCsv(f.params);
  const used = [...f.command.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]);
  const extra = used.filter((name, i) => !listed.includes(name) && used.indexOf(name) === i);
  return extra.length ? { ...f, params: [...listed, ...extra].join(', ') } : f;
}

/** A snippet's declared parameter names (drives the run dialog's prompts). */
export function declaredParams(s: SnippetDto): string[] {
  return s.params ?? [];
}

/** Case-insensitive substring filter over name / command / tags (mirrors the TUI's
 *  `filter_snippets`). An empty query keeps everything; order is preserved. */
export function filterSnippets(list: SnippetDto[], query: string): SnippetDto[] {
  const q = query.trim().toLowerCase();
  if (!q) return list;
  return list.filter(
    (s) =>
      s.name.toLowerCase().includes(q) ||
      s.command.toLowerCase().includes(q) ||
      (s.tags ?? []).some((t) => t.toLowerCase().includes(q))
  );
}
