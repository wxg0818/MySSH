<script lang="ts">
  // A live SFTP tab (tech-gui.md §3.2). One instance per SFTP session, kept mounted for
  // the session's life — hidden, not destroyed, when another entity is active — so pane
  // state survives tab switches. Opens the session on mount, drives both panes via the
  // sftp_* commands, and reads its per-session state from the sftp store (fed by the
  // `sftp-*` events, §3.4). Local browsing uses list_local_dir (returns directly);
  // remote uses sftp_list (arrives as an event). Semantic tokens only (§5.1).
  import { onMount, onDestroy, tick } from 'svelte';
  import { get } from 'svelte/store';
  import { downloadDir, homeDir } from '@tauri-apps/api/path';
  import { getCurrentWebview } from '@tauri-apps/api/webview';
  import { open as openFileDialog } from '@tauri-apps/plugin-dialog';
  import { Button, Icon } from '$lib/theme';
  import { dialogs } from '$lib/stores/dialogs';
  import { matchesShortcut, shortcutLabels } from '$lib/stores/shortcuts';
  import Modal from '$lib/components/Modal.svelte';
  import Select from '$lib/components/Select.svelte';
  import HostResources from './HostResources.svelte';
  import SftpPane from './SftpPane.svelte';
  import FileEditorModal from './FileEditorModal.svelte';
  import FileSearchBar from '$lib/components/FileSearchBar.svelte';
  import { isLikelyTextFile } from './sftpPaneHelpers';
  import { applySearchMarksToHtml, findExactMatches } from './fileSearch';
  import SftpDeleteConfirm from './SftpDeleteConfirm.svelte';
  import { DEFAULT_PANEL_WIDTH } from './sftpPanel';
  import { isEditableFile } from './fileTypeIcon';
  import type { EditableFileVersionDto, FileEntryDto } from '$lib/bindings';
  import { sessions, type Session } from '$lib/stores/sessions';
  import { observeHostKeyChange, openHostKeyDialog } from '$lib/stores/hostKeyChanges';
  import {
    sftp,
    markedEntries,
    dragPayload,
    clashCount,
    repeatedName,
    rootOf,
    baseName,
    formatBytes,
    formatDate,
    isPlainName,
    CANCELLED,
    type PaneSide
  } from '$lib/stores/sftp';
  import { transferHistory, type TransferRecord } from '$lib/stores/transferHistory';
  import { defaultDownloadDir, directDownload, syncTerminalCwd } from '$lib/stores/settings';
  import { lastError } from '$lib/stores/notifications';
  import { maskText } from '$lib/stores/streamer';
  import { dropPoint, isMac, isWindows } from '$lib/platform';
  import { language } from '$lib/stores/language';
  import { highlightPreview, LANGUAGE_LABELS } from './previewHighlight';
  import { contentFullscreen } from '$lib/stores/ui';
  import {
    sftpOpen,
    SftpOpenError,
    sftpList,
    sftpExistingPaths,
    sftpClose,
    sftpUpload,
    sftpDownload,
    sftpMkdir,
    sftpRename,
    sftpDelete,
    sftpPreview,
    sftpReadFile,
    sftpWriteFile,
    sftpCancel,
    sftpCancelTransfer,
    sftpPauseTransfer,
    sftpResumeTransfer,
    listLocalDir,
    listLocalRoots,
    previewLocalFile,
    readLocalFile,
    writeLocalFile
  } from '$lib/ipc/commands';

  let {
    session,
    active,
    compact = false,
    docked = false,
    dragging = false,
    panelWidth = DEFAULT_PANEL_WIDTH,
    liftToTop = false,
    revealed = true,
    onRequestClose
  }: {
    session: Session;
    active: boolean;
    /** Render only the remote directory as the terminal's right-side panel. */
    compact?: boolean;
    /** Docked beside the active terminal: stays mounted when collapsed so it can
     *  morph in-place from/to the right-edge micro-handle and keep scroll state. */
    docked?: boolean;
    /** True while dragging the SFTP divider (disables morph transitions). */
    dragging?: boolean;
    /** Width percentage of the right-hand directory panel. */
    panelWidth?: number;
    /** Extend the compact panel over the connection bar so it starts at the window top. */
    liftToTop?: boolean;
    /** Only meaningful when `compact` (the docked side panel paired with a
     *  terminal, 2026-12-04 follow-up): whether the real content (host
     *  resources + file listing) may be shown yet, as opposed to the same
     *  "settingUp" placeholder already used while this panel's own SFTP
     *  connection is still negotiating. Lets +page.svelte hold the panel open
     *  (not collapsed/closed-looking) for the whole connecting phase while
     *  still keeping its real content in sync with the paired terminal's own
     *  reveal — both become usable at the same moment instead of this panel
     *  finishing first. Always `true` outside the docked pairing (default),
     *  where no terminal exists to sync with. */
    revealed?: boolean;
    /** Invoked when Escape is pressed inside the docked panel to collapse it. */
    onRequestClose?: () => void;
  } = $props();

  // User-facing strings, following $language (2026-12-02 follow-up — the user
  // flagged that this file's context menu and dialogs stayed in English with
  // the interface set to Chinese, and asked for it to follow "the global"
  // setting, meaning the same `$language` store Settings.svelte already reads,
  // not a separate per-component toggle). Same shape as Settings.svelte's own
  // COPY/`copy` pattern. Scoped to the context menu and the dialogs it opens
  // (mkdir/rename, overwrite, preview) plus the connecting/error states right
  // above them — SftpPane.svelte's own internal strings (column headers,
  // breadcrumbs, empty-state copy) are a separate file/surface and are left
  // for a follow-up if wanted.
  const COPY = {
    en: {
      open: 'Open',
      onlineView: 'Online view',
      onlineEdit: 'Edit online',
      upload: 'Upload',
      download: 'Download',
      newFolder: 'New folder',
      rename: 'Rename',
      delete: 'Delete',
      local: 'Local',
      fileManager: 'File manager',
      switchDrive: 'Switch drive',
      localDrive: 'Local drive',
      drive: 'Drive',
      refresh: 'Refresh',
      refreshLocal: 'Refresh local',
      refreshRemote: 'Refresh remote',
      preparing: 'Preparing',
      uploading: 'Uploading',
      downloading: 'Downloading',
      uploaded: 'Uploaded',
      downloaded: 'Downloaded',
      cancelTransfer: 'Cancel transfer',
      cancel: 'Cancel',
      create: 'Create',
      renameTo: (name: string) => `Rename ${name}`,
      folderName: 'Folder name',
      newName: 'New name',
      replaceExisting: 'Replace existing items',
      // Split around the `<span class="font-mono">{dir}</span>` the template already
      // renders, since English puts the count before the directory and Chinese puts
      // it after — a single interpolated template string can't flip word order, but
      // two language-specific halves either side of the same unchanged `dir` span can.
      replaceParts: (count: number): { before: string; after: string } => ({
        before: `${count} item(s) already exist in `,
        after: '. Folders are merged and files with the same name are replaced.'
      }),
      replace: 'Replace',
      sftpUnavailable: (host: string) => `SFTP unavailable on ${host}`,
      settingUp: (host: string) => `Setting up the file panel for ${host}…`,
      filePreview: 'File preview',
      fileEditor: 'Online editor',
      loadingFile: 'Loading file…',
      unsaved: 'Unsaved',
      saveHint: '⌘S / Ctrl+S to save',
      save: 'Save',
      saving: 'Saving…',
      emptyFile: 'Empty file.',
      close: 'Close',
      deleteConfirm: {
        title: 'Delete from the server?',
        bodyOne: { before: 'This deletes ', middle: ' → ', after: '. It cannot be undone.' },
        body: (count: number) => ({
          before: `This deletes ${count} items from `,
          after: '. It cannot be undone.'
        }),
        more: (count: number) => `and ${count} more`,
        folderNote: 'Only empty folders can be deleted; a folder with files in it will fail.',
        cancel: 'Cancel',
        confirm: 'Delete',
        close: 'Close'
      }
    },
    zh: {
      open: '打开',
      onlineView: '在线预览',
      onlineEdit: '在线编辑',
      upload: '上传',
      download: '下载',
      newFolder: '新建文件夹',
      rename: '重命名',
      delete: '删除',
      local: '本地',
      fileManager: '文件管理器',
      switchDrive: '切换磁盘',
      localDrive: '本地磁盘',
      drive: '磁盘',
      refresh: '刷新',
      refreshLocal: '刷新本地',
      refreshRemote: '刷新远程',
      preparing: '准备中',
      uploading: '上传中',
      downloading: '下载中',
      uploaded: '上传完成',
      downloaded: '下载完成',
      cancelTransfer: '取消传输',
      cancel: '取消',
      create: '创建',
      renameTo: (name: string) => `重命名 ${name}`,
      folderName: '文件夹名称',
      newName: '新名称',
      replaceExisting: '替换已存在的项目',
      replaceParts: (count: number): { before: string; after: string } => ({
        before: '',
        after: `中已存在 ${count} 个同名项目，文件夹会被合并，同名文件会被替换。`
      }),
      replace: '替换',
      sftpUnavailable: (host: string) => `${host} 不支持 SFTP`,
      settingUp: (host: string) => `正在为 ${host} 准备文件面板…`,
      filePreview: '文件预览',
      fileEditor: '在线编辑',
      loadingFile: '正在读取文件…',
      unsaved: '未保存',
      saveHint: '⌘S / Ctrl+S 保存',
      save: '保存',
      saving: '保存中…',
      emptyFile: '空文件。',
      close: '关闭',
      deleteConfirm: {
        title: '确认删除远程文件',
        bodyOne: { before: '将从 ', middle: ' 删除 ', after: '，此操作无法撤销。' },
        body: (count: number) => ({ before: '将从 ', after: ` 删除以下 ${count} 项，此操作无法撤销。` }),
        more: (count: number) => `等另外 ${count} 项`,
        folderNote: '只能删除空文件夹，包含文件的文件夹会删除失败。',
        cancel: '取消',
        confirm: '删除',
        close: '关闭'
      }
    }
  } as const;
  const copy = $derived($language === 'zh-CN' ? COPY.zh : COPY.en);

  let backendId = $state<number | undefined>(undefined);
  let openError = $state<string | undefined>(undefined);
  let openGen = 0;
  let lastRetryVersion = $state(0);
  let lastSyncedCwdVersion = 0;
  let destroyed = false;

  const pairedTerminal = $derived(
    compact && session.pairedTo != null
      ? $sessions.find((s) => s.id === session.pairedTo && s.kind === 'terminal')
      : undefined
  );
  let mirrored: string | undefined;
  let choosingUpload = false;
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
    | 'edit'
    | 'upload'
    | 'download'
    | 'mkdir'
    | 'rename'
    | 'delete';
  let binaryInfo = $state<{ side: PaneSide; entry: FileEntryDto } | null>(null);
  let editor = $state<{
    side: PaneSide;
    path: string;
    content: string;
    version: EditableFileVersionDto | null;
    loading: boolean;
    loaded: boolean;
    saving: boolean;
    conflict: boolean;
    error: string | null;
  } | null>(null);
  let editorGeneration = 0;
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

  // Preview, rendered per the file's own format (2026-12-02: "预览能否按照原文件格式进行
  // 预览，比如 yml 文件就按照 yml 文件格式展开" — syntax highlighting instead of a flat
  // text dump). `highlightPreview` pre-escapes everything itself and only ever wraps
  // text in a hardcoded, fixed `tok-*` class (previewHighlight.ts's own module
  // comment spells out why that makes the `{@html}` below safe); its styling lives
  // in this component's own style block at the bottom of this file (the "style"
  // element, `:global(.tok-*)` selectors) — since `{@html}`
  // content bypasses Svelte's scoped-style hashing).
  const rendered = $derived(view?.preview ? highlightPreview(view.preview.path, view.preview.content) : null);
  let previewSearchOpen = $state(false);
  let previewSearchQuery = $state('');
  let previewMatchIndex = $state(0);
  let previewSearchInput: HTMLInputElement | undefined;
  let previewBodyEl = $state<HTMLDivElement>();

  const previewMatches = $derived(
    previewSearchOpen && previewSearchQuery && view?.preview
      ? findExactMatches(view.preview.content, previewSearchQuery)
      : []
  );
  const clampedPreviewMatchIndex = $derived(
    previewMatches.length === 0 ? 0 : Math.min(previewMatchIndex, previewMatches.length - 1)
  );
  const previewMarkedHtml = $derived(
    rendered
      ? previewSearchOpen && previewSearchQuery && previewMatches.length > 0
        ? applySearchMarksToHtml(rendered.html, previewMatches, clampedPreviewMatchIndex)
        : rendered.html
      : ''
  );
  const previewLoadedBytes = $derived(
    view?.preview ? new TextEncoder().encode(view.preview.content).length : 0
  );
  const previewTruncated = $derived(
    Boolean(view?.preview && view.preview.size > 0 && previewLoadedBytes < view.preview.size)
  );

  function scrollPreviewToMatch(idx: number): void {
    const el = previewBodyEl?.querySelector(`[data-match-idx="${idx}"]`);
    if (el instanceof HTMLElement) {
      el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
  }

  $effect(() => {
    void previewSearchQuery;
    previewMatchIndex = 0;
    if (previewSearchOpen && previewMatches.length > 0) {
      void tick().then(() => scrollPreviewToMatch(0));
    }
  });

  function openPreviewSearch(): void {
    previewSearchOpen = true;
    void tick().then(() => {
      previewSearchInput?.focus();
      previewSearchInput?.select();
    });
  }

  function closePreviewSearch(): void {
    previewSearchOpen = false;
    previewSearchQuery = '';
    previewMatchIndex = 0;
  }

  function stepPreviewMatch(dir: -1 | 1): void {
    if (previewMatches.length === 0) return;
    previewMatchIndex = (clampedPreviewMatchIndex + dir + previewMatches.length) % previewMatches.length;
    void tick().then(() => scrollPreviewToMatch(previewMatchIndex));
  }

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

  async function openSftp(): Promise<void> {
    const gen = ++openGen;
    openError = undefined;
    sessions.setHostKey(session.id, undefined);
    sessions.setStatus(session.id, 'connecting');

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
      if (destroyed || gen !== openGen) return;
      if (err instanceof SftpOpenError && err.hostKey) {
        openError = err.message;
        sessions.setHostKey(session.id, err.hostKey);
        sessions.setStatus(session.id, 'failed');
        observeHostKeyChange(
          err.hostKey,
          { kind: 'sftp', sessionId: session.id, hostName: session.hostName },
          { autoOpen: active && !compact }
        );
        return;
      }
      const message = errMsg(err);
      openError = message;
      const unsupported = message.includes('SFTP_UNSUPPORTED');
      sessions.setStatus(session.id, unsupported ? 'unsupported' : 'failed');
      return;
    }

    if (destroyed || gen !== openGen) {
      void sftpClose(id).catch(() => {});
      return;
    }
    if (backendId != null) transferHistory.unbindBackend(backendId);
    backendId = id;
    transferHistory.bindBackend(id, session.id);
    sftp.open(id, session.hostName);
    sftp.setStatus(id, 'connected');
    void loadRoots();
    void refreshLocal(home);
    if ($syncTerminalCwd && compact && active && pairedTerminal?.terminalCwd) {
      lastSyncedCwdVersion = pairedTerminal.terminalCwdVersion ?? 0;
      refreshRemote(pairedTerminal.terminalCwd);
    } else {
      refreshRemote('/');
    }
  }

  onMount(() => {
    lastRetryVersion = session.sftpRetryVersion ?? 0;
    transferHistory.registerRetryHandler(session.id, retryTransferRecord);
    transferHistory.registerCancelHandler(session.id, cancelTransferRecord);
    transferHistory.registerPauseHandler(session.id, pauseTransferRecord);
    transferHistory.registerResumeHandler(session.id, resumeTransferRecord);
    transferHistory.registerNavigateRemoteHandler(session.id, (dir) => {
      navigateToPath('remote', dir);
    });
    void openSftp();
  });

  $effect(() => {
    const ver = session.sftpRetryVersion ?? 0;
    if (ver > lastRetryVersion) {
      lastRetryVersion = ver;
      void openSftp();
    }
  });

  // Sync paired terminal CWD -> SFTP remote directory ONLY when the setting is enabled
  // and this side panel is expanded (`active === true`). When collapsed/hidden, terminal
  // `cd` events are not mirrored; once re-expanded, any newer `terminalCwdVersion`
  // catches up immediately.
  $effect(() => {
    if (!$syncTerminalCwd || !compact || !active || backendId == null || view?.status !== 'connected') {
      return;
    }
    const cwd = pairedTerminal?.terminalCwd;
    const version = pairedTerminal?.terminalCwdVersion ?? 0;
    if (!cwd || version <= lastSyncedCwdVersion) return;
    lastSyncedCwdVersion = version;
    if (view.remote.path !== cwd) {
      refreshRemote(cwd);
    }
  });

  onDestroy(() => {
    destroyed = true;
    transferHistory.removeSession(session.id);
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
    sftp.beginPreview(id, side, entry.path, entry.size);
    if (side === 'local') {
      try {
        const content = await previewLocalFile(entry.path);
        sftp.setPreview(id, { side, path: entry.path, content });
      } catch (err) {
        lastError.set(errMsg(err));
      }
    } else {
      void sftpPreview(id, entry.path).catch((err) => lastError.set(errMsg(err)));
    }
  }

  function handleDoubleClick(side: PaneSide, entry: FileEntryDto): void {
    if (entry.isDir) {
      navigate(side, entry);
      return;
    }
    if (isLikelyTextFile(entry.name)) {
      void openEditor(side, entry.path);
    } else {
      binaryInfo = { side, entry };
    }
  }

  async function openEditor(side: PaneSide, path: string): Promise<void> {
    const id = backendId;
    if (id == null) return;
    closePreview();
    const generation = ++editorGeneration;
    editor = {
      side,
      path,
      content: '',
      version: null,
      loading: true,
      loaded: false,
      saving: false,
      conflict: false,
      error: null
    };
    try {
      const file =
        side === 'local' ? await readLocalFile(path) : await sftpReadFile(id, path);
      if (destroyed || generation !== editorGeneration || !editor) return;
      editor = {
        ...editor,
        content: file.content,
        version: file.version,
        loading: false,
        loaded: true,
        conflict: false,
        error: null
      };
    } catch (err) {
      if (destroyed || generation !== editorGeneration || !editor) return;
      editor = {
        ...editor,
        loading: false,
        loaded: false,
        conflict: false,
        error: errMsg(err)
      };
    }
  }

  async function saveEditor(nextContent: string, force = false): Promise<void> {
    const id = backendId;
    const current = editor;
    if (id == null || !current || current.loading || !current.loaded || current.saving) return;
    const generation = editorGeneration;
    editor = { ...current, saving: true, conflict: false, error: null };
    try {
      const expectedVersion = force ? null : current.version;
      const outcome =
        current.side === 'local'
          ? await writeLocalFile(current.path, nextContent, expectedVersion)
          : await sftpWriteFile(id, current.path, nextContent, expectedVersion);
      if (destroyed || generation !== editorGeneration || !editor) return;
      if (outcome.conflict) {
        editor = {
          ...editor,
          saving: false,
          conflict: true,
          error: null
        };
        return;
      }
      editor = null;
      if (view) {
        if (current.side === 'local') void refreshLocal(view.local.path);
        else refreshRemote(view.remote.path);
      }
    } catch (err) {
      if (destroyed || generation !== editorGeneration || !editor) return;
      editor = {
        ...editor,
        saving: false,
        conflict: false,
        error: errMsg(err)
      };
    }
  }

  function closeEditor(): void {
    editorGeneration += 1;
    editor = null;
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

  // Stops the running transfer and drops the queued ones (used by the banner's
  // session-wide stop button); a transfer started afterwards still runs.
  function cancelTransfers(): void {
    const id = backendId;
    if (id == null) return;
    outbox = outbox.filter((op) => !op.transfer);
    void sftpCancel(id).catch((err) => lastError.set(errMsg(err)));
  }

  // Cancels only the targeted transfer without dropping other queued transfers in `outbox`.
  function cancelTransferRecord(record: TransferRecord): void {
    const id = backendId;
    if (id == null) return;
    if (record.transferId != null) {
      void sftpCancelTransfer(id, record.transferId).catch((err) => lastError.set(errMsg(err)));
    } else {
      void sftpCancel(id).catch((err) => lastError.set(errMsg(err)));
    }
  }

  function pauseTransferRecord(record: TransferRecord): void {
    const id = backendId;
    if (id == null || record.transferId == null) return;
    transferHistory.markPaused(session.id, record.id);
    void sftpPauseTransfer(id, record.transferId).catch((err) => lastError.set(errMsg(err)));
  }

  function resumeTransferRecord(record: TransferRecord): void {
    const id = backendId;
    if (id == null || record.transferId == null) return;
    transferHistory.markResumed(session.id, record.id);
    void sftpResumeTransfer(id, record.transferId).catch((err) => lastError.set(errMsg(err)));
  }

  // A transfer held back until the user agrees to replace what is there.
  let overwrite = $state<{ count: number; dir: string; run: () => void } | null>(null);
  // Remote entries waiting on the delete confirmation; nothing is sent until it is given.
  let pendingDelete = $state<FileEntryDto[] | null>(null);

  function confirmDelete(): void {
    const entries = pendingDelete;
    pendingDelete = null;
    if (entries?.length) remove(entries);
  }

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
  // passes that folder instead. Checks live existence on the server first so files
  // renamed/deleted in the terminal or externally never trigger stale overwrite prompts.
  function upload(files: Array<Pick<FileEntryDto, 'name' | 'path'>>, dir = view?.remote.path): void {
    const id = backendId;
    if (id == null || !view || dir == null || files.length === 0) return;
    const names = files.map((file) => file.name);
    const twice = repeatedName(names, false);
    if (twice) {
      lastError.set(`Two of the items would both be '${twice}' in ${dir}.`);
      return;
    }

    const startUpload = (): void =>
      enqueue(
        files.map((file) => () => {
          const remotePath = joinRemote(dir, file.name);
          sftp.pushOp(id, { kind: 'upload', name: file.name, refresh: 'remote' });
          const recordId = transferHistory.startRecord(session.id, {
            kind: 'upload',
            name: file.name,
            localPath: file.path,
            remotePath
          });
          void sftpUpload(id, file.path, remotePath)
            .then((tid) => transferHistory.attachTransferId(session.id, recordId, tid))
            .catch(onDispatchError(id));
        }),
        true
      );

    const remotePaths = files.map((file) => joinRemote(dir, file.name));
    void sftpExistingPaths(id, remotePaths)
      .then((existing) => {
        if (destroyed || backendId !== id) return;
        const liveCount = existing.length;
        // If our cached listing disagrees with the server (e.g. file renamed in terminal),
        // silently refresh the remote directory so the pane catches up.
        if (view?.remote.path === dir && !view.remote.loading) {
          const cachedCount = clashCount(names, view.remote.entries, false);
          if (cachedCount !== liveCount) {
            refreshRemote(dir);
          }
        }
        if (liveCount > 0) overwrite = { count: liveCount, dir, run: startUpload };
        else startUpload();
      })
      .catch(() => {
        if (destroyed || backendId !== id) return;
        unlessClashing('remote', names, dir, startUpload);
      });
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
            const localPath = joinLocal(dir, file.name);
            sftp.pushOp(id, { kind: 'download', name: file.name, refresh: 'local' });
            const recordId = transferHistory.startRecord(session.id, {
              kind: 'download',
              name: file.name,
              localPath,
              remotePath: file.path
            });
            void sftpDownload(id, localPath, file.path)
              .then((tid) => transferHistory.attachTransferId(session.id, recordId, tid))
              .catch(onDispatchError(id));
          }),
          true
        ),
      destinationEntries
    );
  }

  function retryTransferRecord(record: TransferRecord): void {
    const id = backendId;
    if (id == null || !view || view.status !== 'connected') return;
    if (record.kind === 'upload') {
      enqueue(
        [
          () => {
            sftp.pushOp(id, { kind: 'upload', name: record.name, refresh: 'remote' });
            const recordId = transferHistory.startRecord(session.id, {
              kind: 'upload',
              name: record.name,
              localPath: record.localPath,
              remotePath: record.remotePath,
              reuseId: record.id
            });
            void sftpUpload(id, record.localPath, record.remotePath)
              .then((tid) => transferHistory.attachTransferId(session.id, recordId, tid))
              .catch(onDispatchError(id));
          }
        ],
        true
      );
    } else {
      enqueue(
        [
          () => {
            sftp.pushOp(id, { kind: 'download', name: record.name, refresh: 'local' });
            const recordId = transferHistory.startRecord(session.id, {
              kind: 'download',
              name: record.name,
              localPath: record.localPath,
              remotePath: record.remotePath,
              reuseId: record.id
            });
            void sftpDownload(id, record.localPath, record.remotePath)
              .then((tid) => transferHistory.attachTransferId(session.id, recordId, tid))
              .catch(onDispatchError(id));
          }
        ],
        true
      );
    }
  }

  async function resolveDefaultDownloadDir(): Promise<string> {
    const configured = get(defaultDownloadDir).trim();
    if (configured) return configured;
    try {
      const osDownloads = await downloadDir();
      if (osDownloads) return osDownloads;
    } catch {
      // Fallback below when OS downloads directory is unavailable.
    }
    try {
      const home = await homeDir();
      if (home) return home;
    } catch {
      // Fallback to current local pane directory.
    }
    return view?.local.path || '/';
  }

  // A context-menu or preview download uses the configured default download folder
  // directly when `directDownload` is enabled (falling back to a folder picker if the
  // configured folder is missing/unreadable), or opens the folder picker seeded there.
  async function chooseDownload(files: FileEntryDto[]): Promise<void> {
    const id = backendId;
    if (!active || destroyed || id == null || !view || choosingDownload || files.length === 0) return;
    const generation = ++downloadSelectionGeneration;
    const stillActive = () =>
      active && !destroyed && backendId === id && generation === downloadSelectionGeneration;
    choosingDownload = true;
    try {
      const defaultPath = await resolveDefaultDownloadDir();
      if (!stillActive()) return;

      if (get(directDownload)) {
        try {
          const entries = await listLocalDir(defaultPath);
          if (stillActive()) download(files, defaultPath, entries);
          return;
        } catch (err) {
          if (!stillActive()) return;
          lastError.set(`默认下载目录不可用（${defaultPath}），请重新选择目录：${errMsg(err)}`);
        }
      }

      const directory = await openFileDialog({
        title: '选择下载目录',
        directory: true,
        multiple: false,
        recursive: true,
        defaultPath: defaultPath || view.local.path || undefined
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
      pendingDelete = null;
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
        if (!active || !view || get(dialogs).length > 0) {
          osDrop = null;
          return;
        }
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
    if (!active || destroyed || id == null || dir == null || choosingUpload) return;
    choosingUpload = true;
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
    } finally {
      choosingUpload = false;
    }
  }

  function onTopHeaderMouseDown(e: MouseEvent): void {
    if (!compact || !active || !liftToTop) return;
    if (e.button !== 0 || e.detail > 1 || e.target !== e.currentTarget) return;
    void startWindowDragging();
  }

  function onTopHeaderDoubleClick(e: MouseEvent): void {
    if (!compact || !active || !liftToTop || e.target !== e.currentTarget) return;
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
    const menuHeight = 360;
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
      case 'edit':
        if (menu.entry && !menu.entry.isDir) void openEditor(menu.side, menu.entry.path);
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
        // Asked first: a server-side delete has no undo.
        if (menu.side === 'remote' && menu.files.length) pendingDelete = menu.files;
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
      const to = joinRemote(dir, value);
      enqueue([
        () => {
          sftp.pushOp(id, {
            kind: 'rename',
            refresh: 'remote',
            rename: { from, to, newName: value }
          });
          void sftpRename(id, from, to).catch(onDispatchError(id));
        }
      ]);
    }
    prompt = null;
  }

  function closePreview(): void {
    closePreviewSearch();
    if (backendId != null) sftp.clearPreview(backendId);
  }

  const toolBtn =
    'inline-flex items-center gap-1 rounded-full border border-default px-2 py-1 text-xs ' +
    'font-medium text-muted transition hover:border-primary-border hover:bg-primary-soft hover:text-primary ' +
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
  <!-- Explicit `pointer-events-auto` mirrors `<div bind:this={root}>` below:
       when docked beside a terminal, +page.svelte's full-bleed wrapper sets
       `pointer-events-none` so clicks on the terminal area fall through, and
       because this menu is a sibling of `root` it otherwise inherits
       `pointer-events: none` and every right-click action becomes unclickable. -->
  <div
    bind:this={contextMenuElement}
    role="menu"
    aria-label="File actions"
    tabindex="-1"
    class="pointer-events-auto fixed z-[60] min-w-44 rounded-xl border border-default bg-surface p-1.5 shadow-soft"
    style="left: {menu.x}px; top: {menu.y}px"
    onclick={(e) => e.stopPropagation()}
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
        {copy.open}
      </button>
    {:else if menu.entry}
      <button
        type="button"
        role="menuitem"
        class="{contextItem}"
        onclick={() => runContextAction('preview')}
      >
        <Icon name="eye" size={14} />
        {copy.onlineView}
      </button>
      {#if menu.files.length <= 1 && isEditableFile(menu.entry.name, false, menu.entry.size)}
        <button
          type="button"
          role="menuitem"
          class="{contextItem}"
          onclick={() => runContextAction('edit')}
        >
          <Icon name="fileEdit" size={14} />
          {copy.onlineEdit}
        </button>
      {/if}
    {/if}
    {#if menu.side === 'local' && menu.entry}
      <div class="my-1.5 h-0 border-t border-default"></div>
      <button
        type="button"
        role="menuitem"
        class="{contextItem}"
        onclick={() => runContextAction('upload')}
      >
        <Icon name="upload" size={14} />
        {copy.upload}
      </button>
    {:else if menu.side === 'remote'}
      {#if menu.entry}
        <div class="my-1.5 h-0 border-t border-default"></div>
        <button
          type="button"
          role="menuitem"
          class="{contextItem}"
          onclick={() => runContextAction('download')}
        >
          <Icon name="download" size={14} />
          {copy.download}
        </button>
        <div class="my-1.5 h-0 border-t border-default"></div>
      {/if}
      {#if menu.entry && menu.files.length === 1}
        <button
          type="button"
          role="menuitem"
          class="{contextItem}"
          onclick={() => runContextAction('rename')}
        >
          <Icon name="edit" size={14} />
          {copy.rename}
        </button>
      {/if}
      <button
        type="button"
        role="menuitem"
        class="{contextItem}"
        onclick={() => runContextAction('mkdir')}
      >
        <Icon name="plus" size={14} />
        {copy.newFolder}
      </button>
      {#if menu.entry}
        <div class="my-1.5 h-0 border-t border-default"></div>
        <button
          type="button"
          role="menuitem"
          class="{contextItem} text-status-crit hover:text-status-crit"
          onclick={() => runContextAction('delete')}
        >
          <Icon name="trash" size={14} />
          {copy.delete}
        </button>
      {/if}
    {/if}
  </div>
{/if}

<!-- bg-surface fills the panel from the top edge. The select-none while dragging
     keeps the drag from selecting text. `pointer-events-auto` below is explicit,
     not assumed (2026-12-02, "终端空白处点击后无法输入" layering fix):
     +page.svelte's wrapper around a docked SFTP panel now sets
     `pointer-events-none` on itself so clicks on the terminal's own 78% fall
     through to the terminal below it (sftpPanel.ts's
     `dockedSftpWrapperBlocksPointerEvents`) -- `pointer-events: none` is
     inherited, so without this explicit override this panel's own, correctly
     bounded right-hand strip would have gone unclickable right along with it. -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
  bind:this={root}
  class="absolute inset-0 flex flex-col bg-surface
    {docked ? 'sftp-docked-shell' : ''}
    {docked && !active ? 'pointer-events-none' : 'pointer-events-auto'}
    {(compact && active) || docked ? 'left-auto right-0 border-l border-default' : ''}
    {((compact && active) || docked) && liftToTop ? 'z-40' : ''}
    {!active && !docked ? 'hidden' : ''} {drag ? 'cursor-grabbing select-none' : ''}"
  data-open={docked ? (active ? 'true' : 'false') : undefined}
  data-dragging={docked && dragging ? 'true' : undefined}
  inert={docked && !active ? true : undefined}
  aria-hidden={docked && !active ? 'true' : undefined}
  style:width={(compact && active) || docked ? `${panelWidth}%` : undefined}
  style:top={((compact && active) || docked) && liftToTop ? 'calc(-1 * var(--sessionbar-h))' : undefined}
  style:bottom={((compact && active) || docked) && liftToTop ? 'auto' : undefined}
  style:height={((compact && active) || docked) && liftToTop ? 'calc(100% + var(--sessionbar-h))' : undefined}
  onkeydown={(e) => {
    if (
      docked &&
      active &&
      e.key === 'Escape' &&
      !e.defaultPrevented &&
      !prompt &&
      !overwrite &&
      !preview &&
      !binaryInfo &&
      !editor &&
      !pendingDelete &&
      !contextMenu
    ) {
      e.preventDefault();
      onRequestClose?.();
    }
  }}
>
  <div class="flex min-h-0 flex-1 flex-col {docked ? 'sftp-docked-content' : ''}">
  {#if openError}
    <div class="flex flex-1 flex-col items-center justify-center gap-3 p-10 text-center">
      <Icon name="sftp" size={28} />
      <p class="font-medium">{copy.sftpUnavailable(session.hostName)}</p>
      <p class="max-w-lg break-words font-mono text-xs text-faint">
        {$maskText(openError)}
      </p>
      <div class="mt-1 flex items-center gap-2">
        {#if session.hostKey}
          <Button
            variant="primary"
            type="button"
            onclick={() =>
              openHostKeyDialog(session.hostKey!, {
                kind: 'sftp',
                sessionId: session.id,
                hostName: session.hostName
              })
            }
          >
            核验主机密钥
          </Button>
        {/if}
        <Button variant="ghost" type="button" onclick={() => void openSftp()}>
          {session.hostKey ? '重新检测' : '重试'}
        </Button>
      </div>
    </div>
  {:else if !view || view.status === 'connecting' || (compact && !revealed)}
    <div class="flex flex-1 items-center justify-center p-10 text-center">
      <!-- Its own progress, independent of the paired terminal's connect overlay: this
           panel's SFTP subsystem negotiates separately and can still be settling after
           the terminal is already usable. Say so, or it reads as the whole tab stalled.
           2026-12-04 follow-up: the same placeholder now also covers the opposite
           timing — this panel's OWN connection already finished (`view` exists and
           isn't 'connecting') but the paired terminal (`revealed` is false while
           `compact`) hasn't cleared its own overlay yet. Reusing this branch, rather
           than adding a second one, keeps the panel reading as "still getting ready"
           instead of flashing a finished file listing ahead of the terminal next to
           it, then having to repaint once the terminal catches up. -->
      <p class="text-sm text-muted">{copy.settingUp(session.hostName)}</p>
    </div>
  {:else}
    {#if compact && active}
      <!-- Extra top clearance only in zen/全屏模式 (2026-12-02): GlobalFullscreenToggle
           floats above this exact corner, tracking the terminal/SFTP boundary via
           `sidePanelOpen`/`sidePanelWidth` (AppShell.svelte) — but it is still a fixed-
           position overlay, so without reserving room beneath it, that button would sit
           directly on top of the host-info line below (the address/OS text truncating
           further than its own `truncate` CSS already does, because the button's
           opaque surface visually covers part of it). Unneeded outside zen mode, where
           SessionBar's own height already clears this corner. -->
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div
        class="shrink-0 border-b border-default px-3 pb-2 {$contentFullscreen ? 'pt-9' : 'pt-2'}"
        onmousedown={onTopHeaderMouseDown}
        ondblclick={onTopHeaderDoubleClick}
      >
        <HostResources hostName={session.hostName} />
      </div>
    {/if}
    <div class="grid min-h-0 flex-1 {compact ? 'grid-cols-1' : 'grid-cols-2'} divide-x divide-default">
      {#if !compact}
        <SftpPane
        title={copy.local}
        side="local"
        pane={view.local}
        dropActive={drag?.target?.side === 'local'}
        dropDir={drag?.target?.side === 'local' ? drag.target.row : undefined}
        onNavigate={guarded((e) => navigate('local', e))}
        onDoubleClick={guarded((e) => handleDoubleClick('local', e))}
        onPathSubmit={(path) => navigateToPath('local', path)}
        onToggleMark={(p) => toggleMark('local', p)}
        onDragStart={(entry, e) => startPress('local', entry, e)}
        onContextMenu={(entry, e) => openContextMenu('local', entry, e)}
      >
        {#snippet toolbar()}
          {#if roots.length > 1}
            <Select
              bind:value={selectedDrive}
              class={driveSelect}
              aria-label={copy.localDrive}
              title={copy.switchDrive}
              onchange={(e) => switchDrive(e.currentTarget.value)}
            >
              {#if !drive}
                <option value="" disabled>{copy.drive}</option>
              {/if}
              {#each roots as root (root)}
                <option value={root}>{root.replace(/[\\/]$/, '')}</option>
              {/each}
            </Select>
          {/if}
          <button
            type="button"
            class={toolBtn}
            title={copy.refresh}
            aria-label={copy.refreshLocal}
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
        title={compact ? copy.fileManager : session.hostName}
        showTitle={!compact}
        side="remote"
        pane={view.remote}
        {active}
        dropActive={drag?.target?.side === 'remote' || osDrop != null}
        dropDir={drag?.target?.side === 'remote' ? drag.target.row : osDrop?.row}
        dropZone
        onNavigate={guarded((e) => navigate('remote', e))}
        onDoubleClick={guarded((e) => handleDoubleClick('remote', e))}
        onPathSubmit={(path) => navigateToPath('remote', path)}
        onChooseUpload={guarded((directory: boolean) => void chooseUpload(directory))}
        onToggleMark={(p) => toggleMark('remote', p)}
        onDragStart={(entry, e) => startPress('remote', entry, e)}
        onContextMenu={(entry, e) => openContextMenu('remote', entry, e)}
        onBackgroundContextMenu={openDirectoryContextMenu}
      >
        {#snippet pathToolbar()}
          <button
            type="button"
            class={toolBtn}
            title={copy.refresh}
            aria-label={copy.refreshRemote}
            onclick={() => refreshRemote(view.remote.path)}
          >
            <Icon name="refresh" size={13} />
          </button>
        {/snippet}
      </SftpPane>
    </div>

    {#if view.error}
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
</div>

{#if active && prompt}
  <Modal label={prompt.kind === 'mkdir' ? copy.newFolder : copy.rename} onClose={() => (prompt = null)}>
    <form
      onsubmit={(e) => {
        e.preventDefault();
        submitPrompt();
      }}
    >
      <header class="border-b border-default px-5 py-3.5">
        <h2 class="text-sm font-semibold">
          {prompt.kind === 'mkdir' ? copy.newFolder : copy.renameTo(prompt.target?.name ?? '')}
        </h2>
      </header>
      <div class="px-5 py-4">
        <!-- svelte-ignore a11y_autofocus -->
        <input
          autofocus
          bind:value={prompt.value}
          class={field}
          placeholder={prompt.kind === 'mkdir' ? copy.folderName : copy.newName}
          aria-label={prompt.kind === 'mkdir' ? copy.folderName : copy.newName}
        />
      </div>
      <footer class="flex justify-end gap-2 border-t border-default px-5 py-3">
        <button
          type="button"
          class="rounded-full px-4 py-2 text-sm text-muted transition hover:bg-surface-inset hover:text-fg"
          onclick={() => (prompt = null)}
        >
          {copy.cancel}
        </button>
        <button
          type="submit"
          class="rounded-full bg-primary px-5 py-2 text-sm font-medium text-primary-fg transition hover:opacity-90 disabled:opacity-50"
          disabled={!prompt.value.trim()}
        >
          {prompt.kind === 'mkdir' ? copy.create : copy.rename}
        </button>
      </footer>
    </form>
  </Modal>
{/if}

{#if active && overwrite}
  {@const parts = copy.replaceParts(overwrite.count)}
  <Modal label={copy.replaceExisting} onClose={() => (overwrite = null)}>
    <div class="space-y-3 px-5 py-4">
      <h2 class="text-sm font-semibold">{copy.replaceExisting}</h2>
      <p class="text-sm text-muted">
        {parts.before}<span class="font-mono">{overwrite.dir}</span>{parts.after}
      </p>
      <div class="flex justify-end gap-2 pt-1">
        <Button variant="ghost" onclick={() => (overwrite = null)}>{copy.cancel}</Button>
        <Button variant="primary" onclick={replace}>{copy.replace}</Button>
      </div>
    </div>
  </Modal>
{/if}

{#if active && pendingDelete}
  <SftpDeleteConfirm
    hostName={session.hostName}
    entries={pendingDelete}
    copy={copy.deleteConfirm}
    onConfirm={confirmDelete}
    onCancel={() => (pendingDelete = null)}
  />
{/if}

{#if active && view?.preview}
  {@const { path: previewPath, side, size } = view.preview}
  <Modal label={copy.filePreview} size="wide" onClose={closePreview}>
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div
      class="flex min-h-0 flex-1 flex-col"
      onkeydown={(e) => {
        if (matchesShortcut(e, 'editor.find')) {
          e.preventDefault();
          openPreviewSearch();
        }
      }}
    >
      <header class="border-b border-default px-5 py-3.5">
        <div class="flex min-w-0 items-center justify-between gap-3">
          <h2 class="min-w-0 truncate font-mono text-xs text-muted" title={previewPath}>
            {previewPath}
          </h2>
          <div class="flex shrink-0 items-center gap-2">
            {#if view.preview.content.length > 0}
              <button
                type="button"
                class="grid h-6 w-6 place-items-center rounded text-muted transition hover:bg-surface-inset hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus {previewSearchOpen ? 'bg-primary-soft text-primary' : ''}"
                title={$shortcutLabels['editor.find']
                  ? `在文件中查找 (${$shortcutLabels['editor.find']})`
                  : '在文件中查找'}
                aria-label="在文件中查找"
                aria-pressed={previewSearchOpen}
                onclick={() => (previewSearchOpen ? closePreviewSearch() : openPreviewSearch())}
              >
                <Icon name="search" size={13} />
              </button>
            {/if}
            {#if rendered && rendered.language !== 'text'}
              <span class="shrink-0 rounded-full bg-surface-inset px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide text-faint">
                {LANGUAGE_LABELS[rendered.language] ?? rendered.language}
              </span>
            {/if}
          </div>
        </div>
      </header>
      {#if previewSearchOpen}
        <FileSearchBar
          bind:query={previewSearchQuery}
          matchIndex={clampedPreviewMatchIndex}
          matchCount={previewMatches.length}
          onStep={stepPreviewMatch}
          onClose={closePreviewSearch}
          onReady={(el) => (previewSearchInput = el)}
        />
      {/if}
      <div bind:this={previewBodyEl} class="min-h-0 flex-1 overflow-auto px-5 py-4">
        {#if view.preview.content.length === 0}
          <p class="text-sm text-faint">{copy.emptyFile}</p>
        {:else}
          <pre class="select-text whitespace-pre-wrap break-words font-mono text-xs text-fg">{@html previewMarkedHtml}</pre>
          {#if previewTruncated}
            <p class="mt-4 rounded-lg border border-default bg-surface-inset px-3 py-2 text-xs text-muted">
              已展示前 {formatBytes(previewLoadedBytes)}（文件共 {formatBytes(size)}），完整内容请下载或在线编辑查看。
            </p>
          {/if}
        {/if}
      </div>
      <footer class="flex justify-end gap-2 border-t border-default px-5 py-3">
        {#if isEditableFile(previewPath, false, size)}
          <button
            type="button"
            class="inline-flex items-center gap-1.5 rounded-full border border-default px-4 py-2 text-sm text-fg transition hover:bg-surface-inset"
            onclick={() => void openEditor(side, previewPath)}
          >
            <Icon name="fileEdit" size={14} />
            {copy.onlineEdit}
          </button>
        {/if}
        <button
          type="button"
          class="rounded-full px-4 py-2 text-sm text-muted transition hover:bg-surface-inset hover:text-fg"
          onclick={closePreview}
        >
          {copy.close}
        </button>
      </footer>
    </div>
  </Modal>
{/if}

{#if active && binaryInfo}
  {@const info = binaryInfo}
  <Modal label="文件信息" onClose={() => (binaryInfo = null)}>
    <header class="border-b border-default px-5 py-3.5">
      <h2 class="truncate font-mono text-sm font-semibold text-fg" title={info.entry.path}>
        {info.entry.name}
      </h2>
    </header>
    <div class="space-y-2 px-5 py-4 text-xs text-muted">
      <div class="flex justify-between gap-4">
        <span class="text-faint">路径</span>
        <span class="truncate font-mono text-fg">{info.entry.path}</span>
      </div>
      <div class="flex justify-between gap-4">
        <span class="text-faint">大小</span>
        <span class="tabular-nums text-fg">{formatBytes(info.entry.size)}</span>
      </div>
      <div class="flex justify-between gap-4">
        <span class="text-faint">修改时间</span>
        <span class="tabular-nums text-fg">{formatDate(info.entry.modified, true)}</span>
      </div>
      <p class="pt-1 text-faint">该文件为二进制或归档格式，建议下载到本地查看。</p>
    </div>
    <footer class="flex justify-end gap-2 border-t border-default px-5 py-3">
      <Button variant="ghost" onclick={() => (binaryInfo = null)}>{copy.close}</Button>
      {#if info.side === 'remote'}
        <Button
          variant="primary"
          onclick={() => {
            const target = info.entry;
            binaryInfo = null;
            void chooseDownload([target]);
          }}
        >
          {copy.download}
        </Button>
      {/if}
    </footer>
  </Modal>
{/if}

{#if active && editor}
  <FileEditorModal
    path={editor.path}
    content={editor.content}
    loading={editor.loading}
    loaded={editor.loaded}
    saving={editor.saving}
    conflict={editor.conflict}
    error={editor.error}
    copy={{
      title: copy.fileEditor,
      loading: copy.loadingFile,
      unsaved: copy.unsaved,
      saveHint: copy.saveHint,
      cancel: copy.cancel,
      save: copy.save,
      saving: copy.saving,
      close: copy.close
    }}
    onSave={(nextContent, force) => void saveEditor(nextContent, force)}
    onReload={() => {
      if (editor) void openEditor(editor.side, editor.path);
    }}
    onClose={closeEditor}
  />
{/if}

<style>
  /* Preview syntax-highlighting token colors (2026-12-02), reusing only the app's
     existing semantic tokens (no raw hex — same discipline SftpPane.svelte's own
     comment calls out: "Semantic tokens only — no colour literals"). `:global(...)`
     is required here: `{@html}`-injected markup never receives Svelte's scoped-style
     hash, so a plain unprefixed `.tok-comment {}` selector here would silently never
     match anything. */
  :global(.tok-comment) {
    color: var(--text-faint);
    font-style: italic;
  }
  :global(.tok-string) { color: var(--status-ok); }
  :global(.tok-number) { color: var(--status-warn); }
  :global(.tok-bool) { color: var(--status-warn); }
  :global(.tok-keyword) { color: var(--connect-text); font-weight: 600; }
  :global(.tok-tag) { color: var(--connect-text); font-weight: 600; }
  :global(.tok-key) { color: var(--text); font-weight: 600; }
  :global(.tok-attr) { color: var(--status-warn); }
  :global(.tok-punct) { color: var(--text-muted); }
  :global(.file-search-match) {
    background-color: color-mix(in srgb, var(--status-warn) 32%, transparent);
    color: inherit;
    border-radius: 2px;
  }
  :global(.file-search-match-active) {
    background-color: color-mix(in srgb, var(--status-warn) 62%, transparent);
    outline: 1px solid var(--status-warn);
  }

  /* In-place expansion ("原位展开"): blooms directly from the flush right-edge
     7x44 micro-handle into the full docked panel, and collapses back along the
     same path while keeping scroll position intact. */
  .sftp-docked-shell {
    overflow: hidden;
    will-change: clip-path, opacity;
    clip-path: inset(calc(50% - 22px) 0px calc(50% - 22px) calc(100% - 7px) round 9999px 0px 0px 9999px);
    opacity: 0;
    box-shadow: var(--shadow-soft);
    transition:
      clip-path 340ms cubic-bezier(0.4, 0, 0.2, 1),
      opacity 120ms ease-in 220ms;
  }
  .sftp-docked-shell[data-open='true'] {
    clip-path: inset(0px 0px 0px 0px round 0px);
    opacity: 1;
    transition:
      clip-path 420ms cubic-bezier(0.22, 1, 0.36, 1),
      opacity 150ms ease-out;
  }
  .sftp-docked-shell[data-dragging='true'] {
    transition: none;
  }

  .sftp-docked-content {
    opacity: 0;
    transform: translateX(16px) scale(0.985);
    transform-origin: right center;
    will-change: opacity, transform;
    transition:
      opacity 120ms ease-in 0ms,
      transform 120ms ease-in 0ms;
  }
  .sftp-docked-shell[data-open='true'] .sftp-docked-content {
    opacity: 1;
    transform: translateX(0) scale(1);
    transition:
      opacity 270ms ease-out 140ms,
      transform 270ms cubic-bezier(0.22, 1, 0.36, 1) 140ms;
  }
  .sftp-docked-shell[data-dragging='true'] .sftp-docked-content {
    transition: none;
  }

  @media (prefers-reduced-motion: reduce) {
    .sftp-docked-shell,
    .sftp-docked-shell[data-open='true'],
    .sftp-docked-content,
    .sftp-docked-shell[data-open='true'] .sftp-docked-content {
      transition: none;
    }
  }
</style>
