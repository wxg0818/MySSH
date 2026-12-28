<script lang="ts">
  // Host dashboard (tech-gui.md §2, 2.1): supports three presentation modes — Card
  // (detailed server cards), Icon (Finder-style icon grid with click-to-select +
  // right-click menu + zoom slider), and List (Finder-style zebra-striped sortable
  // table) — sharing one live card projection, group/search/sort state, and drag order.
  import { onDestroy, tick } from 'svelte';
  import { get } from 'svelte/store';
  import type { HostDto, HostGroupDto, HostInputDto, ImportResultDto } from '$lib/bindings';
  import { Icon, Button, type IconName } from '$lib/theme';
  import {
    serverCards,
    filterHosts,
    groupByTag,
    sortCards,
    moveCard,
    orderKeys,
    QUICK_ACTIONS,
    type ServerCard
  } from './serverCard';
  import { dashboardView, type CardSort, type DashboardLayout } from '$lib/stores/dashboardView';
  import { spawnSession } from '$lib/stores/navigation';
  import { hosts } from '$lib/stores/hosts';
  import { hostGroups as hostGroupsStore } from '$lib/stores/hostGroups';
  import { ALL_HOSTS_LABEL } from './hostGroups';
  import { statuses } from '$lib/stores/statuses';
  import { metrics } from '$lib/stores/metrics';
  import { deriveHostSummary } from '$lib/stores/hostSummary';
  import { latencies } from '$lib/stores/latency';
  import { hiddenHosts } from '$lib/stores/hiddenHosts';
  import { openHostKeyDialog } from '$lib/stores/hostKeyChanges';
  import { hiddenAccess } from '$lib/stores/settings';
  import { shellCopy } from '$lib/components/shellCopy';
  import { activeEntity } from '$lib/stores/activeEntity';
  import { lastError } from '$lib/stores/notifications';
  import {
    saveHost,
    deleteHost,
    cloneHost,
    hostPassword,
    reloadHosts,
    startKeySetup,
    refreshMetrics,
    tunnelStart,
    tunnelStop
  } from '$lib/ipc/commands';
  import { dashboardLayoutHotkey, isGroupHotkey, isRefreshHotkey } from '$lib/stores/ui';
  import { beginKeySetup, dismissKeySetup } from '$lib/stores/keySetup';
  import { emptyForm, formFromHost } from './hostForm';
  import { clampToScroller, dropTarget, scrollParent, scrollStep, swallowClick } from './cardDrag';
  import HostEditor from './HostEditor.svelte';
  import HostImportModal from './HostImportModal.svelte';
  import KeySetupConfirm from './KeySetupConfirm.svelte';
  import PasswordCopyConfirm from './PasswordCopyConfirm.svelte';
  import Modal from '$lib/components/Modal.svelte';
  import FluidPillTrack from '$lib/components/FluidPillTrack.svelte';
  import LiquidSlider from '$lib/components/LiquidSlider.svelte';
  import HostTagPopover from './HostTagPopover.svelte';
  import HostActionMenu from './HostActionMenu.svelte';
  import HostCardView from './HostCardView.svelte';
  import HostIconView from './HostIconView.svelte';
  import HostListView from './HostListView.svelte';

  let {
    hostGroups,
    selectedGroup,
    scopedHosts,
    onSaveGroup
  }: {
    hostGroups: readonly HostGroupDto[];
    selectedGroup?: HostGroupDto;
    scopedHosts: readonly HostDto[];
    onSaveGroup: (group: HostGroupDto) => Promise<void>;
  } = $props();

  type Dialog =
    | { kind: 'add'; groupId: string }
    | { kind: 'import' }
    | { kind: 'edit'; host: HostDto }
    | { kind: 'delete'; host: HostDto }
    | { kind: 'copyPassword'; host: HostDto }
    | { kind: 'keySetup'; host: HostDto; rerun: boolean };

  let dialog = $state<Dialog | null>(null);
  let importBanner = $state<string | null>(null);

  // Selected host in Icon/List views, keyed by HostDto reference so namesake hosts stay distinct.
  let selectedHost = $state.raw<HostDto | null>(null);
  // Card-view inline `···` menu (rendered inside `[data-card]` to preserve DOM scoping).
  let buttonMenuHost = $state.raw<HostDto | null>(null);
  // Pointer-anchored context menu (right-click in Card/Icon/List, or List row `···`).
  let contextMenu = $state.raw<{ card: ServerCard; x: number; y: number } | null>(null);
  // Card-view inline `+` tag popover vs viewport-anchored popover from context menus / List view.
  let inlineMetaHost = $state.raw<HostDto | null>(null);
  let anchoredMeta = $state.raw<{ host: HostDto; x: number; y: number } | null>(null);

  function closeMenus(): void {
    buttonMenuHost = null;
    contextMenu = null;
  }

  function closeMeta(): void {
    inlineMetaHost = null;
    anchoredMeta = null;
  }

  let previousGroupId: string | undefined;
  $effect.pre(() => {
    const activeGroupId = selectedGroup?.id;
    if (activeGroupId === previousGroupId) return;
    previousGroupId = activeGroupId;
    endDrag();
    closeMenus();
    closeMeta();
  });

  // Clear selection if the selected host disappears from the current scope.
  $effect(() => {
    if (selectedHost && !scopedHosts.includes(selectedHost)) {
      selectedHost = null;
    }
  });

  function openAddHost(): void {
    dialog = { kind: 'add', groupId: selectedGroup?.id ?? '' };
  }

  function openImportHosts(): void {
    importBanner = null;
    dialog = { kind: 'import' };
  }

  async function handleImported(result: ImportResultDto): Promise<void> {
    hostGroupsStore.set(result.groups);
    await reloadHosts();
    const parts: string[] = [];
    if (result.added > 0) parts.push(`新增 ${result.added} 台`);
    if (result.renamed > 0) parts.push(`重命名导入 ${result.renamed} 台`);
    if (result.createdGroups > 0) parts.push(`新建 ${result.createdGroups} 个分组`);
    if (result.skipped > 0) parts.push(`跳过 ${result.skipped} 条`);
    importBanner = parts.length > 0 ? `导入完成：${parts.join('，')}` : '导入完成';
  }

  // The header's counts follow the same scope as the cards (the selected group).
  const summary = $derived(deriveHostSummary(scopedHosts, $statuses, $metrics));

  // Host search: always shown in the toolbar row (collapsing into an expandable
  // icon trigger only when the dashboard pane itself narrows below 440px).
  let query = $state('');
  let searchInput = $state<HTMLInputElement>();
  let compactSearchOpen = $state(false);
  const searching = $derived(query.trim() !== '');

  async function openCompactSearch(): Promise<void> {
    compactSearchOpen = true;
    await tick();
    searchInput?.focus();
  }

  let frozen = $state.raw<HostDto[] | null>(null);
  const keyOf = $derived(orderKeys($hosts));
  const hostsInScope = $derived(new Set(scopedHosts));
  const visibleCards = $derived(
    onScreen(filterHosts($serverCards.filter(({ host }) => hostsInScope.has(host)), query))
  );
  const groups = $derived($dashboardView.groupByTag ? groupByTag(visibleCards) : []);

  function onScreen(cards: ServerCard[]): ServerCard[] {
    if (!frozen) {
      return sortCards(
        cards,
        $dashboardView.sort,
        $dashboardView.order,
        keyOf,
        $dashboardView.sortDir,
        $latencies
      );
    }
    const rank = new Map(frozen.map((host, i) => [host, i]));
    const at = (c: ServerCard): number => rank.get(c.host) ?? rank.size;
    return [...cards].sort((a, b) => at(a) - at(b));
  }

  const LAYOUTS: { id: DashboardLayout; label: string; short: string; icon: IconName; key: string }[] = [
    { id: 'card', label: '卡片视图', short: '卡片', icon: 'layoutCards', key: '1' },
    { id: 'icon', label: '图标视图', short: '图标', icon: 'layoutGrid', key: '2' },
    { id: 'list', label: '列表视图', short: '列表', icon: 'layoutList', key: '3' }
  ];

  // Fluid droplet highlight pill for the 3-mode view switcher: tracks active tab
  // bounds via offsetLeft/offsetWidth + ResizeObserver so container-query icon-only
  // transitions stay flush while layout switches glide with a one-shot droplet stretch.
  let switcherEl = $state<HTMLDivElement>();
  let pillRect = $state<{ left: number; width: number } | null>(null);
  let pillAnimated = $state(false);
  let pillStretch = $state<'none' | 'near' | 'far'>('none');
  let pillAnimKey = $state(0);
  let previousLayout: DashboardLayout | null = null;
  let zoomSlider = $state<ReturnType<typeof LiquidSlider>>();

  function syncFluidPill(layout: DashboardLayout, animate: boolean): void {
    const btn = switcherEl?.querySelector<HTMLElement>(`[data-layout="${layout}"]`);
    if (!btn) return;
    const next = { left: btn.offsetLeft, width: btn.offsetWidth };
    if (animate && previousLayout && previousLayout !== layout) {
      const dist = Math.abs(
        LAYOUTS.findIndex((o) => o.id === layout) - LAYOUTS.findIndex((o) => o.id === previousLayout)
      );
      pillAnimated = true;
      pillStretch = dist >= 2 ? 'far' : 'near';
      pillAnimKey += 1;
    } else if (!animate) {
      pillAnimated = false;
      pillStretch = 'none';
    }
    pillRect = next;
    previousLayout = layout;
  }

  $effect(() => {
    const layout = $dashboardView.layout;
    if (compactSearchOpen || !switcherEl) return;
    syncFluidPill(layout, previousLayout !== null && previousLayout !== layout);
  });

  $effect(() => {
    const el = switcherEl;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      syncFluidPill($dashboardView.layout, false);
    });
    ro.observe(el);
    return () => ro.disconnect();
  });

  function stepIconSize(delta: number): void {
    dashboardView.setIconSize($dashboardView.iconSize + delta);
    zoomSlider?.pulseBubble();
  }

  function setLayout(next: DashboardLayout): void {
    if ($dashboardView.layout === next) return;
    endDrag();
    closeMenus();
    closeMeta();
    dashboardView.setLayout(next);
  }

  async function onLayoutKey(e: KeyboardEvent): Promise<void> {
    const step = ({ ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 } as Record<string, number>)[e.key];
    if (!step) return;
    e.preventDefault();
    const group = e.currentTarget as HTMLElement;
    const at = LAYOUTS.findIndex((o) => o.id === $dashboardView.layout);
    setLayout(LAYOUTS[(at + step + LAYOUTS.length) % LAYOUTS.length].id);
    await tick();
    group.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
  }

  // View options popover. Focus moves in on open and back to the trigger on Escape or a
  // press outside; the dot keeps a changed view from going unnoticed.
  let viewOpen = $state(false);
  let viewButton = $state<HTMLButtonElement>();
  let viewPanel = $state<HTMLElement>();
  const viewChanged = $derived(
    $dashboardView.groupByTag || $dashboardView.sort !== 'custom' || $dashboardView.sortDir !== 'asc'
  );

  const SORTS: { id: CardSort; label: string }[] = [
    { id: 'custom', label: '自定义' },
    { id: 'name', label: '名称' },
    { id: 'status', label: '状态' }
  ];

  async function onSortKey(e: KeyboardEvent): Promise<void> {
    const step = ({ ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 } as Record<string, number>)[e.key];
    if (!step) return;
    e.preventDefault();
    const group = e.currentTarget as HTMLElement;
    const at = SORTS.findIndex((o) => o.id === $dashboardView.sort);
    const base = at < 0 ? 0 : at;
    dashboardView.setSort(SORTS[(base + step + SORTS.length) % SORTS.length].id);
    await tick();
    group.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
  }

  async function openView(): Promise<void> {
    viewOpen = true;
    await tick();
    viewPanel?.querySelector<HTMLElement>('button')?.focus();
  }

  function closeView(refocus: boolean): void {
    viewOpen = false;
    if (refocus) viewButton?.focus();
  }

  function onPointerDown(e: PointerEvent): void {
    const target = e.target as Node;
    if (viewOpen && !viewPanel?.contains(target) && !viewButton?.contains(target)) closeView(true);
    const inside = (selector: string): boolean => target instanceof Element && target.closest(selector) !== null;
    if ((buttonMenuHost || contextMenu) && !inside('[data-action-menu]')) closeMenus();
    if ((inlineMetaHost || anchoredMeta) && !inside('[data-meta-pop], [data-meta-trigger]')) closeMeta();
  }

  // Drag to reorder via pointer capture (works in multi-column Card/Icon grids and
  // single-column List view via cardDrag.ts).
  type Drag = {
    run: ServerCard[];
    grid: string | null;
    from: number;
    pointerId: number;
    handle: HTMLElement;
    cards: HTMLElement;
    scroller: HTMLElement;
    x0: number;
    y0: number;
    scroll0: number;
    x: number;
    y: number;
    started: boolean;
    to: number | null;
  };
  let drag: Drag | null = null;
  let frame = 0;
  let lifted = $state<{ grid: string | null; index: number; dx: number; dy: number } | null>(null);
  let marker = $state<{ left: number; top: number; width: number; height: number } | null>(null);
  let announcement = $state('');

  function gripDown(e: PointerEvent, run: ServerCard[], from: number, grid: string | null): void {
    const handle = e.currentTarget as HTMLElement;
    const cards = handle.closest<HTMLElement>('[data-cards]');
    if (e.button !== 0 || drag || !cards) return;
    e.preventDefault(); // no text selection
    handle.setPointerCapture(e.pointerId);
    const scroller = scrollParent(cards);
    drag = {
      run,
      grid,
      from,
      pointerId: e.pointerId,
      handle,
      cards,
      scroller,
      x0: e.clientX,
      y0: e.clientY,
      scroll0: scroller.scrollTop,
      x: e.clientX,
      y: e.clientY,
      started: false,
      to: null
    };
  }

  function gripMove(e: PointerEvent): void {
    if (e.pointerId !== drag?.pointerId) return;
    drag.x = e.clientX;
    drag.y = e.clientY;
    if (!drag.started) {
      if (Math.hypot(drag.x - drag.x0, drag.y - drag.y0) < 4) return;
      drag.started = true;
      closeMenus();
      frozen = onScreen($serverCards).map((c) => c.host);
      frame = requestAnimationFrame(edgeScroll);
    }
    track();
  }

  function gripUp(e: PointerEvent): void {
    if (e.pointerId !== drag?.pointerId) return;
    if (drag.started) {
      drag.x = e.clientX;
      drag.y = e.clientY;
      track();
      swallowClick();
      const { run, from, to } = drag;
      if (to !== null && to !== from) commitMove(run, from, to);
    }
    endDrag();
  }

  function endDrag(): void {
    if (!drag) return;
    cancelAnimationFrame(frame);
    if (drag.handle.hasPointerCapture(drag.pointerId)) drag.handle.releasePointerCapture(drag.pointerId);
    drag = null;
    frozen = null;
    lifted = null;
    marker = null;
  }

  function track(): void {
    if (!drag) return;
    const d = drag;
    lifted = { grid: d.grid, index: d.from, dx: d.x - d.x0, dy: d.y - d.y0 + d.scroller.scrollTop - d.scroll0 };
    const drop = dropTarget(d.cards, d.from, d.x, clampToScroller(d.scroller, d.y));
    d.to = drop?.to ?? null;
    marker = drop && drop.to !== d.from ? drop.marker : null;
  }

  function edgeScroll(): void {
    if (!drag) return;
    if (!drag.handle.isConnected) return endDrag();
    const step = scrollStep(drag.scroller, drag.cards, drag.y);
    if (step) {
      drag.scroller.scrollTop += step;
      track();
    }
    frame = requestAnimationFrame(edgeScroll);
  }

  function commitMove(run: ServerCard[], from: number, to: number): void {
    dashboardView.setOrder(moveCard(onScreen($serverCards), run, from, to, keyOf));
    announcement = `${run[from].host.name} moved to position ${to + 1} of ${run.length}`;
  }

  async function gripKey(e: KeyboardEvent, run: ServerCard[], from: number): Promise<void> {
    const last = run.length - 1;
    const keys: Record<string, number> = {
      ArrowUp: from - 1,
      ArrowLeft: from - 1,
      ArrowDown: from + 1,
      ArrowRight: from + 1,
      Home: 0,
      End: last
    };
    const to = keys[e.key];
    if (to === undefined || drag) return;
    e.preventDefault();
    if (to < 0 || to > last || to === from) return;
    const cards = (e.currentTarget as HTMLElement).closest('[data-cards]');
    commitMove(run, from, to);
    await tick();
    cards?.querySelectorAll<HTMLElement>('[data-grip]')[to]?.focus();
  }

  onDestroy(endDrag);

  function clearSearch(): void {
    query = '';
    compactSearchOpen = false;
    searchInput?.blur();
  }

  let copiedHost = $state<string | null>(null);
  let copiedTimer: ReturnType<typeof setTimeout> | undefined;
  const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

  async function copyAddress(host: HostDto): Promise<void> {
    try {
      await navigator.clipboard.writeText(`${host.user}@${host.hostname}:${host.port}`);
      copiedHost = host.name;
      clearTimeout(copiedTimer);
      copiedTimer = setTimeout(() => (copiedHost = null), 1500);
    } catch (e) {
      lastError.set(message(e));
    }
  }

  let refreshing = $state(false);
  async function refresh(): Promise<void> {
    if (refreshing) return;
    refreshing = true;
    try {
      await refreshMetrics();
    } catch (e) {
      lastError.set(message(e));
    }
    setTimeout(() => (refreshing = false), 500);
  }

  function onKeydown(e: KeyboardEvent): void {
    if (drag) {
      if (e.key === 'Escape') {
        e.preventDefault();
        endDrag();
      }
      return;
    }
    if ((buttonMenuHost || contextMenu || inlineMetaHost || anchoredMeta) && e.key === 'Escape') {
      e.preventDefault();
      closeMenus();
      closeMeta();
      return;
    }
    if (viewOpen && e.key === 'Escape') {
      closeView(true);
      return;
    }
    if (compactSearchOpen && e.key === 'Escape') {
      compactSearchOpen = false;
      return;
    }
    if (e.key === 'Escape' && selectedHost) {
      selectedHost = null;
      return;
    }
    const nextLayout = dashboardLayoutHotkey(e);
    if (nextLayout) {
      e.preventDefault();
      setLayout(nextLayout);
    } else if (isRefreshHotkey(e)) {
      e.preventDefault();
      void refresh();
    } else if (isGroupHotkey(e)) {
      e.preventDefault();
      void toggleGrouping();
    }
  }

  async function toggleGrouping(): Promise<void> {
    const shown = (): ServerCard[] => ($dashboardView.groupByTag ? groups.flatMap((g) => g.cards) : visibleCards);
    const cardEls = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>('[data-card]')];
    const focused = document.activeElement;
    const cardEl = focused?.closest<HTMLElement>('[data-card]');
    const host = cardEl && shown()[cardEls().indexOf(cardEl)]?.host;
    const control = cardEl ? [...cardEl.querySelectorAll('button')].indexOf(focused as HTMLButtonElement) : -1;
    dashboardView.toggleGroupByTag();
    if (!host) return;
    await tick();
    const next = cardEls()[shown().findIndex((c) => c.host === host)];
    const target = next?.querySelectorAll('button')[control];
    target?.focus();
    if (target && document.activeElement !== target) {
      next?.closest('section')?.querySelector<HTMLElement>('h2 button')?.focus();
    }
  }

  async function submit(input: HostInputDto, previousName: string | undefined): Promise<void> {
    if (get(hosts).some((h) => h.name === input.name && h.name !== previousName)) {
      throw new Error(`A host named "${input.name}" already exists`);
    }
    await saveHost(input, previousName);
    await reloadHosts();
    dialog = null;
  }

  async function setupKey(host: HostDto): Promise<void> {
    beginKeySetup(host.name);
    try {
      await startKeySetup(host.name);
    } catch (e) {
      dismissKeySetup();
      lastError.set(message(e));
    }
  }

  function confirmKeySetup(host: HostDto): void {
    dialog = null;
    void setupKey(host);
  }

  async function toggleTunnel(name: string, running: boolean): Promise<void> {
    try {
      await (running ? tunnelStop(name) : tunnelStart(name));
    } catch (e) {
      lastError.set(message(e));
    }
  }

  async function confirmDelete(name: string): Promise<void> {
    try {
      await deleteHost(name);
      await reloadHosts();
    } catch (e) {
      lastError.set(message(e));
    }
    dialog = null;
  }

  async function clone(name: string): Promise<void> {
    closeMenus();
    try {
      await cloneHost(name);
      await reloadHosts();
    } catch (e) {
      lastError.set(message(e));
    }
  }

  async function copyPassword(name: string): Promise<void> {
    dialog = null;
    try {
      const password = await hostPassword(name);
      await navigator.clipboard.writeText(password);
    } catch (e) {
      lastError.set(message(e));
    }
  }

  function openContextMenu(card: ServerCard, point: { x: number; y: number }): void {
    buttonMenuHost = null;
    closeMeta();
    contextMenu = { card, x: point.x, y: point.y };
  }

  function openAnchoredMeta(host: HostDto, point?: { x: number; y: number }): void {
    inlineMetaHost = null;
    anchoredMeta = {
      host,
      x: point?.x ?? Math.round(window.innerWidth / 2 - 144),
      y: point?.y ?? Math.round(window.innerHeight / 2 - 140)
    };
  }

  function verifyHostKey(card: ServerCard): void {
    if (!card.hostKey) return;
    openHostKeyDialog(card.hostKey, { kind: 'monitor', hostName: card.host.name });
  }

  const terminalAction = QUICK_ACTIONS.find((action) => action.id === 'sh')!;
  const filesAction = QUICK_ACTIONS.find((action) => action.id === 'files')!;

  const connectHost = (host: HostDto): void => {
    spawnSession(terminalAction.kind, host.name);
  };
  const openFiles = (host: HostDto): void => {
    spawnSession(filesAction.kind, host.name);
  };
  const zoomLabel = $derived(
    $dashboardView.iconSize < 34 ? '紧凑' : $dashboardView.iconSize < 68 ? '标准' : '大图'
  );

  const squareBtn =
    'relative grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-default bg-surface text-muted transition ' +
    'hover:border-strong hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus ' +
    'disabled:opacity-60';
  const pill =
    'inline-flex items-center gap-1.5 rounded-full border border-default px-2.5 py-1 text-xs ' +
    'font-medium text-muted transition hover:border-primary-border hover:bg-primary-soft hover:text-primary ' +
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus';
  const seg =
    'relative z-10 rounded-lg px-3 py-1.5 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus';
  const segState = (active: boolean): string =>
    active ? 'font-medium text-primary' : 'text-muted hover:text-fg';
