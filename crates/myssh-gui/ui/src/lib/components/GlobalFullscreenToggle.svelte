<script lang="ts">
  // The window-wide "全屏模式" (zen mode) toggle, plus the "+" new-connection and
  // split buttons that sit beside it — together the "action zone", the right
  // column of SessionBar's two-column layout (2026-12-02 full rewrite,
  // "SessionBar 负责标签自适应" plan). This component used to be a standalone
  // `position: fixed` overlay mounted once by AppShell.svelte, floating above
  // whichever pane happened to sit in the window's top-right corner — tracking
  // the terminal/SFTP boundary via `sidePanelOpen`/`sidePanelWidth` so it never
  // sat on top of either side's own content. That positioning model is what
  // the 2026-12-02 bug reports ("这也没生效啊") kept tripping on: a `fixed`
  // overlay is NOT a layout sibling the tab track's own flexbox reserves room
  // for on its own, so every fix had to re-guess how much space the track
  // needed to leave clear, and every guess eventually drifted from this
  // component's real rendered size.
  //
  // Now a plain, normal-flow flex child: SessionBar.svelte renders it as its
  // own right column (`flex-shrink: 0`, behind a real divider), measures its
  // actual rendered width via `bind:clientWidth` on that wrapper, and uses
  // THAT real number — never a constant — to compute how much width the tab
  // track has left. No `position`, `right`, `z-index`, or `sidePanelOpen`/
  // `sidePanelWidth` props are needed here anymore; the two-column flex row
  // itself is what keeps this zone and the tab track from ever overlapping,
  // structurally, not by coordinate math. The dashboard-hides-everything
  // gating that used to live here as `visible` now lives once, in
  // SessionBar.svelte, which decides whether to render this component at all
  // — so this component always renders its content when mounted.
  //
  // "+" new-connection button: unconditional, in or out of zen mode. Picks a
  // host via the same `palette.pickHost()` → `spawnSession` flow PaneToolbar's
  // own "+" button runs, so behavior is identical to every other "+" entry
  // point in the app. `palette.pickHost()`'s host list already excludes
  // hidden hosts — CommandPalette.svelte passes `$hiddenHosts` into
  // `paletteItems` regardless of which caller opened the picker.
  //
  // Split buttons: TWO buttons — one row-split, one column-split (rotated
  // 90°) — matching PaneToolbar.svelte's own two dedicated split buttons
  // exactly (2026-12-02 follow-up #14, explicit correction of a first attempt
  // that combined both directions behind one icon + an in-picker toggle: "现在
  // 只有➕、左右分屏、全屏模式 上下分屏按钮呢?" made clear a lone icon reading its two
  // directions only after a click looked like the up/down option was simply
  // missing). Each opens the SAME SplitTargetPicker, with
  // `showDirectionToggle={false}` and its direction already fixed by which
  // button was pressed. Both operate on `splitSessionId` — the currently
  // focused pane, threaded down from +page.svelte's own `focusedSessionId`
  // through AppShell then SessionBar — so they do the right thing whether the
  // focused pane sits inside a split group or is the one unsplit session.
  // Hidden (not just disabled) when there is no such pane.
  import { Icon } from '$lib/theme';
  import { contentFullscreen, workspaceSize } from '$lib/stores/ui';
  import { palette } from '$lib/stores/palette';
  import { canSplit, splitSession, splitTargetsFor, spawnSession } from '$lib/stores/navigation';
  import { findGroupContainingSession, listLeaves, paneLayouts } from '$lib/stores/paneLayout';
  import { maxSplits, syncSplitOnly } from '$lib/stores/settings';
  import { hosts } from '$lib/stores/hosts';
  import { sessions } from '$lib/stores/sessions';
  import { statuses } from '$lib/stores/statuses';
  import { streamerMode } from '$lib/stores/streamer';
  import SplitTargetPicker from './SplitTargetPicker.svelte';
  import QuickCommandMenu from './QuickCommandMenu.svelte';
  import TerminalSyncPopover from './TerminalSyncPopover.svelte';
  import { terminalSync } from '$lib/stores/terminalSync';
  import { shortcutLabels } from '$lib/stores/shortcuts';
  import { snippetCopy } from '$lib/screens/snippetCopy';
  import { shellCopy } from './shellCopy';
  import { openTerminalSearch } from '$lib/screens/terminalSearch';
  import { loadSnippets, loadTemplates } from '$lib/stores/snippetActions';

  let {
    splitSessionId = null
  }: {
    splitSessionId?: number | null;
  } = $props();

  // Which of the two split popovers (if either) is open — mirrors
  // PaneToolbar.svelte's own `Popover` union, narrowed to just the split case.
  let splitPopover = $state<'row' | 'column' | null>(null);
  // 快捷指令 (2026-12-11): fills a saved snippet or built-in template into the
  // focused terminal pane without running it (QuickCommandMenu.svelte). Shown only
  // when the focused pane is a terminal; both lists load each time it opens, so it
  // never depends on the Snippets screen having been visited.
  let quickOpen = $state(false);
  let syncOpen = $state(false);
  const focusedTerminal = $derived(
    splitSessionId == null
      ? undefined
      : $sessions.find((s) => s.id === splitSessionId && s.kind === 'terminal')
  );
  const syncActive = $derived($terminalSync.phase !== 'idle');
  const inSplitTerminal = $derived.by(() => {
    if (splitSessionId == null) return false;
    const found = findGroupContainingSession($paneLayouts, splitSessionId);
    const layout = found ? $paneLayouts.get(found.groupId) : undefined;
    if (!layout) return false;
    let terminalCount = 0;
    for (const leaf of listLeaves(layout.root)) {
      if ($sessions.some((s) => s.id === leaf.sessionId && s.kind === 'terminal')) {
        terminalCount += 1;
        if (terminalCount >= 2) return true;
      }
    }
    return false;
  });
  const syncDisabled = $derived($syncSplitOnly && !inSplitTerminal && !syncActive);

  $effect(() => {
    if (syncDisabled && syncOpen) {
      syncOpen = false;
    }
  });

  function toggleSplitPopover(direction: 'row' | 'column'): void {
    quickOpen = false;
    syncOpen = false;
    splitPopover = splitPopover === direction ? null : direction;
  }

  function toggleQuickMenu(): void {
    splitPopover = null;
    syncOpen = false;
    quickOpen = !quickOpen;
    if (quickOpen) {
      void loadSnippets();
      void loadTemplates();
    }
  }

  function toggleSyncPopover(): void {
    if (syncDisabled) return;
    splitPopover = null;
    quickOpen = false;
    syncOpen = !syncOpen;
  }

  // Same live-subscription trick PaneToolbar.svelte uses: `splitTargetsFor`/
  // `canSplit` read these stores via `get()`, not `$`, so the reads below exist
  // purely to give these $derived values a reactive subscription to them.
  const splitTargets = $derived.by(() => {
    if (splitSessionId == null) return [];
    void $hosts;
    void $sessions;
    void $statuses;
    void $streamerMode;
    return splitTargetsFor(splitSessionId);
  });
  const canSplitRow = $derived.by(() => {
    if (splitSessionId == null) return false;
    void $paneLayouts;
    void $workspaceSize;
    void $maxSplits;
    return canSplit(splitSessionId, 'row');
  });
  const canSplitColumn = $derived.by(() => {
    if (splitSessionId == null) return false;
    void $paneLayouts;
    void $workspaceSize;
    void $maxSplits;
    return canSplit(splitSessionId, 'column');
  });
  const blockedTitle = '面板太小或分屏过多，无法继续分屏';

  async function openNewConnection(): Promise<void> {
    const host = await palette.pickHost();
    if (host) spawnSession('terminal', host.name);
  }

  const btn =
    'grid h-7 w-7 place-items-center rounded-md border border-default bg-surface/95 text-muted shadow-soft backdrop-blur transition hover:bg-surface-inset hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-muted';
