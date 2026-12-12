// Loading and running snippets and built-in templates, shared by the Snippets screen
// and the session bar's 快捷指令 menu (2026-12-11), so both read the same list and a
// template runs the same way from either: one-shot through `execute_snippet` by its
// `builtin:` key, or typed into a terminal tab per host for a `terminal` template.

import { get } from 'svelte/store';
import type { SnippetTemplateDto } from '$lib/bindings';
import { executeSnippet, listSnippets, listSnippetTemplates, renderSnippetTemplate } from '$lib/ipc/commands';
import { lastError } from './notifications';
import { snippets, beginRun, failPendingRun } from './snippets';
import { snippetTemplates } from './snippetTemplates';
import { sessions } from './sessions';
import { spawnSession } from './navigation';

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** Reloads the saved snippets from `snippets.toml`. */
export async function loadSnippets(): Promise<void> {
  try {
    // `?? []`: a missing answer (no backend, as in a plain browser) is an empty list.
    snippets.set((await listSnippets()) ?? []);
  } catch (e) {
    lastError.set(message(e));
  }
}

/** Loads the built-in templates once; `force` reloads them (after a dev-build edit). */
export async function loadTemplates(force = false): Promise<void> {
  if (!force && get(snippetTemplates).length > 0) return;
  try {
    snippetTemplates.set((await listSnippetTemplates()) ?? []);
  } catch (e) {
    lastError.set(message(e));
  }
}

/** Runs a snippet by name, or a template by its `builtin:` key; `label` is what the
 *  results panel calls a template. */
export async function runSnippet(
  key: string,
  hostNames: string[],
  params: Record<string, string>,
  label?: string
): Promise<void> {
  beginRun(key, hostNames, label);
  try {
    await executeSnippet(key, hostNames, params);
  } catch (e) {
    // The command itself failed (snippet gone, no resolvable hosts, a required
    // template value left blank): no per-host results will arrive, so fail the
    // still-pending entries rather than leave the panel stuck on "Running…".
    const msg = message(e);
    lastError.set(msg);
    failPendingRun(msg);
  }
}

/** Opens a terminal tab per host and types the template's command into each once
 *  it is ready (a log follow, which never exits on its own). */
export async function openTemplateInTerminals(
  tpl: SnippetTemplateDto,
  hostNames: string[],
  params: Record<string, string>
): Promise<void> {
  try {
    const command = await renderSnippetTemplate(tpl.key, params);
    for (const hostName of hostNames) {
      const session = spawnSession('terminal', hostName);
      sessions.setPendingInput(session.id, command);
    }
  } catch (e) {
    lastError.set(message(e));
  }
}
