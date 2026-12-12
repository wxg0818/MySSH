<script lang="ts">
  // Snippets selector screen (tech-gui.md §2, 2.2): list + search saved snippets,
  // add/edit/delete (round-tripping through `snippets.toml`), and run them on one or
  // more hosts with per-host results. CRUD orchestration refreshes the store from
  // disk after every mutation so it never drifts. Colour is reserved for state.
  //
  // The left rail switches between the user's own snippets and the built-in,
  // read-only templates. A template runs by its `builtin:` key (the backend quotes
  // every value) or is copied into an editable snippet of the user's own. Every
  // string follows `$language` through `snippetCopy.ts`.
  //
  // Templates are read-only in every build (2026-12-11): each card carries a lock,
  // and changing one means copying it to my snippets. The shipped list itself is
  // crates/myssh-core/assets/snippet_templates.toml, edited by hand and rebuilt.
  import { onMount } from 'svelte';
  import { get } from 'svelte/store';
  import type { SnippetDto, SnippetTemplateDto } from '$lib/bindings';
  import { Surface, Chip, Icon, Button, type IconName } from '$lib/theme';
  import { listSnippets, saveSnippet, deleteSnippet } from '$lib/ipc/commands';
  import { loadSnippets, loadTemplates, openTemplateInTerminals, runSnippet } from '$lib/stores/snippetActions';
  import { snippets } from '$lib/stores/snippets';
  import {
    snippetTemplates,
    CATEGORY_ORDER,
    countByCategory,
    filterTemplates,
    formFromTemplate,
    requiredParams,
    templateAsSnippet,
    templateDefaults,
    templateText,
    type TemplateFilter
  } from '$lib/stores/snippetTemplates';
  import { language } from '$lib/stores/language';
  import { lastError } from '$lib/stores/notifications';
  import {
    filterSnippets,
    emptyForm,
    fixedHosts,
    formFromSnippet,
    type SnippetFormFields
  } from './snippetForm';
  import { snippetCopy } from './snippetCopy';
  import SnippetEditor from './SnippetEditor.svelte';
  import SnippetRunner from './SnippetRunner.svelte';
  import Modal from '$lib/components/Modal.svelte';

  type Dialog =
    | { kind: 'add'; initial?: SnippetFormFields }
    | { kind: 'edit'; snippet: SnippetDto }
    | { kind: 'run'; snippet: SnippetDto }
    | { kind: 'runTemplate'; template: SnippetTemplateDto }
    | { kind: 'delete'; snippet: SnippetDto };

  type View = { kind: 'mine' } | { kind: 'templates'; category: TemplateFilter };

  let query = $state('');
  let view = $state<View>({ kind: 'mine' });
  let dialog = $state<Dialog | null>(null);
  const copy = $derived($snippetCopy);
  const filtered = $derived(filterSnippets($snippets, query));
  const counts = $derived(countByCategory($snippetTemplates));
  const shownTemplates = $derived(
    view.kind === 'templates' ? filterTemplates($snippetTemplates, view.category, query) : []
  );
  const title = $derived(
    view.kind === 'mine'
      ? copy.snippetsTitle
      : view.category === 'all'
        ? copy.allTemplates
        : copy.categories[view.category]
  );

  const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

  function isTemplates(category: TemplateFilter): boolean {
    return view.kind === 'templates' && view.category === category;
  }

  function show(next: View): void {
    view = next;
    query = '';
  }

  // Loading lives in snippetActions.ts, shared with the session bar's 快捷指令 menu.
  // The templates never change at run time, so a revisit reuses the first load.
  const refresh = loadSnippets;

  onMount(() => {
    void refresh();
    void loadTemplates();
  });

  // Persist add/edit, then re-read from disk. Throws propagate to the editor so a
  // failed save surfaces inline and keeps the form open.
  async function submit(snippet: SnippetDto, previousName: string | undefined): Promise<void> {
    // `name` is the snippet's key on disk (§4.2). Refuse to clobber a *different*
    // snippet that already owns this name; an in-place edit (name unchanged) is fine.
    if (get(snippets).some((s) => s.name === snippet.name && s.name !== previousName)) {
      throw new Error(get(snippetCopy).duplicateName(snippet.name));
    }
    // Save the new entry before dropping the old name on a rename: a mid-way failure
    // then leaves a recoverable duplicate, never a lost snippet.
    await saveSnippet(snippet);
    if (previousName && previousName !== snippet.name) await deleteSnippet(previousName);
    snippets.set(await listSnippets());
    dialog = null;
    // A template copied from the templates view lands where it can be seen.
    if (view.kind !== 'mine') show({ kind: 'mine' });
  }

  async function confirmDelete(name: string): Promise<void> {
    try {
      await deleteSnippet(name);
      snippets.set(await listSnippets());
    } catch (e) {
      lastError.set(message(e));
    }
    dialog = null;
  }

  /** Run a snippet by name, or a template by its `builtin:` key; `label` is what the
   *  results panel calls a template. */
  async function execute(
    key: string,
    hostNames: string[],
    params: Record<string, string>,
    label?: string
  ): Promise<void> {
    dialog = null;
    await runSnippet(key, hostNames, params, label);
  }

  /** Opens a terminal tab per host and types the template's command into each once
   *  it is ready (a log follow, which never exits on its own). */
  async function openInTerminals(
    tpl: SnippetTemplateDto,
    hostNames: string[],
    params: Record<string, string>
  ): Promise<void> {
    dialog = null;
    await openTemplateInTerminals(tpl, hostNames, params);
  }

  /** A host-scoped snippet's targets, short: `web-1`, `web-1 等 3 台`, `标签 · prod`. */
  function targetsLabel(s: SnippetDto): string {
    const parts = [copy.hostsSummary(fixedHosts(s)), ...(s.hostTags ?? []).map(copy.tagTarget)];
    return parts.filter(Boolean).join(' · ') || '?';
  }

  function targetsTitle(s: SnippetDto): string {
    return [...fixedHosts(s), ...(s.hostTags ?? []).map(copy.tagTarget)].join(', ');
  }

  const search =
    'w-full rounded-lg bg-surface-inset px-3 py-2 text-sm text-fg outline-none ' +
    'focus-visible:ring-2 focus-visible:ring-focus placeholder:text-faint';
  const pill =
    'inline-flex items-center gap-1.5 rounded-full border border-default px-2.5 py-1 text-xs ' +
    'font-medium text-muted transition hover:border-primary-border hover:bg-primary-soft hover:text-primary ' +
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus';
  const iconBtn =
    'grid h-8 w-8 place-items-center rounded-lg text-muted transition hover:bg-surface-inset ' +
    'hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus';
  // A plain label, not a heading: the page keeps a single heading, its title.
  const navGroup = 'px-2 pb-1 text-[11px] font-medium uppercase tracking-[0.18em] text-faint';
  const navItemBase =
    'flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left transition ' +
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus';
</script>

