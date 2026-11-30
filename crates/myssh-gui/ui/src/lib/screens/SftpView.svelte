<script lang="ts">
  // A live SFTP tab (tech-gui.md §3.2). One instance per SFTP session, kept mounted for
  // the session's life — hidden, not destroyed, when another entity is active — so pane
  // state survives tab switches. Opens the session on mount, drives both panes via the
  // sftp_* commands, and reads its per-session state from the sftp store (fed by the
  // `sftp-*` events, §3.4). Local browsing uses list_local_dir (returns directly);
  // remote uses sftp_list (arrives as an event). Semantic tokens only (§5.1).
  import { onMount, onDestroy, tick } from 'svelte';
  import { homeDir } from '@tauri-apps/api/path';
  import { getCurrentWebview } from '@tauri-apps/api/webview';
  import { open as openFileDialog } from '@tauri-apps/plugin-dialog';
  import { Button, Icon } from '$lib/theme';
  import Modal from '$lib/components/Modal.svelte';
  import Select from '$lib/components/Select.svelte';
  import HostResources from './HostResources.svelte';
  import SftpPane from './SftpPane.svelte';
  import { DEFAULT_PANEL_WIDTH } from './sftpPanel';
  import type { FileEntryDto } from '$lib/bindings';
  import { sessions, type Session } from '$lib/stores/sessions';
  import {
    sftp,
    markedEntries,
    dragPayload,
    clashCount,
    repeatedName,
    formatBytes,
    rootOf,
    baseName,
    isPlainName,
    transferState,
    CANCELLED,
    type PaneSide
  } from '$lib/stores/sftp';
  import { lastError } from '$lib/stores/notifications';
  import { maskText } from '$lib/stores/streamer';
  import { dropPoint, isMac, isWindows } from '$lib/platform';
  import {
    sftpOpen,
    sftpList,
    sftpClose,
    sftpUpload,
    sftpDownload,
    sftpMkdir,
    sftpRename,
    sftpDelete,
    sftpPreview,
    sftpCancel,
    listLocalDir,
    listLocalRoots,
    previewLocalFile
  } from '$lib/ipc/commands';

  let {
    session,
    active,
    compact = false,
    panelWidth = DEFAULT_PANEL_WIDTH,
    liftToTop = false
  }: {
    session: Session;
    active: boolean;
    /** Render only the remote directory as the terminal's right-side panel. */
    compact?: boolean;
    /** Width percentage of the right-hand directory panel. */
    panelWidth?: number;
    /** Extend the compact panel over the connection bar so it starts at the window top. */
    liftToTop?: boolean;
  } = $props();

  let backendId = $state<number | undefined>(undefined);
  let openError = $state<string | undefined>(undefined);
  let destroyed = false;
  let mirrored: string | undefined;
  let choosingDownload = false;
  let downloadSelectionGeneration = 0;

  // Queued mutations, dispatched one at a time (see the pump effect). The core's SFTP
  // command channel is bounded and drops on overflow, so a large batch fired at once
  // would silently lose commands and wedge the op-done FIFO; gating on the previous
  // op's completion keeps at most one command outstanding. Transfers are flagged so a
  // cancel drops the queued ones too.
  let outbox = $state<Array<{ transfer: boolean; run: () => void }>>([]);

  // A pending mkdir/rename input. Rename carries the entry being renamed.
  let prompt = $state<{ kind: 'mkdir' | 'rename'; value: string; target?: FileEntryDto } | null>(
    null
  );

  type ContextAction =
    | 'open'
    | 'preview'
    | 'upload'
    | 'download'
    | 'mkdir'
    | 'rename'
    | 'delete';
  let contextMenu = $state<{
    side: PaneSide;
    entry?: FileEntryDto;
    files: FileEntryDto[];
    x: number;
    y: number;
  } | null>(null);
  let contextMenuElement = $state<HTMLDivElement>();
  let contextReturnFocus: HTMLElement | null = null;

  const view = $derived(backendId != null ? $sftp.get(backendId) : undefined);

  // Drive letters on Windows, where `..` stops at the drive the pane is on. A single
  // root elsewhere, and then there is nothing to switch.
  let roots = $state<string[]>([]);
  const drive = $derived(view ? rootOf(view.local.path, roots) : '');
  // What the selector shows: the drive the pane is on, back again after a drive that
  // failed to list (an empty card reader), so picking that one again still fires.
  let selectedDrive = $state('');
  $effect(() => {
    selectedDrive = drive;
  });

  async function switchDrive(root: string): Promise<void> {
    await refreshLocal(root);
    selectedDrive = drive;
  }
  const transfer = $derived(view ? transferState(view) : undefined);

  // Folders transfer whole, so toolbar and context-menu transfers take them like files.
  const remoteMarked = $derived(view ? markedEntries(view.remote) : []);

  function closeContextMenu(refocus = false): void {
    contextMenu = null;
    if (refocus) contextReturnFocus?.focus();
    contextReturnFocus = null;
  }

  function errMsg(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
  }

  function joinRemote(dir: string, name: string): string {
    return dir.endsWith('/') ? `${dir}${name}` : `${dir}/${name}`;
  }

  function joinLocal(dir: string, name: string): string {
    const sep = dir.includes('\\') && !dir.includes('/') ? '\\' : '/';
    return dir.endsWith(sep) ? `${dir}${name}` : `${dir}${sep}${name}`;
  }

  // Only the latest local listing lands: a network drive left for another can take
  // a long time to fail, and must not then replace the pane the user is on.
  let localSeq = 0;

  async function refreshLocal(path: string): Promise<void> {
    const id = backendId;
    if (id == null) return;
    const seq = ++localSeq;
    sftp.beginLoading(id, 'local');
    try {
      const entries = await listLocalDir(path);
      if (seq === localSeq) sftp.listing(id, 'local', path, entries);
    } catch (err) {
      if (seq === localSeq) sftp.paneError(id, 'local', errMsg(err));
    }
  }

  async function loadRoots(): Promise<void> {
    try {
      roots = await listLocalRoots();
    } catch {
      roots = [];
    }
  }

  function refreshRemote(path: string): void {
    const id = backendId;
    if (id == null) return;
    sftp.beginLoading(id, 'remote');
    void sftpList(id, path).catch((err) => sftp.paneError(id, 'remote', errMsg(err)));
  }

  onMount(() => {
    void (async () => {
      let home = '/';
      try {
        home = await homeDir();
      } catch {
        home = '/';
      }
      let id: number;
      try {
        id = await sftpOpen(session.hostName);
      } catch (err) {
        const message = errMsg(err);
        openError = message;
        const unsupported = message.includes('SFTP_UNSUPPORTED');
        sessions.setStatus(session.id, unsupported ? 'unsupported' : 'failed');
        if (backendId == null) {
          sftp.open(session.id, session.hostName);
          sftp.setStatus(session.id, unsupported ? 'unsupported' : 'failed');
        }
        return;
      }
      if (destroyed) {
        void sftpClose(id).catch(() => {});
        return;
      }
      backendId = id;
      sftp.open(id, session.hostName);
      // `sftp_open` only resolves after the SSH login and SFTP subsystem
      // handshake succeed. Mark it connected here as well as from the event
      // bridge, because the connected event can arrive before this component
      // registers its local store entry.
      sftp.setStatus(id, 'connected');
      void loadRoots();
      void refreshLocal(home);
      refreshRemote('/');
    })();
  });

  onDestroy(() => {
    destroyed = true;
    if (backendId != null) {
      void sftpClose(backendId).catch(() => {});
      sftp.remove(backendId);
    }
  });

  // Mirror the store connection status to the sidebar dot (the sessions store is the
  // sidebar's source of truth); only on change, to avoid churning the sessions list.
  $effect(() => {
    if (view && view.status !== mirrored) {
      mirrored = view.status;
      sessions.setStatus(session.id, view.status);
    }
  });

  // Dispatch the next queued mutation once the previous one is acked (pending empty),
  // so at most one command is outstanding and the bounded core channel never overflows.
  $effect(() => {
    if (!view || view.pending.length > 0 || outbox.length === 0) return;
    const [next, ...rest] = outbox;
    outbox = rest;
    next.run();
  });

  // Re-list the affected pane once every queued mutation has drained — the FS changed
  // (§3.2). Gated on an empty outbox so a batch re-lists once at the end, not per op.
  $effect(() => {
    const id = backendId;
    if (id == null || !view || view.pending.length > 0 || outbox.length > 0 || !view.refresh) return;
    const target = view.refresh;
    const refreshesRemote = target === 'remote' || target === 'both';
    // A browse request can finish during a transfer. Wait for its path before
    // re-listing after a mutation so a refresh cannot undo the user's navigation.
    if (refreshesRemote && view.remote.loading) return;
    sftp.clearRefresh(id);
    if ((target === 'local' || target === 'both') && !view.local.loading) {
      void refreshLocal(view.local.path);
    }
    if (refreshesRemote && !view.remote.error) {
      refreshRemote(view.remote.path);
    }
  });

  function navigate(side: PaneSide, entry: FileEntryDto): void {
    if (side === 'local') void refreshLocal(entry.path);
    else refreshRemote(entry.path);
  }

  function navigateToPath(side: PaneSide, path: string): void {
    if (side === 'local') void refreshLocal(path);
    else refreshRemote(path);
  }

  function toggleMark(side: PaneSide, path: string): void {
    if (backendId != null) sftp.toggleMark(backendId, side, path);
  }

  async function preview(side: PaneSide, entry: FileEntryDto): Promise<void> {
    const id = backendId;
    if (id == null) return;
    if (side === 'local') {
      try {
        const content = await previewLocalFile(entry.path);
        sftp.setPreview(id, { path: entry.path, content });
      } catch (err) {
        lastError.set(errMsg(err));
      }
    } else {
      void sftpPreview(id, entry.path).catch((err) => lastError.set(errMsg(err)));
    }
  }

  // If a mutating invoke itself rejects (it never does for a normal enqueue, but an IPC
  // failure could), pop its pending op so the dispatch pump does not wedge.
  function onDispatchError(id: number): (err: unknown) => void {
    return (err) => {
      lastError.set(errMsg(err));
      sftp.opDone(id, false, errMsg(err));
    };
  }

  function enqueue(actions: Array<() => void>, transfer = false): void {
    if (!actions.length) return;
    // Clear the prior batch's lingering error only when starting from idle. Piling onto a
    // batch that is still draining must not wipe a failure it already recorded (that error
    // stays visible until the next fresh action — see applyOpDone).
    const draining = outbox.length > 0 || (view?.pending.length ?? 0) > 0;
    if (backendId != null && !draining) sftp.clearError(backendId);
    outbox = [...outbox, ...actions.map((run) => ({ transfer, run }))];
  }

  // Stops the running transfer and drops the queued ones; the core cancels what was
  // sent before this, so a transfer started afterwards runs.
  function cancelTransfers(): void {
    const id = backendId;
    if (id == null) return;
    outbox = outbox.filter((op) => !op.transfer);
    void sftpCancel(id).catch((err) => lastError.set(errMsg(err)));
  }

  // A transfer held back until the user agrees to replace what is there.
  let overwrite = $state<{ count: number; dir: string; run: () => void } | null>(null);

  // Runs a transfer of `names` into `dir`, asking first when the destination listing
  // already has some of them. A folder row's listing is unknown, so a drop on one goes.
  // Two items bound for one name do not go: the second would replace the first unasked.
  function unlessClashing(
    side: PaneSide,
    names: string[],
    dir: string,
    run: () => void,
    destinationEntries?: FileEntryDto[]
  ): void {
    const pane = view?.[side];
    const caseless = side === 'local' && (isWindows || isMac);
    const twice = repeatedName(names, caseless);
    if (twice) {
      lastError.set(`Two of the items would both be '${twice}' in ${dir}.`);
      return;
    }
    const entries = destinationEntries ?? (pane?.path === dir ? pane.entries : []);
    const count = clashCount(names, entries, caseless);
    if (count > 0) overwrite = { count, dir, run };
    else run();
  }

  function replace(): void {
    const run = overwrite?.run;
    overwrite = null;
    run?.();
  }

  // `dir` defaults to the other pane's current directory; a drop onto a folder row
  // passes that folder instead.
  function upload(files: Array<Pick<FileEntryDto, 'name' | 'path'>>, dir = view?.remote.path): void {
    const id = backendId;
    if (id == null || !view || dir == null) return;
    unlessClashing('remote', files.map((file) => file.name), dir, () =>
      enqueue(
        files.map((file) => () => {
          sftp.pushOp(id, { kind: 'upload', name: file.name, refresh: 'remote' });
          void sftpUpload(id, file.path, joinRemote(dir, file.name)).catch(onDispatchError(id));
        }),
        true
      )
    );
  }

  // The local path is the listed name joined onto `dir`, so only a plain name goes.
  function download(
    files: FileEntryDto[],
    dir = view?.local.path,
    destinationEntries?: FileEntryDto[]
  ): void {
    const id = backendId;
    if (id == null || !view || dir == null) return;
    const odd = files.find((file) => !isPlainName(file.name, isWindows));
    if (odd) lastError.set(`'${odd.name}' is not a name that can be created here.`);
    const plain = files.filter((file) => isPlainName(file.name, isWindows));
    unlessClashing(
      'local',
      plain.map((file) => file.name),
      dir,
      () =>
        enqueue(
          plain.map((file) => () => {
            sftp.pushOp(id, { kind: 'download', name: file.name, refresh: 'local' });
            void sftpDownload(id, joinLocal(dir, file.name), file.path).catch(onDispatchError(id));
          }),
          true
        ),
      destinationEntries
    );
  }

  // A context-menu download can target any local directory, including one not shown
  // in the local pane. Read that directory so the existing replace prompt still works.
  async function chooseDownload(files: FileEntryDto[]): Promise<void> {
    const id = backendId;
    const defaultPath = view?.local.path;
    if (!active || destroyed || id == null || !view || choosingDownload || files.length === 0) return;
    const generation = ++downloadSelectionGeneration;
    const stillActive = () =>
      active && !destroyed && backendId === id && generation === downloadSelectionGeneration;
    choosingDownload = true;
    try {
      const directory = await openFileDialog({
        title: '选择下载目录',
        directory: true,
        multiple: false,
        recursive: true,
        defaultPath: defaultPath || undefined
      });
      if (!directory || !stillActive()) return;
      const entries = await listLocalDir(directory);
      if (stillActive()) download(files, directory, entries);
    } catch (err) {
      if (stillActive()) lastError.set(errMsg(err));
    } finally {
      choosingDownload = false;
    }
  }

  // --- Drag and drop -----------------------------------------------------------------
  // Pane to pane uses pointer events, not HTML5 drag and drop: Tauri's native file-drop
  // handler (on by default, and needed for drops from the OS below) swallows HTML5 drag
  // events in WebView2. A press becomes a drag only past DRAG_THRESHOLD px, so a click
  // still navigates or previews.
  const DRAG_THRESHOLD = 5;

  interface DropTarget {
    side: PaneSide;
    /** The directory the drop lands in: a folder row under the pointer, else the
     *  pane's current directory. */
    dir: string;
    /** Set when `dir` is a folder row, for its highlight. */
    row?: string;
  }

  let root = $state<HTMLElement>();
  let press: { side: PaneSide; entry: FileEntryDto; x: number; y: number } | null = null;
  let drag = $state<{
    from: PaneSide;
    files: FileEntryDto[];
    x: number;
    y: number;
    target: DropTarget | null;
  } | null>(null);
  // The press went past the threshold, carrying something or not (`..`): the release
  // must not click the row it ends on, even after Escape.
  let moved = false;
  let swallowClick = false;
  // A drag from the OS hovering this view, for the remote pane's highlight.
  let osDrop = $state<DropTarget | null>(null);

  function endGesture(): void {
    press = null;
    drag = null;
    moved = false;
  }

  // A hidden view lets go of what it held (§2): no ghost over the entity now shown, no
  // transfer from a release there, and no Replace prompt to come back with a stale count.
  $effect(() => {
    if (!active) {
      downloadSelectionGeneration += 1;
      endGesture();
      osDrop = null;
      overwrite = null;
      closeContextMenu();
    }
  });

  /** This view's pane (and folder row, if any) under a viewport point. Below the panes,
   *  on the transfer strip, a point goes to the pane above it. */
  function dropTargetAt(x: number, y: number): DropTarget | null {
    if (!view || !root) return null;
    const el = document.elementFromPoint(x, y);
    if (!el || !root.contains(el)) return null;
    const paneEl =
      el.closest<HTMLElement>('[data-pane]') ??
      [...root.querySelectorAll<HTMLElement>('[data-pane]')].find((pane) => {
        const r = pane.getBoundingClientRect();
        return x >= r.left && x < r.right;
      });
    const side = paneEl?.dataset.pane;
    if (side !== 'local' && side !== 'remote') return null;
    const row = el.closest<HTMLElement>('[data-dir-path]')?.dataset.dirPath;
    return { side, dir: row ?? view[side].path, row };
  }

  function startPress(side: PaneSide, entry: FileEntryDto, e: PointerEvent): void {
    if (e.button !== 0 || !view || !active) return;
    press = { side, entry, x: e.clientX, y: e.clientY };
    moved = false;
  }

  function onPointerMove(e: PointerEvent): void {
    if (!press && !drag) return;
    // The button came up where no pointerup reached this window.
    if ((e.buttons & 1) === 0) {
      endGesture();
      return;
    }
    if (drag) {
      const target = dropTargetAt(e.clientX, e.clientY);
      drag = {
        ...drag,
        x: e.clientX,
        y: e.clientY,
        target: target && target.side !== drag.from ? target : null
      };
      return;
    }
    if (!press || !view) return;
    if (Math.hypot(e.clientX - press.x, e.clientY - press.y) < DRAG_THRESHOLD) return;
    moved = true;
    const files = dragPayload(view[press.side], press.entry);
    const from = press.side;
    press = null;
    if (files.length === 0) return;
    drag = { from, files, x: e.clientX, y: e.clientY, target: null };
  }

  function onPointerUp(): void {
    const done = drag;
    if (moved) {
      swallowClick = true;
      setTimeout(() => (swallowClick = false), 0);
    }
    endGesture();
    if (!active || !done?.target) return;
    if (done.from === 'local') upload(done.files, done.target.dir);
    else download(done.files, done.target.dir);
  }

  function onKeyDown(e: KeyboardEvent): void {
    if (e.key !== 'Escape') return;
    if (drag) drag = null;
    if (contextMenu) closeContextMenu(true);
  }

  // Drops from the OS file manager, with absolute paths and a position in the webview's
  // own pixels. Only the remote pane accepts them; every SFTP view stays mounted, so
  // only the visible one reacts.
  onMount(() => {
    let unlisten: (() => void) | undefined;
    let webview: ReturnType<typeof getCurrentWebview>;
    try {
      webview = getCurrentWebview();
    } catch {
      // Off the Tauri runtime there is no webview to drop onto; pane to pane still works.
      return;
    }
    // Read again as each drag comes in: the window may have moved to a screen of
    // another scale.
    let scale: number | null = null;
    const readScale = () =>
      void webview.window
        .scaleFactor()
        .then((s) => (scale = s))
        .catch(() => {});
    readScale();
    void webview
      .onDragDropEvent((event) => {
        if (!active || !view) return;
        const p = event.payload;
        if (p.type === 'leave') {
          osDrop = null;
          return;
        }
        if (p.type === 'enter') readScale();
        const at = dropPoint(p.position, scale);
        const target = dropTargetAt(at.x, at.y);
        const remote = target?.side === 'remote' ? target : null;
        if (p.type === 'drop') {
          osDrop = null;
          if (remote) uploadDropped(p.paths, remote.dir);
        } else {
          osDrop = remote;
        }
      })
      .then((fn) => {
        if (destroyed) fn();
        else unlisten = fn;
      })
      .catch(() => {});
    return () => unlisten?.();
  });

  // Dropped paths upload as they are: the core tells files from folders and walks the
  // folders.
  function uploadDropped(paths: string[], dir: string): void {
    const items = paths.map((path) => ({ path, name: baseName(path) }));
    if (items.some((item) => !item.name)) lastError.set('A drive or volume cannot be uploaded.');
    upload(items.filter((item) => item.name), dir);
  }

  async function chooseUpload(directory: boolean): Promise<void> {
    const id = backendId;
    const dir = view?.remote.path;
    if (!active || id == null || dir == null) return;
    try {
      const selected = await openFileDialog({
        title: directory ? 'Upload folders' : 'Upload files',
        multiple: true,
        directory,
        ...(directory ? { recursive: true } : {})
      });
      if (!active || destroyed || backendId !== id) return;
      const paths = selected == null ? [] : Array.isArray(selected) ? selected : [selected];
      if (paths.length > 0) uploadDropped(paths, dir);
    } catch (err) {
      if (active && !destroyed) lastError.set(errMsg(err));
    }
  }

  function openContextMenu(side: PaneSide, entry: FileEntryDto, event: MouseEvent): void {
    if (!active || !view || entry.name === '..') return;
    const pane = view[side];
    const files = pane.marked.has(entry.path) ? markedEntries(pane) : [entry];
    showContextMenu(side, event, entry, files);
  }

  function openDirectoryContextMenu(event: { clientX: number; clientY: number }): void {
    if (!active || !view) return;
    showContextMenu('remote', event);
  }

  function showContextMenu(
    side: PaneSide,
    event: { clientX: number; clientY: number },
    entry?: FileEntryDto,
    files: FileEntryDto[] = []
  ): void {
    const menuWidth = 190;
    const menuHeight = 300;
    contextReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    contextMenu = {
      side,
      entry,
      files,
      x: Math.max(8, Math.min(event.clientX, window.innerWidth - menuWidth - 8)),
      y: Math.max(8, Math.min(event.clientY, window.innerHeight - menuHeight - 8))
    };
    void tick().then(() => {
      if (active && contextMenu) contextMenuElement?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
    });
  }

  function onContextMenuKeyDown(event: KeyboardEvent): void {
    const items = [...(contextMenuElement?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [])];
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

  function renameEntry(entry: FileEntryDto): void {
    prompt = { kind: 'rename', value: entry.name, target: entry };
  }

  function remove(entries = remoteMarked): void {
    const id = backendId;
    if (id == null) return;
    enqueue(
      entries.map((entry) => () => {
        sftp.pushOp(id, { kind: 'delete', name: entry.name, refresh: 'remote' });
        void sftpDelete(id, entry.path).catch(onDispatchError(id));
      })
    );
  }

  function runContextAction(action: ContextAction): void {
    const menu = contextMenu;
    if (!menu || !view) return;
    closeContextMenu();
    switch (action) {
      case 'open':
        if (menu.entry?.isDir) navigate(menu.side, menu.entry);
        break;
      case 'preview':
        if (menu.entry && !menu.entry.isDir) void preview(menu.side, menu.entry);
        break;
      case 'upload':
        if (menu.side === 'local') upload(menu.files);
        break;
      case 'download':
        if (menu.side === 'remote') void chooseDownload(menu.files);
        break;
      case 'mkdir':
        if (menu.side === 'remote') openPrompt('mkdir');
        break;
      case 'rename':
        if (menu.side === 'remote' && menu.files.length === 1) renameEntry(menu.files[0]);
        break;
      case 'delete':
        if (menu.side === 'remote') remove(menu.files);
        break;
    }
  }

  function guarded<T>(fn: (arg: T) => void): (arg: T) => void {
    return (arg) => {
      if (!swallowClick) fn(arg);
    };
  }

  function openPrompt(kind: 'mkdir'): void {
    if (kind === 'mkdir') prompt = { kind, value: '' };
  }

  function submitPrompt(): void {
    const id = backendId;
    if (id == null || !view || !prompt) return;
    const value = prompt.value.trim();
    if (!value) return;
    const dir = view.remote.path;
    if (prompt.kind === 'mkdir') {
      enqueue([
        () => {
          sftp.pushOp(id, { kind: 'mkdir', refresh: 'remote' });
          void sftpMkdir(id, joinRemote(dir, value)).catch(onDispatchError(id));
        }
      ]);
    } else if (prompt.target) {
      const from = prompt.target.path;
      enqueue([
        () => {
          sftp.pushOp(id, { kind: 'rename', refresh: 'remote' });
          void sftpRename(id, from, joinRemote(dir, value)).catch(onDispatchError(id));
        }
      ]);
    }
    prompt = null;
  }

  function closePreview(): void {
    if (backendId != null) sftp.clearPreview(backendId);
  }

  function transferPercent(done: number, total: number): number {
    return total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
  }

  const toolBtn =
    'inline-flex items-center gap-1 rounded-full border border-default px-2 py-1 text-xs ' +
    'font-medium text-muted transition hover:border-strong hover:bg-accent hover:text-accent-fg ' +
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus ' +
    'disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent ' +
    'disabled:hover:text-muted disabled:hover:border-default';
  const contextItem =
    'flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm text-muted transition ' +
    'hover:bg-surface-inset hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus';
  const driveSelect =
    'rounded-full border border-default bg-surface py-1 pl-2.5 text-xs font-medium text-muted ' +
    'transition hover:border-strong hover:text-fg ' +
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus';
  const field =
    'w-full rounded-lg bg-surface-inset px-3 py-2 text-sm text-fg outline-none ' +
    'focus-visible:ring-2 focus-visible:ring-focus placeholder:text-faint';
</script>

<svelte:window
  onpointermove={onPointerMove}
  onpointerup={onPointerUp}
  onpointercancel={endGesture}
  onkeydown={onKeyDown}
  onclick={() => closeContextMenu()}
/>

{#if active && drag}
  <!-- Follows the pointer; pointer-events-none so the pane under it stays hit-testable. -->
  <div
    class="pointer-events-none fixed z-50 flex items-center gap-1.5 rounded-full border border-default
      bg-surface px-3 py-1.5 text-xs font-medium text-fg shadow-soft
      {drag.target ? '' : 'opacity-70'}"
    style="left: {drag.x + 14}px; top: {drag.y + 14}px"
    aria-hidden="true"
  >
    <Icon name={drag.from === 'local' ? 'upload' : 'download'} size={13} />
    {drag.files.length === 1 ? drag.files[0].name : `${drag.files.length} items`}
  </div>
{/if}

{#if active && contextMenu}
  {@const menu = contextMenu}
  <div
    bind:this={contextMenuElement}
    role="menu"
    aria-label="File actions"
    tabindex="-1"
    class="fixed z-[60] min-w-44 rounded-xl border border-default bg-surface p-1.5 shadow-soft"
    style="left: {menu.x}px; top: {menu.y}px"
    onkeydown={onContextMenuKeyDown}
  >
    {#if menu.entry?.isDir}
      <button
        type="button"
        role="menuitem"
        class="{contextItem}"
        onclick={() => runContextAction('open')}
      >
        <Icon name="folder" size={14} />
        Open
      </button>
    {:else if menu.entry}
      <button
        type="button"
        role="menuitem"
        class="{contextItem}"
        onclick={() => runContextAction('preview')}
      >
        <Icon name="eye" size={14} />
        Online view
      </button>
    {/if}
    {#if menu.side === 'local' && menu.entry}
      <button
        type="button"
        role="menuitem"
        class="{contextItem}"
        onclick={() => runContextAction('upload')}
      >
        <Icon name="upload" size={14} />
        Upload
      </button>
    {:else if menu.side === 'remote'}
      {#if menu.entry}
        <button
          type="button"
          role="menuitem"
          class="{contextItem}"
          onclick={() => runContextAction('download')}
        >
          <Icon name="download" size={14} />
          Download
        </button>
      {/if}
      <button
        type="button"
        role="menuitem"
        class="{contextItem}"
        onclick={() => runContextAction('mkdir')}
      >
        <Icon name="plus" size={14} />
        New folder
      </button>
      {#if menu.entry && menu.files.length === 1}
        <button
          type="button"
          role="menuitem"
          class="{contextItem}"
          onclick={() => runContextAction('rename')}
        >
          <Icon name="edit" size={14} />
          Rename
        </button>
      {/if}
      {#if menu.entry}
        <button
          type="button"
          role="menuitem"
          class="{contextItem} text-status-crit hover:text-status-crit"
          onclick={() => runContextAction('delete')}
        >
          <Icon name="trash" size={14} />
          Delete
        </button>
      {/if}
    {/if}
  </div>
{/if}

<!-- bg-surface fills the panel from the top edge. The select-none while dragging
     keeps the drag from selecting text. -->
<div
  bind:this={root}
  class="absolute inset-0 flex flex-col bg-surface
    {compact && active ? 'left-auto right-0 border-l border-default' : ''}
    {compact && active && liftToTop ? 'z-40' : ''}
    {active ? '' : 'hidden'} {drag ? 'cursor-grabbing select-none' : ''}"
  style:width={compact && active ? `${panelWidth}%` : undefined}
  style:top={compact && active && liftToTop ? 'calc(-1 * var(--sessionbar-h))' : undefined}
  style:bottom={compact && active && liftToTop ? 'auto' : undefined}
  style:height={compact && active && liftToTop ? 'calc(100% + var(--sessionbar-h))' : undefined}
>
  {#if openError}
    <div class="flex flex-1 flex-col items-center justify-center gap-3 p-10 text-center">
      <Icon name="sftp" size={28} />
      <p class="font-medium">SFTP unavailable on {session.hostName}</p>
      <p class="font-mono text-xs text-faint">
        {session.hostName}
      </p>
    </div>
  {:else if !view || view.status === 'connecting'}
    <div class="flex flex-1 items-center justify-center p-10 text-center">
      <p class="text-sm text-muted">Connecting to {session.hostName}…</p>
    </div>
  {:else}
    {#if compact && active}
      <div class="shrink-0 border-b border-default px-3 pb-2 pt-2">
        <HostResources hostName={session.hostName} />
      </div>
    {/if}
    <div class="grid min-h-0 flex-1 {compact ? 'grid-cols-1' : 'grid-cols-2'} divide-x divide-default">
      {#if !compact}
        <SftpPane
        title="Local"
        side="local"
        pane={view.local}
        dropActive={drag?.target?.side === 'local'}
        dropDir={drag?.target?.side === 'local' ? drag.target.row : undefined}
        onNavigate={guarded((e) => navigate('local', e))}
        onPathSubmit={(path) => navigateToPath('local', path)}
        onToggleMark={(p) => toggleMark('local', p)}
        onPreview={guarded((e) => preview('local', e))}
        onDragStart={(entry, e) => startPress('local', entry, e)}
        onContextMenu={(entry, e) => openContextMenu('local', entry, e)}
      >
        {#snippet toolbar()}
          {#if roots.length > 1}
            <Select
              bind:value={selectedDrive}
              class={driveSelect}
              aria-label="Local drive"
              title="Switch drive"
              onchange={(e) => switchDrive(e.currentTarget.value)}
            >
              {#if !drive}
                <option value="" disabled>Drive</option>
              {/if}
              {#each roots as root (root)}
                <option value={root}>{root.replace(/[\\/]$/, '')}</option>
              {/each}
            </Select>
          {/if}
          <button
            type="button"
            class={toolBtn}
            title="Refresh"
            aria-label="Refresh local"
            onclick={() => {
              // A drive plugged in since shows up too.
              void loadRoots();
              void refreshLocal(view.local.path);
            }}
          >
            <Icon name="refresh" size={13} />
          </button>
        {/snippet}
        </SftpPane>
      {/if}

      <SftpPane
        title={compact ? '文件管理器' : session.hostName}
        showTitle={!compact}
        side="remote"
        pane={view.remote}
        {active}
        dropActive={drag?.target?.side === 'remote' || osDrop != null}
        dropDir={drag?.target?.side === 'remote' ? drag.target.row : osDrop?.row}
        dropZone
        onNavigate={guarded((e) => navigate('remote', e))}
        onPathSubmit={(path) => navigateToPath('remote', path)}
        onChooseUpload={guarded((directory: boolean) => void chooseUpload(directory))}
        onToggleMark={(p) => toggleMark('remote', p)}
        onPreview={guarded((e) => preview('remote', e))}
        onDragStart={(entry, e) => startPress('remote', entry, e)}
        onContextMenu={(entry, e) => openContextMenu('remote', entry, e)}
        onBackgroundContextMenu={openDirectoryContextMenu}
      >
        {#snippet pathToolbar()}
          <button
            type="button"
            class={toolBtn}
            title="Refresh"
            aria-label="Refresh remote"
            onclick={() => refreshRemote(view.remote.path)}
          >
            <Icon name="refresh" size={13} />
          </button>
        {/snippet}
      </SftpPane>
    </div>

    {#if transfer}
      <div class="shrink-0 border-t border-default px-4 py-2.5" aria-label="transfer progress">
        <div class="flex items-center justify-between gap-3 text-xs text-muted">
          <span class="min-w-0 truncate">
            {transfer.preparing
              ? 'Preparing'
              : transfer.kind === 'upload'
                ? 'Uploading'
                : 'Downloading'}
            <span class="font-mono text-fg">{transfer.name}</span>{transfer.preparing ? '…' : ''}
          </span>
          <span class="flex shrink-0 items-center gap-3">
            {#if !transfer.preparing}
              <span class="tabular-nums">
                {formatBytes(transfer.done)}{transfer.total > 0
                  ? ` / ${formatBytes(transfer.total)}`
                  : ''}
              </span>
            {/if}
            <button
              type="button"
              class={toolBtn}
              title="Cancel transfer"
              aria-label="Cancel transfer"
              onclick={cancelTransfers}
            >
              <Icon name="close" size={13} />
              Cancel
            </button>
          </span>
        </div>
        <div class="mt-1.5 h-1.5 overflow-hidden rounded-full bg-surface-inset">
          {#if transfer.preparing}
            <!-- No size yet, so no fraction to show: a pulse says it is working. -->
            <div class="h-full w-1/3 rounded-full bg-accent motion-safe:animate-pulse"></div>
          {:else}
            <div
              class="h-full rounded-full bg-accent transition-[width]"
              style="width: {transferPercent(transfer.done, transfer.total)}%"
            ></div>
          {/if}
        </div>
      </div>
    {:else if view.error}
      <!-- A cancel the user asked for is news, not a failure. -->
      <div
        class="shrink-0 border-t border-default px-4 py-2 text-xs
          {view.error === CANCELLED ? 'text-muted' : 'text-status-crit'}"
      >
        {$maskText(view.error)}
      </div>
    {/if}
  {/if}
</div>

{#if active && prompt}
  <Modal label={prompt.kind === 'mkdir' ? 'New folder' : 'Rename'} onClose={() => (prompt = null)}>
    <form
      onsubmit={(e) => {
        e.preventDefault();
        submitPrompt();
      }}
    >
      <header class="border-b border-default px-5 py-3.5">
        <h2 class="text-sm font-semibold">
          {prompt.kind === 'mkdir' ? 'New folder' : `Rename ${prompt.target?.name ?? ''}`}
        </h2>
      </header>
      <div class="px-5 py-4">
        <!-- svelte-ignore a11y_autofocus -->
        <input
          autofocus
          bind:value={prompt.value}
          class={field}
          placeholder={prompt.kind === 'mkdir' ? 'Folder name' : 'New name'}
          aria-label={prompt.kind === 'mkdir' ? 'Folder name' : 'New name'}
        />
      </div>
      <footer class="flex justify-end gap-2 border-t border-default px-5 py-3">
        <button
          type="button"
          class="rounded-full px-4 py-2 text-sm text-muted transition hover:bg-surface-inset hover:text-fg"
          onclick={() => (prompt = null)}
        >
          Cancel
        </button>
        <button
          type="submit"
          class="rounded-full bg-accent px-5 py-2 text-sm font-medium text-accent-fg transition hover:opacity-90 disabled:opacity-50"
          disabled={!prompt.value.trim()}
        >
          {prompt.kind === 'mkdir' ? 'Create' : 'Rename'}
        </button>
      </footer>
    </form>
  </Modal>
{/if}

{#if active && overwrite}
  <Modal label="Replace existing items" onClose={() => (overwrite = null)}>
    <div class="space-y-3 px-5 py-4">
      <h2 class="text-sm font-semibold">Replace existing items</h2>
      <p class="text-sm text-muted">
        {overwrite.count} item(s) already exist in <span class="font-mono">{overwrite.dir}</span>.
        Folders are merged and files with the same name are replaced.
      </p>
      <div class="flex justify-end gap-2 pt-1">
        <Button variant="ghost" onclick={() => (overwrite = null)}>Cancel</Button>
        <Button variant="primary" onclick={replace}>Replace</Button>
      </div>
    </div>
  </Modal>
{/if}

{#if active && view?.preview}
  <Modal label="File preview" onClose={closePreview}>
    <header class="border-b border-default px-5 py-3.5">
      <h2 class="truncate font-mono text-xs text-muted" title={view.preview.path}>
        {view.preview.path}
      </h2>
    </header>
    <div class="min-h-0 flex-1 overflow-auto px-5 py-4">
      {#if view.preview.content.length === 0}
        <p class="text-sm text-faint">Empty file.</p>
      {:else}
        <pre class="select-text whitespace-pre-wrap break-words font-mono text-xs text-fg">{view.preview
            .content}</pre>
      {/if}
    </div>
    <footer class="flex justify-end border-t border-default px-5 py-3">
      <button
        type="button"
        class="rounded-full px-4 py-2 text-sm text-muted transition hover:bg-surface-inset hover:text-fg"
        onclick={closePreview}
      >
        Close
      </button>
    </footer>
  </Modal>
{/if}
