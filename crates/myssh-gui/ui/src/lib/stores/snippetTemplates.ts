// Built-in snippet templates (read-only). They live in the core, never in
// `snippets.toml`, and run by their `builtin:` key through `execute_snippet`, which
// shell-quotes every value. Each carries its display text in Chinese and English;
// the category names live with the rest of the screen's copy (`snippetCopy.ts`).
// Pure helpers here keep `Snippets.svelte` declarative.

import { writable } from 'svelte/store';
import type { SnippetDto, SnippetTemplateDto, TemplateCategoryDto } from '$lib/bindings';
import type { Language } from '$lib/stores/language';
import type { SnippetFormFields } from '$lib/screens/snippetForm';

/** The templates: read-only, loaded once. */
export const snippetTemplates = writable<SnippetTemplateDto[]>([]);

export const CATEGORY_ORDER: TemplateCategoryDto[] = ['system', 'service', 'logs', 'network', 'container'];

export type TemplateFilter = TemplateCategoryDto | 'all';

/** A template's display text in `lang`. */
export interface TemplateText {
  name: string;
  description: string;
  /** Param name → its label. */
  paramLabels: Record<string, string>;
}

export function templateText(t: SnippetTemplateDto, lang: Language): TemplateText {
  const zh = lang === 'zh-CN';
  return {
    name: zh ? t.name : t.nameEn,
    description: zh ? t.description : t.descriptionEn,
    paramLabels: Object.fromEntries(t.params.map((p) => [p.name, zh ? p.label : p.labelEn]))
  };
}

export function countByCategory(list: readonly SnippetTemplateDto[]): Record<TemplateFilter, number> {
  const counts = { all: list.length } as Record<TemplateFilter, number>;
  for (const c of CATEGORY_ORDER) counts[c] = list.filter((t) => t.category === c).length;
  return counts;
}

/** Templates in `category`, narrowed by a case-insensitive match on the name or
 *  description in either language, or on the command — so "restart" and "重启"
 *  both find a template whichever language the screen is in. Order is preserved. */
export function filterTemplates(
  list: readonly SnippetTemplateDto[],
  category: TemplateFilter,
  query: string
): SnippetTemplateDto[] {
  const q = query.trim().toLowerCase();
  return list.filter(
    (t) =>
      (category === 'all' || t.category === category) &&
      (!q ||
        [t.name, t.nameEn, t.description, t.descriptionEn, t.command].some((s) =>
          s.toLowerCase().includes(q)
        ))
  );
}

/** The run dialog's view of a template: a name in `lang`, the command, and the
 *  param names. */
export function templateAsSnippet(t: SnippetTemplateDto, lang: Language): SnippetDto {
  return {
    name: templateText(t, lang).name,
    command: t.command,
    scope: 'global',
    params: t.params.map((p) => p.name)
  };
}

export function templateDefaults(t: SnippetTemplateDto): Record<string, string> {
  return Object.fromEntries(t.params.map((p) => [p.name, p.default ?? '']));
}

/** Params with no default: the backend refuses a run that leaves one blank. */
export function requiredParams(t: SnippetTemplateDto): string[] {
  return t.params.filter((p) => p.default == null).map((p) => p.name);
}

/** "Copy to my snippets": an ordinary, editable snippet named in `lang` and tagged
 *  with its category. It runs as a user snippet — values substituted as typed,
 *  without the template's quoting. */
export function formFromTemplate(
  t: SnippetTemplateDto,
  lang: Language,
  categoryLabel: string
): SnippetFormFields {
  return {
    name: templateText(t, lang).name,
    command: t.command,
    scope: 'global',
    hosts: [],
    hostTags: [],
    tags: categoryLabel,
    params: t.params.map((p) => p.name).join(', ')
  };
}
