<script lang="ts">
  // One side of the dual-pane SFTP browser (tech-gui.md §3.2): a current-path header
  // with a parent-supplied toolbar, then the entry list. Clicking a directory (or the
  // `..` row) navigates; clicking a file previews; the leading checkbox marks it for a
  // batch transfer/delete. A press on a row may start a drag (the parent owns the drag
  // and marks the pane `dropActive` while it is the target); `data-pane` and
  // `data-dir-path` are how the parent finds the pane and folder under the pointer.
  // A listing on its way dims the current one until the directory response arrives.
  // Semantic tokens only — no colour literals (§5.1).
  import { tick, type Snippet } from 'svelte';
  import { Icon } from '$lib/theme';
  import UploadDropZone from './UploadDropZone.svelte';
  import type { FileEntryDto } from '$lib/bindings';
  import { directoryErrorMessage, formatBytes, formatDate, type Pane, type PaneSide } from '$lib/stores/sftp';
  import { showHiddenFiles } from '$lib/stores/settings';
  import { fileIconName, fileIconColorClass } from './fileTypeIcon';
  import { maskText } from '$lib/stores/streamer';
  import {
    pathBreadcrumbs,
    sortFileEntries,
    type SortDirection,
    type SortField
  } from './sftpPaneHelpers';

  let {
    title,
    side,
    pane,
    active = true,
    dropActive = false,
    dropDir,
    dropZone = false,
    onNavigate,
    onDoubleClick,
    onToggleMark,
    onPathSubmit,
    onChooseUpload,
    onDragStart,
    onContextMenu,
    onBackgroundContextMenu,
    toolbar,
    pathToolbar,
    beforePath,
    showTitle = true
  }: {
    title: string;
    side: PaneSide;
    pane: Pane;
    /** Whether this pane belongs to the currently visible SFTP view. */
    active?: boolean;
    /** The pane is the target of a drag in progress. */
    dropActive?: boolean;
    /** The folder row under the pointer while this pane is the drop target. */
    dropDir?: string;
    /** Render the persistent native-file drop target below the listing. */
    dropZone?: boolean;
    onNavigate: (entry: FileEntryDto) => void;
    onDoubleClick?: (entry: FileEntryDto) => void;
    onToggleMark: (path: string) => void;
    onPathSubmit: (path: string) => void;
    onChooseUpload?: (directory: boolean) => void;
    onDragStart?: (entry: FileEntryDto, event: PointerEvent) => void;
    onContextMenu?: (entry: FileEntryDto, event: MouseEvent) => void;
    onBackgroundContextMenu?: (position: { clientX: number; clientY: number }) => void;
    toolbar?: Snippet;
    /** Optional controls placed to the right of the editable path. */
    pathToolbar?: Snippet;
    /** Optional content shown between the toolbar and the current path. */
    beforePath?: Snippet;
    /** Hide the visual title while keeping the pane's accessible label. */
    showTitle?: boolean;
  } = $props();

  let editingPath = $state(false);
  let pathDraft = $state('');
  let pathAtEditStart = $state('');
  let pathInput = $state<HTMLInputElement>();
  let breadcrumbNav = $state<HTMLElement>();
  let pathCopied = $state(false);
  let pathCopiedTimer: ReturnType<typeof setTimeout> | undefined;

  async function copyCurrentPath(): Promise<void> {
    if (!pane.path) return;
    try {
      await navigator.clipboard.writeText(pane.path);
      pathCopied = true;
      clearTimeout(pathCopiedTimer);
      pathCopiedTimer = setTimeout(() => (pathCopied = false), 1500);
    } catch {
      // Ignore clipboard denial in restricted webviews.
    }
  }

  // Keep the deepest (current) directory visible on the right in narrow panes.
  $effect(() => {
    void pane.path;
    if (!editingPath && breadcrumbNav) {
      breadcrumbNav.scrollLeft = breadcrumbNav.scrollWidth;
    }
  });

  async function beginPathEdit(): Promise<void> {
    pathDraft = pane.path;
    pathAtEditStart = pane.path;
    editingPath = true;
    await tick();
    pathInput?.focus();
    pathInput?.select();
  }

  function finishPathEdit(): void {
    const path = pathDraft.trim();
    if (!path) return;
    editingPath = false;
    onPathSubmit(path);
  }

  function cancelPathEdit(): void {
    editingPath = false;
    pathDraft = pane.path;
  }

  // A listing may arrive without moving focus out of the editor (for example in a
  // native webview). Do not leave an old draft covering the newly opened directory.
  $effect(() => {
    if (editingPath && pane.path !== pathAtEditStart) cancelPathEdit();
  });

  const rowBase =
    'flex w-full min-w-0 items-center gap-2 rounded px-2 py-1.5 text-left text-sm transition ' +
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus';
  // The date column appears once this pane is wide enough to keep names readable. It
  // never wraps: under GDK_DPI_SCALE the rem it is sized in can shrink below its text.
  const modifiedCol = 'min-w-36 shrink-0 whitespace-nowrap text-right';

  // Display-only hidden-files filter (2026-12-02, "默认就会显示隐藏文件 在系统设置增加
  // 开关 默认关闭"): neither do_list_dir nor list_local_dir (myssh-core/src/ssh/sftp.rs)
  // omit dotfiles, so every entry the server/filesystem reports arrives here
  // regardless of the toggle -- filtering happens at render time, not the listing
  // itself, so turning the toggle back on needs no re-fetch. `..` always survives the
  // filter even though its own name starts with a dot, since it is navigation chrome,
  // not a file the directory actually contains.
  let sortField = $state<SortField | null>(null);
  let sortDir = $state<SortDirection>('asc');

  function toggleSort(field: SortField): void {
    if (sortField === field) {
      sortDir = sortDir === 'asc' ? 'desc' : 'asc';
    } else {
      sortField = field;
      sortDir = field === 'name' ? 'asc' : 'desc';
    }
  }

  const breadcrumbs = $derived(pathBreadcrumbs(pane.path));

  const visibleEntries = $derived.by(() => {
    const filtered = $showHiddenFiles
      ? pane.entries
      : pane.entries.filter((e) => e.name === '..' || !e.name.startsWith('.'));
    return sortField ? sortFileEntries(filtered, sortField, sortDir) : filtered;
  });
