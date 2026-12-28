<script lang="ts">
  // Finder-style icon-grid view: clean host tiles with OS/probe glyphs, status badges,
  // and zoomable density. Single-click selects (clicking empty canvas clears selection);
  // right-click (or Shift+F10 / ContextMenu) selects and opens the shared HostActionMenu.
  import type { HostDto, HostGroupDto } from '$lib/bindings';
  import { StatusDot, Icon } from '$lib/theme';
  import { statuses } from '$lib/stores/statuses';
  import { latencies, formatLatency } from '$lib/stores/latency';
  import { hostStatusDot } from '$lib/stores/palette';
  import { streamerMode, displayHostname } from '$lib/stores/streamer';
  import { groupColor } from './hostGroups';
  import { osIcon } from './cardFormat';
  import type { ServerCard } from './serverCard';

  type CardGroup = { tag: string | null; cards: ServerCard[] };
  type LiftState = { grid: string | null; index: number; dx: number; dy: number } | null;

  let {
    visibleCards,
    groups,
    groupByTag,
    collapsed,
    searching,
    hostGroups,
    iconSize,
    lifted,
    selectedHost,
    onToggleFold,
    onSelect,
    onContextMenu,
    onGripDown,
    onGripMove,
    onGripUp,
    onEndDrag
  }: {
    visibleCards: ServerCard[];
    groups: CardGroup[];
    groupByTag: boolean;
    collapsed: readonly string[];
    searching: boolean;
    hostGroups: readonly HostGroupDto[];
    iconSize: number;
    lifted: LiftState;
    selectedHost: HostDto | null;
    onToggleFold: (key: string) => void;
    onSelect: (host: HostDto | null) => void;
    onContextMenu: (card: ServerCard, point: { x: number; y: number }) => void;
    onGripDown: (e: PointerEvent, run: ServerCard[], index: number, grid: string | null) => void;
    onGripMove: (e: PointerEvent) => void;
    onGripUp: (e: PointerEvent) => void;
    onEndDrag: () => void;
  } = $props();

  const scale = $derived(iconSize / 100);
  const tileMinPx = $derived(Math.round(108 + scale * 56));
  const boxPx = $derived(Math.round(52 + scale * 28));
  const glyphPx = $derived(Math.round(24 + scale * 14));
  const showLatency = $derived(iconSize >= 25);
  const showHostAddress = $derived(iconSize >= 68);

  function openKeyboardMenu(e: KeyboardEvent, card: ServerCard): void {
    e.preventDefault();
    const el = e.currentTarget as HTMLElement;
    const rect = el.getBoundingClientRect();
    onSelect(card.host);
    onContextMenu(card, { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 });
  }

  function onTileKeydown(e: KeyboardEvent, card: ServerCard, run: ServerCard[], index: number): void {
    if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
      openKeyboardMenu(e, card);
      return;
    }
    const stepMap: Record<string, number> = {
      ArrowLeft: -1,
      ArrowUp: -1,
      ArrowRight: 1,
      ArrowDown: 1
    };
    const step = stepMap[e.key];
    if (step !== undefined && !e.altKey && !e.metaKey && !e.ctrlKey) {
      e.preventDefault();
      const next = Math.max(0, Math.min(run.length - 1, index + step));
      if (next === index) return;
      onSelect(run[next].host);
      const container = (e.currentTarget as HTMLElement).closest('[data-cards]');
      container?.querySelectorAll<HTMLElement>('[data-grip]')[next]?.focus();
    } else if (e.key === 'Home') {
      e.preventDefault();
      onSelect(run[0].host);
      (e.currentTarget as HTMLElement).closest('[data-cards]')?.querySelectorAll<HTMLElement>('[data-grip]')[0]?.focus();
    } else if (e.key === 'End') {
      e.preventDefault();
      const last = run.length - 1;
      onSelect(run[last].host);
      (e.currentTarget as HTMLElement).closest('[data-cards]')?.querySelectorAll<HTMLElement>('[data-grip]')[last]?.focus();
    }
  }
</script>