</script>

<!-- `onclick`/`onkeydown` stopPropagation: without it, opening a split popover
     (or any click here) would immediately close again from bubbling up to
     SessionBar's window-level "click outside closes the tab menu" listener,
     same reasoning as PaneToolbar.svelte's own toolbar wrapper. -->
<div
  class="flex items-center gap-1.5"
  onclick={(e) => e.stopPropagation()}
  onkeydown={(e) => e.stopPropagation()}
  role="presentation"
>
  <button
    type="button"
    class={btn}
    title="新建连接"
    aria-label="新建连接"
    onclick={() => void openNewConnection()}
  >
    <Icon name="plus" size={14} />
  </button>
  {#if focusedTerminal}
    <button
      type="button"
      class={btn}
      title={$shortcutLabels['terminal.search']
        ? `${$shellCopy.searchPlaceholder} (${$shortcutLabels['terminal.search']})`
        : $shellCopy.searchPlaceholder}
      aria-label={$shellCopy.searchPlaceholder}
      onclick={() => {
        splitPopover = null;
        quickOpen = false;
        syncOpen = false;
        openTerminalSearch(focusedTerminal.id);
      }}
    >
      <Icon name="search" size={14} />
    </button>
    <div class="relative">
      <button
        type="button"
        class="{btn} {quickOpen ? 'bg-connect-surface text-connect' : ''}"
        title={$snippetCopy.quickCommands}
        aria-label={$snippetCopy.quickCommands}
        aria-haspopup="dialog"
        aria-expanded={quickOpen}
        onclick={toggleQuickMenu}
      >
        <Icon name="snippets" size={14} />
      </button>
      {#if quickOpen}
        <QuickCommandMenu session={focusedTerminal} onClose={() => (quickOpen = false)} />
      {/if}
    </div>
  {/if}
  {#if focusedTerminal || syncActive}
    <div class="relative flex items-center gap-1">
      <button
        type="button"
        class={syncActive
          ? 'inline-flex h-7 items-center gap-1 rounded-md border px-2 text-xs font-medium shadow-soft backdrop-blur transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus ' +
            ($terminalSync.phase === 'paused'
              ? 'border-status-warn/50 bg-status-warn/15 text-status-warn'
              : 'border-status-warn bg-status-warn/15 text-status-warn')
          : `${btn} ${syncOpen ? 'bg-connect-surface text-connect' : ''}`}
        title={syncDisabled
          ? $shellCopy.terminalSync.splitOnlyDisabled
          : $shortcutLabels['sync.toggle']
            ? `${$shellCopy.terminalSync.title} (${$shortcutLabels['sync.toggle']})`
            : $shellCopy.terminalSync.title}
        aria-label={syncDisabled
          ? $shellCopy.terminalSync.splitOnlyDisabled
          : $shellCopy.terminalSync.title}
        disabled={syncDisabled}
        aria-haspopup="dialog"
        aria-expanded={syncOpen}
        onclick={toggleSyncPopover}
      >
        <svg class="h-3.5 w-3.5 shrink-0" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M6.5 9.5l3-3" />
          <path d="M5 11a2.5 2.5 0 010-3.5l1.5-1.5a2.5 2.5 0 013.5 0" />
          <path d="M11 5a2.5 2.5 0 010 3.5L9.5 10a2.5 2.5 0 01-3.5 0" />
        </svg>
        {#if syncActive}
          <span class="whitespace-nowrap font-mono tabular-nums">
            {$terminalSync.memberIds.size}
          </span>
        {/if}
      </button>
      {#if syncActive}
        <button
          type="button"
          class="{btn} hover:border-status-crit/40 hover:bg-status-crit/10 hover:text-status-crit"
          title={$shellCopy.terminalSync.stop}
          aria-label={$shellCopy.terminalSync.stop}
          onclick={() => {
            syncOpen = false;
            terminalSync.stop();
          }}
        >
          <Icon name="close" size={13} />
        </button>
      {/if}
      {#if syncOpen}
        <TerminalSyncPopover
          focusedSessionId={splitSessionId}
          onClose={() => (syncOpen = false)}
        />
      {/if}
    </div>
  {/if}
  {#if splitSessionId != null}
    <!-- Captured as a plain local (same pattern, and same reason, as
         SessionBar.svelte's own `{@const sessionId = tabMenu.sessionId}`):
         keeps TypeScript's null-narrowing valid inside the onPick closure
         below, since a reactive prop's own narrowing doesn't carry into it.
         Must sit directly under `{#if}` -- Svelte rejects `{@const}` as a
         child of a plain element like the `<div>` below. -->
    {@const sessionId = splitSessionId}
    <div class="relative">
      <button
        type="button"
        class="{btn} {splitPopover === 'row' ? 'bg-connect-surface text-connect' : ''}"
        title={canSplitRow ? '向右分屏' : blockedTitle}
        aria-label={canSplitRow ? '向右分屏' : blockedTitle}
        disabled={!canSplitRow}
        aria-haspopup="true"
        aria-expanded={splitPopover === 'row'}
        onclick={() => toggleSplitPopover('row')}
      >
        <Icon name="split" size={14} />
      </button>
      {#if splitPopover === 'row'}
        <div
          class="absolute right-0 top-full z-10 mt-1.5 w-[320px] rounded-xl border border-default bg-surface-raised p-2.5 shadow-soft"
        >
          <SplitTargetPicker
            {splitTargets}
            initialDirection="row"
            showDirectionToggle={false}
            {canSplitRow}
            onPick={(direction, choice) => {
              splitPopover = null;
              splitSession(sessionId, direction, choice);
            }}
          />
        </div>
      {/if}
    </div>
    <div class="relative">
      <button
        type="button"
        class="{btn} {splitPopover === 'column' ? 'bg-connect-surface text-connect' : ''} rotate-90"
        title={canSplitColumn ? '上下分屏' : blockedTitle}
        aria-label={canSplitColumn ? '上下分屏' : blockedTitle}
        disabled={!canSplitColumn}
        aria-haspopup="true"
        aria-expanded={splitPopover === 'column'}
        onclick={() => toggleSplitPopover('column')}
      >
        <Icon name="split" size={14} />
      </button>
      {#if splitPopover === 'column'}
        <div
          class="absolute right-0 top-full z-10 mt-1.5 w-[320px] rounded-xl border border-default bg-surface-raised p-2.5 shadow-soft"
        >
          <SplitTargetPicker
            {splitTargets}
            initialDirection="column"
            showDirectionToggle={false}
            {canSplitColumn}
            onPick={(direction, choice) => {
              splitPopover = null;
              splitSession(sessionId, direction, choice);
            }}
          />
        </div>
      {/if}
    </div>
  {/if}
  <button
    type="button"
    class="{btn} {$contentFullscreen ? 'bg-connect-surface text-connect' : ''}"
    title={$contentFullscreen ? '退出全屏模式' : '全屏模式'}
    aria-label={$contentFullscreen ? '退出全屏模式' : '全屏模式'}
    aria-pressed={$contentFullscreen}
    onclick={() => contentFullscreen.toggle()}
  >
    <Icon name="fullscreen" size={14} />
  </button>
</div>

<svelte:window
  onclick={() => {
    splitPopover = null;
    quickOpen = false;
    syncOpen = false;
  }}
/>
