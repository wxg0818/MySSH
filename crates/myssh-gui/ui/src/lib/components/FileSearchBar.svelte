<script lang="ts">
  // Lightweight exact-match search bar shared by SFTP file preview and inline file editor.
  import { Icon } from '$lib/theme';

  let {
    query = $bindable(''),
    matchIndex,
    matchCount,
    onStep,
    onClose,
    onReady
  }: {
    query: string;
    matchIndex: number;
    matchCount: number;
    onStep: (direction: -1 | 1) => void;
    onClose: () => void;
    onReady?: (input: HTMLInputElement) => void;
  } = $props();

  let input = $state<HTMLInputElement>();
  $effect(() => {
    if (input) onReady?.(input);
  });

  const noMatch = $derived(query !== '' && matchCount === 0);
  const countText = $derived(
    query === ''
      ? ''
      : matchCount === 0
        ? '无结果'
        : `${matchIndex + 1} / ${matchCount}`
  );

  function onKeydown(e: KeyboardEvent): void {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') {
      e.preventDefault();
      e.stopPropagation();
      input?.focus();
      input?.select();
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      if (matchCount > 0) onStep(e.shiftKey ? -1 : 1);
    }
  }
</script>

<div
  class="flex items-center gap-1.5 border-b border-default bg-surface-inset/70 px-5 py-2 text-xs"
  role="search"
  aria-label="在文件中查找"
>
  <span class="text-faint"><Icon name="search" size={13} /></span>
  <input
    bind:this={input}
    bind:value={query}
    onkeydown={onKeydown}
    type="text"
    spellcheck="false"
    autocomplete="off"
    placeholder="精准查找内容…"
    aria-label="精准查找内容"
    class="h-7 w-60 max-w-full rounded-md border bg-surface px-2 text-xs text-fg outline-none focus:border-primary
      {noMatch ? 'border-status-crit/60 bg-status-crit/5' : 'border-default'}"
  />
  <span class="min-w-14 text-center font-mono text-[11px] tabular-nums {noMatch ? 'text-status-crit' : 'text-muted'}">
    {countText}
  </span>
  <button
    type="button"
    class="grid h-6 w-6 place-items-center rounded text-muted transition hover:bg-surface hover:text-fg disabled:cursor-not-allowed disabled:opacity-40"
    title="上一处 (Shift+Enter)"
    aria-label="上一处"
    disabled={matchCount === 0}
    onclick={() => onStep(-1)}
  >
    <Icon name="collapse" size={13} />
  </button>
  <button
    type="button"
    class="grid h-6 w-6 place-items-center rounded text-muted transition hover:bg-surface hover:text-fg disabled:cursor-not-allowed disabled:opacity-40"
    title="下一处 (Enter)"
    aria-label="下一处"
    disabled={matchCount === 0}
    onclick={() => onStep(1)}
  >
    <Icon name="expand" size={13} />
  </button>
  <button
    type="button"
    class="ml-auto grid h-6 w-6 place-items-center rounded text-muted transition hover:bg-surface hover:text-fg"
    title="关闭查找 (Esc)"
    aria-label="关闭查找"
    onclick={onClose}
  >
    <Icon name="close" size={13} />
  </button>
</div>