{#if groupByTag}
  <div class="flex flex-col gap-6">
    {#each groups as group, g (group.tag ?? '')}
      {@const key = group.tag ?? ''}
      {@const open = searching || !collapsed.includes(key)}
      <section aria-label="{group.tag ?? '无标签'} 主机">
        <h2 class="mb-3">
          <button
            type="button"
            class="flex w-full items-center gap-2 rounded-lg text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
            aria-expanded={open}
            aria-controls="dashboard-section-{g}"
            disabled={searching}
            onclick={() => onToggleFold(key)}
          >
            <span class="inline-flex text-faint transition-transform {open ? '' : '-rotate-90'}">
              <Icon name="chevron" size={14} />
            </span>
            <span class="truncate text-sm font-semibold {group.tag === null ? 'italic text-muted' : ''}">
              {group.tag ?? '无标签'}
            </span>
            <span class="text-xs tabular-nums text-faint">{group.cards.length}</span>
            <span class="flex-1 border-t border-default"></span>
          </button>
        </h2>
        <div
          id="dashboard-section-{g}"
          data-cards
          class="{open ? 'grid' : 'hidden'} gap-2.5"
          style:grid-template-columns="repeat(auto-fill, minmax(min({tileMinPx}px, 100%), 1fr))"
        >
          {#each group.cards as card, i (card.host)}
            {@render iconTile(card, group.cards, i, key)}
          {/each}
        </div>
      </section>
    {/each}
  </div>
{:else}
  <div
    data-cards
    class="grid gap-2.5"
    style:grid-template-columns="repeat(auto-fill, minmax(min({tileMinPx}px, 100%), 1fr))"
  >
    {#each visibleCards as card, i (card.host)}
      {@render iconTile(card, visibleCards, i, null)}
    {/each}
  </div>
{/if}

{#snippet iconTile(card: ServerCard, run: ServerCard[], i: number, grid: string | null)}
  {@const lift = lifted && lifted.grid === grid && lifted.index === i ? lifted : null}
  {@const connection = $statuses.get(card.host.name)}
  {@const latency = $latencies.get(card.host.name)}
  {@const hostGroup = hostGroups.find((group) => group.id === card.host.groupId)}
  {@const tone = hostGroup ? groupColor(hostGroup.color) : null}
  {@const maskedHost = displayHostname(card.host.hostname, $streamerMode)}
  {@const address = `${card.host.user}@${maskedHost}:${card.host.port}`}
  {@const down = connection?.kind === 'failed'}
  {@const selected = selectedHost === card.host}
  <div
    data-card
    class="relative {lift ? 'z-20 opacity-90' : ''}"
    style:transform={lift ? `translate(${lift.dx}px, ${lift.dy}px)` : undefined}
  >
    <button
      type="button"
      data-grip
      aria-pressed={selected}
      aria-label="{card.host.name}，{down ? '离线' : formatLatency(latency)}"
      aria-describedby="dashboard-reorder-help"
      title={[
        card.host.name,
        address,
        card.host.monitoring !== 'ssh'
          ? `端口检测 :${card.host.monitorPort ?? card.host.port}`
          : card.osInfo ?? '系统信息未知',
        '单击选中，右键打开操作菜单'
      ].join('\n')}
      class="flex w-full flex-col items-center rounded-xl px-2 py-2.5 text-center transition-colors touch-none
        focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus
        {selected ? 'bg-primary-soft' : 'hover:bg-surface-inset/60'}
        {lift ? 'cursor-grabbing' : 'cursor-default'}"
      onclick={() => onSelect(card.host)}
      oncontextmenu={(e) => {
        e.preventDefault();
        onSelect(card.host);
        onContextMenu(card, { x: e.clientX, y: e.clientY });
      }}
      onpointerdown={(e) => onGripDown(e, run, i, grid)}
      onpointermove={onGripMove}
      onpointerup={onGripUp}
      onpointercancel={onEndDrag}
      onlostpointercapture={onEndDrag}
      onkeydown={(e) => onTileKeydown(e, card, run, i)}
    >
      <span
        class="tile-vessel relative mb-2 grid shrink-0 place-items-center rounded-2xl border bg-surface transition-colors
          {selected ? 'border-primary ring-2 ring-primary/25' : 'border-default'}
          {tone ? 'has-group-tone' : 'text-primary'}"
        style:width="{boxPx}px"
        style:height="{boxPx}px"
        style:--group-light={tone?.light}
        style:--group-dark={tone?.dark}
      >
        <Icon name={card.host.monitoring !== 'ssh' ? 'plug' : osIcon(card.osInfo)} size={glyphPx} />
        <span
          class="absolute -right-1 -top-1 grid place-items-center rounded-full bg-bg p-0.5"
          title={card.failure
            ? $streamerMode ? '主播模式下不显示详情' : card.failure
            : `Connection: ${connection?.kind ?? 'unknown'}`}
        >
          <StatusDot
            status={hostStatusDot(connection)}
            size={9}
            label="{card.host.name} status: {connection?.kind ?? 'unknown'}"
          />
        </span>
        {#if card.hostKey}
          <span
            class="absolute -bottom-1 -left-1 grid h-5 w-5 place-items-center rounded-full border border-status-warn/50 bg-surface text-status-warn shadow-soft"
            title="主机密钥已变更（右键核验）"
          >
            <Icon name="shield" size={11} />
          </span>
        {:else if card.tunnel?.running}
          <span
            class="absolute -bottom-1 -left-1 grid h-5 w-5 place-items-center rounded-full border border-connect-border bg-surface text-connect shadow-soft"
            title="隧道：{card.tunnel.label}"
          >
            <Icon name="tunnel" size={11} />
          </span>
        {/if}
      </span>

      <span
        class="line-clamp-2 max-w-full break-all rounded-md px-1.5 py-0.5 text-xs font-medium leading-4 transition-colors
          {selected ? 'bg-primary text-primary-fg' : 'text-fg'}"
      >
        {card.host.name}
      </span>

      {#if showLatency}
        <span class="mt-0.5 flex max-w-full items-center justify-center gap-1 text-xs tabular-nums text-muted">
          <span class="shrink-0 {down ? 'text-status-crit' : ''}">{down ? '离线' : formatLatency(latency)}</span>
          {#if showHostAddress}
            <span aria-hidden="true" class="text-faint">·</span>
            <span class="truncate font-mono text-faint">{maskedHost}</span>
          {/if}
        </span>
      {/if}
    </button>
  </div>
{/snippet}

<style>
  .tile-vessel {
    box-shadow: var(--shadow-soft);
    transition:
      width 180ms cubic-bezier(0.22, 1, 0.36, 1),
      height 180ms cubic-bezier(0.22, 1, 0.36, 1),
      border-color 150ms ease;
  }

  .tile-vessel.has-group-tone {
    color: var(--group-light);
    background: color-mix(in srgb, var(--group-light) 9%, var(--surface));
  }

  :global(:root[data-theme='dark']) .tile-vessel.has-group-tone {
    color: var(--group-dark);
    background: color-mix(in srgb, var(--group-dark) 12%, var(--surface));
  }
</style>
