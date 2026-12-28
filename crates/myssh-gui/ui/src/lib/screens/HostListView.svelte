<script lang="ts">
  // Finder-style dense list view: sticky sortable column headers, rounded alternating
  // zebra-striped rows, collapsible tag group rows, single-click selection, right-click
  // context menu, and native single-column drag reordering via cardDrag.ts.
  import type { HostDto, HostGroupDto } from '$lib/bindings';
  import { StatusDot, Icon } from '$lib/theme';
  import { statuses } from '$lib/stores/statuses';
  import { latencies, latencyStatus, formatLatency } from '$lib/stores/latency';
  import { hostStatusDot } from '$lib/stores/palette';
  import { streamerMode, displayHostname } from '$lib/stores/streamer';
  import type { CardSort, SortDirection } from '$lib/stores/dashboardView';
  import { formatUptime, osIcon } from './cardFormat';
  import type { ServerCard } from './serverCard';
  import HostGroupChip from './HostGroupChip.svelte';

  type CardGroup = { tag: string | null; cards: ServerCard[] };
  type LiftState = { grid: string | null; index: number; dx: number; dy: number } | null;

  let {
    visibleCards,
    groups,
    groupByTag,
    collapsed,
    searching,
    hostGroups,
    sort,
    sortDir,
    lifted,
    selectedHost,
    copiedHost,
    onToggleFold,
    onToggleSort,
    onSelect,
    onContextMenu,
    onConnect,
    onCopyAddress,
    onEditMeta,
    onVerifyHostKey,
    onGripDown,
    onGripMove,
    onGripUp,
    onEndDrag,
    onGripKey
  }: {
    visibleCards: ServerCard[];
    groups: CardGroup[];
    groupByTag: boolean;
    collapsed: readonly string[];
    searching: boolean;
    hostGroups: readonly HostGroupDto[];
    sort: CardSort;
    sortDir: SortDirection;
    lifted: LiftState;
    selectedHost: HostDto | null;
    copiedHost: string | null;
    onToggleFold: (key: string) => void;
    onToggleSort: (col: Exclude<CardSort, 'custom'>) => void;
    onSelect: (host: HostDto | null) => void;
    onContextMenu: (card: ServerCard, point: { x: number; y: number }) => void;
    onConnect: (host: HostDto) => void;
    onCopyAddress: (host: HostDto) => void;
    onEditMeta: (host: HostDto, point: { x: number; y: number }) => void;
    onVerifyHostKey: (card: ServerCard) => void;
    onGripDown: (e: PointerEvent, run: ServerCard[], index: number, grid: string | null) => void;
    onGripMove: (e: PointerEvent) => void;
    onGripUp: (e: PointerEvent) => void;
    onEndDrag: () => void;
    onGripKey: (e: KeyboardEvent, run: ServerCard[], index: number) => void;
  } = $props();

  const listCols =
    'grid items-center gap-2.5 [grid-template-columns:minmax(9.5rem,1.45fr)_minmax(11.5rem,1.65fr)_minmax(9rem,1.3fr)_minmax(5.25rem,0.72fr)_minmax(5.75rem,0.8fr)_minmax(8rem,1.15fr)_6.25rem]';

  function ariaSort(col: Exclude<CardSort, 'custom'>): 'ascending' | 'descending' | 'none' {
    if (sort !== col) return 'none';
    return sortDir === 'asc' ? 'ascending' : 'descending';
  }
</script>

