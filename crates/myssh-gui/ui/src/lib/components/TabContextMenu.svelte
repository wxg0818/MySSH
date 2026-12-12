<script lang="ts">
  // The session tab's right-click menu (tech-gui.md §2, §3.5). Grouped like the
  // design mockup: primary actions, close-this-tab, relative-position closes, then
  // the destructive batch closes last — so "close others/all" never sits next to
  // "split", and a hover only needs the warning color, not a permanent red label.
  //
  // "Split" opens the direction + target picker (M2/M3: wires the pane-layout tree,
  // the picker interaction, and the real side-by-side rendering — see
  // doc/split-pane-implementation.md). The picker itself is SplitTargetPicker,
  // shared with the pane toolbar's dedicated split buttons (M4).
  import type { SplitDirection, SplitChoice, SplitTarget } from '$lib/stores/paneLayout';
  import { Icon } from '$lib/theme';
  import SplitTargetPicker from './SplitTargetPicker.svelte';

  let {
    x,
    y,
    canCloseLeft,
    canCloseRight,
    splitTargets,
    canSplitRow = true,
    canSplitColumn = true,
    onRetry,
    onCopyPassword,
    onCloseTab,
    onCloseRight,
    onCloseLeft,
    onCloseOthers,
    onCloseAll,
    onSplit,
    onRequestClose
  }: {
    x: number;
    y: number;
    canCloseLeft: boolean;
    canCloseRight: boolean;
    splitTargets: SplitTarget[];
    /** Pane-size review (2026-12-02): whether this tab's own pane could still be
     *  split in each direction without producing a pane too small to use
     *  (computed by SessionBar via navigation.ts's `canSplit`, same limit the
     *  pane toolbar's own split buttons already enforce — this submenu must
     *  never be a way to bypass it). Default `true` so a caller that hasn't
     *  been updated to pass them never silently blocks. */
    canSplitRow?: boolean;
    canSplitColumn?: boolean;
    onRetry: () => void;
    onCopyPassword: () => void;
    onCloseTab: () => void;
    onCloseRight: () => void;
    onCloseLeft: () => void;
    onCloseOthers: () => void;
    onCloseAll: () => void;
    onSplit: (direction: SplitDirection, choice: SplitChoice) => void;
    onRequestClose: () => void;
  } = $props();

  let menuElement: HTMLDivElement | undefined = undefined;
  let splitOpen = $state(false);

  // Clamp to the viewport the same way SftpView's file-action menu does, so a tab
  // near the window edge never opens off-screen.
  const MENU_WIDTH = 190;
  const MENU_HEIGHT = 310;
  const left = $derived(Math.max(8, Math.min(x, window.innerWidth - MENU_WIDTH - 8)));
  const top = $derived(Math.max(8, Math.min(y, window.innerHeight - MENU_HEIGHT - 8)));
  // The split picker flyout opens to the menu's side; flip to the left of the menu
  // instead of off-screen when there isn't enough room to its right.
  // Widened from 250 (2026-12-02 follow-up #2 — see PaneToolbar.svelte's own note).
  const PICKER_WIDTH = 320;
  const flipPickerLeft = $derived(left + MENU_WIDTH + 8 + PICKER_WIDTH > window.innerWidth);

  // Runs the action BEFORE closing the menu, not after. `action` closes over
  // `sessionId` from SessionBar's `{@const sessionId = tabMenu.sessionId}` —
  // Svelte 5 apparently compiles that read lazily (confirmed via a runtime
  // TypeError: `$.get(tabMenu).sessionId` reached for null), so by the time
  // `action` actually runs, if `tabMenu` was already nulled by `onRequestClose`
  // the read throws. Running `action` first means every read of `sessionId`
  // happens while `tabMenu` is still set, regardless of how the compiler chose
  // to represent that binding. Every menu item except "关闭全部" depends on
  // `sessionId` this way — which is exactly why "关闭全部" was the only one
  // that worked.
  function run(action: () => void): void {
    action();
    onRequestClose();
  }

  function onMenuKeyDown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      event.preventDefault();
      if (splitOpen) splitOpen = false;
      else onRequestClose();
      return;
    }
    if (splitOpen) return; // the picker owns its own input (search box) while open
    const items = [...(menuElement?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? [])];
    const index = items.indexOf(document.activeElement as HTMLButtonElement);
    let next: number;
    if (event.key === 'ArrowDown') next = (index + 1) % items.length;
    else if (event.key === 'ArrowUp') next = (index - 1 + items.length) % items.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = items.length - 1;
    else return;
    event.preventDefault();
    items[next]?.focus();
  }

  const item =
    'flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm text-muted transition ' +
    'hover:bg-surface-inset hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus ' +
    'disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-muted';
  const danger = 'hover:bg-status-crit/10 hover:text-status-crit';
