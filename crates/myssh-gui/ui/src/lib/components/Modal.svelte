<script lang="ts">
  // A centered dialog over a scrim (tech-gui.md §2.2 forms/results). Same overlay
  // language as the command palette — role="dialog", Escape to dismiss, backdrop
  // click to close — but a solid raised surface for readable forms. Content is
  // passed in; the chrome (scrim, box, key handling) is fixed here so the snippet
  // dialogs don't each re-implement it.
  import { onDestroy, type Snippet } from 'svelte';
  import { get } from 'svelte/store';
  import { dialogs } from '$lib/stores/dialogs';
  import { shellCopy } from './shellCopy';

  let {
    label,
    onClose,
    backdropCloses = true,
    size = 'default',
    children
  }: {
    label: string;
    onClose: () => void;
    backdropCloses?: boolean;
    size?: 'default' | 'wide';
    children: Snippet;
  } = $props();

  // Dialogs can stack (the passphrase prompt opens on its own over any other):
  // Escape closes only the top one, and the one opened last is drawn on top.
  // Base layer 65 keeps modals above workspace dividers (z-45), palette/drag
  // overlays (z-50), and context menus (z-60).
  const id = Symbol('dialog');
  dialogs.update((open) => [...open, id]);
  onDestroy(() => dialogs.update((open) => open.filter((d) => d !== id)));
  const layer = $derived(65 + $dialogs.indexOf(id));

  function onKeydown(e: KeyboardEvent): void {
    if (e.key === 'Escape' && get(dialogs).at(-1) === id) {
      e.preventDefault();
      onClose();
    }
  }
</script>

<svelte:window onkeydown={onKeydown} />

<div
  class="pointer-events-auto fixed inset-0 flex items-start justify-center px-4 pt-[12vh]"
  style="z-index: {layer};"
  role="dialog"
  aria-modal="true"
  aria-label={label}
>
  <button
    type="button"
    tabindex="-1"
    aria-label={$shellCopy.dismiss}
    class="absolute inset-0 bg-overlay"
    onclick={() => backdropCloses && onClose()}
  ></button>

  <div
    class="relative flex w-full flex-col overflow-hidden rounded-2xl border border-default bg-surface-raised shadow-soft {size ===
    'wide'
      ? 'max-h-[84vh] max-w-4xl'
      : 'max-h-[76vh] max-w-lg'}"
  >
    {@render children()}
  </div>
</div>
