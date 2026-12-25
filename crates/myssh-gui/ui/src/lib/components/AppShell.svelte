<script lang="ts">
  // The three fixed regions (tech-gui.md §2): sidebar (left), content (one thing),
  // status bar (full-width bottom). Content is passed in; the chrome is fixed. The
  // sidebar column width follows the collapse store; collapse is manual only — the
  // header button or ⌘B/Ctrl+B, never navigation. When `contentFullscreen` (the
  // global "全屏" toggle, doc/split-pane-implementation.md §6, M4 — moved out of
  // the pane toolbar 2026-12-02, see GlobalFullscreenToggle.svelte) is on,
  // Sidebar/SessionBar/StatusBar all drop out so `children()` fills the window —
  // nothing about the pane tree inside `children()` changes, so no component
  // identity is at risk (the terminal's live session survives untouched).
  import type { Snippet } from 'svelte';
  import Sidebar from './Sidebar.svelte';
  import SessionBar from './SessionBar.svelte';
  import StatusBar from './StatusBar.svelte';
  import CommandPalette from './CommandPalette.svelte';
  import SupportModal from './SupportModal.svelte';
  import KeySetupProgress from '$lib/screens/KeySetupProgress.svelte';
  import PassphrasePrompt from '$lib/screens/PassphrasePrompt.svelte';
  import PasswordPrompt from '$lib/screens/PasswordPrompt.svelte';
  import HostKeyChangedDialog from '$lib/screens/HostKeyChangedDialog.svelte';
  import SyncDangerConfirmModal from './SyncDangerConfirmModal.svelte';
  import SnippetResults from '$lib/screens/SnippetResults.svelte';
  import UpdateBanner from './UpdateBanner.svelte';
  import { support } from '$lib/stores/support';
  import { get } from 'svelte/store';
  import {
    contentFullscreen,
    isCollapseChord,
    isCloseTabChord,
    isStreamerChord,
    isSyncChord,
    paneCycleStep,
    sidebarCollapsed
  } from '$lib/stores/ui';
  import { findGroupContainingSession, listLeaves, paneLayouts } from '$lib/stores/paneLayout';
  import { terminalSync } from '$lib/stores/terminalSync';
  import { activeEntity } from '$lib/stores/activeEntity';
  import { palette } from '$lib/stores/palette';
  import { dialogs } from '$lib/stores/dialogs';
  import { closeSession, focusAdjacentPane } from '$lib/stores/navigation';
  import { isMac } from '$lib/platform';
  import { streamerMode } from '$lib/stores/streamer';

  let {
    children,
    sidePanelOpen = false,
    sidePanelWidth = 22,
    sidePanelDragging = false,
    sidePanelAvailable = false,
    onToggleSidePanel,
    splitSessionId = null
  }: {
    children: Snippet;
    sidePanelOpen?: boolean;
    sidePanelWidth?: number;
    sidePanelDragging?: boolean;
    sidePanelAvailable?: boolean;
    onToggleSidePanel?: () => void;
    /** The focused pane's session id (2026-12-02 follow-up #13), threaded down
     *  to GlobalFullscreenToggle's split button -- null on Dashboard/Snippets,
     *  where that whole button group is hidden anyway. Now passed straight to
     *  SessionBar (2026-12-02 full rewrite), which renders the action zone
     *  (GlobalFullscreenToggle) itself as its own right column, rather than
     *  AppShell mounting GlobalFullscreenToggle as an independent
     *  `position: fixed` overlay.
     *
     *  2026-12-03 correction: SessionBar is no longer unmounted here when
     *  `$contentFullscreen` is on -- see the `{#if !$contentFullscreen}`
     *  removal below for why ("连接终端后 退出全屏按钮找不到了"). */
    splitSessionId?: number | null;
  } = $props();

  function onKeydown(e: KeyboardEvent): void {
    const paneStep = paneCycleStep(e);
    if (isCollapseChord(e)) {
      e.preventDefault();
      sidebarCollapsed.toggle();
    } else if (isMac && isCloseTabChord(e)) {
      // As the tab's own close button; never the window, which has ⌘⇧W.
      e.preventDefault();
      // The palette is not a dialog, but it covers the session all the same.
      if (get(palette).open) return;
      const active = get(activeEntity);
      if (get(dialogs).length === 0 && active.kind === 'session') closeSession(active.id);
    } else if (isStreamerChord(e)) {
      e.preventDefault();
      streamerMode.toggle();
    } else if (isSyncChord(e)) {
      e.preventDefault();
      if (get(dialogs).length > 0 || get(palette).open) return;
      if (get(terminalSync).phase !== 'idle') {
        terminalSync.stop();
      } else if (splitSessionId != null) {
        const layouts = get(paneLayouts);
        const found = findGroupContainingSession(layouts, splitSessionId);
        const layout = found ? layouts.get(found.groupId) : undefined;
        if (layout) {
          terminalSync.start(listLeaves(layout.root).map((leaf) => leaf.sessionId));
        }
      }
    } else if (paneStep !== 0) {
      // ⌘[ / ⌘] (Ctrl+Alt+←/→ off macOS) move between the panes of a split
      // (2026-12-11). Outside a split, or under a dialog/the palette, it is left alone.
      if (get(dialogs).length > 0 || get(palette).open) return;
      if (focusAdjacentPane(paneStep)) e.preventDefault();
    } else if (e.key === 'Escape' && get(contentFullscreen) && get(dialogs).length === 0 && !get(palette).open) {
      // A plain, unmodified Escape exits "全屏" — but only when nothing more
      // locally relevant (a dialog, the palette) would rather have it; those
      // already run their own Escape handling, so this never races them.
      e.preventDefault();
      contentFullscreen.set(false);
    }
  }
  const NON_TEXT_INPUT_TYPES = new Set([
    'button',
    'checkbox',
    'color',
    'file',
    'hidden',
    'image',
    'radio',
    'range',
    'reset',
    'submit'
  ]);

  function allowNativeContextMenu(target: EventTarget | null): boolean {
    const el =
      target instanceof Element
        ? target
        : target instanceof Node
          ? target.parentElement
          : null;
    if (!el) return false;

    // 排除 xterm 终端内部的隐藏 <textarea class="xterm-helper-textarea">
    if (el.closest('.xterm')) return false;

    if (el instanceof HTMLTextAreaElement) return true;
    if (el instanceof HTMLInputElement) {
      return !NON_TEXT_INPUT_TYPES.has(el.type.toLowerCase());
    }
    if (el instanceof HTMLElement && el.isContentEditable) return true;

    // 若用户在只读可选文本区（如文件预览）手动拖选了文字，保留右键复制能力
    const selection = window.getSelection()?.toString().trim();
    return Boolean(selection && el.closest('.select-text'));
  }

  function onContextMenu(e: MouseEvent): void {
    // 已被自定义右键菜单（SessionBar / SftpPane）处理的事件不干涉
    if (e.defaultPrevented) return;
    if (!allowNativeContextMenu(e.target)) {
      e.preventDefault();
    }
  }