{#snippet navItem(label: string, icon: IconName, count: number, active: boolean, onSelect: () => void)}
  <button
    type="button"
    aria-current={active ? 'page' : undefined}
    class="{navItemBase} {active ? 'bg-primary-soft text-primary' : 'text-muted hover:bg-surface-inset hover:text-fg'}"
    onclick={onSelect}
  >
    <Icon name={icon} size={15} />
    <span class="min-w-0 flex-1 truncate">{label}</span>
    <span class="text-xs tabular-nums {active ? '' : 'text-faint'}">{count}</span>
  </button>
{/snippet}

<section class="flex h-full min-h-0">
  <nav
    class="w-48 shrink-0 space-y-5 overflow-y-auto border-r border-default px-3 pb-6 pt-4 text-sm"
    aria-label={copy.navLabel}
  >
    <div class="space-y-0.5">
      <p class={navGroup}>{copy.snippetsGroup}</p>
      {@render navItem(copy.mySnippets, 'snippets', $snippets.length, view.kind === 'mine', () =>
        show({ kind: 'mine' })
      )}
    </div>
    <div class="space-y-0.5">
      <p class={navGroup}>{copy.templatesGroup}</p>
      {@render navItem(copy.allTemplates, 'layers', counts.all, isTemplates('all'), () =>
        show({ kind: 'templates', category: 'all' })
      )}
      {#each CATEGORY_ORDER as category (category)}
        {@render navItem(copy.categories[category], 'layers', counts[category], isTemplates(category), () =>
          show({ kind: 'templates', category })
        )}
      {/each}
    </div>
  </nav>

  <div class="flex min-w-0 flex-1 flex-col px-6 pb-6 pt-3">
    <div class="mb-5 flex items-center gap-3">
      <h1 class="text-lg font-semibold tracking-tight">{title}</h1>
      <div class="ml-auto w-full max-w-xs">
        <input
          bind:value={query}
          class={search}
          placeholder={view.kind === 'mine' ? copy.searchSnippets : copy.searchTemplates}
          aria-label={view.kind === 'mine' ? copy.searchSnippetsLabel : copy.searchTemplatesLabel}
        />
      </div>
      <button type="button" class={pill} onclick={() => (dialog = { kind: 'add' })}>
        <Icon name="plus" size={13} />
        {copy.newSnippet}
      </button>
    </div>

    {#if view.kind === 'mine'}
      {#if filtered.length === 0}
        <div class="flex flex-1 flex-col items-center justify-center gap-2 text-center">
          {#if $snippets.length === 0}
            <p class="font-medium">{copy.emptyTitle}</p>
            <p class="text-sm text-muted">{copy.emptyBody}</p>
            <div class="mt-2 flex items-center gap-2">
              <button type="button" class={pill} onclick={() => (dialog = { kind: 'add' })}>
                <Icon name="plus" size={13} />
                {copy.newSnippet}
              </button>
              {#if $snippetTemplates.length > 0}
                <button type="button" class={pill} onclick={() => show({ kind: 'templates', category: 'all' })}>
                  <Icon name="layers" size={13} />
                  {copy.browseTemplates}
                </button>
              {/if}
            </div>
          {:else}
            <p class="text-sm text-muted">{copy.noSnippetMatch(query)}</p>
          {/if}
        </div>
      {:else}
        <!-- Keyed by position: the core never dedups snippet names or tags, so a value
             key could throw each_key_duplicate and blank the whole screen. -->
        <ul class="min-h-0 flex-1 space-y-2 overflow-y-auto">
          {#each filtered as snippet, i (i)}
            <li>
              <Surface class="flex items-center gap-4 p-4">
                <div class="min-w-0 flex-1">
                  <div class="flex flex-wrap items-center gap-2">
                    <span class="truncate font-medium" title={snippet.name}>{snippet.name}</span>
                    {#if snippet.scope === 'host'}
                      <span class="min-w-0" title={targetsTitle(snippet)}><Chip>{targetsLabel(snippet)}</Chip></span>
                    {:else}
                      <Chip>{copy.scopeGlobal}</Chip>
                    {/if}
                    {#each snippet.tags ?? [] as tag, t (t)}
                      <Chip variant="outline">{tag}</Chip>
                    {/each}
                  </div>
                  <div class="mt-1 truncate font-mono text-xs text-muted" title={snippet.command}>
                    {snippet.command}
                  </div>
                </div>
                <div class="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    class={pill}
                    title={copy.runNamed(snippet.name)}
                    aria-label={copy.runNamed(snippet.name)}
                    onclick={() => (dialog = { kind: 'run', snippet })}
                  >
                    <Icon name="play" size={12} />
                    {copy.run}
                  </button>
                  <button
                    type="button"
                    class={iconBtn}
                    title={copy.editNamed(snippet.name)}
                    aria-label={copy.editNamed(snippet.name)}
                    onclick={() => (dialog = { kind: 'edit', snippet })}
                  >
                    <Icon name="edit" size={15} />
                  </button>
                  <button
                    type="button"
                    class={iconBtn}
                    title={copy.deleteNamed(snippet.name)}
                    aria-label={copy.deleteNamed(snippet.name)}
                    onclick={() => (dialog = { kind: 'delete', snippet })}
                  >
                    <Icon name="trash" size={15} />
                  </button>
                </div>
              </Surface>
            </li>
          {/each}
        </ul>
      {/if}
    {:else if shownTemplates.length === 0}
      <div class="flex flex-1 flex-col items-center justify-center gap-2 text-center">
        <p class="text-sm text-muted">
          {query.trim() ? copy.noTemplateMatch(query) : copy.noTemplates}
        </p>
      </div>
    {:else}
      <ul class="min-h-0 flex-1 space-y-2 overflow-y-auto">
        {#each shownTemplates as tpl (tpl.key)}
          {@const text = templateText(tpl, $language)}
          <li>
            <Surface class="relative flex items-center gap-4 p-4">
              <!-- Read-only (2026-12-11): a lock, not edit/delete. A hint, not a control. -->
              <span
                class="absolute right-2.5 top-2.5 text-faint"
                title={copy.lockedTemplate}
                aria-label={copy.lockedTemplate}
                role="img"
                data-testid="template-lock"
              >
                <Icon name="lock" size={13} />
              </span>
              <div class="min-w-0 flex-1">
                <div class="flex flex-wrap items-center gap-2">
                  <span class="truncate font-medium" title={text.name}>{text.name}</span>
                  {#if isTemplates('all')}
                    <Chip variant="outline">{copy.categories[tpl.category]}</Chip>
                  {/if}
                  {#if tpl.mutating}
                    <span class="inline-flex items-center gap-1 text-xs font-medium text-status-warn">
                      <Icon name="warning" size={13} />
                      {copy.changesHost}
                    </span>
                  {/if}
                </div>
                <div class="mt-0.5 text-xs text-faint">{text.description}</div>
                <div class="mt-1 truncate font-mono text-xs text-muted" title={tpl.command}>
                  {tpl.command}
                </div>
              </div>
              <div class="mt-3 flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  class={pill}
                  title={copy.runNamed(text.name)}
                  aria-label={copy.runNamed(text.name)}
                  onclick={() => (dialog = { kind: 'runTemplate', template: tpl })}
                >
                  <Icon name="play" size={12} />
                  {copy.run}
                </button>
                <button
                  type="button"
                  class={iconBtn}
                  title={copy.copyToMine}
                  aria-label={copy.copyNamedToMine(text.name)}
                  onclick={() =>
                    (dialog = {
                      kind: 'add',
                      initial: formFromTemplate(tpl, $language, copy.categories[tpl.category])
                    })}
                >
                  <Icon name="copy" size={15} />
                </button>
              </div>
            </Surface>
          </li>
        {/each}
      </ul>
    {/if}
  </div>
</section>

{#if dialog?.kind === 'add'}
  <SnippetEditor
    mode="add"
    initial={dialog.initial ?? emptyForm()}
    onSubmit={submit}
    onCancel={() => (dialog = null)}
  />
{:else if dialog?.kind === 'edit'}
  {@const snippet = dialog.snippet}
  <SnippetEditor
    mode="edit"
    initial={formFromSnippet(snippet)}
    previousName={snippet.name}
    onSubmit={submit}
    onCancel={() => (dialog = null)}
  />
{:else if dialog?.kind === 'run'}
  {@const snippet = dialog.snippet}
  <SnippetRunner
    {snippet}
    onExecute={(hostNames, params) => execute(snippet.name, hostNames, params)}
    onCancel={() => (dialog = null)}
  />
{:else if dialog?.kind === 'runTemplate'}
  {@const tpl = dialog.template}
  {@const text = templateText(tpl, $language)}
  <SnippetRunner
    snippet={templateAsSnippet(tpl, $language)}
    defaults={templateDefaults(tpl)}
    paramLabels={text.paramLabels}
    required={requiredParams(tpl)}
    warning={tpl.mutating ? copy.mutatingWarning : undefined}
    mode={tpl.runMode}
    onExecute={(hostNames, params) =>
      tpl.runMode === 'terminal'
        ? openInTerminals(tpl, hostNames, params)
        : execute(tpl.key, hostNames, params, text.name)}
    onCancel={() => (dialog = null)}
  />
{:else if dialog?.kind === 'delete'}
  {@const snippet = dialog.snippet}
  {@const body = copy.deleteBody(snippet.name)}
  <Modal label={copy.deleteTitle} onClose={() => (dialog = null)}>
    <div class="space-y-3 px-5 py-4">
      <h2 class="text-sm font-semibold">{copy.deleteTitle}</h2>
      <p class="text-sm text-muted">
        {body.before}<span class="font-mono">snippets.toml</span>{body.after}
      </p>
      <div class="flex justify-end gap-2 pt-1">
        <Button variant="ghost" onclick={() => (dialog = null)}>{copy.cancel}</Button>
        <Button variant="primary" onclick={() => confirmDelete(snippet.name)}>{copy.delete}</Button>
      </div>
    </div>
  </Modal>
{/if}
