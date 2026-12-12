// The session bar's 快捷指令 menu (2026-12-11): saved snippets and built-in
// templates as one searchable list whose entries are filled into the focused
// terminal, not run. Pure helpers, so the menu stays declarative and testable.

import type { SnippetDto, SnippetTemplateDto, TemplateCategoryDto } from '$lib/bindings';
import type { Language } from '$lib/stores/language';
import { CATEGORY_ORDER, filterTemplates, templateText } from '$lib/stores/snippetTemplates';
import { filterSnippets } from './snippetForm';

export interface QuickParam {
  name: string;
  label: string;
  /** null: a template value that must be filled in. */
  defaultValue: string | null;
}

export interface QuickItem {
  id: string;
  kind: 'snippet' | 'template';
  /** The snippet name, or the template's `builtin:` key. */
  key: string;
  name: string;
  description: string;
  command: string;
  /** The group header it is listed under. */
  group: string;
  params: QuickParam[];
  mutating: boolean;
  /** Template values are shell-quoted, as `render_snippet_template` does; a saved
   *  snippet's are substituted as typed, as it runs. */
  quoted: boolean;
}

export interface QuickGroupCopy {
  mySnippets: string;
  templatesGroup: string;
  categories: Record<TemplateCategoryDto, string>;
}

/** Saved snippets first, then the templates by category, narrowed by `query`. */
export function buildQuickItems(
  snippets: readonly SnippetDto[],
  templates: readonly SnippetTemplateDto[],
  lang: Language,
  copy: QuickGroupCopy,
  query: string
): QuickItem[] {
  const mine: QuickItem[] = filterSnippets([...snippets], query).map((s) => ({
    id: `snippet:${s.name}`,
    kind: 'snippet',
    key: s.name,
    name: s.name,
    description: '',
    command: s.command,
    group: copy.mySnippets,
    params: (s.params ?? []).map((name) => ({ name, label: name, defaultValue: null })),
    mutating: false,
    quoted: false
  }));
  const shown = filterTemplates(templates, 'all', query);
  const builtins: QuickItem[] = CATEGORY_ORDER.flatMap((category) =>
    shown
      .filter((t) => t.category === category)
      .map((t) => {
        const text = templateText(t, lang);
        return {
          id: t.key,
          kind: 'template' as const,
          key: t.key,
          name: text.name,
          description: text.description,
          command: t.command,
          group: `${copy.templatesGroup} · ${copy.categories[category]}`,
          params: t.params.map((p) => ({
            name: p.name,
            label: text.paramLabels[p.name] ?? p.name,
            defaultValue: p.default
          })),
          mutating: t.mutating,
          quoted: true
        };
      })
  );
  return [...mine, ...builtins];
}

/** The backend's `shell_quote`: one single-quoted word. */
export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

/** The backend's `substitute_params`: single pass, only declared names with a value;
 *  anything else stays a literal `{{name}}`. */
export function substituteParams(command: string, declared: readonly string[], values: Record<string, string>): string {
  const names = new Set(declared);
  let out = '';
  let rest = command;
  for (;;) {
    const open = rest.indexOf('{{');
    if (open < 0) break;
    out += rest.slice(0, open);
    const after = rest.slice(open + 2);
    const close = after.indexOf('}}');
    if (close < 0) {
      out += '{{' + after;
      rest = '';
      break;
    }
    const name = after.slice(0, close);
    out += names.has(name) && Object.prototype.hasOwnProperty.call(values, name) ? values[name] : `{{${name}}}`;
    rest = after.slice(close + 2);
  }
  return out + rest;
}

/** The starting values of an item's form: each default, or blank. */
export function initialValues(item: QuickItem): Record<string, string> {
  return Object.fromEntries(item.params.map((p) => [p.name, p.defaultValue ?? '']));
}

/** Template values that still need filling in. A saved snippet's are optional. */
export function missingParams(item: QuickItem, values: Record<string, string>): string[] {
  if (!item.quoted) return [];
  return item.params.filter((p) => p.defaultValue == null && !values[p.name]?.trim()).map((p) => p.name);
}

/** The command as it will be filled: a template's values trimmed, defaulted and
 *  quoted (a missing one stays `{{name}}`), a snippet's substituted as typed. */
export function fillText(item: QuickItem, values: Record<string, string>): string {
  const declared = item.params.map((p) => p.name);
  const resolved: Record<string, string> = {};
  for (const p of item.params) {
    if (item.quoted) {
      const value = values[p.name]?.trim() || p.defaultValue;
      if (value) resolved[p.name] = shellQuote(value);
    } else {
      resolved[p.name] = values[p.name] ?? '';
    }
  }
  return substituteParams(item.command, declared, resolved);
}
