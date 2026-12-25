<script lang="ts">
  import { activeEntity } from '$lib/stores/activeEntity';
  import { hostPassword } from '$lib/ipc/commands';
  import { hosts } from '$lib/stores/hosts';
  import { lastError } from '$lib/stores/notifications';
  import {
    canSplit,
    closeAllTabs,
    closeOtherTabs,
    closeSession,
    closeTabsAfter,
    closeTabsBefore,
    reconnectSession,
    splitSession,
    splitTargetsFor
  } from '$lib/stores/navigation';
  import {
    isAbsorbedSession,
    listLeaves,
    paneLayouts,
    sessionIdForLeaf
  } from '$lib/stores/paneLayout';
  import {
    sessions,
    sessionLabel,
    sessionStatusDot,
    type Session
  } from '$lib/stores/sessions';
  import { hostGroups } from '$lib/stores/hostGroups';
  import { metrics } from '$lib/stores/metrics';
  import { formatUptime } from '$lib/screens/cardFormat';
  import { displayHostname, streamerMode } from '$lib/stores/streamer';
  import { Icon, StatusDot } from '$lib/theme';
  import { contentFullscreen } from '$lib/stores/ui';
  import { terminalSync } from '$lib/stores/terminalSync';
  import { availableTrackWidthPx, shouldUseCompactTabs } from './sessionBarLayout';
  import GlobalFullscreenToggle from './GlobalFullscreenToggle.svelte';
  import { shellCopy } from './shellCopy';
  import TabContextMenu from './TabContextMenu.svelte';
  import PasswordCopyConfirm from '$lib/screens/PasswordCopyConfirm.svelte';

  const TOOLTIP_DELAY_MS = 300;

  let {
    sidePanelOpen = false,
    sidePanelWidth = 22,
    sidePanelDragging = false,
    sidePanelAvailable = false,
    onToggleSidePanel,
    splitSessionId = null
  }: {
    sidePanelOpen?: boolean;
    sidePanelWidth?: number;
    sidePanelDragging?: boolean;
    sidePanelAvailable?: boolean;
    onToggleSidePanel?: () => void;
    /** The focused pane's session id (threaded from +page.svelte through
     *  AppShell), forwarded to the action zone's split buttons. */
    splitSessionId?: number | null;
  } = $props();

  // Two-column adaptive layout: `barWidth` is this row's own measured width,
  // `actionZoneWidth` is the action column's (GlobalFullscreenToggle's real
  // buttons, not a `position:fixed` guess) — both via Svelte's
  // `bind:clientWidth`, which stays in sync with every resize (window, sidebar
  // collapse, SFTP panel drag, fullscreen toggle) the same way a manually
  // wired `ResizeObserver` would, without one to set up and tear down by hand.
  let barWidth = $state(0);
  let actionZoneWidth = $state(0);
  // Each tab's REAL rendered width in both modes, measured from hidden,
  // unclamped clones below (not a formula) — keyed by session id so a tab
  // closing/reordering never reads a stale entry for the wrong session.
  let measuredNormalWidths = $state<Record<number, number>>({});
  let measuredCompactWidths = $state<Record<number, number>>({});
  // The hysteresis state `shouldUseCompactTabs` needs across calls (entering
  // compact mode happens immediately; leaving it needs the exit margin) —
  // sessionBarLayout.ts's functions are pure, so this component is what
  // actually holds that memory between renders.
  let compact = $state(false);
  let pendingFrame = false;

  // The live scrollable track + its tab elements (2026-12-03, "恢复左侧滚动区的
  // 鼠标命中" / "新连接自动露出" / "让滚动提示跟随实际位置"). Plain, non-`$state`
  // bindings, same convention as TerminalView.svelte's own `let container:
  // HTMLDivElement;` — nothing here needs to re-render when the ref itself is
  // (re)assigned; only the derived/`$state` values computed FROM it do.
  //
  // 2026-12-03: `navEl` specifically DOES need `$state` despite that
  // reasoning -- vite-plugin-svelte flagged it ("`navEl` is updated, but is
  // not declared with `$state(...)`") because `bind:this` reassigns the
  // variable itself, not a property on it the way `tabElements[s.id] = ...`
  // below does; a plain `let` reassignment Svelte can't track as reactive.
  let navEl = $state<HTMLElement | undefined>(undefined);
  let tabElements: Record<number, HTMLDivElement> = {};
  let canScrollLeft = $state(false);
  let canScrollRight = $state(false);
  // Tracks which tab this component last auto-scrolled into view, so the
  // effect below only acts on a genuine change of the active tab — never on
  // every render, and never fighting a user who scrolled away on purpose
  // while the same tab stays active (the plan's "用户手动滚回查看旧标签时，保持
  // 其滚动位置").
  let lastAutoScrolledTabId: number | undefined;

  let tooltip = $state<{ id: number; left: number; top: number } | null>(null);
  let tooltipTimer: ReturnType<typeof setTimeout> | undefined;
  let tabMenu = $state<{ sessionId: number; x: number; y: number } | null>(null);
  let copyPasswordHost = $state<string | null>(null);
  // Same predicate as `tabSessions()` in the navigation store: a paired SFTP session
  // rides along inside its terminal's tab, and a pane absorbed into another tab's
  // split (doc §5/§9, M3) rides along inside that tab's tree — neither gets a
  // strip entry of its own.
  const tabs = $derived(
    $sessions.filter((s) => !(s.kind === 'sftp' && s.pairedTo != null) && !isAbsorbedSession($paneLayouts, s.id))
  );

  const normalTabWidths = $derived(tabs.map((s) => measuredNormalWidths[s.id] ?? 0));
  const availableWidth = $derived(availableTrackWidthPx(barWidth, actionZoneWidth));

  // Two confirmed animation frames before actually switching modes: a single
  // resize/measurement pass mid-drag is not itself a stable reading, only
  // where consecutive frames agree is.
  function evaluateCompact(): void {
    const next = shouldUseCompactTabs(normalTabWidths, availableWidth, compact);
    if (next !== compact) compact = next;
  }
  $effect(() => {
    // Reading these inside the effect is what gives it a live subscription to
    // every input the decision depends on — a resize, a tab opening/closing,
    // or a measurement clone's width changing (e.g. a longer IP landing).
    void normalTabWidths;
    void availableWidth;
    if (pendingFrame) return;
    pendingFrame = true;
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        pendingFrame = false;
        evaluateCompact();
        updateScrollAffordances();
      });
    });
  });

  /** Re-reads the track's own real scroll metrics (2026-12-03, "用
   *  `scrollWidth`、`clientWidth` 和 `scrollLeft` 判断哪边还有内容"), replacing the
   *  earlier approximate "required vs available width" overflow guess —
   *  `sessionBarLayout.ts`'s `tabTrackOverflows` estimates from measured tab
   *  widths before a frame has actually settled; this reads the DOM's own
   *  post-layout truth instead, which is what the fade and the wheel-to-
   *  horizontal conversion below both key off. */
  function updateScrollAffordances(): void {
    if (!navEl) {
      canScrollLeft = false;
      canScrollRight = false;
      return;
    }
    canScrollLeft = navEl.scrollLeft > 1;
    canScrollRight = navEl.scrollLeft + navEl.clientWidth < navEl.scrollWidth - 1;
  }

  /** The track's own fade mask, covering only whichever edge still has
   *  content to scroll toward — never both sides when only one direction has
   *  more, and never the scrollbar's own dedicated space at the bottom (a
   *  horizontal left-right gradient applies uniformly down the element's full
   *  height, which already leaves the scrollbar track visually untouched;
   *  this mask only ever fades the tab content near its left/right edge, not
   *  a reserved strip borrowed from an assumed sibling width). `''` when
   *  nothing is scrollable in either direction removes the mask entirely,
   *  the same convention the prior pass used for "has-overflow". */
  const trackMaskStyle = $derived.by(() => {
    if (!canScrollLeft && !canScrollRight) return '';
    const left = canScrollLeft ? 'transparent 0, black 20px' : 'black 0';
    const right = canScrollRight ? 'black calc(100% - 20px), transparent 100%' : 'black 100%';
    const gradient = `linear-gradient(to right, ${left}, ${right})`;
    return `mask-image: ${gradient}; -webkit-mask-image: ${gradient};`;
  });

  /** Converts an ordinary vertical mouse-wheel gesture into horizontal
   *  movement (2026-12-03, "普通鼠标滚轮可以在标签区确实能滚动时转换为横向位移") —
   *  only when the track can actually scroll, and only when the gesture is
   *  predominantly vertical to begin with, so a trackpad's own native
   *  horizontal swipe (which already arrives as `deltaX`) is left alone
   *  rather than double-handled. */
  function onWheel(e: WheelEvent): void {
    if (!navEl || navEl.scrollWidth <= navEl.clientWidth) return;
    if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
    e.preventDefault();
    navEl.scrollLeft += e.deltaY;
    updateScrollAffordances();
  }

  /** The currently active tab's session id, if any of `tabs` is it — reused
   *  by the auto-scroll effect below instead of that effect re-deriving the
   *  same "which tab is active" logic `tabIsActive` already encodes per-row. */
  const activeTabId = $derived.by(() => {
    for (const s of tabs) {
      if (tabIsActive(s)) return s.id;
    }
    return undefined;
  });

  // Scrolls a newly active tab into view (2026-12-03, "新连接自动露出" — a brand
  // new connection activated its own session, but the strip itself never
  // reacted, only the selected-tab styling did): fires only on an actual
  // change of `activeTabId`, via `lastAutoScrolledTabId`, so switching away
  // and back to the same tab, or any other re-render, never re-triggers a
  // scroll the user didn't ask for. Deferred one frame so a brand-new tab's
  // own DOM node (bound via `tabElements` below) has actually been created
  // and measured before this reads its position.
  $effect(() => {
    const id = activeTabId;
    if (id == null || id === lastAutoScrolledTabId) return;
    lastAutoScrolledTabId = id;
    requestAnimationFrame(() => {
      const el = tabElements[id];
      if (!navEl || !el) return;
      const navRect = navEl.getBoundingClientRect();
      const elRect = el.getBoundingClientRect();
      // Bring the WHOLE tab (including its close button) into view, not just
      // its leading edge — scrolls the minimum distance needed either way,
      // never re-centering a tab that is already fully visible.
      if (elRect.left < navRect.left) {
        navEl.scrollLeft -= navRect.left - elRect.left;
      } else if (elRect.right > navRect.right) {
        navEl.scrollLeft += elRect.right - navRect.right;
      }
      updateScrollAffordances();
    });
  });

  // Drops a closed tab's stale DOM reference rather than letting it linger in
  // `tabElements` forever — cheap, and keeps the map's keys matching `tabs`
  // exactly so a later lookup never reads a node that no longer exists.
  $effect(() => {
    const liveIds = new Set(tabs.map((s) => s.id));
    for (const key of Object.keys(tabElements)) {
      const id = Number(key);
      if (!liveIds.has(id)) delete tabElements[id];
    }
  });

  /** How many panes in this tab participate in the active terminal sync group. */
  function syncedPaneCount(id: number): number {
    if ($terminalSync.phase === 'idle') return 0;
    const layout = $paneLayouts.get(String(id));
    if (!layout) return $terminalSync.memberIds.has(id) ? 1 : 0;
    let count = 0;
    for (const leaf of listLeaves(layout.root)) {
      if ($terminalSync.memberIds.has(leaf.sessionId)) count += 1;
    }
    return count;
  }

  /** How many panes the tab at `id` holds: its split group's leaves, or 1. */
  function paneCount(id: number): number {
    const layout = $paneLayouts.get(String(id));
    return layout ? listLeaves(layout.root).length : 1;
  }

  /** The tooltip's second line: the host's group and, once known, its uptime. */
  function hostContext(hostName: string): string {
    const host = $hosts.find((entry) => entry.name === hostName);
    if (!host) return '';
    const group = host.groupId ? $hostGroups.find((g) => g.id === host.groupId)?.name : undefined;
    const uptime = $metrics.get(hostName)?.uptime;
    return `分组：${group ?? '未分组'}${uptime ? ` · 运行：${formatUptime(uptime)}` : ''}`;
  }

  /** A tab's accessible title, `web-1 · terminal` / `web-1 · 终端`, in the interface language. */
  function tabTitle(s: Session): string {
    return `${sessionLabel(s)} · ${$shellCopy.kinds[s.kind]}`;
  }

  function connectionSummary(hostName: string): string {
    const host = $hosts.find((entry) => entry.name === hostName);
    if (!host) return '';
    return `${host.user}@${displayHostname(host.hostname, $streamerMode)}:${host.port}`;
  }

  // 2026-12-10 ("还是只显示名称吧，根据名称决定连接栏的长度"): a tab shows its host
  // name at rest and sizes to it; the address (masked in streamer mode) and user
  // stay in the hover tooltip's full "alias + user@host:port" summary.

  function scheduleTooltip(id: number, event: MouseEvent): void {
    if (tooltipTimer !== undefined) clearTimeout(tooltipTimer);
    const target = event.currentTarget;
    if (!(target instanceof HTMLElement)) return;
    tooltipTimer = setTimeout(() => {
      tooltipTimer = undefined;
      if (!target.isConnected) return;
      const rect = target.getBoundingClientRect();
      tooltip = { id, left: rect.left, top: rect.bottom + 8 };
    }, TOOLTIP_DELAY_MS);
  }

  function hideTooltip(): void {
    if (tooltipTimer !== undefined) {
      clearTimeout(tooltipTimer);
      tooltipTimer = undefined;
    }
    tooltip = null;
  }

  function openTabMenu(sessionId: number, event: MouseEvent): void {
    event.preventDefault();
    hideTooltip();
    tabMenu = { sessionId, x: event.clientX, y: event.clientY };
  }

  function closeTabMenu(): void {
    tabMenu = null;
  }

  /** Clicking a tab activates whichever pane was last focused in its group, not
   *  blindly the anchor's own session — otherwise returning to a tab after
   *  focusing a different pane within it would silently reset focus back to
   *  the anchor every time (doc §7, M3). A plain (never split) tab has no
   *  group entry, so this reduces to the old "activate this session" exactly. */
  function activateTab(s: { id: number }): void {
    const layout = $paneLayouts.get(String(s.id));
    const target = layout ? sessionIdForLeaf(layout, layout.focusedLeafId) ?? s.id : s.id;
    activeEntity.activateSession(target);
  }

  /** Whether this tab's row should read as the active one. A plain tab matches
   *  `activeEntity` by its own id exactly, same as before; a tab that anchors a
   *  split group also counts as active when the focused *pane* is some other
   *  leaf in its tree — otherwise clicking into a non-anchor pane would leave
   *  the strip showing no tab as active at all, even though the group IS what's
   *  on screen (doc §7, M3). */
  function tabIsActive(s: { id: number }): boolean {
    if ($activeEntity.kind !== 'session') return false;
    if ($activeEntity.id === s.id) return true;
    const layout = $paneLayouts.get(String(s.id));
    return layout != null && listLeaves(layout.root).some((leaf) => leaf.sessionId === $activeEntity.id);
  }

  function retryTabConnection(sessionId: number): void {
    const target = $sessions.find((s) => s.id === sessionId);
    if (!target) return;
    reconnectSession(sessionId, target.kind, target.hostName);
  }

  function requestCopyPassword(sessionId: number): void {
    const target = $sessions.find((s) => s.id === sessionId);
    if (!target) return;
    copyPasswordHost = target.hostName;
  }

  async function copyTabPassword(name: string): Promise<void> {
    copyPasswordHost = null;
    try {
      const password = await hostPassword(name);
      await navigator.clipboard.writeText(password);
    } catch (e) {
      lastError.set(e instanceof Error ? e.message : String(e));
    }
  }

  /** Double-clicking blank bar background toggles the native window's maximized
   *  state (2026-12-04, "点击连接栏空白处 不能进行放大画面") — the same gesture a native
   *  macOS/Windows title bar supports. AppShell's own `data-tauri-drag-region`
   *  strip would normally give this for free, but it only covers the top
   *  `--titlebar-h` sliver (the traffic-light row) and sits BEHIND this bar
   *  (z-20 vs z-30), so once this row's own tab track started accepting pointer
   *  events again (the 2026-12-03 fix for drag-to-scroll within the tab list,
   *  see the long comment on the bar's own class attribute below) nothing
   *  underneath — including that strip — ever saw a click here again.
   *
   *  Deliberately a plain `ondblclick` handler, NOT `data-tauri-drag-region` on
   *  this row or the tab track: that attribute hooks `mousedown`, and applying
   *  it to blank tab-track space would silently resurrect the exact regression
   *  the 2026-12-03 fix exists to prevent (dragging to scroll the tab list
   *  moving the whole OS window instead). `dblclick` is a separate, orthogonal
   *  event that only fires on two quick clicks with no intervening drag, so it
   *  cannot re-break that fix.
   *
   *  Scoped to `e.target` being exactly the bar or the tab track's own
   *  background (never a descendant — a tab, its close button, or an action-zone
   *  button), so double-clicking an actual tab keeps activating/closing it
   *  exactly as before and never also toggles the window. */
  function onBarBackgroundMouseDown(e: MouseEvent): void {
    if (e.button !== 0 || e.detail > 1) return;
    if (e.target !== e.currentTarget && e.target !== navEl) return;
    // Keep horizontal scrollbar thumb dragging working when the tab track overflows.
    if (e.target === navEl && navEl && navEl.scrollWidth > navEl.clientWidth) {
      const rect = navEl.getBoundingClientRect();
      if (e.clientY >= rect.top + navEl.clientHeight) return;
    }
    void startWindowDragging();
  }

  function onBarBackgroundDoubleClick(e: MouseEvent): void {
    if (e.target !== e.currentTarget && e.target !== navEl) return;
    void toggleWindowMaximize();
  }

  async function startWindowDragging(): Promise<void> {
    try {
      const { getCurrentWindow } = await import('@tauri-apps/api/window');
      await getCurrentWindow().startDragging();
    } catch {
      // Not under Tauri (tests, vite preview): no native window to drag.
    }
  }

  async function toggleWindowMaximize(): Promise<void> {
    try {
      const { getCurrentWindow } = await import('@tauri-apps/api/window');
      await getCurrentWindow().toggleMaximize();
    } catch {
      // Not under Tauri (tests, vite preview): no native window to maximize.
    }
  }

  // Pane-size review (2026-12-02): `canSplit(sessionId, direction)` is called
  // fresh in the template below each time the context menu opens — `tabMenu`
  // changing already re-renders that block, which covers the common case. A
  // resize while the menu stays open is the one case this doesn't chase live:
  // `canSplit`'s own store reads use `get()`, not `$`, and this component has
  // no other reason to hold a live subscription to `workspaceSize`.
