<!-- Content follows the active entity (tech-gui.md §2): exactly one of Dashboard,
     Snippets, or one session — or, once a tab has been split (doc/split-pane-
     implementation.md, M3), one *group* of sessions rendered side by side through
     PaneSplitter. Terminal and SFTP tabs live in a persistent layer so their
     scrollback / byte stream (terminal) and pane state (SFTP) survive switching
     away — only visibility toggles. -->
<script lang="ts">
  import { onMount, tick } from 'svelte';
  import type { HostGroupDto } from '$lib/bindings';
  import { deleteHostGroup, listHostGroups, listHosts, reloadHosts, saveHostGroup } from '$lib/ipc/commands';
  import { hosts } from '$lib/stores/hosts';
  import { hostGroups } from '$lib/stores/hostGroups';
  import { lastError } from '$lib/stores/notifications';
  import { activeEntity } from '$lib/stores/activeEntity';
  import { sessions } from '$lib/stores/sessions';
  import { hiddenHosts } from '$lib/stores/hiddenHosts';
  import { hiddenAccess } from '$lib/stores/settings';
  import { shellCopy } from '$lib/components/shellCopy';
  import { Icon } from '$lib/theme';
  import AppShell from '$lib/components/AppShell.svelte';
  import PaneToolbar from '$lib/components/PaneToolbar.svelte';
  import PaneHeader from '$lib/components/PaneHeader.svelte';
  import SplitDivider from '$lib/components/SplitDivider.svelte';
  import Dashboard from '$lib/screens/Dashboard.svelte';
  import TerminalHome from '$lib/screens/TerminalHome.svelte';
  import HostGroupNav from '$lib/screens/HostGroupNav.svelte';
  import HostGroupManager from '$lib/screens/HostGroupManager.svelte';
  import Snippets from '$lib/screens/Snippets.svelte';
  import HiddenHosts from '$lib/screens/HiddenHosts.svelte';
  import Settings from '$lib/screens/Settings.svelte';
  import TerminalView from '$lib/screens/TerminalView.svelte';
  import SftpView from '$lib/screens/SftpView.svelte';
  import {
    clampPanelWidth,
    DEFAULT_PANEL_WIDTH,
    dockedSftpWrapperBlocksPointerEvents,
    isNarrowWorkspace,
    loadPanelVisible,
    loadPanelWidth,
    MAX_PANEL_WIDTH,
    MIN_PANEL_WIDTH,
    panelWidthFromPointer,
    savePanelVisible,
    savePanelWidth
  } from '$lib/screens/sftpPanel';
  import { closePane } from '$lib/stores/navigation';
  import { workspaceSize } from '$lib/stores/ui';
  import { collectDividers, groupIdForSession, listLeaves, paneLayouts, rectFor, sessionIdForLeaf } from '$lib/stores/paneLayout';

  let selectedGroupId = $state<string | null>(null);
  let groupManagerOpen = $state(false);
  let groupManagerTrigger: HTMLElement | null = null;
  let loadingGroups: Promise<void> | undefined;

  const dashboardActive = $derived($activeEntity.kind === 'dashboard');
  const selectedGroup = $derived($hostGroups.find((group) => group.id === selectedGroupId));
  const visibleHosts = $derived.by(() => {
    const hidden = new Set($hiddenHosts.map((host) => host.name));
    return $hosts.filter((host) => !hidden.has(host.name));
  });
  // One scope drives both the cards and the footer. Text search only narrows the grid.
  const dashboardHosts = $derived(
    selectedGroup ? visibleHosts.filter((host) => host.groupId === selectedGroup.id) : visibleHosts
  );
  const groupCounts = $derived.by(() => {
    const counts = new Map<string, number>();
    for (const { groupId } of visibleHosts) {
      if (groupId) counts.set(groupId, (counts.get(groupId) ?? 0) + 1);
    }
    return counts;
  });
  const reportError = (e: unknown) => lastError.set(e instanceof Error ? e.message : String(e));

  onMount(() => {
    void hiddenHosts.hydrate();
    void listHosts().then(hosts.set).catch(reportError);
    loadingGroups = listHostGroups()
      .then((groups) => {
        hostGroups.set(groups);
      })
      .catch(reportError);
  });

  $effect(() => {
    if (!dashboardActive) {
      selectedGroupId = null;
      groupManagerOpen = false;
    }
  });

  function openGroupManager(event: MouseEvent): void {
    groupManagerTrigger = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
    groupManagerOpen = true;
  }

  async function closeGroupManager(): Promise<void> {
    groupManagerOpen = false;
    await tick();
    groupManagerTrigger?.focus();
  }

  async function persistGroup(group: HostGroupDto): Promise<void> {
    await loadingGroups;
    hostGroups.set(await saveHostGroup(group));
  }

  async function removeGroup(id: string): Promise<void> {
    await loadingGroups;
    hostGroups.set(await deleteHostGroup(id));
    if (selectedGroupId === id) selectedGroupId = null;
    await reloadHosts().catch(reportError);
  }

  const activeSessionId = $derived($activeEntity.kind === 'session' ? $activeEntity.id : null);

  // Split-pane integration (doc §7, M3). If the active session belongs to a split
  // group — whether it's the group's anchor or some other pane in it — the whole
  // group renders through PaneSplitter instead of the old single-pane path. A plain
  // (never split) tab has no group entry at all, so this is `undefined` for the
  // overwhelming common case and nothing below changes behavior for it.
  const activeGroupId = $derived(
    activeSessionId == null ? undefined : groupIdForSession($paneLayouts, activeSessionId)
  );
  const activeGroupLayout = $derived(activeGroupId == null ? undefined : $paneLayouts.get(activeGroupId));
  // Dividers hold no live state, so recomputing (and letting Svelte freely
  // remount) the whole list on every layout change is harmless — only the
  // leaf content below needs a stable, never-remounted identity.
  const dividers = $derived(activeGroupLayout ? collectDividers(activeGroupLayout.root) : []);
  // The side panel (SFTP pairing) and the connect overlay both key off "the one
  // active terminal" — inside a split group that's the *focused* pane, not
  // necessarily `activeSessionId` itself (which only tracks the group as a whole).
  // Outside a split this is the same thing, so unsplit tabs are unaffected.
  const focusedSessionId = $derived(
    activeGroupLayout ? sessionIdForLeaf(activeGroupLayout, activeGroupLayout.focusedLeafId) : activeSessionId
  );
  const activeTerminal = $derived(
    focusedSessionId == null
      ? undefined
      : $sessions.find((s) => s.id === focusedSessionId && s.kind === 'terminal')
  );
  const pairedSftpId = $derived(activeTerminal?.pairedTo);
  const pairedSftp = $derived(
    pairedSftpId == null ? undefined : $sessions.find((s) => s.id === pairedSftpId && s.kind === 'sftp')
  );
  let sidePanelVisible = $state(loadPanelVisible());
  let sidePanelPercent = $state(loadPanelWidth());
  // Remember the docked SFTP panel's width and open/closed state across restarts.
  $effect(() => savePanelWidth(sidePanelPercent));
  $effect(() => savePanelVisible(sidePanelVisible));
  let workspace: HTMLDivElement;
  let edgeHandleEl = $state<HTMLButtonElement | undefined>(undefined);
  let dividerPointer: number | undefined;
  let dividerDragging = $state(false);

  // Pane-size review (2026-12-02, Plan C's "A"): `canSplitLeaf`'s pixel math
  // needs the workspace's real pixel size, which only exists once `workspace`
  // is bound — this onMount runs after that binding lands (bind:this fires
  // during the initial render pass, before onMount). ResizeObserver covers
  // every reason the size can change (window resize, sidebar collapse,
  // entering/leaving fullscreen, the SFTP divider being dragged), not just the
  // initial mount.
  onMount(() => {
    const update = () => workspaceSize.set({ width: workspace.offsetWidth, height: workspace.offsetHeight });
    update();
    const observer = new ResizeObserver(update);
    observer.observe(workspace);
    return () => observer.disconnect();
  });

  // The side panel only applies outside a split — showing a directory panel
  // docked beside one pane of a multi-pane group has no obvious "beside which
  // pane" answer, so M3 keeps it simple and hides it whenever a group is active.
  // 2026-12-04 second follow-up: whether the panel is OPEN (this flag) and
  // whether its REAL content may be REVEALED (`sidePanelRevealed` below, passed
  // to SftpView as `revealed`) are now two separate questions. Gating this flag
  // itself on `terminalExposed` (an earlier pass here) made the panel vanish
  // entirely — collapsed to the small "show panel" arrow — for the whole
  // connecting phase, which read as "SFTP is closed" rather than "SFTP is also
  // connecting". Keeping this flag as it was before that pass (just "a paired
  // sftp session exists") lets the panel area open immediately and show ITS
  // OWN connecting state (SftpView's existing `view.status === 'connecting'`
  // branch) instead of looking closed; `sidePanelRevealed` is what now holds
  // back the actual file listing/host-resources content until the terminal is
  // exposed too, so the two still become fully usable at the same moment.
  let windowWidth = $state(typeof window !== 'undefined' ? window.innerWidth : 1280);
  const narrowPaired = $derived(
    activeGroupLayout == null &&
      activeTerminal != null &&
      pairedSftp != null &&
      isNarrowWorkspace(windowWidth)
  );
  let narrowView = $state<'terminal' | 'sftp'>('terminal');

  const sidePanelAvailable = $derived(
    activeGroupLayout == null &&
      activeTerminal != null &&
      pairedSftp != null &&
      !narrowPaired
  );
  const sidePanelOpen = $derived(
    activeGroupLayout == null &&
      activeTerminal != null &&
      pairedSftp != null &&
      (narrowPaired ? narrowView === 'sftp' : sidePanelVisible)
  );
  // Whether the docked panel's real content (file listing, host resources) may
  // be shown, as opposed to a placeholder matching its own "settingUp" message.
  // `?? true` covers every case where there is no active terminal to sync with
  // (not this docked scenario), so nothing here changes SftpView's behavior
  // outside the docked pairing it exists for.
  const sidePanelRevealed = $derived(activeTerminal?.terminalExposed ?? true);
  // A selector (Dashboard/Snippets) owns the overlay; a session owns the persistent
  // layer. The two are mutually exclusive — the §2 exactly-one-active invariant.
  const selectorActive = $derived(
    $activeEntity.kind === 'dashboard' ||
      $activeEntity.kind === 'terminalHome' ||
      $activeEntity.kind === 'snippets' ||
      $activeEntity.kind === 'hidden' ||
      $activeEntity.kind === 'settings'
  );

  function startDividerResize(e: PointerEvent): void {
    if (e.button !== 0 || !workspace) return;
    e.preventDefault();
    dividerPointer = e.pointerId;
    dividerDragging = true;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  }

  function moveDividerResize(e: PointerEvent): void {
    if (!dividerDragging || dividerPointer !== e.pointerId || !workspace) return;
    const rect = workspace.getBoundingClientRect();
    sidePanelPercent = panelWidthFromPointer(e.clientX, rect.left, rect.width);
  }

  function endDividerResize(e: PointerEvent): void {
    if (dividerPointer !== e.pointerId) return;
    const target = e.currentTarget as HTMLElement;
    if (target.hasPointerCapture(e.pointerId)) target.releasePointerCapture(e.pointerId);
    dividerPointer = undefined;
    dividerDragging = false;
  }

  function resizeDividerByKeyboard(e: KeyboardEvent): void {
    const step = e.shiftKey ? 5 : 2;
    let next: number | undefined;
    if (e.key === 'ArrowLeft') next = sidePanelPercent + step;
    else if (e.key === 'ArrowRight') next = sidePanelPercent - step;
    else if (e.key === 'Home') next = MAX_PANEL_WIDTH;
    else if (e.key === 'End') next = MIN_PANEL_WIDTH;
    if (next === undefined) return;
    e.preventDefault();
    sidePanelPercent = clampPanelWidth(next);
  }

  /** A pane gained focus (click, or tabbing into it): make it the group's focused
   *  leaf and the app's active entity, so split-again/close/⌘W all target the pane
   *  the user is actually looking at (doc §7). */
  // 隐藏主机 switched off in Settings while its page is open: back to the Dashboard.
  $effect(() => {
    if (!$hiddenAccess && $activeEntity.kind === 'hidden') activeEntity.selectDashboard();
  });

  function focusPane(groupId: string, leafId: string, sessionId: number): void {
    paneLayouts.setFocus(groupId, leafId);
    activeEntity.activateSession(sessionId);
  }
