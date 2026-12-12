<script lang="ts">
  // Pane-level quick-launch toolbar (doc/split-pane-implementation.md §6, M4):
  // new connection, run a saved snippet scoped to this pane's host, and split
  // right/down. Mounted once per visible pane — the single
  // active unsplit session, and once per leaf inside a split group — by
  // routes/+page.svelte, which already owns that distinction. "全屏" (zen mode)
  // used to live here too, but it toggles one window-wide `contentFullscreen`
  // flag, not anything pane-scoped — mounting it once per pane meant it
  // multiplied with every split, which is what the user flagged as wrong
  // (2026-12-02). It now lives once, globally, in GlobalFullscreenToggle.svelte,
  // mounted by AppShell.svelte alongside the other window-level chrome.
  import { Icon } from '$lib/theme';
  import { palette } from '$lib/stores/palette';
  import { canSplit, spawnSession, splitSession, splitTargetsFor } from '$lib/stores/navigation';
  import { hosts } from '$lib/stores/hosts';
  import { sessions } from '$lib/stores/sessions';
  import { statuses } from '$lib/stores/statuses';
  import { maxSplits } from '$lib/stores/settings';
  import { streamerMode } from '$lib/stores/streamer';
  import { paneLayouts } from '$lib/stores/paneLayout';
  import { workspaceSize } from '$lib/stores/ui';
  import { snippets, beginRun, failPendingRun } from '$lib/stores/snippets';
  import { executeSnippet } from '$lib/ipc/commands';
  import { lastError } from '$lib/stores/notifications';
  import type { SnippetDto } from '$lib/bindings';
  import type { SplitDirection, SplitTarget } from '$lib/stores/paneLayout';
  import SplitTargetPicker from './SplitTargetPicker.svelte';
  import SnippetRunner from '$lib/screens/SnippetRunner.svelte';
  import { snippetCopy } from '$lib/screens/snippetCopy';

  let {
    sessionId,
    hostName,
    showQuickActions = true,
    embedded = false,
    onClose
  }: {
    sessionId: number;
    hostName: string;
    /** Split panes hide the global "+" / snippets actions and only keep split + close controls. */
    showQuickActions?: boolean;
    /** Rendered inside a pane header (PaneHeader.svelte, 2026-12-11): no floating
     *  card of its own, the header already is one. */
    embedded?: boolean;
    /** Optional per-pane close callback rendered inline when inside a split group. */
    onClose?: () => void;
  } = $props();

  type Popover = { kind: 'snippets' } | { kind: 'split'; direction: SplitDirection };
  let popover = $state<Popover | null>(null);
  let runningSnippet = $state<SnippetDto | null>(null);

  // `splitTargetsFor` reads hosts/statuses/sessions/streamer via `get()`, not
  // `$`, so Svelte's dependency tracking can't see them — the `$hosts`/
  // `$sessions`/`$statuses`/`$streamerMode` reads below exist purely to give
  // this $derived live subscriptions to the same stores, same live-update
  // guarantee the old inline `$derived` had via its own `$hosts` read.
  const splitTargets = $derived.by<SplitTarget[]>(() => {
    void $hosts;
    void $sessions;
    void $statuses;
    void $streamerMode;
    return splitTargetsFor(sessionId);
  });

  // Pane-size review (2026-12-02, Plan C): `canSplit` itself reads
  // paneLayouts/workspaceSize/maxSplits via `get()`, not `$`, so — same
  // reasoning as `splitTargets` above — the reads below exist purely to give
  // these two $derived their live subscriptions (a resize, a split/close
  // elsewhere changing this pane's own rect, or a Settings change to the split
  // limit, must all re-evaluate whether there's still room to split further).
  const canSplitRow = $derived.by(() => {
    void $paneLayouts;
    void $workspaceSize;
    void $maxSplits;
    return canSplit(sessionId, 'row');
  });
  const canSplitColumn = $derived.by(() => {
    void $paneLayouts;
    void $workspaceSize;
    void $maxSplits;
    return canSplit(sessionId, 'column');
  });
  const blockedTitle = '面板太小或分屏过多，无法继续分屏';

  /** Opens a brand-new top-level tab (matches TerminalHome's own "+" entry) — not
   *  a split into this pane, which already has its own two dedicated buttons. */
  async function openNewConnection(): Promise<void> {
    const host = await palette.pickHost();
    if (host) spawnSession('terminal', host.name);
  }

  function togglePopover(next: Popover): void {
    const same =
      popover?.kind === next.kind &&
      (next.kind !== 'split' || (popover?.kind === 'split' && popover.direction === next.direction));
    popover = same ? null : next;
  }

  function execute(snippet: SnippetDto, hostNames: string[], params: Record<string, string>): void {
    runningSnippet = null;
    beginRun(snippet.name, hostNames);
    executeSnippet(snippet.name, hostNames, params).catch((e: unknown) => {
      const msg = e instanceof Error ? e.message : String(e);
      lastError.set(msg);
      failPendingRun(msg);
    });
  }

  const btn =
    'grid h-7 w-7 place-items-center rounded-md text-muted transition hover:bg-surface-inset hover:text-fg ' +
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus ' +
    'disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-muted';
  const btnActive = 'bg-connect-surface text-connect';
</script>

<svelte:window onclick={() => (popover = null)} />

