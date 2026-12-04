<script lang="ts">
  // Direction + target picker for splitting a pane (doc/split-pane-implementation.md
  // §2/§5/§6, M4 follow-up 2026-12-02 §6). Shared by two entry points: the tab's
  // right-click "分屏" submenu (TabContextMenu.svelte, where the user picks a
  // direction here too) and the pane toolbar's dedicated "向右分屏"/"上下分屏"
  // buttons (PaneToolbar.svelte, M4, where the direction is already fixed by which
  // button was clicked). `showDirectionToggle` tells which mode this instance is
  // in; the picking logic itself never differs. `splitTargets` now lists every
  // configured host by default (via navigation.ts's `splitTargetsFor`), not just
  // already-open tabs — each row's own `choice` says whether picking it reuses an
  // open tab or dials a fresh connection, so this component stays agnostic to that.
  import { onMount } from 'svelte';
  import type { SplitChoice, SplitDirection, SplitTarget } from '$lib/stores/paneLayout';
  import { Icon, StatusDot } from '$lib/theme';

  let {
    splitTargets,
    initialDirection = 'row',
    showDirectionToggle = true,
    canSplitRow = true,
    canSplitColumn = true,
    onPick
  }: {
    splitTargets: SplitTarget[];
    initialDirection?: SplitDirection;
    /** False when the direction is already decided by which toolbar button opened
     *  this picker — showing a redundant toggle would let the user "change their
     *  mind" into a direction with no button for it, which is harmless but
     *  pointless chrome. */
    showDirectionToggle?: boolean;
    /** Pane-size review (2026-12-02): whether splitting the originating pane in
     *  this direction would still leave every resulting pane usable (the caller
     *  — PaneToolbar or TabContextMenu — already knows which pane this picker is
     *  for and computed these via navigation.ts's `canSplit`). Default `true` so
     *  a caller that hasn't been updated to pass them never silently blocks. */
    canSplitRow?: boolean;
    canSplitColumn?: boolean;
    onPick: (direction: SplitDirection, choice: SplitChoice) => void;
  } = $props();

  // Seeded once from `initialDirection`; each picker instance is freshly mounted
  // per popover open (PaneToolbar's two dedicated buttons each mount their own
  // instance, TabContextMenu mounts one on "分屏" open), so the prop never
  // changes under a live instance — same pattern as SnippetRunner's own seed.
  // svelte-ignore state_referenced_locally
  let direction = $state(initialDirection);
  let query = $state('');
  let searchInput = $state<HTMLInputElement>();

  // Dashboard's own host search does this on open (toggleSearch in
  // Dashboard.svelte); this picker needs the same thing for the same reason —
  // WebKit (Tauri's engine on macOS) doesn't move keyboard focus to a <button>
  // on click the way Chrome/Firefox do, so without an explicit focus() here the
 // terminal underneath (which still holds focus from before the menu opened)
  // keeps eating every keystroke the user types into this box, and the field
  // looks "dead". Every instance of this component is a fresh mount (see the
  // comment on `direction` above), so a plain onMount — no guard against
  // re-running — is exactly right.
  onMount(() => {
    searchInput?.focus();
  });

  const filteredTargets = $derived(
    query.trim() ? splitTargets.filter((t) => t.label.toLowerCase().includes(query.trim().toLowerCase())) : splitTargets
  );

  // Whether the *currently selected* direction is itself blocked — gates the
  // pick actions below regardless of how `direction` got set (the toggle
  // buttons already refuse to switch into a blocked direction, but
  // `initialDirection` can still arrive pre-blocked when `showDirectionToggle`
  // is false, i.e. PaneToolbar's own dedicated row/column buttons — though
  // those already disable themselves before this component ever mounts, this
  // stays the single source of truth either way).
  const blocked = $derived(direction === 'row' ? !canSplitRow : !canSplitColumn);

  function pick(choice: SplitChoice): void {
    onPick(direction, choice);
  }
</script>

