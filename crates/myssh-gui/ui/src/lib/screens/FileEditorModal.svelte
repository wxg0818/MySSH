<script lang="ts">
  // Syntax-highlighted inline text editor modal for SFTP files.
  // Uses the transparent-textarea-over-highlighted-`<pre>` overlay pattern so it
  // reuses `highlightPreview`'s exact per-language tokenizer and semantic color
  // tokens without pulling in a heavyweight editor bundle.
  import { tick } from 'svelte';
  import Modal from '$lib/components/Modal.svelte';
  import FileSearchBar from '$lib/components/FileSearchBar.svelte';
  import { Button, Icon } from '$lib/theme';
  import { baseName } from '$lib/stores/sftp';
  import { highlightPreview, LANGUAGE_LABELS } from './previewHighlight';
  import { applySearchMarksToHtml, findExactMatches } from './fileSearch';
  import { matchesShortcut, shortcutLabels } from '$lib/stores/shortcuts';

  export interface FileEditorCopy {
    title: string;
    loading: string;
    unsaved: string;
    saveHint: string;
    cancel: string;
    save: string;
    saving: string;
    close: string;
    conflictBanner?: string;
    conflictReload?: string;
    conflictOverwrite?: string;
  }

  let {
    path,
    content,
    loading = false,
    loaded = true,
    saving = false,
    error = null,
    conflict = false,
    copy,
    onSave,
    onReload,
    onClose
  }: {
    path: string;
    content: string;
    loading?: boolean;
    loaded?: boolean;
    saving?: boolean;
    error?: string | null;
    /** The file on disk/remote changed since this editor loaded it. */
    conflict?: boolean;
    copy: FileEditorCopy;
    onSave: (nextContent: string, force?: boolean) => void;
    onReload?: () => void;
    onClose: () => void;
  } = $props();

  let draft = $state('');
  let initializedKey = $state<string | null>(null);
  let textareaEl = $state<HTMLTextAreaElement>();
  let scrollContainer = $state<HTMLDivElement>();
  let searchOpen = $state(false);
  let searchQuery = $state('');
  let matchIndex = $state(0);
  let searchInput: HTMLInputElement | undefined;

  // Hydrate the draft once the file finishes loading (or when switching to a
  // different file). Never overwrites user edits while typing, and never
  // initializes if the initial read failed.
  $effect(() => {
    if (loading || !loaded) {
      initializedKey = null;
      return;
    }
    const key = `${path}\u0000${content}`;
    if (initializedKey === key) return;
    initializedKey = key;
    draft = content;
    void tick().then(() => {
      textareaEl?.focus();
    });
  });

  const canEdit = $derived(!loading && loaded);
  const dirty = $derived(canEdit && draft !== content);
  const rendered = $derived(highlightPreview(path, draft));
  const matches = $derived(searchOpen && searchQuery ? findExactMatches(draft, searchQuery) : []);
  const clampedMatchIndex = $derived(
    matches.length === 0 ? 0 : Math.min(matchIndex, matches.length - 1)
  );
  const markedHtml = $derived(
    searchOpen && searchQuery && matches.length > 0
      ? applySearchMarksToHtml(rendered.html, matches, clampedMatchIndex)
      : rendered.html
  );
  const lineCount = $derived(Math.max(1, draft.split('\n').length));
  const indentUnit = $derived(baseName(path).toLowerCase() === 'makefile' ? '\t' : '  ');

  function scrollToMatch(idx: number): void {
    const m = matches[idx];
    if (!m || !scrollContainer) return;
    const lineHeight = 24;
    const targetTop = Math.max(0, m.line * lineHeight - scrollContainer.clientHeight / 2 + lineHeight);
    scrollContainer.scrollTop = targetTop;
  }

  $effect(() => {
    void searchQuery;
    matchIndex = 0;
    if (searchOpen && matches.length > 0) {
      void tick().then(() => scrollToMatch(0));
    }
  });

  function openSearch(): void {
    if (!canEdit) return;
    searchOpen = true;
    void tick().then(() => {
      searchInput?.focus();
      searchInput?.select();
    });
  }

  function closeSearch(): void {
    searchOpen = false;
    searchQuery = '';
    matchIndex = 0;
    void tick().then(() => textareaEl?.focus());
  }

  function stepMatch(dir: -1 | 1): void {
    if (matches.length === 0) return;
    matchIndex = (clampedMatchIndex + dir + matches.length) % matches.length;
    scrollToMatch(matchIndex);
  }

  function handleKeydown(event: KeyboardEvent): void {
    if (matchesShortcut(event, 'editor.find')) {
      event.preventDefault();
      openSearch();
      return;
    }
    if (matchesShortcut(event, 'editor.save')) {
      event.preventDefault();
      if (dirty && !saving && !loading) onSave(draft);
      return;
    }
    if (event.key === 'Tab' && textareaEl && !saving && !loading) {
      event.preventDefault();
      const start = textareaEl.selectionStart;
      const end = textareaEl.selectionEnd;
      const next = `${draft.slice(0, start)}${indentUnit}${draft.slice(end)}`;
      draft = next;
      const caret = start + indentUnit.length;
      void tick().then(() => {
        if (!textareaEl) return;
        textareaEl.selectionStart = caret;
        textareaEl.selectionEnd = caret;
      });
    }
  }
