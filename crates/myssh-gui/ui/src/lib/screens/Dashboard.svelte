<script lang="ts">
  // Server-card grid (tech-gui.md §2, 2.1): one card per host with its connection
  // status, uptime, operating system and a host-first terminal action. Host management
  // (add/edit/delete, §4.1) lives here — there is no separate Hosts screen (§2).
  // Editing an SSH-config host adopts it into hosts.toml; the file itself is never
  // written, so only Delete stays manual-only.
  import { onDestroy, tick } from 'svelte';
  import { get } from 'svelte/store';
  import type { HostDto, HostGroupDto, HostInputDto, ImportResultDto } from '$lib/bindings';
  import { Surface, StatusDot, Icon, Button } from '$lib/theme';
  import {
    serverCards,
    filterHosts,
    groupByTag,
    sortCards,
    moveCard,
    orderKeys,
    forwardListen,
    forwardTarget,
    QUICK_ACTIONS,
    type ServerCard
  } from './serverCard';
  import { dashboardView, type CardSort } from '$lib/stores/dashboardView';
  import { spawnSession } from '$lib/stores/navigation';
  import { streamerMode, displayHostname } from '$lib/stores/streamer';
  import { hosts } from '$lib/stores/hosts';
  import { hostGroups as hostGroupsStore } from '$lib/stores/hostGroups';
  import { statuses } from '$lib/stores/statuses';
  import { metrics } from '$lib/stores/metrics';
  import { deriveHostSummary } from '$lib/stores/hostSummary';
  import { latencies, latencyStatus, formatLatency } from '$lib/stores/latency';
  import { hostStatusDot } from '$lib/stores/palette';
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
  import { isGroupHotkey, isRefreshHotkey } from '$lib/stores/ui';
  import { beginKeySetup, dismissKeySetup } from '$lib/stores/keySetup';
  import { emptyForm, formFromHost } from './hostForm';
  import { clampToScroller, dropTarget, scrollParent, scrollStep, swallowClick } from './cardDrag';
  import HostEditor from './HostEditor.svelte';
  import HostImportModal from './HostImportModal.svelte';
  import KeySetupConfirm from './KeySetupConfirm.svelte';
  import PasswordCopyConfirm from './PasswordCopyConfirm.svelte';
  import Modal from '$lib/components/Modal.svelte';
  import HostGroupChip from './HostGroupChip.svelte';
  import HostTagPopover from './HostTagPopover.svelte';
  import { formatUptime, osIcon } from './cardFormat';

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

  let previousGroupId: string | undefined;
  $effect.pre(() => {
    const activeGroupId = selectedGroup?.id;
    if (activeGroupId === previousGroupId) return;
    previousGroupId = activeGroupId;
    endDrag();
    actionOpen = null;
    metaOpen = null;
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

  // Only one card menu is open at a time. Management and file actions stay behind
  // this menu while the terminal's quick-connect action remains visible.
  let actionOpen = $state<string | null>(null);
  // The card's group/tag popover, one host at a time.
  let metaOpen = $state<string | null>(null);

  // The header's counts follow the same scope as the cards (the selected group).
  const summary = $derived(deriveHostSummary(scopedHosts, $statuses, $metrics));

  // Host search: always shown in the header (2026-12-11), filtering the grid live.
  // Frontend-only, like the snippet search — the core stays untouched.
  let query = $state('');
  let searchInput = $state<HTMLInputElement>();
  // A search unfolds every section until it clears, so no match hides behind a fold.
  const searching = $derived(query.trim() !== '');

  // Sort, group-by-tag (mirrors the TUI's `g`) and the folded sections, persisted in
  // `dashboardView` so they survive leaving the dashboard and restarts. Grouping keeps
  // the sort inside each section. While a drag runs, the grid holds the order it started
  // in (`frozen`), so a live status sort can't reshuffle cards under the pointer and a
  // cancelled drag saves nothing. It holds hosts, not names, which can repeat; raw, since
  // a deep proxy would break the identity match.
  let frozen = $state.raw<HostDto[] | null>(null);
  const keyOf = $derived(orderKeys($hosts));
  const hostsInScope = $derived(new Set(scopedHosts));
  const visibleCards = $derived(
    onScreen(filterHosts($serverCards.filter(({ host }) => hostsInScope.has(host)), query))
  );
  const groups = $derived($dashboardView.groupByTag ? groupByTag(visibleCards) : []);

  function onScreen(cards: ServerCard[]): ServerCard[] {
    if (!frozen) return sortCards(cards, $dashboardView.sort, $dashboardView.order, keyOf);
    const rank = new Map(frozen.map((host, i) => [host, i]));
    const at = (c: ServerCard): number => rank.get(c.host) ?? rank.size;
    return [...cards].sort((a, b) => at(a) - at(b));
  }

  // View options popover. Focus moves in on open and back to the trigger on Escape or a
  // press outside; the dot keeps a changed view from going unnoticed.
  let viewOpen = $state(false);
  let viewButton = $state<HTMLButtonElement>();
  let viewPanel = $state<HTMLElement>();
  const viewChanged = $derived($dashboardView.groupByTag || $dashboardView.sort !== 'custom');

  const SORTS: { id: CardSort; label: string }[] = [
    { id: 'custom', label: '自定义' },
    { id: 'name', label: '名称' },
    { id: 'status', label: '状态' }
  ];

  // Radio group keys: arrows pick the previous/next option and move focus with it.
  async function onSortKey(e: KeyboardEvent): Promise<void> {
    const step = ({ ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 } as Record<string, number>)[e.key];
    if (!step) return;
    e.preventDefault();
    const group = e.currentTarget as HTMLElement;
    const at = SORTS.findIndex((o) => o.id === $dashboardView.sort);
    dashboardView.setSort(SORTS[(at + step + SORTS.length) % SORTS.length].id);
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
    if (actionOpen && !inside('[data-action-menu]')) actionOpen = null;
    if (metaOpen && !inside('[data-meta-pop], [data-meta-trigger]')) metaOpen = null;
  }

  // Drag to reorder, by a card's name. Pointer events with capture, not HTML5 drag and
  // drop, which Tauri's native file-drop handler swallows on Windows. A card moves only
  // within its run (its section, or the whole grid). A move under a name or status sort
  // turns it into the custom order, seeded from the screen, so the move is relative to
  // what the user sees.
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
  // `grid` names the run: a section's tag key, or null for the ungrouped grid.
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
      // A small threshold keeps a plain press from lifting the card.
      if (Math.hypot(drag.x - drag.x0, drag.y - drag.y0) < 4) return;
      drag.started = true;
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

  // The lifted card follows the pointer, scroll included; the marker shows the landing gap.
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
    // A filtered run sets the placement of just the moved card. Offscreen hosts keep
    // their relative order when the user switches back to Everything.
    dashboardView.setOrder(moveCard(onScreen($serverCards), run, from, to, keyOf));
    announcement = `${run[from].host.name} moved to position ${to + 1} of ${run.length}`;
  }

  // Keyboard reorder on the name; focus follows the card to its new place.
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
    searchInput?.blur();
  }

  // The card's address, as it is: the copy is the real one even in streamer mode,
  // which only masks what is on screen.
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

  // Force an immediate metric poll of every host (tech-gui.md §4.2), shared by the
  // refresh button and the `r` hotkey (mirrors the TUI). The command returns before the
  // fresh metrics arrive (they land via `metrics-updated` events), so a short minimum
  // spin gives the click/keypress visible feedback.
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

  // Dashboard hotkeys (tech-gui.md §2): `r` refreshes metrics, `g` toggles group-by-tag.
  // This listener only exists while the dashboard is mounted (the selector unmounts when
  // a session is active), so it never reaches terminal input.
  function onKeydown(e: KeyboardEvent): void {
    if (drag) {
      if (e.key === 'Escape') {
        e.preventDefault();
        endDrag();
      }
      return;
    }
    if ((actionOpen || metaOpen) && e.key === 'Escape') {
      e.preventDefault();
      actionOpen = null;
      metaOpen = null;
      return;
    }
    if (viewOpen && e.key === 'Escape') {
      closeView(true);
    } else if (isRefreshHotkey(e)) {
      e.preventDefault();
      void refresh();
    } else if (isGroupHotkey(e)) {
      e.preventDefault();
      void toggleGrouping();
    }
  }

  // Regrouping rebuilds every card, so put focus back on the same control of the same
  // host. Cards sit in the DOM in screen order, folded sections included.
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
    // A folded section hides the card: land on its header instead.
    if (target && document.activeElement !== target) {
      next?.closest('section')?.querySelector<HTMLElement>('h2 button')?.focus();
    }
  }

  // Persist an add/edit, then reload so the merged cache + pollers pick it up
  // (`reload_hosts` broadcasts `hosts-loaded`). Throws propagate to the editor so a
  // failed save surfaces inline and keeps the form open.
  async function submit(input: HostInputDto, previousName: string | undefined): Promise<void> {
    // Refuse a name already taken by another host. The edit form allows renaming,
    // so the current host's original name is excluded from this check.
    if (get(hosts).some((h) => h.name === input.name && h.name !== previousName)) {
      throw new Error(`A host named "${input.name}" already exists`);
    }
    await saveHost(input, previousName);
    await reloadHosts();
    dialog = null;
  }

  // Host-first auto key-setup (tech-gui.md §4.2), once the confirm dialog is accepted.
  // Open the progress panel immediately, then kick the backend flow; its progress/outcome arrive as `key-setup-*` events.
  // A synchronous reject (unknown host) closes the panel and surfaces the error.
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

  // The outcome arrives as `tunnel-status-changed`; only a rejected command lands here.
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
    actionOpen = null;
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

  const squareBtn =
    'relative grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-default bg-surface text-muted transition ' +
    'hover:border-strong hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus ' +
    'disabled:opacity-60';
  const infoPill = 'inline-flex max-w-full items-center gap-1 rounded-full px-2 py-0.5 text-xs';
  // Shared pill used by the empty-state "添加主机".
  const pill =
    'inline-flex items-center gap-1.5 rounded-full border border-default px-2.5 py-1 text-xs ' +
    'font-medium text-muted transition hover:border-primary-border hover:bg-primary-soft hover:text-primary ' +
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus';
  const iconBtn =
    'grid h-7 w-7 place-items-center rounded-lg text-muted transition hover:bg-surface-inset ' +
    'hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus';
  const seg =
    'rounded-lg px-3 py-1.5 text-sm transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus';
  const segState = (active: boolean): string =>
    active ? 'bg-primary-soft text-primary' : 'text-muted hover:bg-surface-inset hover:text-fg';
  const cardGrid = 'gap-4 [grid-template-columns:repeat(auto-fill,minmax(min(19rem,100%),1fr))]';
  const menuItem =
    'flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm text-muted transition ' +
    'hover:bg-surface-inset hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus';
  const terminalAction = QUICK_ACTIONS.find((action) => action.id === 'sh')!;
  const filesAction = QUICK_ACTIONS.find((action) => action.id === 'files')!;
