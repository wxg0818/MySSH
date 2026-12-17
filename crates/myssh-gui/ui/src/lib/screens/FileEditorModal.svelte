<script lang="ts">
  // Syntax-highlighted inline text editor modal for SFTP files.
  // Uses the transparent-textarea-over-highlighted-`<pre>` overlay pattern so it
  // reuses `highlightPreview`'s exact per-language tokenizer and semantic color
  // tokens without pulling in a heavyweight editor bundle.
  import { tick } from 'svelte';
  import Modal from '$lib/components/Modal.svelte';
  import { Button } from '$lib/theme';
  import { baseName } from '$lib/stores/sftp';
  import { highlightPreview, LANGUAGE_LABELS } from './previewHighlight';

  export interface FileEditorCopy {
    title: string;
    loading: string;
    unsaved: string;
    saveHint: string;
    cancel: string;
    save: string;
    saving: string;
    close: string;
  }

  let {
    path,
    content,
    loading = false,
    loaded = true,
    saving = false,
    error = null,
    copy,
    onSave,
    onClose
  }: {
    path: string;
    content: string;
    loading?: boolean;
    loaded?: boolean;
    saving?: boolean;
    error?: string | null;
    copy: FileEditorCopy;
    onSave: (nextContent: string) => void;
    onClose: () => void;
  } = $props();

  let draft = $state('');
  let initializedKey = $state<string | null>(null);
  let textareaEl = $state<HTMLTextAreaElement>();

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
  const lineCount = $derived(Math.max(1, draft.split('\n').length));
  const indentUnit = $derived(baseName(path).toLowerCase() === 'makefile' ? '\t' : '  ');

  function handleKeydown(event: KeyboardEvent): void {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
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
      {#if rendered.language !== 'text'}
        <span
          class="shrink-0 rounded-full bg-surface-inset px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide text-faint"
        >
          {LANGUAGE_LABELS[rendered.language] ?? rendered.language}
        </span>
      {/if}
    </div>
  </header>

  {#if error}
    <div
      role="alert"
      class="border-b border-default bg-status-crit/10 px-5 py-2 text-xs text-status-crit"
    >
      {error}
    </div>
  {/if}

  <div class="relative h-[56vh] min-h-[18rem] flex-1 overflow-auto bg-surface-inset/40">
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
          >{@html rendered.html}{draft.endsWith('\n') || draft.length === 0 ? '\n' : ''}</pre>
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
</style>
