<script lang="ts">
  import type { HostGroupDto } from '$lib/bindings';
  import { Icon } from '$lib/theme';
  import { ALL_HOSTS_LABEL } from './hostGroups';
  import HostGroupGlyph from './HostGroupGlyph.svelte';

  let {
    groups,
    counts,
    total,
    selected,
    onSelect,
    onManage
  }: {
    groups: readonly HostGroupDto[];
    counts: ReadonlyMap<string, number>;
    total: number;
    selected: string | null;
    onSelect: (id: string | null) => void;
    onManage: (event: MouseEvent) => void;
  } = $props();

  const rowClass =
    'flex w-full min-w-0 items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs font-medium ' +
    'transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus';
  const idleRow = 'text-muted hover:bg-surface-inset hover:text-fg';
</script>

<nav aria-label="主机分组" class="flex min-h-0 min-w-0 flex-col border-r border-default bg-surface">
  <div class="shrink-0 border-b border-default p-3">
    <h2 class="mb-2 px-2.5 text-xs font-semibold text-muted">分组导航</h2>
    {@render groupRow(null, ALL_HOSTS_LABEL, total)}
  </div>
  <div class="min-h-0 flex-1 space-y-1 overflow-y-auto overscroll-contain p-3">
    {#each groups as group (group.id)}
      {@render groupRow(group.id, group.name, counts.get(group.id) ?? 0, group)}
    {/each}
  </div>
  <div class="shrink-0 border-t border-default p-3">
    <button
      type="button"
      class="{rowClass} border-default {idleRow}"
      onclick={onManage}
    >
      <Icon name="settings" size={15} />
      <span class="min-w-0 flex-1 truncate text-left">管理分组</span>
    </button>
  </div>
</nav>

{#snippet groupRow(id: string | null, label: string, count: number, group?: HostGroupDto)}
  <button
    type="button"
    aria-pressed={selected === id}
    aria-label={label}
    title="{label} · {count} 台主机"
    class="{rowClass} {selected === id ? 'bg-connect-surface text-connect' : idleRow}"
    class:border-default={id === null}
    class:border-connect-border={id !== null && selected === id}
    class:border-transparent={id !== null && selected !== id}
    onclick={() => onSelect(id)}
  >
    {#if id === null}
      <Icon name="dashboard" size={15} />
    {:else}
      <HostGroupGlyph icon={group?.icon} color={group?.color} />
    {/if}
    <span class="min-w-0 flex-1 truncate text-left">{label}</span>
    <span class="shrink-0 tabular-nums opacity-75" aria-hidden="true">{count}</span>
  </button>
{/snippet}