<div class="overflow-x-auto">
  <div role="grid" aria-label="主机列表" class="min-w-[49rem]">
    <!-- Sticky sortable column header -->
    <div
      role="row"
      class="{listCols} sticky top-0 z-10 mb-1 border-b border-default bg-bg/95 px-3 py-2 text-xs font-semibold text-muted backdrop-blur-sm"
    >
      <div role="columnheader" aria-sort={ariaSort('name')}>
        <button
          type="button"
          class="inline-flex items-center gap-1 rounded text-left transition hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
          onclick={() => onToggleSort('name')}
        >
          <span>名称</span>
          {#if sort === 'name'}
            <span class="inline-flex text-primary transition-transform {sortDir === 'asc' ? 'rotate-180' : ''}">
              <Icon name="chevron" size={12} />
            </span>
          {/if}
        </button>
      </div>
      <div role="columnheader">地址</div>
      <div role="columnheader">分组 / 标签</div>
      <div role="columnheader" aria-sort={ariaSort('latency')}>
        <button
          type="button"
          class="inline-flex items-center gap-1 rounded text-left transition hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
          onclick={() => onToggleSort('latency')}
        >
          <span>延迟</span>
          {#if sort === 'latency'}
            <span class="inline-flex text-primary transition-transform {sortDir === 'asc' ? 'rotate-180' : ''}">
              <Icon name="chevron" size={12} />
            </span>
          {/if}
        </button>
      </div>
      <div role="columnheader">运行时间</div>
      <div role="columnheader" aria-sort={ariaSort('os')}>
        <button
          type="button"
          class="inline-flex items-center gap-1 rounded text-left transition hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
          onclick={() => onToggleSort('os')}
        >
          <span>系统</span>
          {#if sort === 'os'}
            <span class="inline-flex text-primary transition-transform {sortDir === 'asc' ? 'rotate-180' : ''}">
              <Icon name="chevron" size={12} />
            </span>
          {/if}
        </button>
      </div>
      <div role="columnheader" class="text-right">操作</div>
    </div>

    {#if groupByTag}
      <div class="space-y-2">
        {#each groups as group, g (group.tag ?? '')}
          {@const key = group.tag ?? ''}
          {@const open = searching || !collapsed.includes(key)}
          <section aria-label="{group.tag ?? '无标签'} 主机">
            <h2 class="mb-1">
              <button
                type="button"
                class="flex w-full items-center gap-2 rounded-lg px-3 py-1.5 text-left text-xs font-semibold transition hover:bg-surface-inset/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
                aria-expanded={open}
                aria-controls="dashboard-section-{g}"
                disabled={searching}
                onclick={() => onToggleFold(key)}
              >
                <span class="inline-flex text-faint transition-transform {open ? '' : '-rotate-90'}">
                  <Icon name="chevron" size={13} />
                </span>
                <span class="truncate {group.tag === null ? 'italic text-muted' : 'text-fg'}">
                  {group.tag ?? '无标签'}
                </span>
                <span class="rounded-full bg-surface-inset px-2 py-0.5 text-xs tabular-nums text-muted">
                  {group.cards.length}
                </span>
              </button>
            </h2>
            <div id="dashboard-section-{g}" data-cards class="{open ? 'grid' : 'hidden'} grid-cols-1 gap-0.5">
              {#each group.cards as card, i (card.host)}
                {@render listRow(card, group.cards, i, key, true)}
              {/each}
            </div>
          </section>
        {/each}
      </div>
    {:else}
      <div data-cards class="grid grid-cols-1 gap-0.5">
        {#each visibleCards as card, i (card.host)}
          {@render listRow(card, visibleCards, i, null, false)}
        {/each}
      </div>
    {/if}
  </div>
</div>

{#snippet listRow(card: ServerCard, run: ServerCard[], i: number, grid: string | null, indented: boolean)}
  {@const lift = lifted && lifted.grid === grid && lifted.index === i ? lifted : null}
  {@const connection = $statuses.get(card.host.name)}
  {@const latency = $latencies.get(card.host.name)}
  {@const hostGroup = hostGroups.find((group) => group.id === card.host.groupId)}
  {@const address = `${card.host.user}@${displayHostname(card.host.hostname, $streamerMode)}:${card.host.port}`}
  {@const down = connection?.kind === 'failed'}
  {@const band = latencyStatus(latency)}
  {@const selected = selectedHost === card.host}
  <div
    data-card
    role="row"
    tabindex="-1"
    aria-selected={selected}
    class="{listCols} group relative rounded-lg px-3 py-2 text-xs transition-colors focus-visible:outline-none
      {selected
        ? 'bg-primary-soft ring-1 ring-inset ring-primary-border'
        : i % 2 === 1
          ? 'bg-surface-inset/45 hover:bg-primary-soft/50'
          : 'hover:bg-primary-soft/50'}
      {lift ? 'z-20 bg-surface-raised opacity-95 shadow-soft' : ''}"
    style:transform={lift ? `translate(${lift.dx}px, ${lift.dy}px)` : undefined}
    onclick={(e) => {
      if ((e.target as HTMLElement).closest('button')) return;
      onSelect(card.host);
    }}
    onkeydown={(e) => {
      if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
        e.preventDefault();
        const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
        onSelect(card.host);
        onContextMenu(card, { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 });
      }
    }}
    oncontextmenu={(e) => {
      e.preventDefault();
      onSelect(card.host);
      onContextMenu(card, { x: e.clientX, y: e.clientY });
    }}
  >
    <!-- 1. Name + Status + Drag grip -->
    <div role="cell" class="flex min-w-0 items-center gap-2 {indented ? 'pl-4' : ''}">
      <span
        class="shrink-0"
        title={card.failure
          ? $streamerMode ? '主播模式下不显示详情' : card.failure
          : `Connection: ${connection?.kind ?? 'unknown'}`}
      >
        <StatusDot
          status={hostStatusDot(connection)}
          size={8}
          label="{card.host.name} status: {connection?.kind ?? 'unknown'}"
        />
      </span>
      <span class="shrink-0 text-muted">
        <Icon name={card.host.monitoring !== 'ssh' ? 'plug' : osIcon(card.osInfo)} size={14} />
      </span>
      <button
        type="button"
        data-grip
        class="min-w-0 flex-1 truncate rounded text-left text-xs font-medium text-fg touch-none
          focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus
          {lift ? 'cursor-grabbing' : 'cursor-grab'}"
        title="{card.host.name}（拖动排序）"
        aria-label="Move {card.host.name}"
        aria-describedby="dashboard-reorder-help"
        onclick={() => onSelect(card.host)}
        onpointerdown={(e) => onGripDown(e, run, i, grid)}
        onpointermove={onGripMove}
        onpointerup={onGripUp}
        onpointercancel={onEndDrag}
        onlostpointercapture={onEndDrag}
        onkeydown={(e) => onGripKey(e, run, i)}
      >{card.host.name}</button>
      {#if card.tunnel?.running}
        <span class="shrink-0 rounded-full bg-primary-soft px-1.5 py-0.5 text-xs text-connect" title={card.tunnel.label}>
          隧道
        </span>
      {/if}
      {#if card.hostKey}
        <button
          type="button"
          class="shrink-0 rounded-full bg-status-warn-soft px-1.5 py-0.5 text-xs font-medium text-status-warn transition hover:opacity-85"
          title="主机密钥已变更，点击核验"
          onclick={(e) => {
            e.stopPropagation();
            onVerifyHostKey(card);
          }}
        >
          密钥变更
        </button>
      {/if}
    </div>

    <!-- 2. Address + Copy -->
    <div role="cell" class="flex min-w-0 items-center gap-1">
      <span class="min-w-0 truncate font-mono text-xs text-muted" title={address}>{address}</span>
      <button
        type="button"
        class="grid h-6 w-6 shrink-0 place-items-center rounded text-faint opacity-0 transition group-hover:opacity-100 focus-visible:opacity-100 hover:bg-surface-inset hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
        title={copiedHost === card.host.name ? '已复制' : '复制地址'}
        aria-label="复制 {card.host.name} 的地址"
        onclick={(e) => {
          e.stopPropagation();
          onCopyAddress(card.host);
        }}
      >
        <Icon name={copiedHost === card.host.name ? 'check' : 'copy'} size={12} />
      </button>
    </div>

    <!-- 3. Group & Tags -->
    <div role="cell" class="flex min-w-0 items-center gap-1 overflow-hidden">
      {#if hostGroup}
        <HostGroupChip name={hostGroup.name} icon={hostGroup.icon} color={hostGroup.color} />
      {:else}
        <span class="inline-flex shrink-0 items-center gap-1 rounded-full bg-surface-inset px-2 py-0.5 text-xs text-muted">
          未分组
        </span>
      {/if}
      {#each card.host.tags.slice(0, 2) as tag, t (t)}
        <span class="truncate rounded-full bg-surface-inset px-1.5 py-0.5 text-xs text-muted">{tag}</span>
      {/each}
      {#if card.host.tags.length > 2}
        <span class="shrink-0 text-xs tabular-nums text-faint">+{card.host.tags.length - 2}</span>
      {/if}
      <button
        type="button"
        data-meta-trigger
        class="grid h-5 w-5 shrink-0 place-items-center rounded-full border border-default text-muted opacity-0 transition group-hover:opacity-100 focus-visible:opacity-100 hover:border-strong hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
        title="设置分组和标签"
        aria-label="设置 {card.host.name} 的分组和标签"
        onclick={(e) => {
          e.stopPropagation();
          const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
          onEditMeta(card.host, { x: rect.left, y: rect.bottom + 6 });
        }}
      >
        <Icon name="plus" size={11} />
      </button>
    </div>

    <!-- 4. Latency -->
    <div role="cell">
      <span
        class="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium tabular-nums {down || band === 'crit' || band === 'off'
          ? 'bg-status-crit-soft text-status-crit'
          : band === 'warn'
            ? 'bg-status-warn-soft text-status-warn'
            : band === 'ok'
              ? 'bg-status-ok-soft text-status-ok'
              : 'bg-surface-inset text-muted'}"
        aria-label="延迟 {down ? '离线' : formatLatency(latency)}"
      >
        {down ? '离线' : formatLatency(latency)}
      </span>
    </div>

    <!-- 5. Uptime / Probe Port -->
    <div role="cell" class="truncate tabular-nums text-muted">
      {#if card.host.monitoring !== 'ssh'}
        端口 :{card.host.monitorPort ?? card.host.port}
      {:else}
        {formatUptime(card.uptime)}
      {/if}
    </div>

    <!-- 6. OS Info -->
    <div
      role="cell"
      class="truncate {card.host.monitoring === 'ssh' && card.osInfo ? 'text-muted' : 'text-faint'}"
      title={card.host.monitoring !== 'ssh' ? '仅端口检测，不采集系统信息' : card.osInfo ?? '系统信息未知'}
    >
      {card.host.monitoring !== 'ssh' ? '仅端口检测' : card.osInfo ?? '系统信息未知'}
    </div>

    <!-- 7. Row Actions -->
    <div role="cell" class="flex items-center justify-end gap-1">
      <button
        type="button"
        class="rounded-md border border-connect-border bg-connect-surface px-2 py-1 text-xs font-medium text-connect transition-colors hover:bg-connect-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-connect"
        title="快速连接 {card.host.name}"
        aria-label="快速连接 {card.host.name}"
        onclick={(e) => {
          e.stopPropagation();
          onConnect(card.host);
        }}
      >
        连接
      </button>
      <button
        type="button"
        data-action-menu
        class="grid h-6 w-6 place-items-center rounded-md text-muted transition hover:bg-surface-inset hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
        title="主机操作"
        aria-label="主机操作"
        aria-haspopup="menu"
        onclick={(e) => {
          e.stopPropagation();
          const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
          onSelect(card.host);
          onContextMenu(card, { x: rect.right - 190, y: rect.bottom + 6 });
        }}
      >
        <Icon name="more" size={14} />
      </button>
    </div>
  </div>
{/snippet}
