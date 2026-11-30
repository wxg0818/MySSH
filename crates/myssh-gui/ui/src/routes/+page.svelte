<!-- Content follows the active entity (tech-gui.md §2): exactly one of Dashboard,
     Snippets, or one session. Terminal and SFTP tabs live in a persistent layer so
     their scrollback / byte stream (terminal) and pane state (SFTP) survive switching
     away — only visibility toggles. -->
<script lang="ts">
  import { onMount, tick } from 'svelte';
  import type { HostGroupDto } from '$lib/bindings';
  import { deleteHostGroup, listHostGroups, listHosts, reloadHosts, saveHostGroup } from '$lib/ipc/commands';
  import { hosts } from '$lib/stores/hosts';
  import { lastError } from '$lib/stores/notifications';
  import { activeEntity } from '$lib/stores/activeEntity';
  import { sessions } from '$lib/stores/sessions';
  import { hiddenHosts } from '$lib/stores/hiddenHosts';
  import { Icon } from '$lib/theme';
  import AppShell from '$lib/components/AppShell.svelte';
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
    MAX_PANEL_WIDTH,
    MIN_PANEL_WIDTH,
    panelWidthFromPointer
  } from '$lib/screens/sftpPanel';

  let hostGroups = $state<HostGroupDto[]>([]);
  let selectedGroupId = $state<string | null>(null);
  let groupManagerOpen = $state(false);
  let groupManagerTrigger: HTMLElement | null = null;
  let loadingGroups: Promise<void> | undefined;

  const dashboardActive = $derived($activeEntity.kind === 'dashboard');
  const selectedGroup = $derived(hostGroups.find((group) => group.id === selectedGroupId));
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
        hostGroups = groups;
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
    hostGroups = await saveHostGroup(group);
  }

  async function removeGroup(id: string): Promise<void> {
    await loadingGroups;
    hostGroups = await deleteHostGroup(id);
    if (selectedGroupId === id) selectedGroupId = null;
    await reloadHosts().catch(reportError);
  }

  const activeSessionId = $derived($activeEntity.kind === 'session' ? $activeEntity.id : null);
  const activeTerminal = $derived(
    activeSessionId == null
      ? undefined
      : $sessions.find((s) => s.id === activeSessionId && s.kind === 'terminal')
  );
  const pairedSftpId = $derived(activeTerminal?.pairedTo);
  const pairedSftp = $derived(
    pairedSftpId == null ? undefined : $sessions.find((s) => s.id === pairedSftpId && s.kind === 'sftp')
  );
  let sidePanelVisible = $state(true);
  let sidePanelPercent = $state(DEFAULT_PANEL_WIDTH);
  let workspace: HTMLDivElement;
  let dividerPointer: number | undefined;
  let dividerDragging = $state(false);
  const sidePanelOpen = $derived(
    activeTerminal != null && pairedSftp != null && sidePanelVisible
  );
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
</script>

<AppShell
  summaryHosts={dashboardActive ? dashboardHosts : visibleHosts}
  sidePanelOpen={activeTerminal != null && sidePanelOpen}
  sidePanelWidth={sidePanelPercent}
>
  <div bind:this={workspace} class="relative h-full {dividerDragging ? 'select-none' : ''}">
    {#each $sessions as s (s.id)}
      {#if s.kind === 'terminal'}
        <TerminalView
          session={s}
          active={activeSessionId === s.id}
          sidePanelOpen={activeSessionId === s.id && sidePanelOpen}
          sidePanelWidth={sidePanelPercent}
        />
      {:else}
        <SftpView
          session={s}
          active={
            activeSessionId === s.id || (pairedSftpId === s.id && sidePanelOpen)
          }
          compact={activeTerminal != null && pairedSftpId === s.id && sidePanelOpen}
          panelWidth={sidePanelPercent}
          liftToTop={activeTerminal != null && sidePanelOpen && pairedSftpId === s.id}
        />
      {/if}
    {/each}

    {#if activeTerminal && pairedSftpId != null}
      {#if sidePanelOpen}
        <div
          data-sftp-divider
          class="group absolute z-50 w-4 translate-x-1/2"
          style:right={`${sidePanelPercent}%`}
          style:top={sidePanelOpen ? 'calc(-1 * var(--sessionbar-h))' : '0'}
          style:bottom={sidePanelOpen ? 'auto' : '0'}
          style:height={sidePanelOpen ? 'calc(100% + var(--sessionbar-h))' : undefined}
        >
          <button
            type="button"
            tabindex="0"
            aria-label="调整文件浏览器宽度"
            class="absolute inset-0 cursor-col-resize touch-none bg-transparent p-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus"
            onpointerdown={startDividerResize}
            onpointermove={moveDividerResize}
            onpointerup={endDividerResize}
            onpointercancel={endDividerResize}
            onkeydown={resizeDividerByKeyboard}
          >
            <span
              class="pointer-events-none absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-default transition-colors group-hover:bg-accent"
              class:bg-accent={dividerDragging}
            ></span>
          </button>
          <button
            type="button"
            class="pointer-events-none absolute left-1/2 top-1/2 grid h-8 w-8 -translate-x-1/2 -translate-y-1/2
              place-items-center rounded-full border border-default bg-surface text-muted opacity-0 shadow-soft
              transition-opacity hover:bg-surface-inset hover:text-fg group-hover:pointer-events-auto group-hover:opacity-100"
            title="Hide directory panel"
            aria-label="Hide directory panel"
            onpointerdown={(e) => e.stopPropagation()}
            onclick={() => (sidePanelVisible = false)}
          >
            <Icon name="expand" size={15} />
          </button>
        </div>
      {:else}
        <button
          type="button"
          class="absolute right-2 top-1/2 z-50 grid h-8 w-8 -translate-y-1/2 place-items-center rounded-full
            border border-default bg-surface text-muted shadow-soft transition hover:bg-surface-inset hover:text-fg"
          title="Show directory panel"
          aria-label="Show directory panel"
          onclick={() => (sidePanelVisible = true)}
        >
          <Icon name="collapse" size={15} />
        </button>
      {/if}
    {/if}

    {#if selectorActive}
      <!-- Start both Dashboard columns below the content header. Each scrolls on its own. -->
      <div class="absolute inset-0">
        {#if dashboardActive}
          <div class="grid h-full grid-cols-[clamp(8rem,26%,14rem)_minmax(0,1fr)]">
            <HostGroupNav
              groups={hostGroups}
              counts={groupCounts}
              total={visibleHosts.length}
              selected={selectedGroupId}
              onSelect={(id) => (selectedGroupId = id)}
              onManage={openGroupManager}
            />
            <div class="min-h-0 min-w-0 overflow-auto overscroll-contain">
              <Dashboard
                {hostGroups}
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
      groups={hostGroups}
      onSave={persistGroup}
      onDelete={removeGroup}
      onClose={() => void closeGroupManager()}
    />
  {/if}
</AppShell>