</script>

<!-- Stops every click here from bubbling to SessionBar's window-level "click
     outside closes the menu" listener. Without this, clicking the direction
     toggle or the search box inside the split picker would immediately close
     the whole menu — each menu item already calls onRequestClose() itself via
     run()/SplitTargetPicker's onPick, so closing only ever happens on purpose,
     never as a side effect of bubbling. -->
<div
  class="fixed z-[60]"
  style="left: {left}px; top: {top}px"
  role="presentation"
  onclick={(e) => e.stopPropagation()}
  onkeydown={(e) => e.stopPropagation()}
>
  <div
    bind:this={menuElement}
    role="menu"
    aria-label="标签操作"
    tabindex="-1"
    class="w-44 rounded-xl border border-default bg-surface p-1.5 shadow-soft"
    onkeydown={onMenuKeyDown}
  >
    <button
      type="button"
      role="menuitem"
      class="{item} {splitOpen ? 'bg-connect-surface text-connect' : ''}"
      aria-haspopup="true"
      aria-expanded={splitOpen}
      disabled={!canSplitRow && !canSplitColumn}
      onclick={() => (splitOpen = !splitOpen)}
    >
      <Icon name="split" size={14} />
      <span class="flex-1">分屏</span>
      <span class="inline-flex -rotate-90"><Icon name="chevron" size={12} /></span>
    </button>
    <button type="button" role="menuitem" class={item} onclick={() => run(onRetry)}>
      <Icon name="refresh" size={14} />
      重新连接
    </button>
    <button type="button" role="menuitem" class={item} onclick={() => run(onCopyPassword)}>
      <Icon name="key" size={14} />
      复制密码
    </button>
    <div class="my-1.5 h-0 border-t border-default"></div>
    <button type="button" role="menuitem" class={item} onclick={() => run(onCloseTab)}>
      <Icon name="close" size={14} />
      关闭标签
    </button>
    <button
      type="button"
      role="menuitem"
      class={item}
      disabled={!canCloseRight}
      onclick={() => run(onCloseRight)}
    >
      <Icon name="closeTabsRight" size={14} />
      关闭右侧
    </button>
    <button
      type="button"
      role="menuitem"
      class={item}
      disabled={!canCloseLeft}
      onclick={() => run(onCloseLeft)}
    >
      <Icon name="closeTabsLeft" size={14} />
      关闭左侧
    </button>
    <div class="my-1.5 h-0 border-t border-default"></div>
    <button type="button" role="menuitem" class={item} onclick={() => run(onCloseOthers)}>
      <Icon name="closeTabsOthers" size={14} />
      关闭其他
    </button>
    <button type="button" role="menuitem" class="{item} {danger}" onclick={() => run(onCloseAll)}>
      <Icon name="closeTabsAll" size={14} />
      关闭全部
    </button>
  </div>

  {#if splitOpen}
    <div
      class="absolute top-0 w-[320px] rounded-xl border border-default bg-surface-raised p-2.5 shadow-soft"
      style:left={flipPickerLeft ? `${-PICKER_WIDTH - 8}px` : `${MENU_WIDTH + 8}px`}
    >
      <SplitTargetPicker
        {splitTargets}
        {canSplitRow}
        {canSplitColumn}
        onPick={(direction, choice) => {
          // Same ordering fix as run() above: onSplit closes over sessionId too.
          onSplit(direction, choice);
          onRequestClose();
        }}
      />
    </div>
  {/if}
</div>