<div role="dialog" aria-label="选择分屏方向与主机">
  {#if showDirectionToggle}
    <div class="mb-2.5 flex gap-0.5 rounded-lg bg-surface-inset p-0.5">
      <button
        type="button"
        class="flex flex-1 items-center justify-center gap-1.5 rounded-md py-1.5 text-xs transition {direction === 'row'
          ? 'bg-surface-raised text-fg shadow-sm'
          : 'text-muted hover:text-fg'} disabled:cursor-not-allowed disabled:opacity-40"
        disabled={!canSplitRow}
        title={canSplitRow ? undefined : '面板太小或分屏过多，无法继续分屏'}
        onclick={() => (direction = 'row')}
      >
        <Icon name="split" size={13} />
        向右分屏
      </button>
      <button
        type="button"
        class="flex flex-1 items-center justify-center gap-1.5 rounded-md py-1.5 text-xs transition {direction ===
        'column'
          ? 'bg-surface-raised text-fg shadow-sm'
          : 'text-muted hover:text-fg'} disabled:cursor-not-allowed disabled:opacity-40"
        disabled={!canSplitColumn}
        title={canSplitColumn ? undefined : '面板太小或分屏过多，无法继续分屏'}
        onclick={() => (direction = 'column')}
      >
        <Icon name="split" size={13} />
        上下分屏
      </button>
    </div>
{/if}

  <!-- Always rendered now: `splitTargets` defaults to the full configured host
       list (navigation.ts's `splitTargetsFor`), so it is empty only when the
       user genuinely has zero hosts configured — the case this used to also
       (incorrectly) hide the box for: "no other tab open yet". -->
  {#if filteredTargets.length > 0 || splitTargets.length > 0}
    <div class="mb-2 flex items-center gap-1.5 rounded-lg border border-default px-2.5 py-1.5 text-xs text-faint">
      <Icon name="search" size={13} />
      <input
        type="text"
        placeholder="搜索主机…"
        bind:value={query}
        bind:this={searchInput}
        class="min-w-0 flex-1 bg-transparent text-fg placeholder:text-faint focus:outline-none"
      />
    </div>
  {/if}

  <button
    type="button"
    class="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-xs text-connect transition hover:bg-connect-hover disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent"
    disabled={blocked}
    onclick={() => pick({ kind: 'new' })}
  >
    <Icon name="plus" size={14} />
    当前连接（新开一个）
  </button>
  {#if blocked}
    <p class="px-2 pb-1 pt-1.5 text-[10.5px] text-faint">面板太小或分屏过多，无法继续分屏</p>
  {/if}

  {#if filteredTargets.length > 0}
    <div class="px-2 pb-1 pt-2 text-[10.5px] text-faint">主机</div>
    <!-- `overflow-x-hidden` is defensive, not decorative: CSS resolves a lone
         `overflow-y: auto` with no explicit `overflow-x` to `auto` on BOTH axes
         (the spec disallows mixing `visible` with a non-`visible` value), so
         without this a row too wide for the picker silently grew a horizontal
         scrollbar here instead of just clipping — exactly the "主机信息显示不全"
         bug report (2026-12-02 follow-up #2). The row layout below (stacked
         label/summary, both their own `truncate`) is the real fix; this is the
         backstop in case a future row shape reintroduces the same overflow. -->
    <div class="max-h-48 overflow-y-auto overflow-x-hidden">
      {#each filteredTargets as target (target.key)}
        <button
          type="button"
          class="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-fg transition hover:bg-surface-inset disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent"
          disabled={blocked}
          onclick={() => pick(target.choice)}
        >
          <StatusDot status={target.statusDot} size={6} />
          <!-- Stacked, not side-by-side (2026-12-02 follow-up #2): label and
               summary used to compete for one line's width, with the summary's
               `shrink-0` winning and pushing the label's `truncate` past the
               picker's edge — long host names/addresses together always ran out
               of room. Each line truncates on its own now, so neither can ever
               force the row wider than the picker itself. -->
          <div class="min-w-0 flex-1">
            <div class="truncate">{target.label}</div>
            {#if target.summary}
              <div class="truncate font-mono text-[10px] text-faint">{target.summary}</div>
            {/if}
          </div>
        </button>
      {/each}
    </div>
  {/if}
</div>