</script>

<svelte:window onkeydown={onKeydown} oncontextmenu={onContextMenu} />

<div
  class="relative grid h-screen grid-rows-[1fr_auto] overflow-hidden bg-bg text-fg transition-[grid-template-columns] duration-[320ms] ease-[cubic-bezier(0.34,1.24,0.64,1)] motion-reduce:transition-none {$contentFullscreen
    ? 'grid-cols-[0px_1fr]'
    : $sidebarCollapsed
      ? 'grid-cols-[var(--rail-w)_1fr]'
      : 'grid-cols-[15rem_1fr]'}"
>
  <!-- Draggable strip under the macOS overlay traffic lights; zero-height elsewhere
       (--titlebar-h, app.css). Sits below the z-40/z-50 overlays so they stay usable. -->
  <div data-tauri-drag-region class="absolute inset-x-0 top-0 z-20 h-[var(--titlebar-h)]"></div>
  {#if !$contentFullscreen}
    <Sidebar />
  {/if}
  <main class="relative col-start-2 row-start-1 flex min-h-0 min-w-0 flex-col overflow-hidden">
    <!-- Always mounted now, even in zen mode (2026-12-03 fix, "连接终端后 退出全屏
         按钮找不到了"): the exit-fullscreen button lives inside SessionBar's own
         action zone since the 2026-12-02 two-column rewrite, no longer as an
         independent `position: fixed` overlay AppShell mounted on its own --
         unmounting SessionBar here whenever `$contentFullscreen` is true took
         that button away with it, leaving only the Esc key to exit zen mode.
         SessionBar itself now hides just its tab track in that case, keeping
         its action zone (and this button) visible and reachable. -->
    <SessionBar
      {sidePanelOpen}
      {sidePanelWidth}
      {sidePanelDragging}
      {sidePanelAvailable}
      {onToggleSidePanel}
      {splitSessionId}
    />
    <div class="min-h-0 flex-1 overflow-visible">
      {@render children()}
    </div>
    <UpdateBanner />
  </main>
  {#if !$contentFullscreen}
    <StatusBar focusedSessionId={splitSessionId} />
  {/if}
  <CommandPalette />
  {#if $support}
    <SupportModal />
  {/if}
  <KeySetupProgress />
  <PassphrasePrompt />
  <PasswordPrompt />
  <HostKeyChangedDialog />
  <SyncDangerConfirmModal />
  <SnippetResults />
</div>