</script>

<!-- The focused pane's session id (2026-12-02 follow-up #13, the global split
     button): same value that already drives activeTerminal/the SFTP pairing
     above -- the *focused* leaf inside a split group, or the lone active
     session outside one. GlobalFullscreenToggle's split button acts on this pane. -->
<svelte:window bind:innerWidth={windowWidth} />

<AppShell
  sidePanelOpen={activeTerminal != null && sidePanelOpen}
  sidePanelWidth={sidePanelPercent}
  sidePanelDragging={dividerDragging}
  {sidePanelAvailable}
  onToggleSidePanel={() => (sidePanelVisible = !sidePanelVisible)}
  splitSessionId={focusedSessionId}
>

  <!-- A split shows its panes as inset cards on the inset surface (2026-12-11). -->
  <div
    bind:this={workspace}
    class="relative h-full {dividerDragging ? 'select-none' : ''} {activeGroupLayout ? 'bg-surface-inset' : ''}"
  >
    <!-- Every session renders from this ONE loop, always, whatever its state —
         unsplit, a split leaf, or hidden entirely. Position/size is driven
         purely by the wrapper's inline style (full-bleed, or a percentage rect
         from `rectFor`); the TerminalView/SftpView instance itself never moves
         to a different place in the control flow, so Svelte never treats a
         split (or un-split) as "a new component" and the live SSH session is
         never torn down by it (doc/split-pane-implementation.md §7/§9's
         remount fix — see the long comment left on the now-unused
         PaneSplitter.svelte for the full story). -->
    {#each $sessions as s (s.id)}
      {@const leaf = activeGroupLayout ? listLeaves(activeGroupLayout.root).find((l) => l.sessionId === s.id) : undefined}
      {@const rect = leaf ? rectFor(activeGroupLayout!.root, leaf.id) : undefined}
      {@const isActiveSingle = activeGroupLayout == null && activeSessionId === s.id}
      <!-- The docked SFTP side panel (paired to the active unsplit terminal, shown
           beside it when `sidePanelOpen`) is neither a split leaf nor "the active
           session" by id — `activeSessionId`/`isActiveSingle` track the terminal,
           not its paired sftp — so without this third case `visible` read false for
           it and the wrapper below picked up `pointer-events-none`, silently
           disabling every click inside the panel (folder navigation, breadcrumbs)
           even though it was plainly on screen (bug found 2026-12-02). Mirrors the
           exact condition already used for this session's own `compact` prop below. -->
      {@const isPairedDockedSftp = leaf == null && activeTerminal != null && pairedSftpId === s.id && !narrowPaired}
      {@const isDockedSftp = leaf == null && activeTerminal != null && pairedSftpId === s.id && sidePanelOpen}
      {@const visible = leaf != null || isActiveSingle || isDockedSftp}
      {@const focusedInGroup = leaf != null && activeGroupLayout!.focusedLeafId === leaf.id}
      <!-- Pane hit-testing bug (2026-12-02, "终端空白处点击后无法输入" -- the real
           root cause, not the SSH/xterm input path TerminalView.svelte's own
           fixes targeted): this wrapper gets no `rect` for the docked-SFTP
           case (isDockedSftp, no split leaf), so it falls back to the full-bleed
           style below -- covering the WHOLE workspace, including the terminal's
           78% on the left, even though SftpView's own root already restricts
           its visible content to the right `panelWidth`%. `visible` alone would
           keep this full-bleed box taking pointer events and sitting on top
           (mounted after the terminal's own wrapper), silently eating every
           click meant for the terminal underneath. See sftpPanel.ts's doc comment. -->
      {@const hitTestBlocked = dockedSftpWrapperBlocksPointerEvents(isDockedSftp && !narrowPaired)}
      <div
        class="absolute {leaf ? 'group' : ''} {visible && !hitTestBlocked ? '' : 'pointer-events-none'}"
        style={rect
          ? `top:${rect.top}%; left:${rect.left}%; width:${rect.width}%; height:${rect.height}%;`
          : 'top:0; left:0; right:0; bottom:0;'}
        role="presentation"
        onfocusin={leaf ? () => focusPane(activeGroupId!, leaf.id, s.id) : undefined}
        onpointerdown={leaf ? () => focusPane(activeGroupId!, leaf.id, s.id) : undefined}
      >
        {#if s.kind === 'terminal'}
          <!-- The pane header (2026-12-11) replaces the floating pane toolbar for
               terminals: who this pane is connected to, plus its actions. -->
          <TerminalView
            session={s}
            active={narrowPaired && isActiveSingle ? narrowView === 'terminal' : visible}
            focused={leaf ? focusedInGroup : narrowPaired && isActiveSingle ? narrowView === 'terminal' : visible}
            sidePanelOpen={isActiveSingle && sidePanelOpen && !narrowPaired}
            sidePanelWidth={sidePanelPercent}
            sidePanelDragging={dividerDragging}
            framed={leaf != null}
          >
            {#snippet header()}
              <PaneHeader
                session={s}
                split={leaf != null}
                focused={focusedInGroup}
                onClose={leaf ? () => closePane(activeGroupId!, leaf.id, s.id) : undefined}
              />
            {/snippet}
          </TerminalView>
        {:else}
          <SftpView
            session={s}
            active={leaf != null || activeSessionId === s.id || (pairedSftpId === s.id && sidePanelOpen)}
            compact={isPairedDockedSftp || (leaf == null && activeTerminal != null && pairedSftpId === s.id && sidePanelOpen)}
            docked={isPairedDockedSftp}
            dragging={dividerDragging}
            panelWidth={narrowPaired && pairedSftpId === s.id ? 100 : sidePanelPercent}
            liftToTop={isPairedDockedSftp}
            revealed={sidePanelRevealed}
            onRequestClose={isPairedDockedSftp
              ? () => {
                  sidePanelVisible = false;
                  edgeHandleEl?.focus();
                }
              : undefined}
          />
        {/if}
        {#if leaf && s.kind !== 'terminal'}
          <!-- Per-pane split + close controls (an SFTP pane; a terminal pane has them
               in its header). Original note: (doc §5/§6/§9): split panes omit
               the global "+" and snippet triggers and keep only split + close
               inline so each pane stays uncluttered and closing just this pane
               remains immediately accessible. -->
          <div class="pointer-events-none absolute right-2 top-2 z-20 flex items-center gap-1.5">
            <PaneToolbar
              sessionId={s.id}
              hostName={s.hostName}
              showQuickActions={false}
              onClose={() => closePane(activeGroupId!, leaf.id, s.id)}
            />
          </div>
        {/if}
      </div>
    {/each}

    <!-- Dividers: a completely separate pass over the same tree, positioned by
         percentage math directly (no flex nesting) — safe to remount freely,
         since they hold no live state (doc §8). -->
    {#each dividers as divider (divider.id)}
      <div
        class="absolute"
        style={divider.direction === 'row'
          ? `top:${divider.rect.top}%; height:${divider.rect.height}%; left:calc(${divider.rect.left + (divider.rect.width * divider.ratio) / 100}% - 6px); width:12px;`
          : `left:${divider.rect.left}%; width:${divider.rect.width}%; top:calc(${divider.rect.top + (divider.rect.height * divider.ratio) / 100}% - 6px); height:12px;`}
      >
        <SplitDivider
          direction={divider.direction}
          ratio={divider.ratio}
          rect={divider.rect}
          getContainerRect={() => workspace.getBoundingClientRect()}
          onRatio={(ratio) => paneLayouts.setRatio(activeGroupId!, divider.id, ratio)}
        />
      </div>
    {/each}

    {#if narrowPaired}
      <div
        role="tablist"
        aria-label="视图切换"
        data-narrow-view-switcher
        class="absolute bottom-3 left-1/2 z-[45] flex -translate-x-1/2 items-center gap-0.5 rounded-full border border-default bg-surface-raised/95 p-0.5 text-xs shadow-soft backdrop-blur"
      >
        <button
          type="button"
          role="tab"
          aria-selected={narrowView === 'terminal'}
          class="rounded-full px-3 py-1 font-medium transition {narrowView === 'terminal'
            ? 'bg-primary text-primary-fg'
            : 'text-muted hover:text-fg'}"
          onclick={() => (narrowView = 'terminal')}
        >
          终端
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={narrowView === 'sftp'}
          class="rounded-full px-3 py-1 font-medium transition {narrowView === 'sftp'
            ? 'bg-primary text-primary-fg'
            : 'text-muted hover:text-fg'}"
          onclick={() => (narrowView = 'sftp')}
        >
          SFTP
        </button>
      </div>
    {:else if activeTerminal && pairedSftpId != null}
      <div
        data-sftp-divider
        data-open={sidePanelOpen ? 'true' : 'false'}
        data-dragging={dividerDragging ? 'true' : 'false'}
        class="sftp-seam group absolute z-[45] flex items-center {sidePanelOpen
          ? 'w-4 translate-x-1/2 justify-center'
          : 'pointer-events-none w-6 justify-end'}"
        style:right={sidePanelOpen ? `${sidePanelPercent}%` : '0%'}
        style:top={sidePanelOpen ? 'calc(-1 * var(--sessionbar-h))' : '0'}
        style:bottom={sidePanelOpen ? 'auto' : '0'}
        style:height={sidePanelOpen ? 'calc(100% + var(--sessionbar-h))' : undefined}
      >
        {#if sidePanelOpen}
          <button
            type="button"
            tabindex="0"
            aria-label="调整文件浏览器宽度"
            class="absolute inset-0 cursor-col-resize touch-none bg-transparent p-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus"
            onpointerdown={startDividerResize}
            onpointermove={moveDividerResize}
            onpointerup={endDividerResize}
            onpointercancel={endDividerResize}
            ondblclick={() => (sidePanelPercent = DEFAULT_PANEL_WIDTH)}
            onkeydown={resizeDividerByKeyboard}
          >
            <!-- `border-l`, not `bg-default` (not a real Tailwind class here,
                 see SplitDivider.svelte's comment) — invisible at rest too. -->
            <span
              class="pointer-events-none absolute inset-y-0 left-1/2 w-0 -translate-x-1/2 border-l-2 border-strong opacity-0 transition-opacity group-hover:border-primary group-hover:opacity-100"
              class:border-primary={dividerDragging}
              class:opacity-100={dividerDragging}
            ></span>
          </button>
        {/if}
        <button
          bind:this={edgeHandleEl}
          type="button"
          class="sftp-edge-handle pointer-events-auto relative flex items-center justify-center border border-default bg-surface text-muted shadow-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
          title={sidePanelOpen ? $shellCopy.hidePanel : $shellCopy.showPanel}
          aria-label={sidePanelOpen ? $shellCopy.hidePanel : $shellCopy.showPanel}
          onpointerdown={(e) => e.stopPropagation()}
          onclick={() => (sidePanelVisible = !sidePanelVisible)}
        >
          <span class="sftp-grip-bar" aria-hidden="true"></span>
          <svg
            class="sftp-handle-chevron"
            width="12"
            height="12"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2.4"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path d="m9 18 6-6-6-6" />
          </svg>
        </button>
      </div>
    {/if}

    {#if selectorActive}
      <!-- Start both Dashboard columns below the content header. Each scrolls on its own. -->
      <div class="absolute inset-0">
        {#if dashboardActive}
          <div class="grid h-full grid-cols-[clamp(8rem,26%,14rem)_minmax(0,1fr)]">
            <HostGroupNav
              groups={$hostGroups}
              counts={groupCounts}
              total={visibleHosts.length}
              selected={selectedGroupId}
              onSelect={(id) => (selectedGroupId = id)}
              onManage={openGroupManager}
            />
            <div class="min-h-0 min-w-0 overflow-auto overscroll-contain">
              <Dashboard
                hostGroups={$hostGroups}
                {selectedGroup}
                scopedHosts={dashboardHosts}
                onSaveGroup={persistGroup}
              />
            </div>
          </div>
        {:else}
          <div class="h-full overflow-auto overscroll-contain">
            {#if $activeEntity.kind === 'snippets'}
              <Snippets />
            {:else if $activeEntity.kind === 'terminalHome'}
              <TerminalHome />
            {:else if $activeEntity.kind === 'hidden'}
              <HiddenHosts />
            {:else if $activeEntity.kind === 'settings'}
              <Settings />
            {/if}
          </div>
        {/if}
      </div>
    {/if}
  </div>
  {#if dashboardActive && groupManagerOpen}
    <HostGroupManager
      groups={$hostGroups}
      onSave={persistGroup}
      onDelete={removeGroup}
      onClose={() => void closeGroupManager()}
    />
  {/if}
</AppShell>

<style>
  .sftp-seam {
    will-change: right, transform;
    transition:
      right 340ms cubic-bezier(0.4, 0, 0.2, 1),
      transform 340ms cubic-bezier(0.4, 0, 0.2, 1);
  }
  .sftp-seam[data-open='true'] {
    transition:
      right 420ms cubic-bezier(0.22, 1, 0.36, 1),
      transform 420ms cubic-bezier(0.22, 1, 0.36, 1);
  }
  .sftp-seam[data-dragging='true'] {
    transition: none;
  }

  .sftp-edge-handle {
    overflow: hidden;
    transition:
      width 220ms cubic-bezier(0.22, 1, 0.36, 1),
      height 220ms cubic-bezier(0.22, 1, 0.36, 1),
      opacity 200ms ease,
      transform 200ms ease,
      border-color 180ms ease,
      color 180ms ease,
      border-radius 220ms ease;
  }

  /* Collapsed: ultra-minimal 7x44 flush right-edge sliver; peeks to 22x52 on hover */
  .sftp-seam[data-open='false'] .sftp-edge-handle {
    width: 7px;
    height: 44px;
    border-right: none;
    border-radius: 9999px 0 0 9999px;
    opacity: 0.72;
  }
  .sftp-seam[data-open='false'] .sftp-edge-handle:hover,
  .sftp-seam[data-open='false'] .sftp-edge-handle:focus-visible {
    width: 22px;
    height: 52px;
    opacity: 1;
    border-color: var(--primary);
    color: var(--primary);
  }

  /* Expanded: hidden at rest; slim 16x44 seam pill appears when hovering the divider */
  .sftp-seam[data-open='true'] .sftp-edge-handle {
    width: 16px;
    height: 44px;
    border-radius: 9999px;
    opacity: 0;
    transform: scale(0.88);
  }
  .sftp-seam[data-open='true']:hover .sftp-edge-handle,
  .sftp-seam[data-open='true'] .sftp-edge-handle:focus-visible {
    opacity: 1;
    transform: scale(1);
  }
  .sftp-seam[data-open='true'] .sftp-edge-handle:hover {
    border-color: var(--primary);
    color: var(--primary);
  }

  .sftp-grip-bar {
    position: absolute;
    width: 2px;
    height: 16px;
    border-radius: 9999px;
    background: currentColor;
    opacity: 0.65;
    transition: opacity 160ms ease, transform 160ms ease;
  }
  .sftp-seam[data-open='true'] .sftp-grip-bar,
  .sftp-seam[data-open='false'] .sftp-edge-handle:hover .sftp-grip-bar,
  .sftp-seam[data-open='false'] .sftp-edge-handle:focus-visible .sftp-grip-bar {
    opacity: 0;
    transform: scaleY(0.5);
  }

  .sftp-handle-chevron {
    opacity: 0;
    transform: scale(0.75);
    transition: opacity 180ms ease, transform 220ms cubic-bezier(0.22, 1, 0.36, 1);
  }
  .sftp-seam[data-open='false'] .sftp-edge-handle:hover .sftp-handle-chevron,
  .sftp-seam[data-open='false'] .sftp-edge-handle:focus-visible .sftp-handle-chevron {
    opacity: 1;
    transform: scale(1) rotate(180deg);
  }
  .sftp-seam[data-open='true'] .sftp-handle-chevron {
    opacity: 1;
    transform: scale(1) rotate(0deg);
  }

  @media (prefers-reduced-motion: reduce) {
    .sftp-seam,
    .sftp-seam[data-open='true'],
    .sftp-edge-handle,
    .sftp-grip-bar,
    .sftp-handle-chevron {
      transition: none;
    }
  }
</style>
