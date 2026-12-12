<script lang="ts">
  // Asks before remote entries are deleted (2026-12-10): a context-menu click used to
  // delete at once, with no undo on the server. Same shape as PasswordCopyConfirm —
  // warning glyph, the consequence in one line, Cancel focused on open so a stray
  // Enter keeps the files. Strings come from SftpView's language-following `copy`.
  import { onMount } from 'svelte';
  import type { FileEntryDto } from '$lib/bindings';
  import Modal from '$lib/components/Modal.svelte';
  import { Button, Icon } from '$lib/theme';

  /** How many names the dialog lists before it summarises the rest. */
  const SHOWN = 5;

  type DeleteConfirmCopy = {
    title: string;
    body: (count: number) => { before: string; after: string };
    bodyOne: { before: string; middle: string; after: string };
    more: (count: number) => string;
    folderNote: string;
    cancel: string;
    confirm: string;
    close: string;
  };

  let {
    hostName,
    entries,
    copy,
    onConfirm,
    onCancel
  }: {
    hostName: string;
    entries: FileEntryDto[];
    copy: DeleteConfirmCopy;
    onConfirm: () => void;
    onCancel: () => void;
  } = $props();

  let cancelButton = $state<HTMLElement>();
  onMount(() => cancelButton?.querySelector('button')?.focus());

  const single = $derived(entries.length === 1 ? entries[0] : null);
  const shown = $derived(entries.slice(0, SHOWN));
  const hidden = $derived(entries.length - shown.length);
  const hasFolder = $derived(entries.some((e) => e.isDir));
  const parts = $derived(copy.body(entries.length));
</script>

<Modal label={copy.title} onClose={onCancel}>
  <div class="space-y-3 px-5 py-4">
    <div class="flex items-start gap-3">
      <span class="mt-0.5 text-status-warn"><Icon name="warning" size={18} /></span>
      <div class="min-w-0 flex-1 space-y-2">
        <h2 class="text-sm font-semibold">{copy.title}</h2>
        <p class="text-sm text-muted">
          {#if single}
            {copy.bodyOne.before}<span class="font-mono text-fg">{hostName}</span>{copy.bodyOne.middle}<span
              class="break-all font-mono text-fg">{single.name}</span
            >{copy.bodyOne.after}
          {:else}
            {parts.before}<span class="font-mono text-fg">{hostName}</span>{parts.after}
          {/if}
        </p>
        {#if !single}
          <ul class="max-h-32 space-y-0.5 overflow-y-auto rounded-lg bg-surface-inset px-3 py-2 font-mono text-xs text-fg">
            {#each shown as entry, i (i)}
              <li class="flex items-center gap-1.5 truncate" title={entry.path}>
                <Icon name={entry.isDir ? 'folder' : 'file'} size={12} />
                <span class="truncate">{entry.name}</span>
              </li>
            {/each}
            {#if hidden > 0}
              <li class="text-faint">{copy.more(hidden)}</li>
            {/if}
          </ul>
        {/if}
        {#if hasFolder}
          <p class="text-xs text-faint">{copy.folderNote}</p>
        {/if}
      </div>
      <button
        type="button"
        class="ml-auto shrink-0 rounded-lg p-1 text-muted transition hover:bg-surface-inset hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
        aria-label={copy.close}
        title={copy.close}
        onclick={onCancel}
      >
        <Icon name="close" size={15} />
      </button>
    </div>
    <div class="flex justify-end gap-2 pt-1">
      <span bind:this={cancelButton}>
        <Button variant="ghost" onclick={onCancel}>{copy.cancel}</Button>
      </span>
      <!-- Destructive, so not the accent fill: the one red action in the dialog. -->
      <button
        type="button"
        class="inline-flex items-center justify-center gap-2 rounded-full border border-strong px-7 py-2.5 text-sm font-medium text-status-crit transition hover:bg-surface-inset focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
        onclick={onConfirm}
      >
        <Icon name="trash" size={14} />
        {copy.confirm}
      </button>
    </div>
  </div>
</Modal>
