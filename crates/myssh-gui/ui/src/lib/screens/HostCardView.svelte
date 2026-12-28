<script lang="ts">
  // Detailed card-grid view (the default dashboard layout). Preserves the exact card
  // structure, quick-connect button, drag handles, and ARIA semantics while delegating
  // menu rendering to the shared HostActionMenu.
  import type { HostDto, HostGroupDto } from '$lib/bindings';
  import { Surface, StatusDot, Icon } from '$lib/theme';
  import { statuses } from '$lib/stores/statuses';
  import { latencies, latencyStatus, formatLatency } from '$lib/stores/latency';
  import { hostStatusDot } from '$lib/stores/palette';
  import { streamerMode, displayHostname } from '$lib/stores/streamer';
  import { formatUptime, osIcon } from './cardFormat';
  import type { ServerCard } from './serverCard';
  import HostGroupChip from './HostGroupChip.svelte';
  import HostTagPopover from './HostTagPopover.svelte';
  import HostActionMenu from './HostActionMenu.svelte';

  type CardGroup = { tag: string | null; cards: ServerCard[] };
  type LiftState = { grid: string | null; index: number; dx: number; dy: number } | null;

  let {
    visibleCards,
    groups,
    groupByTag,
    collapsed,
    searching,
    hostGroups,
    lifted,
    copiedHost,
    buttonMenuHost,
    inlineMetaHost,
    onToggleFold,
    onToggleButtonMenu,
    onCloseMenus,
    onContextMenu,
    onToggleInlineMeta,
    onCloseMeta,
    onConnect,
    onFiles,
    onCopyAddress,
    onEditMeta,
    onToggleTunnel,
    onKeySetup,
    onEdit,
    onCopyPassword,
    onClone,
    onVerifyHostKey,
    onHide,
    onDelete,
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
    lifted: LiftState;
    copiedHost: string | null;
    buttonMenuHost: HostDto | null;
    inlineMetaHost: HostDto | null;
    onToggleFold: (key: string) => void;
    onToggleButtonMenu: (host: HostDto) => void;
    onCloseMenus: () => void;
    onContextMenu: (card: ServerCard, point: { x: number; y: number }) => void;
    onToggleInlineMeta: (host: HostDto) => void;
    onCloseMeta: () => void;
    onConnect: (host: HostDto) => void;
    onFiles: (host: HostDto) => void;
    onCopyAddress: (host: HostDto) => void;
    onEditMeta: (host: HostDto, point?: { x: number; y: number }) => void;
    onToggleTunnel: (hostName: string, running: boolean) => void;
    onKeySetup: (host: HostDto, rerun: boolean) => void;
    onEdit: (host: HostDto) => void;
    onCopyPassword: (host: HostDto) => void;
    onClone: (hostName: string) => void;
    onVerifyHostKey: (card: ServerCard) => void;
    onHide: (host: HostDto, failure?: string) => void;
    onDelete: (host: HostDto) => void;
    onGripDown: (e: PointerEvent, run: ServerCard[], index: number, grid: string | null) => void;
    onGripMove: (e: PointerEvent) => void;
    onGripUp: (e: PointerEvent) => void;
    onEndDrag: () => void;
    onGripKey: (e: KeyboardEvent, run: ServerCard[], index: number) => void;
  } = $props();

  const cardGrid = 'gap-4 [grid-template-columns:repeat(auto-fill,minmax(min(19rem,100%),1fr))]';
  const infoPill = 'inline-flex max-w-full items-center gap-1 rounded-full px-2 py-0.5 text-xs';
  const iconBtn =
    'grid h-7 w-7 place-items-center rounded-lg text-muted transition hover:bg-surface-inset ' +
    'hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus';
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
        <div id="dashboard-section-{g}" data-cards class="{open ? 'grid' : 'hidden'} {cardGrid}">
          {#each group.cards as card, i (card.host)}
            {@render serverCard(card, group.cards, i, key)}
          {/each}
        </div>
      </section>
    {/each}
  </div>
{:else}
  <div data-cards class="grid {cardGrid}">
    {#each visibleCards as card, i (card.host)}
      {@render serverCard(card, visibleCards, i, null)}
    {/each}
  </div>
{/if}

<!-- `run` is the card's section (or the whole grid), which a reorder stays within. -->
{#snippet serverCard(card: ServerCard, run: ServerCard[], i: number, grid: string | null)}
  {@const lift = lifted && lifted.grid === grid && lifted.index === i ? lifted : null}
  {@const connection = $statuses.get(card.host.name)}
  {@const latency = $latencies.get(card.host.name)}
  {@const hostGroup = hostGroups.find((group) => group.id === card.host.groupId)}
  {@const address = `${card.host.user}@${displayHostname(card.host.hostname, $streamerMode)}:${card.host.port}`}
  {@const down = connection?.kind === 'failed'}
  {@const band = latencyStatus(latency)}
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    data-card
    class="relative {lift ? 'z-20 opacity-90' : ''}"
    style:transform={lift ? `translate(${lift.dx}px, ${lift.dy}px)` : undefined}
    oncontextmenu={(e) => {
      e.preventDefault();
      onContextMenu(card, { x: e.clientX, y: e.clientY });
    }}
  >
    <Surface class="flex h-full flex-col gap-3 p-5 {lift ? 'shadow-soft' : ''}">
      <!-- 1: status, name (the drag handle) and the management menu. -->
      <div class="flex min-w-0 items-center gap-2.5">
        <span
          class="shrink-0"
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
        <button
          type="button"
          data-grip
          class="block min-w-0 max-w-full flex-1 truncate rounded text-left text-base font-semibold touch-none
            focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus
            {lift ? 'cursor-grabbing' : 'cursor-grab'}"
          title="拖动排序"
          aria-label="Move {card.host.name}"
          aria-describedby="dashboard-reorder-help"
          onpointerdown={(e) => onGripDown(e, run, i, grid)}
          onpointermove={onGripMove}
          onpointerup={onGripUp}
          onpointercancel={onEndDrag}
          onlostpointercapture={onEndDrag}
          onkeydown={(e) => onGripKey(e, run, i)}
        ><span title={card.host.name}>{card.host.name}</span></button>
        <div class="relative ml-auto flex shrink-0 items-start">
          <div data-action-menu class="relative">
            <button
              type="button"
              class={iconBtn}
              title="主机操作"
              aria-label="主机操作"
              aria-haspopup="menu"
              aria-expanded={buttonMenuHost === card.host}
              onclick={() => onToggleButtonMenu(card.host)}
            >
              <Icon name="more" size={16} />
            </button>
            {#if buttonMenuHost === card.host}
              <HostActionMenu
                {card}
                anchor={{ kind: 'button' }}
                onClose={onCloseMenus}
                {onConnect}
                {onFiles}
                {onCopyAddress}
                {onEditMeta}
                {onToggleTunnel}
                {onKeySetup}
                {onEdit}
                {onCopyPassword}
                {onClone}
                {onVerifyHostKey}
                {onHide}
                {onDelete}
              />
            {/if}
          </div>
        </div>
      </div>

      <!-- 2: the address, and a copy of it. -->
      <div class="-mt-1.5 flex min-w-0 items-center gap-1 pl-[1.2rem]">
        <span class="min-w-0 truncate font-mono text-xs text-muted" title={address}>{address}</span>
        <button
          type="button"
          class="grid h-6 w-6 shrink-0 place-items-center rounded text-faint transition hover:bg-surface-inset hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
          title={copiedHost === card.host.name ? '已复制' : '复制地址'}
          aria-label="复制 {card.host.name} 的地址"
          onclick={() => onCopyAddress(card.host)}
        >
          <Icon name={copiedHost === card.host.name ? 'check' : 'copy'} size={13} />
        </button>
      </div>

      <!-- 3: group, tags, a running tunnel, and "+" to set the group and tags. -->
      <div class="flex min-w-0 flex-wrap items-center gap-1.5">
        {#if hostGroup}
          <HostGroupChip name={hostGroup.name} icon={hostGroup.icon} color={hostGroup.color} />
        {:else}
          <span class="{infoPill} bg-surface-inset font-medium text-muted">
            <Icon name="tag" size={12} />
            未分组
          </span>
        {/if}
        <!-- Keyed by position: tags come from hosts.toml as written and may repeat. -->
        {#each card.host.tags as tag, t (t)}
          <span class="{infoPill} bg-surface-inset text-muted">{tag}</span>
        {/each}
        {#if card.tunnel?.running}
          <span class="{infoPill} bg-primary-soft text-connect" title={card.tunnel.label}>
            <Icon name="tunnel" size={12} />
            {card.tunnel.label}
          </span>
        {/if}
        <button
          type="button"
          data-meta-trigger
          class="grid h-6 w-6 shrink-0 place-items-center rounded-full border border-default text-muted transition hover:border-strong hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
          title="设置分组和标签"
          aria-label="设置 {card.host.name} 的分组和标签"
          aria-expanded={inlineMetaHost === card.host}
          onclick={() => onToggleInlineMeta(card.host)}
        >
          <Icon name="plus" size={12} />
        </button>
      </div>
      {#if card.hostKey}
        <div class="flex items-center justify-between gap-2 rounded-lg border border-status-warn/40 bg-surface-inset px-3 py-2">
          <span class="min-w-0 truncate text-xs text-status-warn">
            主机密钥已变更
          </span>
          <button
            type="button"
            class="shrink-0 rounded-md bg-connect-surface px-2.5 py-1 text-xs font-medium text-connect transition hover:bg-connect-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
            onclick={(e) => {
              e.stopPropagation();
              onVerifyHostKey(card);
            }}
          >
            核验主机密钥
          </button>
        </div>
      {/if}
      {#if inlineMetaHost === card.host}
        <HostTagPopover host={card.host} groups={hostGroups} onClose={onCloseMeta} />
      {/if}

      <!-- 4: latency and uptime (or the probed port of a port check). -->
      <div class="flex min-w-0 flex-wrap items-center gap-1.5 border-t border-default pt-3">
        <span
          class="{infoPill} font-medium {down || band === 'crit' || band === 'off'
            ? 'bg-status-crit-soft text-status-crit'
            : band === 'warn'
              ? 'bg-status-warn-soft text-status-warn'
              : band === 'ok'
                ? 'bg-status-ok-soft text-status-ok'
                : 'bg-surface-inset text-muted'}"
          aria-label="延迟 {down ? '离线' : formatLatency(latency)}"
          title={card.host.monitoring === 'ssh'
            ? 'SSH 往返时延（经 SSH 会话测量，含跳板机）'
            : `TCP 握手时延（端口 ${card.host.monitorPort ?? card.host.port}）`}
        >
          <Icon name={down ? 'offline' : band === 'warn' || band === 'crit' || band === 'off' ? 'warning' : 'zap'} size={12} />
          <span class="tabular-nums">{down ? '离线' : formatLatency(latency)}</span>
        </span>
        {#if card.host.monitoring !== 'ssh'}
          <span class="{infoPill} bg-surface-inset text-muted" aria-label="端口检测">
            <Icon name="plug" size={12} />
            <span>端口检测 :{card.host.monitorPort ?? card.host.port}</span>
          </span>
        {:else}
          <span class="{infoPill} bg-surface-inset text-muted" aria-label="运行时间">
            <Icon name="timer" size={12} />
            <span>运行: {formatUptime(card.uptime)}</span>
          </span>
        {/if}
      </div>

      <!-- 5: the system on a line of its own: a readable icon and the whole name,
           wrapping to two lines at most. Always present, so the cards line up. -->
      {#if card.host.monitoring !== 'ssh'}
        <p class="-mt-1 flex min-w-0 items-start gap-1.5 text-xs text-faint" aria-label="系统信息">
          <span class="shrink-0"><Icon name="monitor" size={16} /></span>
          <span class="min-w-0 leading-4">仅端口检测，不采集系统信息</span>
        </p>
      {:else}
        <p
          class="-mt-1 flex min-w-0 items-start gap-1.5 text-xs {card.osInfo ? 'text-muted' : 'text-faint'}"
          aria-label="系统信息"
          title={card.osInfo ?? undefined}
        >
          <span class="shrink-0 {card.osInfo ? 'text-fg' : ''}"><Icon name={osIcon(card.osInfo)} size={16} /></span>
          <span class="line-clamp-2 min-w-0 break-words leading-4">{card.osInfo ?? '系统信息未知'}</span>
        </p>
      {/if}

      <!-- 6: quick connect, the width of the card. -->
      <div class="mt-auto">
        <button
          type="button"
          class="inline-flex w-full min-w-0 items-center justify-center gap-2 rounded-xl border border-connect-border bg-connect-surface px-3 py-2.5 text-sm font-semibold text-connect transition-colors hover:bg-connect-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-connect"
          title="快速连接 {card.host.name}"
          aria-label="快速连接 {card.host.name}"
          onclick={() => onConnect(card.host)}
        >
          <Icon name="link" size={17} />
          快速连接
        </button>
      </div>
    </Surface>
  </div>
{/snippet}