</script>

<Modal
  label={copy.title}
  size="wide"
  backdropCloses={!saving}
  onClose={() => {
    if (!saving) onClose();
  }}
>
  <header class="border-b border-default px-5 py-3.5">
    <div class="flex min-w-0 items-center justify-between gap-3">
      <div class="flex min-w-0 items-center gap-2">
        <h2 class="min-w-0 truncate font-mono text-xs text-fg" title={path}>
          {path}
        </h2>
        {#if dirty}
          <span
            class="shrink-0 rounded-full bg-status-warn/15 px-2 py-0.5 text-[10px] font-medium text-status-warn"
          >
            {copy.unsaved}
          </span>
        {/if}
      </div>
      <div class="flex shrink-0 items-center gap-2">
        {#if canEdit}
          <button
            type="button"
            class="grid h-6 w-6 place-items-center rounded text-muted transition hover:bg-surface-inset hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus {searchOpen ? 'bg-primary-soft text-primary' : ''}"
            title={$shortcutLabels['editor.find']
              ? `在文件中查找 (${$shortcutLabels['editor.find']})`
              : '在文件中查找'}
            aria-label="在文件中查找"
            aria-pressed={searchOpen}
            onclick={() => (searchOpen ? closeSearch() : openSearch())}
          >
            <Icon name="search" size={13} />
          </button>
        {/if}
        {#if rendered.language !== 'text'}
          <span
            class="shrink-0 rounded-full bg-surface-inset px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide text-faint"
          >
            {LANGUAGE_LABELS[rendered.language] ?? rendered.language}
          </span>
        {/if}
      </div>
    </div>
  </header>

  {#if searchOpen && canEdit}
    <FileSearchBar
      bind:query={searchQuery}
      matchIndex={clampedMatchIndex}
      matchCount={matches.length}
      onStep={stepMatch}
      onClose={closeSearch}
      onReady={(el) => (searchInput = el)}
    />
  {/if}

  {#if conflict}
    <div
      role="alert"
      data-editor-conflict
      class="flex flex-wrap items-center justify-between gap-2 border-b border-default bg-status-warn/15 px-5 py-2 text-xs text-status-warn"
    >
      <span>{copy.conflictBanner ?? '文件在打开后已被外部修改，直接保存将覆盖最新内容。'}</span>
      <div class="flex items-center gap-2">
        {#if onReload}
          <Button variant="ghost" disabled={saving} onclick={onReload}>
            {copy.conflictReload ?? '重新加载'}
          </Button>
        {/if}
        <Button variant="primary" disabled={saving} onclick={() => onSave(draft, true)}>
          {copy.conflictOverwrite ?? '仍要覆盖保存'}
        </Button>
      </div>
    </div>
  {:else if error}
    <div
      role="alert"
      class="border-b border-default bg-status-crit/10 px-5 py-2 text-xs text-status-crit"
    >
      {error}
    </div>
  {/if}

  <div
    bind:this={scrollContainer}
    class="relative h-[56vh] min-h-[18rem] flex-1 overflow-auto bg-surface-inset/40"
  >
    {#if loading}
      <div class="flex h-full items-center justify-center text-sm text-muted">
        {copy.loading}
      </div>
    {:else if !canEdit}
      <div class="flex h-full items-center justify-center px-6 text-center text-sm text-muted">
        {error}
      </div>
    {:else}
      <div class="flex min-h-full min-w-full items-stretch">
        <div
          aria-hidden="true"
          class="sticky left-0 z-10 w-12 shrink-0 select-none border-r border-default bg-surface-inset py-3 pb-8 pr-2.5 text-right font-mono text-xs leading-6 text-faint"
        >
          {#each Array.from({ length: lineCount }, (_, i) => i + 1) as line (line)}
            <div>{line}</div>
          {/each}
        </div>
        <div class="editor-stack relative flex-1">
          <pre
            aria-hidden="true"
            class="editor-layer pointer-events-none select-none text-fg"
          >{@html markedHtml}{draft.endsWith('\n') || draft.length === 0 ? '\n' : ''}</pre>
          <textarea
            bind:this={textareaEl}
            bind:value={draft}
            aria-label={copy.title}
            wrap="off"
            spellcheck="false"
            autocomplete="off"
            autocapitalize="off"
            disabled={saving}
            class="editor-layer editor-input resize-none bg-transparent text-transparent outline-none selection:bg-primary/25"
            onkeydown={handleKeydown}
          ></textarea>
        </div>
      </div>
    {/if}
  </div>

  <footer class="flex items-center justify-between gap-3 border-t border-default px-5 py-3">
    <span class="text-xs text-faint">
      {#if canEdit}
        {copy.saveHint}
      {/if}
    </span>
    <div class="flex items-center gap-2">
      <Button variant="ghost" disabled={saving} onclick={onClose}>
        {canEdit ? copy.cancel : copy.close}
      </Button>
      {#if canEdit}
        <Button
          variant="primary"
          disabled={!dirty || saving}
          onclick={() => onSave(draft)}
        >
          {saving ? copy.saving : copy.save}
        </Button>
      {/if}
    </div>
  </footer>
</Modal>

<style>
  .editor-stack {
    display: grid;
    min-width: max-content;
  }

  .editor-layer {
    grid-area: 1 / 1;
    margin: 0;
    width: 100%;
    min-width: 100%;
    min-height: 100%;
    padding: 0.75rem 0.75rem 2rem 0.75rem;
    border: 0;
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, 'Liberation Mono', 'Courier New', monospace;
    font-size: 0.75rem;
    line-height: 1.5rem;
    tab-size: 2;
    white-space: pre;
    overflow: hidden;
  }

  .editor-input {
    height: 100%;
    caret-color: var(--text);
    -webkit-text-fill-color: transparent;
  }

  :global(.tok-comment) {
    color: var(--text-faint);
    font-style: italic;
  }
  :global(.tok-string) { color: var(--status-ok); }
  :global(.tok-number) { color: var(--status-warn); }
  :global(.tok-bool) { color: var(--status-warn); }
  :global(.tok-keyword) { color: var(--connect-text); font-weight: 600; }
  :global(.tok-tag) { color: var(--connect-text); font-weight: 600; }
  :global(.tok-key) { color: var(--text); font-weight: 600; }
  :global(.tok-attr) { color: var(--status-warn); }
  :global(.tok-punct) { color: var(--text-muted); }
  :global(.file-search-match) {
    background-color: color-mix(in srgb, var(--status-warn) 32%, transparent);
    color: inherit;
    border-radius: 2px;
  }
  :global(.file-search-match-active) {
    background-color: color-mix(in srgb, var(--status-warn) 62%, transparent);
    outline: 1px solid var(--status-warn);
  }
</style>
