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

  const ALL_KEY = '__all__';

  let groupTrackEl = $state<HTMLDivElement>();
  let pillRect = $state<{ top: number; height: number } | null>(null);
  let pillAnimated = $state(false);
  let pillStretch = $state<'none' | 'near' | 'far'>('none');
  let pillAnimKey = $state(0);
  let previousKey: string | null = null;

  function keyOf(id: string | null): string {
    return id ?? ALL_KEY;
  }

  function indexOfKey(key: string): number {
    if (key === ALL_KEY) return 0;
    const idx = groups.findIndex((g) => g.id === key);
    return idx >= 0 ? idx + 1 : 0;
  }

  function syncGroupPill(id: string | null, animate: boolean): void {
    if (!groupTrackEl) return;
    const targetKey = keyOf(id);
    const btn = [...groupTrackEl.querySelectorAll<HTMLElement>('[data-group-id]')].find(
      (el) => el.dataset.groupId === targetKey
    );
    if (!btn) return;
    const trackRect = groupTrackEl.getBoundingClientRect();
    const btnRect = btn.getBoundingClientRect();
    const next = { top: btnRect.top - trackRect.top, height: btn.offsetHeight };
    if (animate && previousKey !== null && previousKey !== targetKey) {
      const dist = Math.abs(indexOfKey(targetKey) - indexOfKey(previousKey));
      pillAnimated = true;
      pillStretch = dist >= 2 ? 'far' : 'near';
      pillAnimKey += 1;
    } else if (!animate) {
      pillAnimated = false;
      pillStretch = 'none';
    }
    pillRect = next;
    previousKey = targetKey;
  }

  $effect(() => {
    const id = selected;
    // Re-measure if group list mutates (add/delete/rename).
    void groups.length;
    if (!groupTrackEl) return;
    const nextKey = keyOf(id);
    syncGroupPill(id, previousKey !== null && previousKey !== nextKey);
  });

  $effect(() => {
    const el = groupTrackEl;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      syncGroupPill(selected, false);
    });
    ro.observe(el);
    return () => ro.disconnect();
  });

  const rowClass =
    'relative z-10 flex w-full min-w-0 items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs font-medium ' +
    'transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus';
  const idleRow = 'text-muted hover:bg-surface-inset hover:text-fg';
</script>

<nav aria-label="主机分组" class="flex min-h-0 min-w-0 flex-col border-r border-default bg-surface">
  <div class="shrink-0 px-3 pt-3 pb-1">
    <h2 class="px-2.5 text-xs font-semibold text-muted">分组导航</h2>
  </div>
  <div class="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-3 pt-1">
    <div bind:this={groupTrackEl} class="relative">
      {#if pillRect}
        <div
          data-group-fluid-pill
          aria-hidden="true"
          class="fluid-pill-v-wrap"
          class:fluid-pill-animated={pillAnimated}
          style:height="{pillRect.height}px"
          style:opacity={1}
          style:transform="translate3d(0, {pillRect.top}px, 0)"
        >
          {#key pillAnimKey}
            <div
              class="fluid-pill-v-body {pillStretch === 'far'
                ? 'fluid-pill-v-stretch-far'
                : pillStretch === 'near'
                  ? 'fluid-pill-v-stretch-near'
                  : ''}"
              onanimationend={() => (pillStretch = 'none')}
            ></div>
          {/key}
        </div>
      {/if}
      <div class="space-y-1">
        {@render groupRow(null, ALL_HOSTS_LABEL, total)}
        {#if groups.length > 0}
          <div class="my-1.5 border-t border-default/60" aria-hidden="true"></div>
          {#each groups as group (group.id)}
            {@render groupRow(group.id, group.name, counts.get(group.id) ?? 0, group)}
          {/each}
        {/if}
      </div>
    </div>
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
  {@const active = selected === id}
  <button
    type="button"
    data-group-id={id ?? ALL_KEY}
    aria-pressed={active}
    aria-label={label}
    title="{label} · {count} 台主机"
    class="{rowClass} {active
      ? pillRect
        ? 'border-transparent text-primary'
        : 'border-primary-border/75 bg-primary-soft text-primary'
      : `border-transparent ${idleRow}`}"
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