</script>

<svelte:window onkeydown={onKeydown} onpointerdown={onPointerDown} />

<section class="min-h-full px-6 pb-8 pt-3">
  <div class="mb-5 flex flex-wrap items-start gap-3">
    <div class="min-w-0">
      <h1 class="text-lg font-semibold tracking-tight">{$shellCopy.nav.dashboard}</h1>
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
    <div class="ml-auto flex min-w-0 max-w-full flex-wrap items-center justify-end gap-2">
      <label
        class="flex w-60 min-w-0 max-w-full items-center gap-2 rounded-lg border border-default bg-surface px-3 py-2 text-sm transition focus-within:border-primary"
      >
        <span class="text-faint"><Icon name="search" size={14} /></span>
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
              <div
                role="radiogroup"
                aria-labelledby="dashboard-sort-label"
                tabindex="-1"
                class="flex gap-1 rounded-xl bg-surface-inset p-1"
                onkeydown={onSortKey}
              >
                {#each SORTS as option (option.id)}
                  {@const on = $dashboardView.sort === option.id}
                  <button
                    type="button"
                    role="radio"
                    aria-checked={on}
                    tabindex={on ? 0 : -1}
                    class="{seg} flex-1 {segState(on)}"
                    onclick={() => dashboardView.setSort(option.id)}
                  >
                    {option.label}
                  </button>
                {/each}
              </div>
              <p class="mt-2 text-xs text-muted">拖动主机名可调整顺序</p>
            </div>
          </div>
        {/if}
      </div>
      <!-- 已隐藏 N 台 (2026-12-11): a way to the 隐藏主机 page while any host is
           hidden, only while that feature is on in Settings. -->
      {#if $hiddenAccess && $hiddenHosts.length > 0}
        <button
          type="button"
          class="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-default bg-surface px-3 text-sm text-muted transition hover:border-primary-border hover:bg-primary-soft hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
          title="查看隐藏主机"
          aria-label="已隐藏 {$hiddenHosts.length} 台主机，查看隐藏主机"
          onclick={() => activeEntity.selectHidden()}
        >
          <Icon name="eye" size={14} />
          已隐藏 <span class="tabular-nums">{$hiddenHosts.length}</span> 台
        </button>
      {/if}
      <!-- Force an immediate metric refresh of every host, like the TUI's `r` (also the
           `r` hotkey). Spins while in flight for feedback. -->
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
      <button
        type="button"
        class="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-default bg-surface px-3 text-sm font-medium text-fg transition hover:border-primary-border hover:bg-primary-soft hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
        onclick={openImportHosts}
      >
        <Icon name="upload" size={14} />
        导入
      </button>
      <button
        type="button"
        class="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3.5 py-2 text-sm font-semibold text-primary-fg transition hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
        onclick={openAddHost}
      >
        <Icon name="plus" size={14} />
        添加主机
      </button>
    </div>
  </div>

  {#if importBanner}
    <div
      role="status"
      class="flex items-center justify-between gap-3 rounded-xl border border-status-ok/30 bg-status-ok-soft px-3.5 py-2 text-xs text-status-ok"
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
  {:else if $dashboardView.groupByTag}
    <div class="flex flex-col gap-6">
      {#each groups as group, g (group.tag ?? '')}
        {@const key = group.tag ?? ''}
        {@const open = searching || !$dashboardView.collapsed.includes(key)}
        <section aria-label="{group.tag ?? '无标签'} 主机">
          <h2 class="mb-3">
            <button
              type="button"
              class="flex w-full items-center gap-2 rounded-lg text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
              aria-expanded={open}
              aria-controls="dashboard-section-{g}"
              disabled={searching}
              onclick={() => dashboardView.toggleCollapsed(key)}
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
            class="{open ? 'grid' : 'hidden'} {cardGrid}"
          >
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

<!-- `run` is the card's section (or the whole grid), which a reorder stays within. -->
{#snippet serverCard(card: ServerCard, run: ServerCard[], i: number, grid: string | null)}
  {@const lift = lifted && lifted.grid === grid && lifted.index === i ? lifted : null}
  {@const connection = $statuses.get(card.host.name)}
  {@const latency = $latencies.get(card.host.name)}
  {@const hostGroup = hostGroups.find((group) => group.id === card.host.groupId)}
  {@const address = `${card.host.user}@${displayHostname(card.host.hostname, $streamerMode)}:${card.host.port}`}
  {@const down = connection?.kind === 'failed'}
  {@const band = latencyStatus(latency)}
  <div
    data-card
    class="relative {lift ? 'z-20 opacity-90' : ''}"
    style:transform={lift ? `translate(${lift.dx}px, ${lift.dy}px)` : undefined}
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
          onpointerdown={(e) => gripDown(e, run, i, grid)}
          onpointermove={gripMove}
          onpointerup={gripUp}
          onpointercancel={endDrag}
          onlostpointercapture={endDrag}
          onkeydown={(e) => gripKey(e, run, i)}
        ><span title={card.host.name}>{card.host.name}</span></button>
        <div class="relative ml-auto flex shrink-0 items-start">
            <div data-action-menu class="relative">
              <button
                type="button"
                class={iconBtn}
                title="主机操作"
                aria-label="主机操作"
                aria-haspopup="menu"
                aria-expanded={actionOpen === card.host.name}
                onclick={() => (actionOpen = actionOpen === card.host.name ? null : card.host.name)}
              >
                <Icon name="more" size={16} />
              </button>
              {#if actionOpen === card.host.name}
                <div
                  role="menu"
                  aria-label="{card.host.name} 操作"
                  tabindex="-1"
                  class="absolute right-0 top-9 z-40 min-w-44 rounded-xl border border-default bg-surface-raised p-1.5 shadow-soft"
                >
                  <button
                    type="button"
                    role="menuitem"
                    class={menuItem}
                    aria-label="文件管理 {card.host.name}"
                    onclick={() => {
                      actionOpen = null;
                      spawnSession(filesAction.kind, card.host.name);
                    }}
                  >
                    <Icon name="sftp" size={16} />
                    文件管理
                  </button>
                  {#if card.tunnel}
                    {@const tunnel = card.tunnel}
                    <button
                      type="button"
                      role="menuitem"
                      class={menuItem}
                      aria-label="{tunnel.running ? '停止' : '启动'} {card.host.name} 的隧道"
                      title={[
                        tunnel.label,
                        ...(tunnel.autostart ? ['Starts when MySSH opens'] : []),
                        ...tunnel.forwards.map((forward) =>
                          `${forwardListen(forward, $streamerMode)} → ${forwardTarget(forward, $streamerMode)}`
                        ),
                        ...(tunnel.message ? [$streamerMode ? '主播模式下不显示详情' : tunnel.message] : [])
                      ].join('\n')}
                      onclick={() => {
                        actionOpen = null;
                        void toggleTunnel(card.host.name, tunnel.running);
                      }}
                    >
                      <Icon name="tunnel" size={16} />
                      {tunnel.running ? '停止隧道' : '启动隧道'}
                      <span class="ml-auto text-xs text-faint">{tunnel.label}</span>
                    </button>
                  {/if}
                  {#if card.host.passwordAuthDisabled === false}
                    <button
                      type="button"
                      role="menuitem"
                      class={menuItem}
                      onclick={() => {
                        actionOpen = null;
                        dialog = { kind: 'keySetup', host: card.host, rerun: true };
                      }}
                    >
                      <Icon name="key" size={16} />
                      密钥
                    </button>
                  {:else if card.host.source === 'manual' && !card.host.hasKey}
                    <button
                      type="button"
                      role="menuitem"
                      class={menuItem}
                      onclick={() => {
                        actionOpen = null;
                        dialog = { kind: 'keySetup', host: card.host, rerun: false };
                      }}
                    >
                      <Icon name="key" size={16} />
                      密钥
                    </button>
                  {/if}
                  <button
                    type="button"
                    role="menuitem"
                    class={menuItem}
                    onclick={() => {
                      actionOpen = null;
                      dialog = { kind: 'edit', host: card.host };
                    }}
                  >
                    <Icon name="edit" size={16} />
                    编辑
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    class={menuItem}
                    onclick={() => {
                      actionOpen = null;
                      dialog = { kind: 'copyPassword', host: card.host };
                    }}
                  >
                    <Icon name="key" size={16} />
                    复制密码
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    class={menuItem}
                    onclick={() => void clone(card.host.name)}
                  >
                    <Icon name="copy" size={16} />
                    克隆
                  </button>
                  {#if card.failure}
                    <p class="select-text break-words px-3 py-2 text-xs text-status-crit">
                      {$streamerMode ? '主播模式下不显示详情' : card.failure}
                    </p>
                  {/if}
                  {#if card.hostKey}
                    <button
                      type="button"
                      role="menuitem"
                      class="{menuItem} text-status-warn hover:text-status-warn"
                      onclick={(e) => {
                        e.stopPropagation();
                        actionOpen = null;
                        openHostKeyDialog(card.hostKey!, {
                          kind: 'monitor',
                          hostName: card.host.name
                        });
                      }}
                    >
                      <Icon name="shield" size={16} />
                      核验主机密钥
                    </button>
                  {/if}
                  <!-- 隐藏 only while the 隐藏主机 switch is on (2026-12-11). -->
                  {#if card.failure && $hiddenAccess}
                    <button
                      type="button"
                      role="menuitem"
                      class={menuItem}
                      onclick={() => {
                        actionOpen = null;
                        hiddenHosts.hide(card.host, card.failure);
                      }}
                    >
                      <Icon name="eye" size={16} />
                      隐藏
                    </button>
                  {/if}
                  {#if card.host.source === 'manual'}
                    <button
                      type="button"
                      role="menuitem"
                      class="{menuItem} text-status-crit hover:text-status-crit"
                      onclick={() => {
                        actionOpen = null;
                        dialog = { kind: 'delete', host: card.host };
                      }}
                    >
                      <Icon name="trash" size={16} />
                      删除
                    </button>
                  {/if}
                </div>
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
          onclick={() => copyAddress(card.host)}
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
          aria-expanded={metaOpen === card.host.name}
          onclick={() => (metaOpen = metaOpen === card.host.name ? null : card.host.name)}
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
              openHostKeyDialog(card.hostKey!, {
                kind: 'monitor',
                hostName: card.host.name
              });
            }}
          >
            核验主机密钥
          </button>
        </div>
      {/if}
      {#if metaOpen === card.host.name}
        <HostTagPopover host={card.host} groups={hostGroups} onClose={() => (metaOpen = null)} />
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
          onclick={() => spawnSession(terminalAction.kind, card.host.name)}
        >
          <Icon name="link" size={17} />
          快速连接
        </button>
      </div>
    </Surface>
  </div>
{/snippet}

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
