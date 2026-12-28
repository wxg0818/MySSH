<script lang="ts">
  // The card's "+" (2026-12-11): set a host's dashboard group and tags without the
  // full editor. Edits are local until the popover closes, then saved in one call
  // (`set_host_meta`) and the hosts reloaded — a reload restarts the pollers, so it
  // happens once, not per click.
  import { onDestroy, onMount } from 'svelte';
  import type { HostDto, HostGroupDto } from '$lib/bindings';
  import { Icon } from '$lib/theme';
  import { reloadHosts, setHostMeta } from '$lib/ipc/commands';
  import { lastError } from '$lib/stores/notifications';
  import HostGroupGlyph from './HostGroupGlyph.svelte';

  let {
    host,
    groups,
    anchor,
    onClose
  }: {
    host: HostDto;
    groups: readonly HostGroupDto[];
    /** Optional fixed viewport coordinates when opened from icon/list context menus. */
    anchor?: { x: number; y: number };
    onClose: () => void;
  } = $props();

  // Seeded once; the popover is mounted per open.
  // svelte-ignore state_referenced_locally
  let groupId = $state<string | null>(host.groupId ?? null);
  // svelte-ignore state_referenced_locally
  let tags = $state<string[]>([...host.tags]);
  let draft = $state('');
  let inputEl = $state<HTMLInputElement>();
  let popEl = $state<HTMLDivElement>();
  let pos = $state<{ left: number; top: number } | null>(null);

  $effect(() => {
    if (!anchor || !popEl) {
      pos = null;
      return;
    }
    const pad = 12;
    const rect = popEl.getBoundingClientRect();
    const left = Math.max(pad, Math.min(anchor.x, window.innerWidth - rect.width - pad));
    const top = Math.max(pad, Math.min(anchor.y, window.innerHeight - rect.height - pad));
    pos = { left, top };
  });

  // svelte-ignore state_referenced_locally
  const before = JSON.stringify([host.groupId ?? null, host.tags]);
  const changed = (): boolean => JSON.stringify([groupId, tags]) !== before;

  onMount(() => inputEl?.focus());

  // Saved however it closes: Done, Escape or a press outside.
  onDestroy(() => {
    if (!changed()) return;
    const name = host.name;
    const next = { groupId, tags: [...tags] };
    void setHostMeta(name, next.groupId, next.tags)
      .then(() => reloadHosts())
      .catch((e: unknown) => lastError.set(e instanceof Error ? e.message : String(e)));
  });

  function addTag(): void {
    const tag = draft.trim();
    if (tag && !tags.includes(tag)) tags = [...tags, tag];
    draft = '';
  }

  function onKey(e: KeyboardEvent): void {
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault();
      addTag();
    } else if (e.key === 'Backspace' && !draft && tags.length) {
      tags = tags.slice(0, -1);
    } else if (e.key === 'Escape') {
      e.stopPropagation();
      onClose();
    }
  }

  const option =
    'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm text-fg transition ' +
    'hover:bg-surface-inset focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus';
</script>

<div
  bind:this={popEl}
  data-meta-pop
  role="dialog"
  aria-label="设置 {host.name} 的分组和标签"
  class="{anchor
    ? 'fixed z-50 w-72 max-w-[calc(100vw-1.5rem)]'
    : 'absolute left-3 right-3 top-24 z-30 max-w-xs'} rounded-xl border border-default bg-surface-raised p-2 shadow-soft"
  style:left={anchor ? `${pos?.left ?? anchor.x}px` : undefined}
  style:top={anchor ? `${pos?.top ?? anchor.y}px` : undefined}
>
  <p class="px-2 pb-1 pt-1 text-[11px] text-faint">分组</p>
  <div role="radiogroup" aria-label="分组" class="max-h-44 overflow-y-auto">
    {#each [null, ...groups] as group (group?.id ?? '')}
      {@const on = (group?.id ?? null) === groupId}
      <button type="button" role="radio" aria-checked={on} class={option} onclick={() => (groupId = group?.id ?? null)}>
        <span
          class="h-3 w-3 shrink-0 rounded-full {on ? 'border-4 border-primary' : 'border-2 border-strong'}"
        ></span>
        {#if group}
          <HostGroupGlyph icon={group.icon} color={group.color} />
          <span class="truncate">{group.name}</span>
        {:else}
          <span class="text-muted">不分组</span>
        {/if}
      </button>
    {/each}
  </div>

  <p class="px-2 pb-1 pt-2 text-[11px] text-faint">标签</p>
  <div class="mx-1 flex flex-wrap items-center gap-1 rounded-lg border border-default px-1.5 py-1">
    {#each tags as tag (tag)}
      <span class="inline-flex items-center gap-0.5 rounded-full bg-surface-inset px-2 py-0.5 text-xs text-muted">
        {tag}
        <button
          type="button"
          class="grid h-4 w-4 place-items-center rounded-full opacity-70 hover:opacity-100"
          aria-label="删除标签 {tag}"
          onclick={() => (tags = tags.filter((t) => t !== tag))}
        >
          <Icon name="close" size={10} />
        </button>
      </span>
    {/each}
    <input
      bind:this={inputEl}
      bind:value={draft}
      onkeydown={onKey}
      onblur={addTag}
      class="min-w-[5rem] flex-1 bg-transparent px-1 py-0.5 text-sm text-fg outline-none placeholder:text-faint"
      placeholder="输入后回车"
      aria-label="添加标签"
    />
  </div>

  <div class="mt-2 flex justify-end">
    <button
      type="button"
      class="rounded-full bg-primary px-3.5 py-1 text-xs font-medium text-primary-fg hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
      onclick={onClose}
    >
      完成
    </button>
  </div>
</div>