<div
  class="pointer-events-auto flex shrink-0 items-center gap-0.5 {embedded
    ? ''
    : 'rounded-lg border border-default bg-surface/95 p-1 shadow-soft backdrop-blur'}"
  role="toolbar"
  tabindex="-1"
  aria-label="面板操作"
  onclick={(e) => e.stopPropagation()}
  onkeydown={(e) => e.stopPropagation()}
>
  {#if showQuickActions}
    <button type="button" class={btn} title="新建连接" aria-label="新建连接" onclick={() => void openNewConnection()}>
      <Icon name="plus" size={14} />
    </button>

    <div class="relative">
      <button
        type="button"
        class="{btn} {popover?.kind === 'snippets' ? btnActive : ''}"
        title={$snippetCopy.quickCommands}
        aria-label={$snippetCopy.quickCommands}
        aria-haspopup="true"
        aria-expanded={popover?.kind === 'snippets'}
        onclick={() => togglePopover({ kind: 'snippets' })}
      >
        <Icon name="snippets" size={14} />
      </button>
      {#if popover?.kind === 'snippets'}
        <div class="absolute right-0 top-full z-10 mt-1.5 w-56 rounded-xl border border-default bg-surface-raised p-1.5 shadow-soft">
          {#if $snippets.length === 0}
            <p class="px-2 py-2 text-xs text-faint">{$snippetCopy.noSavedSnippets}</p>
          {:else}
            {#each $snippets as snippet (snippet.name)}
              <button
                type="button"
                class="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-fg transition hover:bg-surface-inset"
                onclick={() => {
                  popover = null;
                  runningSnippet = snippet;
                }}
              >
                <Icon name="play" size={12} />
                <span class="min-w-0 flex-1 truncate">{snippet.name}</span>
              </button>
            {/each}
          {/if}
        </div>
      {/if}
    </div>

    <!-- `border-l` not `bg-default`: `default` isn't a `colors` key in
         tailwind.config.ts (only a `borderColor` one), so `bg-default` is a no-op. -->
    <div class="mx-0.5 h-4 w-0 border-l border-default"></div>
  {/if}

  <div class="relative">
    <button
      type="button"
      class="{btn} {popover?.kind === 'split' && popover.direction === 'row' ? btnActive : ''}"
      title={canSplitRow ? '向右分屏' : blockedTitle}
      aria-label={canSplitRow ? '向右分屏' : blockedTitle}
      disabled={!canSplitRow}
      aria-haspopup="true"
      aria-expanded={popover?.kind === 'split' && popover.direction === 'row'}
      onclick={() => togglePopover({ kind: 'split', direction: 'row' })}
    >
      <Icon name="split" size={14} />
    </button>
    {#if popover?.kind === 'split' && popover.direction === 'row'}
      <!-- Widened from 250px (2026-12-02 follow-up #2 — "主机信息显示不全"): a host's
           label + connection summary (user@address:port) routinely ran past 250px,
           which previously showed up as a horizontal scrollbar on the list below
           (SplitTargetPicker's own fix stacks the two lines instead, but the picker
           itself still needed more room to begin with). -->
      <div class="absolute right-0 top-full z-10 mt-1.5 w-[320px] rounded-xl border border-default bg-surface-raised p-2.5 shadow-soft">
        <SplitTargetPicker
          {splitTargets}
          initialDirection="row"
          showDirectionToggle={false}
          {canSplitRow}
          onPick={(direction, choice) => {
            popover = null;
            splitSession(sessionId, direction, choice);
          }}
        />
      </div>
    {/if}
  </div>

  <div class="relative">
    <button
      type="button"
      class="{btn} {popover?.kind === 'split' && popover.direction === 'column' ? btnActive : ''} rotate-90"
      title={canSplitColumn ? '上下分屏' : blockedTitle}
      aria-label={canSplitColumn ? '上下分屏' : blockedTitle}
      disabled={!canSplitColumn}
      aria-haspopup="true"
      aria-expanded={popover?.kind === 'split' && popover.direction === 'column'}
      onclick={() => togglePopover({ kind: 'split', direction: 'column' })}
    >
      <Icon name="split" size={14} />
    </button>
    {#if popover?.kind === 'split' && popover.direction === 'column'}
      <div class="absolute right-0 top-full z-10 mt-1.5 w-[320px] rounded-xl border border-default bg-surface-raised p-2.5 shadow-soft">
        <SplitTargetPicker
          {splitTargets}
          initialDirection="column"
          showDirectionToggle={false}
          {canSplitColumn}
          onPick={(direction, choice) => {
            popover = null;
            splitSession(sessionId, direction, choice);
          }}
        />
      </div>
    {/if}
  </div>

  {#if onClose}
    <div class="mx-0.5 h-4 w-0 border-l border-default"></div>
    <button
      type="button"
      class="{btn} hover:bg-status-crit/10 hover:text-status-crit"
      title="关闭此面板"
      aria-label="关闭此面板"
      onclick={() => {
        popover = null;
        onClose();
      }}
    >
      <Icon name="close" size={14} />
    </button>
  {/if}
</div>

{#if runningSnippet}
  <SnippetRunner
    snippet={runningSnippet}
    preselectHost={hostName}
    onExecute={(hostNames, params) => execute(runningSnippet!, hostNames, params)}
    onCancel={() => (runningSnippet = null)}
  />
{/if}