</script>

<section
  aria-label={title}
  aria-busy={pane.loading}
  data-pane={side}
  class="sftp-pane flex min-h-0 min-w-0 flex-1 flex-col transition
    {dropActive ? 'bg-primary-soft ring-2 ring-inset ring-primary' : ''}"
>
  <header class="shrink-0 border-b border-default px-3 py-2.5">
    {#if showTitle || toolbar}
      <div class="sftp-header-row flex items-center justify-between gap-2">
        {#if showTitle}
          <h2
            title={title}
            class="truncate text-xs font-semibold uppercase tracking-[0.14em] text-muted"
          >
            {title}
          </h2>
        {/if}
        {#if toolbar}
          <div class="sftp-toolbar flex shrink-0 items-center gap-1" class:ml-auto={!showTitle}>
            {@render toolbar()}
          </div>
        {/if}
      </div>
    {/if}
    {@render beforePath?.()}
    <div class="mt-1 flex items-center gap-2 text-xs text-faint">
      {#if editingPath}
        <input
          bind:this={pathInput}
          bind:value={pathDraft}
          class="min-w-0 flex-1 rounded bg-surface-inset px-1.5 py-0.5 font-mono text-xs text-fg outline-none focus-visible:ring-2 focus-visible:ring-focus"
          aria-label="当前目录"
          onblur={cancelPathEdit}
          onkeydown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              finishPathEdit();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              cancelPathEdit();
            }
          }}
        />
      {:else}
        <!-- Single-line merged breadcrumb bar: click ancestor segment to navigate,
             click current segment or blank space to edit, or use dedicated copy/edit icons. -->
        <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
        <nav
          bind:this={breadcrumbNav}
          aria-label="编辑目录路径"
          data-sftp-breadcrumbs
          title={pane.path || '点击路径段跳转，点击空白处编辑路径'}
          class="sftp-breadcrumbs flex min-w-0 flex-1 cursor-text items-center gap-0.5 overflow-x-auto rounded px-1.5 py-0.5 font-mono text-xs text-faint transition hover:bg-surface-inset"
          onclick={() => void beginPathEdit()}
        >
          {#if breadcrumbs.length === 0}
            <span>{pane.path || '—'}</span>
          {:else}
            {#each breadcrumbs as seg, idx (seg.path)}
              {@const isCurrent = idx === breadcrumbs.length - 1}
              {#if idx > 0 && !(idx === 1 && breadcrumbs[0].label === '/')}
                <span class="select-none text-faint/60" aria-hidden="true">/</span>
              {/if}
              <button
                type="button"
                class="max-w-36 shrink-0 truncate rounded px-1 py-0.5 transition hover:bg-surface hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus
                  {isCurrent ? 'font-medium text-fg' : ''}"
                title={isCurrent ? '点击编辑路径' : seg.path}
                onclick={(e) => {
                  e.stopPropagation();
                  if (isCurrent) {
                    void beginPathEdit();
                  } else {
                    onPathSubmit(seg.path);
                  }
                }}
              >
                {seg.label}
              </button>
            {/each}
          {/if}
        </nav>
      {/if}
      {#if !editingPath && pane.path}
        <button
          type="button"
          class="grid h-6 w-6 shrink-0 place-items-center rounded text-faint transition hover:bg-surface-inset hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus {pathCopied ? 'text-status-ok' : ''}"
          title={pathCopied ? '已复制路径' : '复制当前路径'}
          aria-label="复制当前路径"
          onclick={() => void copyCurrentPath()}
        >
          <Icon name={pathCopied ? 'check' : 'copy'} size={12} />
        </button>
        <button
          type="button"
          class="grid h-6 w-6 shrink-0 place-items-center rounded text-faint transition hover:bg-surface-inset hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
          title="编辑路径"
          aria-label="手动编辑路径"
          onclick={() => void beginPathEdit()}
        >
          <Icon name="fileEdit" size={12} />
        </button>
      {/if}
      {#if pane.error}
        <span
          role="alert"
          class="max-w-[55%] shrink truncate text-status-crit"
          title={$maskText(directoryErrorMessage(pane.error))}
        >{$maskText(directoryErrorMessage(pane.error))}</span>
      {/if}
      {#if pane.loading && pane.entries.length > 0}
        <span class="shrink-0">Loading…</span>
      {/if}
      {@render pathToolbar?.()}
    </div>
  </header>

  <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions
    The scrollable file list is keyboard-focusable so its directory menu remains
    available with Shift+F10 or the context-menu key, including in empty folders. -->
  <div
    data-sftp-list
    role="region"
    aria-label={side === 'remote' ? '远程文件列表' : '本地文件列表'}
    tabindex={onBackgroundContextMenu ? 0 : undefined}
    class="min-h-0 flex-1 overflow-y-auto px-1.5 py-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus"
    oncontextmenu={(event) => {
      if (!event.defaultPrevented && onBackgroundContextMenu) {
        event.preventDefault();
        onBackgroundContextMenu(event);
      }
    }}
    onkeydown={(event) => {
      if (
        event.target === event.currentTarget &&
        onBackgroundContextMenu &&
        (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))
      ) {
        event.preventDefault();
        const rect = event.currentTarget.getBoundingClientRect();
        onBackgroundContextMenu({ clientX: rect.left + 12, clientY: rect.top + 12 });
      }
    }}
  >
    {#if pane.loading && pane.entries.length === 0}
      <p class="px-2 py-6 text-center text-sm text-faint">Loading…</p>
    {:else if visibleEntries.length === 0 && !pane.error}
      <p class="px-2 py-6 text-center text-sm text-faint">Empty directory</p>
    {:else if visibleEntries.length > 0}
      <div
        class="flex items-center gap-2 px-2 pb-1 pl-[2.125rem] text-[0.7rem] font-semibold
          tracking-[0.06em] text-faint"
        role="row"
      >
        <button
          type="button"
          class="flex min-w-0 flex-1 items-center gap-1 pl-[1.4rem] text-left transition hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
          aria-label="按名称排序"
          onclick={() => toggleSort('name')}
        >
          <span>名称</span>
          {#if sortField === 'name'}
            <span class="text-[10px]" aria-hidden="true">{sortDir === 'asc' ? '↑' : '↓'}</span>
          {/if}
        </button>
        <button
          type="button"
          class="sftp-size flex shrink-0 items-center gap-0.5 transition hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
          aria-label="按大小排序"
          onclick={() => toggleSort('size')}
        >
          <span>大小</span>
          {#if sortField === 'size'}
            <span class="text-[10px]" aria-hidden="true">{sortDir === 'asc' ? '↑' : '↓'}</span>
          {/if}
        </button>
        <button
          type="button"
          class="sftp-modified {modifiedCol} flex items-center justify-end gap-0.5 transition hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
          aria-label="按修改时间排序"
          onclick={() => toggleSort('modified')}
        >
          <span>修改时间</span>
          {#if sortField === 'modified'}
            <span class="text-[10px]" aria-hidden="true">{sortDir === 'asc' ? '↑' : '↓'}</span>
          {/if}
        </button>
      </div>
      <ul class="space-y-0.5 transition-opacity {pane.loading ? 'opacity-50' : ''}">
        {#each visibleEntries as entry, i (i)}
          {@const isParent = entry.name === '..'}
          {@const marked = pane.marked.has(entry.path)}
          {@const dropHere = dropActive && entry.isDir && dropDir === entry.path}
          <li
            class="flex items-center gap-1.5 rounded {dropHere ? 'ring-2 ring-primary' : ''}"
            data-dir-path={entry.isDir ? entry.path : undefined}
          >
            {#if isParent}
              <span class="h-4 w-4 shrink-0"></span>
            {:else}
              <button
                type="button"
                role="checkbox"
                aria-checked={marked}
                aria-label="Mark {entry.name}"
                class="grid h-4 w-4 shrink-0 place-items-center rounded border transition
                  focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus
                  {marked ? 'border-primary bg-primary text-primary-fg' : 'border-strong text-transparent'}"
                onclick={() => onToggleMark(entry.path)}
              >
                {#if marked}<Icon name="check" size={11} />{/if}
              </button>
            {/if}
            <button
              type="button"
              class="{rowBase} text-muted hover:bg-primary-soft hover:text-fg"
              title={entry.name}
              onclick={() => {
                if (entry.isDir) onNavigate(entry);
              }}
              ondblclick={() => {
                if (!entry.isDir) onDoubleClick?.(entry);
              }}
              onpointerdown={(e) => onDragStart?.(entry, e)}
              oncontextmenu={(e) => {
                e.preventDefault();
                onContextMenu?.(entry, e);
              }}
            >
              <!-- Per-extension icon (2026-12-02, "方案B：逐类型专属图标") instead
                   of the old flat folder/file ternary -- fileTypeIcon.ts picks
                   the right glyph (.sh, .yaml, .json, etc.), 'file' for anything
                   it doesn't recognize. Wrapped in a span so a recognized type's
                   color class (2026-12-02 follow-up, "给新图标分配上颜色") can
                   override the inherited muted/fg color Icon.svelte's own
                   currentColor otherwise picks up from this button -- same
                   wrap-in-colored-span pattern HostResources.svelte already uses
                   for its own per-row icon tinting. -->
              <span class="shrink-0 {fileIconColorClass(entry.name, entry.isDir)}">
                <Icon name={fileIconName(entry.name, entry.isDir)} size={15} />
              </span>
              <span class="min-w-0 flex-1 truncate {entry.isDir ? 'font-medium text-fg' : ''}">
                {entry.name}
              </span>
              <!-- A folder reads 「文件夹」 in the size column (2026-12-11); `..` shows nothing. -->
              {#if !entry.isDir}
                <span class="sftp-size shrink-0 tabular-nums text-xs text-faint">{formatBytes(entry.size)}</span>
              {:else if !isParent}
                <span class="sftp-size shrink-0 text-xs text-faint">文件夹</span>
              {/if}
              {#if !isParent}
                <span
                  class="sftp-modified {modifiedCol} tabular-nums text-xs text-faint"
                  title={entry.modified != null ? `Modified ${formatDate(entry.modified, true)}` : undefined}
                >
                  {formatDate(entry.modified)}
                </span>
              {/if}
            </button>
          </li>
        {/each}
      </ul>
    {/if}
  </div>

  {#if dropZone}
    <UploadDropZone {active} {dropActive} onChoose={(directory) => onChooseUpload?.(directory)} />
  {/if}
</section>

<style>
  .sftp-pane {
    container-type: inline-size;
  }

  .sftp-breadcrumbs {
    scrollbar-width: none;
  }

  .sftp-breadcrumbs::-webkit-scrollbar {
    display: none;
  }

  .sftp-modified {
    display: none;
  }

  @container (min-width: 384px) {
    .sftp-modified {
      display: inline;
    }
  }

  @container (max-width: 200px) {
    .sftp-header-row {
      flex-wrap: wrap;
    }

    .sftp-toolbar {
      margin-left: auto;
    }

    .sftp-size {
      display: none;
    }
  }

</style>