</script>

<svelte:window onkeydown={onKeydown} onpointerdown={onPointerDown} />

<section class="dashboard-shell flex h-full min-h-0 flex-col">
  <!-- Scrollable dashboard body (header + host view): keeps top edge aligned with
       the pane so dragging a card above the grid cancels cleanly, while List view's
       sticky column headers pin at top-0 and the Finder footer stays docked below. -->
  <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
  <div
    class="min-h-0 flex-1 overflow-y-auto overscroll-contain px-6 pb-8 pt-3"
    onclick={(e) => {
      const target = e.target as HTMLElement;
      if (!target.closest('[data-card]') && !target.closest('button')) {
        selectedHost = null;
      }
    }}
  >
    <!-- Plan B: Apple HIG two-row header — Row 1 locks Title/Stats + Primary CTAs,
         Row 2 locks View Switcher + Search/Tools. Native @container queries keep both
         rows strictly single-line with zero stair-step wrapping at every window size. -->
    <header class="mb-5">
      <!-- Row 1: Title & summary on the left, Import & Add Host pinned top-right -->
      <div class="flex items-center justify-between gap-3">
        <div class="min-w-0">
          <h1 class="truncate text-lg font-semibold tracking-tight">{$shellCopy.nav.dashboard}</h1>
          <p class="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-muted" aria-label="主机统计">
            <span>全部主机: <span class="tabular-nums">{summary.total}</span></span>
            <span aria-hidden="true" class="text-faint">|</span>
            <span>在线: <span class="tabular-nums">{summary.online + summary.alert}</span></span>
            {#if summary.alert > 0}
              <span aria-hidden="true" class="text-faint">|</span>
              <span class="text-status-warn">告警: <span class="tabular-nums">{summary.alert}</span></span>
            {/if}
            <span aria-hidden="true" class="text-faint">|</span>
            <span>离线: <span class="tabular-nums">{summary.offline}</span></span>
          </p>
        </div>

        <div class="flex shrink-0 items-center gap-2">
          <button
            type="button"
            class="inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-default bg-surface px-3 text-sm font-medium text-fg transition hover:border-primary-border hover:bg-primary-soft hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
            title="导入主机"
            aria-label="导入"
            onclick={openImportHosts}
          >
            <Icon name="upload" size={14} />
            <span class="dash-import-label">导入</span>
          </button>
          <button
            type="button"
            class="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg bg-primary px-3.5 text-sm font-semibold text-primary-fg transition hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
            onclick={openAddHost}
          >
            <Icon name="plus" size={14} />
            添加主机
          </button>
        </div>
      </div>

      <!-- Row 2: View Switcher on the left, elastic Search + View/Hidden/Refresh tools on the right -->
      <div class="mt-3 flex items-center justify-between gap-2 border-t border-default/70 pt-3">
        {#if compactSearchOpen}
          <div class="flex w-full items-center gap-2">
            <label
              class="flex h-9 min-w-0 flex-1 items-center gap-2 rounded-lg border border-primary bg-surface px-3 text-sm"
            >
              <span class="shrink-0 text-primary"><Icon name="search" size={14} /></span>
              <input
                bind:this={searchInput}
                bind:value={query}
                type="text"
                placeholder="搜索主机名、IP、标签…"
                aria-label="搜索主机"
                class="min-w-0 flex-1 bg-transparent text-fg outline-none placeholder:text-faint"
                onkeydown={(e) => {
                  if (e.key === 'Escape') clearSearch();
                }}
              />
              {#if query}
                <button
                  type="button"
                  class="grid h-5 w-5 shrink-0 place-items-center rounded text-faint hover:text-fg"
                  title="清除搜索"
                  aria-label="清除搜索"
                  onclick={() => (query = '')}
                >
                  <Icon name="close" size={12} />
                </button>
              {/if}
            </label>
            <button
              type="button"
              class="h-9 shrink-0 rounded-lg px-2.5 text-xs font-medium text-primary transition hover:bg-primary-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
              onclick={clearSearch}
            >
              取消
            </button>
          </div>
        {:else}
          <!-- Finder-style 3-mode view switcher with fluid droplet highlight -->
          <div
            bind:this={switcherEl}
            role="radiogroup"
            aria-label="视图模式"
            tabindex="-1"
            class="relative inline-flex h-9 shrink-0 items-center rounded-lg border border-default bg-surface p-0.5"
            onkeydown={onLayoutKey}
          >
            {#if pillRect}
              <div
                data-fluid-pill
                aria-hidden="true"
                class="fluid-pill-wrap"
                class:fluid-pill-animated={pillAnimated}
                style:width="{pillRect.width}px"
                style:transform="translate3d({pillRect.left}px, 0, 0)"
              >
                {#key pillAnimKey}
                  <div
                    class="fluid-pill-body {pillStretch === 'far'
                      ? 'fluid-pill-stretch-far'
                      : pillStretch === 'near'
                        ? 'fluid-pill-stretch-near'
                        : ''}"
                    onanimationend={() => (pillStretch = 'none')}
                  ></div>
                {/key}
              </div>
            {/if}
            {#each LAYOUTS as item (item.id)}
              {@const on = $dashboardView.layout === item.id}
              <button
                type="button"
                role="radio"
                data-layout={item.id}
                aria-checked={on}
                tabindex={on ? 0 : -1}
                title="{item.label} ({item.key})"
                aria-label={item.label}
                class="relative z-10 inline-flex h-full items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus {on
                  ? pillRect
                    ? 'text-primary'
                    : 'bg-primary-soft text-primary'
                  : 'text-muted hover:text-fg'}"
                onclick={() => setLayout(item.id)}
              >
                <Icon name={item.icon} size={14} />
                <span class="dash-seg-text">{item.short}</span>
              </button>
            {/each}
          </div>

          <div class="flex min-w-0 flex-1 items-center justify-end gap-2">
            <label
              class="dash-search-inline h-9 min-w-0 max-w-xs flex-1 items-center gap-2 rounded-lg border border-default bg-surface px-3 text-sm transition focus-within:border-primary"
            >
              <span class="shrink-0 text-faint"><Icon name="search" size={14} /></span>
              <input
                bind:this={searchInput}
                bind:value={query}
                type="text"
                placeholder="搜索主机名、IP、标签…"
                aria-label="搜索主机"
                class="min-w-0 flex-1 bg-transparent text-fg outline-none placeholder:text-faint"
                onkeydown={(e) => {
                  if (e.key === 'Escape') clearSearch();
                }}
              />
              {#if query}
                <button
                  type="button"
                  class="grid h-5 w-5 shrink-0 place-items-center rounded text-faint hover:text-fg"
                  title="清除搜索"
                  aria-label="清除搜索"
                  onclick={clearSearch}
                >
                  <Icon name="close" size={12} />
                </button>
              {/if}
            </label>
            <button
              type="button"
              class="dash-search-trigger {squareBtn}"
              title="搜索主机"
              aria-label="展开搜索主机"
              onclick={() => void openCompactSearch()}
            >
              <Icon name="search" size={15} />
              {#if query}
                <span class="absolute right-1 top-1 h-2 w-2 rounded-full bg-primary ring-2 ring-surface"></span>
              {/if}
            </button>
            <div class="relative">
              <button
                bind:this={viewButton}
                type="button"
                class={squareBtn}
                title="视图选项"
                aria-label="视图选项"
                aria-haspopup="dialog"
                aria-expanded={viewOpen}
                onclick={() => (viewOpen ? closeView(true) : openView())}
              >
                <Icon name="filter" size={15} />
                {#if viewChanged}
                  <span class="absolute right-1 top-1 h-2 w-2 rounded-full bg-primary ring-2 ring-surface"></span>
                {/if}
              </button>
              {#if viewOpen}
                <div
                  bind:this={viewPanel}
                  role="dialog"
                  aria-label="视图选项"
                  tabindex="-1"
                  class="absolute right-0 top-11 z-20 w-72 space-y-4 rounded-2xl border border-default bg-surface-raised p-4 shadow-soft"
                  onfocusout={(e) => {
                    const next = e.relatedTarget as Node | null;
                    if (next && !viewPanel?.contains(next) && next !== viewButton) closeView(false);
                  }}
                >
                  <div class="flex items-center justify-between gap-4">
                    <div class="min-w-0">
                      <p class="text-sm">按标签分组</p>
                      <p class="text-xs text-muted">每台主机归入它的第一个标签</p>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={$dashboardView.groupByTag}
                      aria-label="按标签分组"
                      title="按标签分组 (G)"
                      onclick={() => dashboardView.toggleGroupByTag()}
                      class="relative h-6 w-11 shrink-0 rounded-full transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus {$dashboardView.groupByTag
                        ? 'bg-primary'
                        : 'bg-surface-inset'}"
                    >
                      <span
                        class="absolute top-0.5 h-5 w-5 rounded-full bg-surface shadow-soft transition-[left] {$dashboardView.groupByTag
                          ? 'left-[1.375rem]'
                          : 'left-0.5'}"
                      ></span>
                    </button>
                  </div>
                  <div class="border-t border-default pt-4">
                    <p id="dashboard-sort-label" class="mb-2 text-sm">排序</p>
                    <FluidPillTrack
                      activeKey={$dashboardView.sort}
                      order={SORTS.map((o) => o.id)}
                      role="radiogroup"
                      ariaLabelledby="dashboard-sort-label"
                      tabindex={-1}
                      class="flex gap-1 rounded-xl bg-surface-inset p-1"
                      onkeydown={onSortKey}
                    >
                      {#each SORTS as option (option.id)}
                        {@const on = $dashboardView.sort === option.id}
                        <button
                          type="button"
                          role="radio"
                          data-fluid-key={option.id}
                          aria-checked={on}
                          tabindex={on ? 0 : -1}
                          class="{seg} flex-1 {segState(on)}"
                          onclick={() => dashboardView.setSort(option.id)}
                        >
                          {option.label}
                        </button>
                      {/each}
                    </FluidPillTrack>
                    <p class="mt-2 text-xs text-muted">
                      {$dashboardView.layout === 'list'
                        ? '拖动主机名可调整顺序，或点击列表表头排序'
                        : '拖动主机名可调整顺序'}
                    </p>
                  </div>
                </div>
              {/if}
            </div>
            {#if $hiddenAccess && $hiddenHosts.length > 0}
              <button
                type="button"
                class="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-default bg-surface px-3 text-sm text-muted transition hover:border-primary-border hover:bg-primary-soft hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
                title="查看隐藏主机"
                aria-label="已隐藏 {$hiddenHosts.length} 台主机，查看隐藏主机"
                onclick={() => activeEntity.selectHidden()}
              >
                <Icon name="eye" size={14} />
                <span class="dash-hidden-label">已隐藏 </span><span class="tabular-nums">{$hiddenHosts.length}</span><span class="dash-hidden-label"> 台</span>
              </button>
            {/if}
            <button
              type="button"
              class={squareBtn}
              title="刷新 (R)"
              aria-label="刷新"
              disabled={refreshing}
              onclick={() => refresh()}
            >
              <span class="inline-flex {refreshing ? 'animate-spin' : ''}">
                <Icon name="refresh" size={15} />
              </span>
            </button>
          </div>
        {/if}
      </div>
    </header>

    {#if importBanner}
      <div
        role="status"
        class="mb-4 flex items-center justify-between gap-3 rounded-xl border border-status-ok/30 bg-status-ok-soft px-3.5 py-2 text-xs text-status-ok"
      >
        <span>{importBanner}</span>
        <button
          type="button"
          class="opacity-75 transition hover:opacity-100"
          onclick={() => (importBanner = null)}
        >
          关闭
        </button>
      </div>
    {/if}

    {#if selectedGroup && scopedHosts.length === 0 && !searching}
      <div class="flex flex-col items-center justify-center gap-3 py-20 text-center">
        <p class="font-medium">「{selectedGroup.name}」中还没有主机</p>
        <button type="button" class={pill} onclick={openAddHost}>
          <Icon name="plus" size={13} />
          添加到此分组
        </button>
      </div>
    {:else if $serverCards.length === 0}
      <div class="flex flex-col items-center justify-center gap-2 py-20 text-center">
        <p class="font-medium">还没有主机</p>
        <p class="text-sm text-muted">添加一台主机，或从 SSH 配置导入，就会显示在这里。</p>
        <button type="button" class="{pill} mt-2" onclick={openAddHost}>
          <Icon name="plus" size={13} />
          添加主机
        </button>
      </div>
    {:else if visibleCards.length === 0}
      <div class="flex flex-col items-center justify-center gap-2 py-20 text-center">
        {#if !searching && scopedHosts.length === 0}
          <p class="font-medium">所有主机都已隐藏</p>
          {#if $hiddenAccess}
            <p class="text-sm text-muted">在「隐藏主机」页面恢复主机后会显示在这里。</p>
            <button type="button" class={pill} onclick={() => activeEntity.selectHidden()}>
              <Icon name="eye" size={13} />
              查看隐藏主机
            </button>
          {:else}
            <p class="text-sm text-muted">在设置中打开「隐藏主机」后，可以在该页面恢复主机。</p>
          {/if}
        {:else}
          <p class="text-sm text-muted">没有匹配“{query}”的主机。</p>
        {/if}
      </div>
    {:else if $dashboardView.layout === 'icon'}
      <HostIconView
        {visibleCards}
        {groups}
        groupByTag={$dashboardView.groupByTag}
        collapsed={$dashboardView.collapsed}
        {searching}
        {hostGroups}
        iconSize={$dashboardView.iconSize}
        {lifted}
        {selectedHost}
        onToggleFold={(key) => dashboardView.toggleCollapsed(key)}
        onSelect={(host) => (selectedHost = host)}
        onContextMenu={openContextMenu}
        onGripDown={gripDown}
        onGripMove={gripMove}
        onGripUp={gripUp}
        onEndDrag={endDrag}
      />
    {:else if $dashboardView.layout === 'list'}
      <HostListView
        {visibleCards}
        {groups}
        groupByTag={$dashboardView.groupByTag}
        collapsed={$dashboardView.collapsed}
        {searching}
        {hostGroups}
        sort={$dashboardView.sort}
        sortDir={$dashboardView.sortDir}
        {lifted}
        {selectedHost}
        {copiedHost}
        onToggleFold={(key) => dashboardView.toggleCollapsed(key)}
        onToggleSort={(col) => dashboardView.toggleColumnSort(col)}
        onSelect={(host) => (selectedHost = host)}
        onContextMenu={openContextMenu}
        onConnect={connectHost}
        onCopyAddress={(host) => void copyAddress(host)}
        onEditMeta={openAnchoredMeta}
        onVerifyHostKey={verifyHostKey}
        onGripDown={gripDown}
        onGripMove={gripMove}
        onGripUp={gripUp}
        onEndDrag={endDrag}
        onGripKey={gripKey}
      />
    {:else}
      <HostCardView
        {visibleCards}
        {groups}
        groupByTag={$dashboardView.groupByTag}
        collapsed={$dashboardView.collapsed}
        {searching}
        {hostGroups}
        {lifted}
        {copiedHost}
        {buttonMenuHost}
        {inlineMetaHost}
        onToggleFold={(key) => dashboardView.toggleCollapsed(key)}
        onToggleButtonMenu={(host) => {
          contextMenu = null;
          buttonMenuHost = buttonMenuHost === host ? null : host;
        }}
        onCloseMenus={closeMenus}
        onContextMenu={openContextMenu}
        onToggleInlineMeta={(host) => {
          anchoredMeta = null;
          inlineMetaHost = inlineMetaHost === host ? null : host;
        }}
        onCloseMeta={closeMeta}
        onConnect={connectHost}
        onFiles={openFiles}
        onCopyAddress={(host) => void copyAddress(host)}
        onEditMeta={openAnchoredMeta}
        onToggleTunnel={(name, running) => void toggleTunnel(name, running)}
        onKeySetup={(host, rerun) => (dialog = { kind: 'keySetup', host, rerun })}
        onEdit={(host) => (dialog = { kind: 'edit', host })}
        onCopyPassword={(host) => (dialog = { kind: 'copyPassword', host })}
        onClone={(name) => void clone(name)}
        onVerifyHostKey={verifyHostKey}
        onHide={(host, failure) => hiddenHosts.hide(host, failure)}
        onDelete={(host) => (dialog = { kind: 'delete', host })}
        onGripDown={gripDown}
        onGripMove={gripMove}
        onGripUp={gripUp}
        onEndDrag={endDrag}
        onGripKey={gripKey}
      />
    {/if}
  </div>

  <!-- Finder-style bottom status bar: overflow-visible keeps LiquidSlider's floating bubble unclipped -->
  <footer class="relative z-20 flex shrink-0 flex-wrap items-center justify-between gap-3 overflow-visible border-t border-default bg-surface px-6 py-2 text-xs text-muted">
    <div class="flex min-w-0 flex-wrap items-center gap-2">
      <span class="inline-flex items-center gap-1.5 font-medium text-fg">
        <span>{$shellCopy.nav.dashboard}</span>
        <span aria-hidden="true" class="text-faint">›</span>
        <span>{selectedGroup?.name ?? ALL_HOSTS_LABEL}</span>
      </span>
      <span aria-hidden="true" class="text-faint">·</span>
      <span class="tabular-nums">共 {visibleCards.length} 台主机</span>
      {#if $dashboardView.layout === 'icon'}
        <span aria-hidden="true" class="hidden text-faint sm:inline">·</span>
        <span class="hidden sm:inline">单击选中 · 右键弹出操作菜单</span>
      {:else if $dashboardView.layout === 'list'}
        <span aria-hidden="true" class="hidden text-faint sm:inline">·</span>
        <span class="hidden sm:inline">单击选中 · 右键菜单 · 点击表头排序</span>
      {/if}
    </div>

    {#if $dashboardView.layout === 'icon'}
      <div class="flex shrink-0 items-center gap-1.5">
        <button
          type="button"
          class="grid h-6 w-6 place-items-center rounded-md text-faint transition hover:bg-surface-inset hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
          title="缩小图标"
          aria-label="缩小图标"
          onclick={() => stepIconSize(-15)}
        >
          <Icon name="layoutGrid" size={13} />
        </button>
        <LiquidSlider
          bind:this={zoomSlider}
          value={$dashboardView.iconSize}
          min={0}
          max={100}
          label="图标缩放"
          valueText="{$dashboardView.iconSize}（{zoomLabel}）"
          onChange={(v) => dashboardView.setIconSize(v)}
        />
        <button
          type="button"
          class="grid h-6 w-6 place-items-center rounded-md text-muted transition hover:bg-surface-inset hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
          title="放大图标"
          aria-label="放大图标"
          onclick={() => stepIconSize(15)}
        >
          <Icon name="layoutCards" size={15} />
        </button>
        <span class="w-8 text-right tabular-nums text-fg">{zoomLabel}</span>
      </div>
    {/if}
  </footer>

  <p id="dashboard-reorder-help" class="sr-only">
    Drag, or press the arrow keys, Home or End, to move the card.
  </p>
  <p class="sr-only" aria-live="polite">{announcement}</p>
  {#if marker}
    <div
      class="pointer-events-none fixed z-30 rounded-full bg-primary"
      style:left="{marker.left}px"
      style:top="{marker.top}px"
      style:width="{marker.width}px"
      style:height="{marker.height}px"
    ></div>
  {/if}
</section>

<!-- Viewport-anchored right-click menu (Icon/List/Card views) -->
{#if contextMenu}
  <HostActionMenu
    card={contextMenu.card}
    includePrimary
    anchor={{ kind: 'point', x: contextMenu.x, y: contextMenu.y }}
    onClose={closeMenus}
    onConnect={connectHost}
    onFiles={openFiles}
    onCopyAddress={(host) => void copyAddress(host)}
    onEditMeta={openAnchoredMeta}
    onToggleTunnel={(name, running) => void toggleTunnel(name, running)}
    onKeySetup={(host, rerun) => (dialog = { kind: 'keySetup', host, rerun })}
    onEdit={(host) => (dialog = { kind: 'edit', host })}
    onCopyPassword={(host) => (dialog = { kind: 'copyPassword', host })}
    onClone={(name) => void clone(name)}
    onVerifyHostKey={verifyHostKey}
    onHide={(host, failure) => hiddenHosts.hide(host, failure)}
    onDelete={(host) => (dialog = { kind: 'delete', host })}
  />
{/if}

<!-- Viewport-anchored group/tag popover (opened from context menu or List row "+") -->
{#if anchoredMeta}
  <HostTagPopover
    host={anchoredMeta.host}
    groups={hostGroups}
    anchor={{ x: anchoredMeta.x, y: anchoredMeta.y }}
    onClose={closeMeta}
  />
{/if}

{#if dialog?.kind === 'add'}
  <HostEditor
    mode="add"
    initial={{ ...emptyForm(), groupId: dialog.groupId }}
    groups={hostGroups}
    {onSaveGroup}
    onSubmit={submit}
    onCancel={() => (dialog = null)}
  />
{:else if dialog?.kind === 'import'}
  <HostImportModal
    existingHostNames={$hosts.map((h) => h.name)}
    existingGroups={hostGroups}
    onImported={handleImported}
    onClose={() => (dialog = null)}
  />
{:else if dialog?.kind === 'edit'}
  {@const host = dialog.host}
  <HostEditor
    mode="edit"
    initial={formFromHost(host)}
    previousName={host.name}
    imported={host.source === 'sshConfig'}
    groups={hostGroups}
    {onSaveGroup}
    onSubmit={submit}
    onCancel={() => (dialog = null)}
  />
{:else if dialog?.kind === 'keySetup'}
  {@const host = dialog.host}
  <KeySetupConfirm
    {host}
    rerun={dialog.rerun}
    onConfirm={() => confirmKeySetup(host)}
    onCancel={() => (dialog = null)}
  />
{:else if dialog?.kind === 'copyPassword'}
  {@const host = dialog.host}
  <PasswordCopyConfirm
    hostName={host.name}
    onConfirm={() => void copyPassword(host.name)}
    onCancel={() => (dialog = null)}
  />
{:else if dialog?.kind === 'delete'}
  {@const host = dialog.host}
  <Modal label="删除主机" onClose={() => (dialog = null)}>
    <div class="space-y-3 px-5 py-4">
      <h2 class="text-sm font-semibold">删除主机</h2>
      <p class="text-sm text-muted">
        确定删除“{host.name}”？它会从 <span class="font-mono">hosts.toml</span> 中移除；如果 SSH 配置里也有同名主机，会重新作为导入主机出现。
      </p>
      <div class="flex justify-end gap-2 pt-1">
        <Button variant="ghost" onclick={() => (dialog = null)}>取消</Button>
        <Button variant="primary" onclick={() => confirmDelete(host.name)}>删除</Button>
      </div>
    </div>
  </Modal>
{/if}

<style>
  .dashboard-shell {
    container-type: inline-size;
    container-name: dashboard;
  }

  .dash-search-inline {
    display: flex;
  }

  .dash-search-trigger {
    display: none;
  }

  /* Compact segmented switcher to icon-only pill and shorten hidden-hosts badge on narrower panes. */
  @container dashboard (max-width: 600px) {
    .dash-seg-text,
    .dash-hidden-label {
      display: none;
    }
  }

  /* Ultra-narrow panes (< 440px): collapse inline search to trigger button and iconify Import. */
  @container dashboard (max-width: 439px) {
    .dash-search-inline,
    .dash-import-label {
      display: none;
    }

    .dash-search-trigger {
      display: grid;
    }
  }
</style>