</script>

<svelte:window onclick={closeTabMenu} />

<!-- The whole bar — tab track AND the action zone together — hides only on
     Dashboard (this subsumes GlobalFullscreenToggle's own former `visible`
     check, now that it is rendered from inside here rather than mounted
     independently by AppShell). Every other view (Snippets/TerminalHome/
     Settings/HiddenHosts/a session) still shows the action buttons even with
     zero sessions open, matching the prior behavior where
     GlobalFullscreenToggle was visible everywhere except Dashboard
     regardless of whether SessionBar itself had any tabs to show. -->
{#if $activeEntity.kind !== 'dashboard'}
  <!-- No `pointer-events-none` on this row itself (2026-12-03 fix, "连接栏已经
       产生横向溢出，但滚动区域收不到鼠标拖动"): an earlier pass set this row's
       background, AND the `<nav>` below, to `pointer-events-none` on the
       theory that the SFTP resize divider (+page.svelte, `data-sftp-divider`,
       `z-50`) needed this bar to get out of its way to stay grabbable. That
       reasoning doesn't actually hold: the divider already sits at a higher
       z-index (50 vs this bar's 30) in the SAME stacking context (neither is
       nested inside the other, and nothing between them establishes an
       intermediate stacking context), so standard CSS hit-testing already
       hands it the pointer event first regardless of what pointer-events
       value sits underneath — `pointer-events: none` only matters for
       whether the TOPMOST element at a given pixel wants to be transparent
       to clicks, and the divider IS the topmost element over its own area
       either way. What that stale reasoning actually broke: a `<nav>` with
       `overflow-x-auto` AND `pointer-events: none` can't receive the
       mousedown a user needs to drag-scroll it (dragging the native
       scrollbar thumb, or dragging on an empty gap between tabs) — that
       mousedown fell straight through to the `data-tauri-drag-region` strip
       sitting behind it (AppShell.svelte, z-20), which is exactly why
       dragging inside the tab track moved the whole OS window instead of
       scrolling the tabs. -->
  <!-- Only the empty title bar starts native window dragging. -->
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
  <div
    bind:clientWidth={barWidth}
    class="sessionbar-width-sync relative z-[45] flex h-[var(--sessionbar-h)] min-h-6 shrink-0 items-stretch bg-bg
      {$contentFullscreen ? 'justify-end' : ''}
      {$sessions.length > 0 && !$contentFullscreen ? 'border-b border-default' : ''}"
    data-panel-open={sidePanelOpen ? 'true' : 'false'}
    data-panel-dragging={sidePanelDragging ? 'true' : 'false'}
    style:width={sidePanelOpen ? `calc(100% - ${sidePanelWidth}%)` : '100%'}
    onmousedown={onBarBackgroundMouseDown}
    ondblclick={onBarBackgroundDoubleClick}
    role="region"
    aria-label="会话栏"
  >
    <!-- The tab track + its divider hide in zen/全屏模式 (2026-12-03 fix,
         "连接终端后 退出全屏按钮找不到了"): AppShell no longer unmounts this whole
         component when `$contentFullscreen` is on, specifically so the
         action zone below (and its exit-fullscreen button) stays reachable
         -- but the tab strip itself has no reason to show in zen mode, which
         is why this half still disappears. `justify-end` on the row above
         keeps the action zone pinned to the right edge once the track isn't
         there to push it there via its own `flex:1`.

         LEFT column: the scrollable tab track. `min-w-0` is what lets a flex
         child actually shrink below its content's natural width instead of
         forcing the row wider — without it this column would never yield
         space to the action zone on the right no matter how little is left. -->
    {#if !$contentFullscreen}
      <nav
        bind:this={navEl}
        aria-label={$shellCopy.connections}
        class="flex min-w-0 flex-1 items-center gap-2 overflow-x-auto px-2 py-0"
        style={trackMaskStyle}
        onscroll={updateScrollAffordances}
        onwheel={onWheel}
      >
      {#if $sessions.length > 0 && $activeEntity.kind === 'session'}
        {#each tabs as s (s.id)}
          {@const active = tabIsActive(s)}
          {@const summary = connectionSummary(s.hostName)}
          {@const panes = paneCount(s.id)}
          <!-- Two widths, not one fixed box: `compact` (driven by the live,
               REAL measured widths below, via sessionBarLayout.ts's
               `shouldUseCompactTabs`) picks between normal mode's wider
               name box and a narrower icon+name one — never a fixed
               size regardless of tab count, and never an icon-only/blank tab
               even at its narrowest. Both still rely on `w-fit` to size to
               their own content and the nav's own `overflow-x-auto` to
               scroll past whichever max-width caps. -->
          <div
            bind:this={tabElements[s.id]}
            role="group"
            aria-label={tabTitle(s)}
            class="relative flex h-9 w-fit shrink-0 items-center rounded-lg border border-transparent transition
              {compact ? 'min-w-[3rem] max-w-[6.75rem]' : 'min-w-[3.5rem] max-w-[14rem]'}
              {active
              ? 'bg-surface font-medium text-fg shadow-soft'
              : 'text-muted hover:bg-surface-inset hover:text-fg'}"
            data-active={active ? 'true' : undefined}
            onmouseenter={(event) => scheduleTooltip(s.id, event)}
            onmouseleave={hideTooltip}
            oncontextmenu={(event) => openTabMenu(s.id, event)}
          >
            {#if active}
              <!-- The active tab: a white card with a 2px blue line on top (2026-12-11),
                   instead of the black accent block. -->
              <span class="pointer-events-none absolute inset-x-2 top-0 h-0.5 rounded-b bg-primary" aria-hidden="true"></span>
            {/if}
            <button
              type="button"
              class="flex h-full min-w-0 flex-1 items-center gap-2 rounded-l-lg px-2 py-0 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
              aria-label={tabTitle(s)}
              aria-current={active ? 'true' : undefined}
              onclick={() => activateTab(s)}
            >
              <StatusDot status={sessionStatusDot[s.status]} size={8} />
              {#if compact}
                <!-- Compact mode: icon + short host name, not a blank/icon-only
                     tab — the hover tooltip below still escalates to the full
                     alias + user@host:port combo. -->
                <Icon name={s.kind} size={12} />
                <span class="min-w-0 flex-1 truncate text-[11px] leading-none">
                  {sessionLabel(s)}
                </span>
                {#if panes > 1}
                  <span class="shrink-0 rounded-full px-1 py-0.5 text-[10px] font-semibold leading-none bg-primary-soft text-primary" title="分屏 {panes} 个窗格">{panes}</span>
                {/if}
                {@const syncCount = syncedPaneCount(s.id)}
                {#if syncCount > 0}
                  <span
                    class="shrink-0 rounded-full px-1 py-0.5 font-mono text-[10px] font-semibold leading-none {$terminalSync.phase === 'paused'
                      ? 'bg-surface-inset text-muted'
                      : 'bg-status-warn/15 text-status-warn'}"
                    title={$shellCopy.terminalSync.title}
                  >
                    🔗{syncCount > 1 ? syncCount : ''}
                  </span>
                {/if}
              {:else}
                <!-- Normal mode: the host name alone, the tab as wide as it needs
                     (up to its cap); the hover tooltip below still escalates to
                     the full alias + user@host:port combo. -->
                <span class="min-w-0 flex-1 truncate text-[11px] leading-none">
                  {sessionLabel(s)}
                </span>
                {#if panes > 1}
                  <!-- 分屏 N (2026-12-11): this tab holds a split of N panes. -->
                  <span class="shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-semibold leading-none bg-primary-soft text-primary">分屏 {panes}</span>
                {/if}
                {@const syncCount = syncedPaneCount(s.id)}
                {#if syncCount > 0}
                  <span
                    class="shrink-0 rounded-full px-1.5 py-0.5 font-mono text-[10px] font-semibold leading-none {$terminalSync.phase === 'paused'
                      ? 'bg-surface-inset text-muted'
                      : 'bg-status-warn/15 text-status-warn'}"
                    title={$shellCopy.terminalSync.title}
                  >
                    🔗{syncCount > 1 ? syncCount : ''}
                  </span>
                {/if}
              {/if}
            </button>
            <button
              type="button"
              class="grid h-full w-7 shrink-0 place-items-center rounded-r-lg opacity-70 transition hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
              title={$shellCopy.closeTab(tabTitle(s))}
              aria-label={$shellCopy.closeTab(tabTitle(s))}
              onclick={() => closeSession(s.id)}
            >
              <Icon name="close" size={14} />
            </button>
          </div>
        {/each}

        <!-- Hidden measurement clones, BOTH modes, for every tab: real DOM,
             real font metrics, `max-w-none` so each reports what it actually
             wants to be rather than a pre-clamped width — this is what lets
             the compact-mode decision react to a genuinely long host name
             instead of a guessed constant. Positioned off-screen (not just
             `invisible`, which would still occupy layout space) so they
             affect nothing visually or in the track's own flow, and kept
             `pointer-events-none` since nothing here is ever meant to be
             interacted with directly. -->
        <div class="pointer-events-none absolute left-0 top-0 -z-10 flex gap-2 opacity-0" aria-hidden="true">
          {#each tabs as s (s.id)}
            <div
              bind:clientWidth={measuredNormalWidths[s.id]}
              class="flex h-9 w-fit min-w-[3.5rem] max-w-none items-center gap-2 rounded-lg border border-default px-2"
            >
              <StatusDot status={sessionStatusDot[s.status]} size={8} />
              <span class="whitespace-nowrap text-[11px] leading-none">{sessionLabel(s)}</span>
              {#if paneCount(s.id) > 1}<span class="shrink-0 px-1.5 text-[10px] leading-none">分屏 {paneCount(s.id)}</span>{/if}
              <span class="h-full w-7 shrink-0"></span>
            </div>
            <div
              bind:clientWidth={measuredCompactWidths[s.id]}
              class="flex h-9 w-fit min-w-[3rem] max-w-none items-center gap-2 rounded-lg border border-default px-2"
            >
              <StatusDot status={sessionStatusDot[s.status]} size={8} />
              <Icon name={s.kind} size={12} />
              <span class="whitespace-nowrap text-[11px] leading-none">{sessionLabel(s)}</span>
              {#if paneCount(s.id) > 1}<span class="shrink-0 px-1 text-[10px] leading-none">{paneCount(s.id)}</span>{/if}
              <span class="h-full w-7 shrink-0"></span>
            </div>
          {/each}
        </div>
      {/if}
      </nav>

      <!-- A real divider element between the two columns, not an assumed pixel
           width folded into either side's padding — mirrors PaneToolbar.svelte's
           own `border-l border-default` divider between its button groups
           (`bg-default` is not a usable Tailwind class here: `default` isn't a
           `colors` key in tailwind.config.ts, only a `borderColor` one). Hidden
           along with the track above in zen mode -- nothing left to divide. -->
      <div class="my-1.5 w-0 self-stretch border-l border-default" aria-hidden="true"></div>
    {/if}

    <!-- RIGHT column: the action zone. `shrink-0` means it always keeps its
         own natural width — nothing the tab track needs is ever taken from
         it, and nothing it needs is assumed in advance by the track either;
         `bind:clientWidth` reports its real rendered width live, which is
         exactly what `availableTrackWidthPx` above subtracts from this row's
         own width to get the track's available space. -->
    <div class="flex shrink-0 items-center gap-1 px-2" bind:clientWidth={actionZoneWidth}>
      {#if sidePanelAvailable && onToggleSidePanel}
        <button
          type="button"
          class="grid h-7 w-7 place-items-center rounded-lg border transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus {sidePanelOpen
            ? 'border-primary-border bg-primary-soft text-primary'
            : 'border-transparent text-muted hover:bg-surface-inset hover:text-fg'}"
          title={sidePanelOpen ? $shellCopy.hidePanel : $shellCopy.showPanel}
          aria-label={sidePanelOpen ? $shellCopy.hidePanel : $shellCopy.showPanel}
          aria-pressed={sidePanelOpen}
          onclick={onToggleSidePanel}
        >
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <rect width="18" height="18" x="3" y="3" rx="2" />
            <path d="M15 3v18" />
          </svg>
        </button>
      {/if}
      <GlobalFullscreenToggle {splitSessionId} />
    </div>
  </div>
  {#if tooltip}
    {@const tooltipSession = $sessions.find((session) => session.id === tooltip?.id)}
    {#if tooltipSession}
      {@const tooltipSummary = connectionSummary(tooltipSession.hostName)}
      {@const tooltipContext = hostContext(tooltipSession.hostName)}
      {@const tooltipPanes = paneCount(tooltipSession.id)}
      <div
        role="tooltip"
        class="pointer-events-none fixed z-[70] max-w-[min(28rem,calc(100vw-1rem))] rounded-lg border border-default bg-surface-raised px-3 py-2 text-xs text-fg shadow-soft"
        style:left={`${tooltip.left}px`}
        style:top={`${tooltip.top}px`}
      >
        <div class="font-medium">
          {tabTitle(tooltipSession)}{tooltipPanes > 1 ? ` · 分屏 ${tooltipPanes}` : ''}
        </div>
        {#if tooltipSummary}
          <div class="mt-0.5 break-all font-mono text-muted">{tooltipSummary}</div>
        {/if}
        {#if tooltipContext}
          <div class="mt-0.5 text-faint">{tooltipContext}</div>
        {/if}
      </div>
    {/if}
  {/if}
{/if}

{#if tabMenu}
  {@const index = tabs.findIndex((s) => s.id === tabMenu?.sessionId)}
  {#if index >= 0}
    <!-- `sessionId` here is NOT a frozen snapshot despite the {@const} — Svelte 5
         compiles this particular binding to a lazy read (confirmed via a runtime
         TypeError when it was read after `tabMenu` went null), so every callback
         below still depends on `tabMenu` being non-null at the moment it actually
         runs. That's why TabContextMenu.svelte's `run()` executes the picked
         action BEFORE calling `onRequestClose()` (which nulls `tabMenu`) — never
         the other way around, regardless of how safe a `{@const}` capture might
         look here. -->
    {@const sessionId = tabMenu.sessionId}
    <TabContextMenu
      x={tabMenu.x}
      y={tabMenu.y}
      canCloseLeft={index > 0}
      canCloseRight={index < tabs.length - 1}
      splitTargets={splitTargetsFor(sessionId)}
      canSplitRow={canSplit(sessionId, 'row')}
      canSplitColumn={canSplit(sessionId, 'column')}
      onRetry={() => retryTabConnection(sessionId)}
      onCopyPassword={() => requestCopyPassword(sessionId)}
      onCloseTab={() => closeSession(sessionId)}
      onCloseRight={() => closeTabsAfter(sessionId)}
      onCloseLeft={() => closeTabsBefore(sessionId)}
      onCloseOthers={() => closeOtherTabs(sessionId)}
      onCloseAll={() => closeAllTabs()}
      onSplit={(direction, choice) => splitSession(sessionId, direction, choice)}
      onRequestClose={closeTabMenu}
    />
  {/if}
{/if}

{#if copyPasswordHost}
  {@const hostName = copyPasswordHost}
  <PasswordCopyConfirm
    {hostName}
    onConfirm={() => void copyTabPassword(hostName)}
    onCancel={() => (copyPasswordHost = null)}
  />
{/if}

<style>
  .sessionbar-width-sync {
    transition: width 340ms cubic-bezier(0.4, 0, 0.2, 1);
  }
  .sessionbar-width-sync[data-panel-open='true'] {
    transition: width 420ms cubic-bezier(0.22, 1, 0.36, 1);
  }
  .sessionbar-width-sync[data-panel-dragging='true'] {
    transition: none;
  }
  @media (prefers-reduced-motion: reduce) {
    .sessionbar-width-sync,
    .sessionbar-width-sync[data-panel-open='true'] {
      transition: none;
    }
  }
</style>
