<script lang="ts">
  // Minimal settings (tech-gui.md §4.3): the light/dark theme mirrored from the sidebar
  // (§5.1), the metric auto-refresh interval and the tray (tauri-plugin-store UI prefs),
  // and the update preferences (`check_on_startup`) + a manual update check. Update prefs
  // persist to the shared config via `save_update_config`; the rest are frontend prefs.
  import { onMount } from 'svelte';
  import { get } from 'svelte/store';
  import { downloadDir } from '@tauri-apps/api/path';
  import { open as openFileDialog } from '@tauri-apps/plugin-dialog';
  import type { UpdateConfigDto } from '$lib/bindings';
  import { Surface, Icon } from '$lib/theme';
  import DangerConfirmModal from '$lib/components/DangerConfirmModal.svelte';
  import FluidPillTrack from '$lib/components/FluidPillTrack.svelte';
  import SwitchThumb from '$lib/components/SwitchThumb.svelte';
  import { theme } from '$lib/stores/theme';
  import { language } from '$lib/stores/language';
  import { streamerMode } from '$lib/stores/streamer';
  import { refreshInterval, REFRESH_OPTIONS, maxSplits, MAX_SPLITS_MIN, MAX_SPLITS_MAX, showHiddenFiles, syncTerminalCwd, defaultDownloadDir, directDownload, terminalScrollback, SCROLLBACK_OPTIONS, SCROLLBACK_MIN, SCROLLBACK_MAX, outputHighlight, hiddenAccess, syncSplitOnly, resourceDetailsDefaultOpen, topProcessCount, TOP_PROCESS_MIN, TOP_PROCESS_MAX } from '$lib/stores/settings';
  import { terminalSync } from '$lib/stores/terminalSync';
  import { findGroupContainingSession, listLeaves, paneLayouts } from '$lib/stores/paneLayout';
  import { hiddenHosts } from '$lib/stores/hiddenHosts';
  import WheelPicker from '$lib/components/WheelPicker.svelte';
  import HighlightRules from '$lib/components/HighlightRules.svelte';
  import ShortcutSettings from '$lib/components/ShortcutSettings.svelte';
  import { traySupport, trayBehavior } from '$lib/stores/tray';
  import { confirmQuit } from '$lib/stores/quit';
  import { isMac } from '$lib/platform';
  import { offerUpdate } from '$lib/stores/update';
  import { lastError } from '$lib/stores/notifications';
  import { checkUpdate, loadUpdateConfig, saveUpdateConfig } from '$lib/ipc/commands';
  import { installedVersion } from '$lib/ipc/appInfo';

  const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));
  const formatInterval = (secs: number): string => (secs < 60 ? `${secs}s` : `${secs / 60}m`);

  let updateConfig = $state<UpdateConfigDto | null>(null);
  let version = $state<string | null>(null);
  let systemDownloadDir = $state<string>('');
  let choosingDownloadDir = $state(false);
  type CheckState =
    | { kind: 'idle' }
    | { kind: 'checking' }
    | { kind: 'upToDate' }
    | { kind: 'available'; version: string }
    | { kind: 'error'; message: string };
  let check = $state<CheckState>({ kind: 'idle' });
  // Measured width of a single refresh-interval cell — specifically the
  // currently-selected one — mirrored onto the max-splits wheel picker below.
  // Narrowed from the *whole row's* width (2026-12-02 follow-up #3, explicit
  // correction: "切下画框宽度是仪表盘间隔其中一个单元格的宽度" — the picker should
  // match ONE cell, not the five-button row) to a hidden measuring element
  // sized exactly like one of those buttons (see the template below) — see
  // the template comment there for why it tracks the selected cell specifically.
  const SCROLLBACK_CUSTOM = -1;
  const isPresetScrollback = (lines: number): boolean =>
    (SCROLLBACK_OPTIONS as readonly number[]).includes(lines);

  let refreshCellWidth = $state(0);
  let confirmDisableSplitOnly = $state(false);
  let customScrollbackSelected = $state(false);
  let customScrollbackInput = $state<HTMLInputElement>();

  function isSameSplitGroup(memberIds: ReadonlySet<number>): boolean {
    if (memberIds.size < 2) return false;
    const layouts = get(paneLayouts);
    const firstId = memberIds.values().next().value;
    if (firstId == null) return false;
    const found = findGroupContainingSession(layouts, firstId);
    const layout = found ? layouts.get(found.groupId) : undefined;
    if (!layout) return false;
    const leafIds = new Set(listLeaves(layout.root).map((leaf) => leaf.sessionId));
    for (const id of memberIds) {
      if (!leafIds.has(id)) return false;
    }
    return true;
  }

  function handleToggleSyncSplitOnly(): void {
    if ($syncSplitOnly) {
      confirmDisableSplitOnly = true;
      return;
    }
    syncSplitOnly.set(true);
    const syncState = get(terminalSync);
    if (syncState.phase !== 'idle' && !isSameSplitGroup(syncState.memberIds)) {
      terminalSync.stop();
    }
  }

  function confirmAllowBackgroundSync(): void {
    confirmDisableSplitOnly = false;
    syncSplitOnly.set(false);
  }

  async function chooseDefaultDownloadDir(): Promise<void> {
    if (choosingDownloadDir) return;
    choosingDownloadDir = true;
    try {
      const selected = await openFileDialog({
        title: copy.defaultDownloadDir,
        directory: true,
        multiple: false,
        defaultPath: $defaultDownloadDir || systemDownloadDir || undefined
      });
      if (typeof selected === 'string' && selected.trim()) {
        defaultDownloadDir.set(selected);
      }
    } catch (e) {
      lastError.set(message(e));
    } finally {
      choosingDownloadDir = false;
    }
  }

  onMount(async () => {
    // Not awaited, so the update prefs never wait on it; a failed read leaves the row out.
    installedVersion().then((v) => (version = v), () => {});
    downloadDir().then((dir) => (systemDownloadDir = dir), () => {});
    try {
      updateConfig = await loadUpdateConfig();
    } catch (e) {
      lastError.set(message(e));
    }
  });

  // Persist immediately; revert the optimistic flip if the write fails. Read-modify-write
  // fresh rather than from the mount-time cache: the update banner may have written a
  // `skipVersion` out-of-band, and `save_update_config` replaces the whole [update]
  // section — writing a stale copy would clobber that skip.
  async function toggleCheckOnStartup(): Promise<void> {
    if (!updateConfig) return;
    const previous = updateConfig;
    const desired = !previous.checkOnStartup;
    updateConfig = { ...previous, checkOnStartup: desired };
    try {
      const current = await loadUpdateConfig();
      const next = { ...current, checkOnStartup: desired };
      await saveUpdateConfig(next);
      updateConfig = next;
    } catch (e) {
      updateConfig = previous;
      lastError.set(message(e));
    }
  }

  async function checkNow(): Promise<void> {
    check = { kind: 'checking' };
    try {
      const info = await checkUpdate();
      if (info) {
        offerUpdate(info); // raise the banner too
        check = { kind: 'available', version: info.version };
      } else {
        check = { kind: 'upToDate' };
      }
    } catch (e) {
      check = { kind: 'error', message: message(e) };
    }
  }

  const seg =
    'relative z-10 rounded-lg px-3 py-1.5 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus';
  const segState = (active: boolean): string =>
    active ? 'font-medium text-primary' : 'text-muted hover:text-fg';

  const COPY = {
    en: {
      settings: 'Settings',
      appearance: 'Appearance',
      theme: 'Theme',
      themeHint: 'Mirrors the sidebar toggle.',
      light: 'Light',
      dark: 'Dark',
      language: 'Language',
      interfaceLanguage: 'Interface language',
      languageHint: 'The interface follows the selected language.',
      current: 'Current',
      privacy: 'Privacy',
      sidebar: 'Sidebar',
      hiddenAccess: 'Show "Hidden hosts"',
      hiddenAccessHint: 'When off, the sidebar has no Hidden hosts and host cards cannot hide a host.',
      hiddenAccessKept: (count: number) => `${count} ${count === 1 ? 'host is' : 'hosts are'} still hidden.`,
      streamer: 'Streamer mode',
      streamerHint: 'Mask host addresses with realistic fakes, so real IPs stay off-screen while recording.',
      dashboard: 'Dashboard',
      refresh: 'Auto-refresh interval',
      refreshHint: 'How often the dashboard forces a metric refresh.',
      splitting: 'Terminal panes',
      maxSplits: 'Max splits per tab',
      maxSplitsHint: 'Once a tab reaches this many splits — row or column combined — its split buttons disable automatically.',
      syncSplitOnly: 'Restrict sync input to split panes',
      syncSplitOnlyHint: 'Only allow synchronized input within the current split tab to prevent accidental broadcasts to background tabs. On by default.',
      syncSplitOnlyConfirmBody: 'Turning off the split-pane sync restriction allows keystrokes to be broadcast to hidden background tabs, which may cause irreversible impact on systems or data. Continue?',
      terminal: 'Terminal',
      scrollback: 'Scrollback lines',
      scrollbackHint: 'Maximum history lines kept in each terminal buffer (500 – 100,000). Higher values use more memory; applies immediately.',
      scrollbackCustom: 'Custom',
      outputHighlight: 'Highlight output',
      outputHighlightHint: 'Colours log levels, times, IDs, addresses and errors in plain output. The remote output is not changed, and copies come out as sent.',
    fileBrowser: 'File browser',
      showHiddenFiles: 'Show hidden files',
      showHiddenFilesHint: 'Names starting with a dot (.bashrc, .ssh) in SFTP listings. Off by default.',
      syncTerminalCwd: 'Sync terminal directory with SFTP',
      syncTerminalCwdHint: 'Automatically follow terminal directory changes in the SFTP panel when expanded.',
      defaultDownloadDir: 'Default download folder',
      defaultDownloadDirHint: 'Local folder used when downloading files from SFTP.',
      systemDefaultDir: 'System default',
      chooseFolder: 'Choose',
      resetDefault: 'Reset',
      directDownload: 'Save directly to default folder',
      directDownloadHint: 'Download immediately without prompting for a folder each time. Turn off to ask every time.',
      serverResources: 'Server resources',
      resourceDetailsDefaultOpen: 'Always expand resource details',
      resourceDetailsDefaultOpenHint: 'Expand OS, 1m/5m/15m load averages, and top processes by default when opening the SFTP panel.',
      topProcessCount: 'Top processes shown',
      topProcessCountHint: 'Number of top CPU-consuming processes displayed in resource details (1–6, default 3).',
      shortcuts: 'Keyboard shortcuts',
      window: 'Window',
      minimizeTray: 'Minimize to tray',
      waylandHint: 'Not on Wayland, which never tells an app its window was minimized.',
      minimizeHint: 'Minimizing hides the window; the tray icon brings it back.',
      closeMenu: 'Close to the menu bar',
      closeTray: 'Close to tray',
      closeHint: 'Closing the window keeps MySSH running — terminals, transfers and tunnels stay connected. Quit from the icon.',
      askQuit: 'Ask before quitting',
      askQuitHint: 'When terminals, transfers, tunnels or snippet runs are still open.',
      noTray: 'This desktop has no system tray, so the window closes and minimizes as usual.',
      noIcon: 'No icon in sight? Opening MySSH again brings the window back.',
      updates: 'Updates',
      startup: 'Check for updates on startup',
      startupHint: 'Look for a newer release when the app launches.',
      manual: 'Manual check',
      checking: 'Checking…',
      upToDate: "You're on the latest version.",
      available: 'Version {version} is available.',
      checkHint: 'Check GitHub for a newer release.',
      checkNow: 'Check now',
      about: 'About',
      version: 'Version'
    },
    zh: {
      settings: '设置',
      appearance: '外观',
      theme: '主题',
      themeHint: '与侧边栏主题切换同步。',
      light: '浅色',
      dark: '深色',
      language: '语言',
      interfaceLanguage: '界面语言',
      languageHint: '界面将使用所选语言。',
      current: '当前',
      privacy: '隐私',
      sidebar: '侧边栏',
      hiddenAccess: '显示「隐藏主机」',
      hiddenAccessHint: '关闭后，侧边栏不显示隐藏主机，卡片菜单也不能隐藏主机。',
      hiddenAccessKept: (count: number) => `${count} 台主机仍处于隐藏状态。`,
      streamer: '演示模式',
      streamerHint: '录制时使用虚拟地址遮盖真实主机地址。',
      dashboard: '仪表盘',
      refresh: '自动刷新间隔',
      refreshHint: '仪表盘强制刷新指标的时间间隔。',
      splitting: '终端分屏',
      maxSplits: '最多分屏次数',
      maxSplitsHint: '同一个标签的分屏次数（横向、纵向合并计算）达到此上限后，分屏按钮会自动禁用。',
      syncSplitOnly: '仅在分屏状态下支持同步输入',
      syncSplitOnlyHint: '开启后仅允许在当前分屏内使用同步输入，避免误将键盘输入发送到后台标签页。默认开启。',
      syncSplitOnlyConfirmBody: '关闭分屏同步限制后，键盘输入可能会同步发送到后台不可见的标签页终端，可能会对系统或数据造成不可逆的影响，请确认是否继续？',
      terminal: '终端',
      scrollback: '历史滚动行数',
      scrollbackHint: '每个终端缓冲区保留的最大历史行数（500 – 100,000）。行数越大内存占用越高，修改后立即对所有终端生效。',
      scrollbackCustom: '自定义',
      outputHighlight: '输出高亮',
      outputHighlightHint: '按规则给日志级别、时间、ID、IP 和错误着色，不修改远端输出，复制出来仍是原文。默认开启。',
    fileBrowser: '文件浏览',
      showHiddenFiles: '显示隐藏文件',
      showHiddenFilesHint: 'SFTP 文件列表中以点开头的文件（.bashrc、.ssh 等）。默认关闭。',
      syncTerminalCwd: '终端与 SFTP 目录联动',
      syncTerminalCwdHint: '在终端切换目录时，SFTP 面板自动跟随跳转（仅在面板展开时生效）。',
      defaultDownloadDir: '默认下载目录',
      defaultDownloadDirHint: '从 SFTP 下载文件时默认保存的本地位置。',
      systemDefaultDir: '系统默认',
      chooseFolder: '选择目录',
      resetDefault: '恢复默认',
      directDownload: '下载时直接保存到默认目录',
      directDownloadHint: '右键或预览下载时直接保存到默认下载目录，不每次弹出目录选择器；关闭后每次下载都会询问保存位置。默认开启。',
      serverResources: '服务器资源',
      resourceDetailsDefaultOpen: '默认展开资源详情',
      resourceDetailsDefaultOpenHint: '打开 SFTP 面板时默认展开系统信息、1m / 5m / 15m 负载与高占用进程详情。',
      topProcessCount: '高占用进程展示数量',
      topProcessCountHint: '资源详情中按 CPU 占用从高到低展示的进程条数（1–6 档位，默认 3）。',
      shortcuts: '快捷键',
      window: '窗口',
      minimizeTray: '最小化到托盘',
      waylandHint: 'Wayland 无法通知应用窗口已最小化。',
      minimizeHint: '最小化后隐藏窗口，可通过托盘图标恢复。',
      closeMenu: '关闭到菜单栏',
      closeTray: '关闭到托盘',
      closeHint: '关闭窗口后 MySSH 继续运行，终端、传输和隧道会保持连接。请从图标退出。',
      askQuit: '退出前询问',
      askQuitHint: '终端、传输、隧道或脚本任务仍在运行时询问。',
      noTray: '当前桌面不支持系统托盘，窗口会按常规关闭或最小化。',
      noIcon: '找不到图标？重新打开 MySSH 即可恢复窗口。',
      updates: '更新',
      startup: '启动时检查更新',
      startupHint: '应用启动时检查新版本。',
      manual: '手动检查',
      checking: '检查中…',
      upToDate: '当前已是最新版本。',
      available: '有新版本 {version} 可用。',
      checkHint: '检查 GitHub 上的新版本。',
      checkNow: '立即检查',
      about: '关于',
      version: '版本'
    }
  } as const;
  const copy = $derived($language === 'zh-CN' ? COPY.zh : COPY.en);
  const currentLanguage = $derived($language === 'zh-CN' ? '简体中文' : 'English');
  const scrollbackOptions = $derived([
    ...SCROLLBACK_OPTIONS.map((lines) => ({
      value: lines,
      label: lines >= 1000 ? `${lines / 1000}k` : String(lines)
    })),
    { value: SCROLLBACK_CUSTOM, label: copy.scrollbackCustom }
  ]);
  const scrollbackCustomOpen = $derived(
    customScrollbackSelected || !isPresetScrollback($terminalScrollback)
  );
  const scrollbackWheelValue = $derived(
    scrollbackCustomOpen ? SCROLLBACK_CUSTOM : $terminalScrollback
  );

  function onScrollbackWheelChange(value: number): void {
    if (value === SCROLLBACK_CUSTOM) {
      customScrollbackSelected = true;
      requestAnimationFrame(() => {
        customScrollbackInput?.focus();
        customScrollbackInput?.select();
      });
      return;
    }
    customScrollbackSelected = false;
    terminalScrollback.set(value);
  }
</script>

<section class="mx-auto min-h-full max-w-2xl p-6">
  <h1 class="mb-5 text-lg font-semibold tracking-tight">{copy.settings}</h1>

  <div class="space-y-4">
    <!-- Appearance -->
    <Surface class="p-5">
      <h2 class="mb-3 text-sm font-semibold">{copy.appearance}</h2>
      <div class="flex items-center justify-between gap-4">
        <div>
          <p class="text-sm">{copy.theme}</p>
          <p class="text-xs text-muted">{copy.themeHint}</p>
        </div>
        <FluidPillTrack
          activeKey={$theme}
          order={['light', 'dark']}
          class="flex shrink-0 gap-1 rounded-xl bg-surface-inset p-1"
        >
          <button
            type="button"
            data-fluid-key="light"
            class="{seg} {segState($theme === 'light')}"
            aria-pressed={$theme === 'light'}
            onclick={() => theme.set('light')}
          >
            <span class="flex items-center gap-1.5"><Icon name="sun" size={14} /> {copy.light}</span>
          </button>
          <button
            type="button"
            data-fluid-key="dark"
            class="{seg} {segState($theme === 'dark')}"
            aria-pressed={$theme === 'dark'}
            onclick={() => theme.set('dark')}
          >
            <span class="flex items-center gap-1.5"><Icon name="moon" size={14} /> {copy.dark}</span>
          </button>
        </FluidPillTrack>
      </div>
      <!-- Sidebar (2026-12-11): whether 隐藏主机 is offered at all, default on. Off
           takes the sidebar entry, the card's 隐藏 and 已隐藏 N 台 away together;
           hosts already hidden stay hidden. -->
      <p class="mb-1 mt-5 text-xs font-medium text-faint">{copy.sidebar}</p>
      {@render traySwitch(
        copy.hiddenAccess,
        copy.hiddenAccessHint,
        $hiddenAccess,
        true,
        () => hiddenAccess.toggle()
      )}
      {#if !$hiddenAccess && $hiddenHosts.length > 0}
        <p class="mt-1.5 text-xs text-status-warn" role="status">{copy.hiddenAccessKept($hiddenHosts.length)}</p>
      {/if}
    </Surface>

    <!-- Language -->
    <Surface class="p-5">
      <h2 class="mb-3 text-sm font-semibold">{copy.language}</h2>
      <div class="flex items-center justify-between gap-4">
        <div class="min-w-0">
          <p class="text-sm">{copy.interfaceLanguage}</p>
          <p class="text-xs text-muted">{copy.languageHint} {copy.current}: {currentLanguage}.</p>
        </div>
        <FluidPillTrack
          activeKey={$language}
          order={['en', 'zh-CN']}
          class="flex shrink-0 gap-1 rounded-xl bg-surface-inset p-1"
        >
          <button
            type="button"
            data-fluid-key="en"
            class="{seg} {segState($language === 'en')}"
            aria-pressed={$language === 'en'}
            onclick={() => language.set('en')}
          >English</button>
          <button
            type="button"
            data-fluid-key="zh-CN"
            class="{seg} {segState($language === 'zh-CN')}"
            aria-pressed={$language === 'zh-CN'}
            onclick={() => language.set('zh-CN')}
          >
            简体中文
          </button>
        </FluidPillTrack>
      </div>
    </Surface>

    <!-- Privacy -->
    <Surface class="p-5">
      <h2 class="mb-3 text-sm font-semibold">{copy.privacy}</h2>
      <div class="flex items-center justify-between gap-4">
        <div class="min-w-0">
          <p class="text-sm">{copy.streamer}</p>
          <p class="text-xs text-muted">{copy.streamerHint}</p>
        </div>
        <SwitchThumb
          on={$streamerMode}
          label={copy.streamer}
          toggle={() => streamerMode.toggle()}
        />
      </div>
    </Surface>

    <!-- Dashboard -->
    <Surface class="p-5">
      <h2 class="mb-3 text-sm font-semibold">{copy.dashboard}</h2>
      <div class="relative flex items-center justify-between gap-4">
        <div>
          <p class="text-sm">{copy.refresh}</p>
          <p class="text-xs text-muted">{copy.refreshHint}</p>
        </div>
        <!-- Hidden measuring node matching one segmented-button cell with a fixed
             label ("30s") so both WheelPickers keep a stable width across selections. -->
        <span
          bind:clientWidth={refreshCellWidth}
          aria-hidden="true"
          class="{seg} invisible pointer-events-none absolute left-0 top-0 tabular-nums"
        >{formatInterval(REFRESH_OPTIONS[1])}</span>
        <WheelPicker
          value={$refreshInterval}
          options={REFRESH_OPTIONS.map((secs) => ({ value: secs, label: formatInterval(secs) }))}
          onChange={(secs) => refreshInterval.set(secs)}
          itemWidth={refreshCellWidth || undefined}
          label={copy.refresh}
        />
      </div>
    </Surface>

    <!-- Terminal panes: the split-count limit (pane-size review, 2026-12-02
         follow-up). A scroll/swipe wheel (WheelPicker.svelte), not the segmented
         buttons the refresh interval above uses — requested explicitly, since the
         range this control spans (every integer 1-5) suits a picker users scroll
         through rather than a row of discrete buttons, and its width now matches
         ONE cell of the refresh-interval row above — specifically the selected
         one (`refreshCellWidth`, 2026-12-02 follow-up #3, narrowed down from
         matching the whole row in an earlier pass). `canSplit` (navigation.ts)
         reads this store fresh on every call, so changing it here takes effect
         immediately on the already-open toolbar. -->
    <Surface class="p-5">
      <h2 class="mb-3 text-sm font-semibold">{copy.splitting}</h2>
      <div class="space-y-4">
        <div class="flex items-center justify-between gap-4">
          <div>
            <p class="text-sm">{copy.maxSplits}</p>
            <p class="text-xs text-muted">{copy.maxSplitsHint}</p>
          </div>
          <!-- Renamed from `width` to `itemWidth` (2026-12-02 follow-up #9, the
               switch back to a horizontal 3-column strip): `refreshCellWidth` is
               still the measured width of ONE refresh-interval cell — now it sizes
               one column of the strip, not the whole control. -->
          <WheelPicker
            value={$maxSplits}
            min={MAX_SPLITS_MIN}
            max={MAX_SPLITS_MAX}
            onChange={(n) => maxSplits.set(n)}
            itemWidth={refreshCellWidth || undefined}
            label={copy.maxSplits}
          />
        </div>
        <div class="border-t border-default pt-4">
          {@render traySwitch(
            copy.syncSplitOnly,
            copy.syncSplitOnlyHint,
            $syncSplitOnly,
            true,
            handleToggleSyncSplitOnly
          )}
        </div>
      </div>
    </Surface>

    <!-- File browser: SFTP display preferences only -- the underlying listing
         (myssh-core's do_list_dir/list_local_dir) never filters dotfiles itself;
         this toggle just decides whether SftpPane.svelte shows them (2026-12-02,
         "默认就会显示隐藏文件 在系统设置增加开关 默认关闭"). -->
    <!-- Terminal (2026-12-11): local highlighting of plain log lines + scrollback buffer size. -->
    <Surface class="p-5">
      <h2 class="mb-3 text-sm font-semibold">{copy.terminal}</h2>
      <div class="space-y-4">
        <div class="flex items-center justify-between gap-4">
          <div class="min-w-0 flex-1">
            <p class="text-sm">{copy.scrollback}</p>
            <p class="mt-0.5 text-xs text-muted">{copy.scrollbackHint}</p>
          </div>
          <div class="flex shrink-0 items-center gap-2">
            <WheelPicker
              value={scrollbackWheelValue}
              options={scrollbackOptions}
              onChange={onScrollbackWheelChange}
              itemWidth={refreshCellWidth || undefined}
              label={copy.scrollback}
            />
            {#if scrollbackCustomOpen}
              <input
                bind:this={customScrollbackInput}
                type="number"
                min={SCROLLBACK_MIN}
                max={SCROLLBACK_MAX}
                step="500"
                value={$terminalScrollback}
                aria-label={copy.scrollback}
                onchange={(e) => terminalScrollback.set(Number(e.currentTarget.value))}
                class="h-8 w-24 rounded-xl border border-primary bg-surface px-2.5 text-right font-mono text-xs tabular-nums text-fg outline-none focus:ring-2 focus:ring-focus"
              />
            {/if}
          </div>
        </div>
        <div class="border-t border-default pt-4">
          {@render traySwitch(
            copy.outputHighlight,
            copy.outputHighlightHint,
            $outputHighlight,
            true,
            () => outputHighlight.toggle()
          )}
          <HighlightRules active={$outputHighlight} />
        </div>
      </div>
    </Surface>

    <Surface class="p-5">
      <h2 class="mb-3 text-sm font-semibold">{copy.fileBrowser}</h2>
      <div class="space-y-4">
        {@render traySwitch(
          copy.showHiddenFiles,
          copy.showHiddenFilesHint,
          $showHiddenFiles,
          true,
          () => showHiddenFiles.toggle()
        )}
        {@render traySwitch(
          copy.syncTerminalCwd,
          copy.syncTerminalCwdHint,
          $syncTerminalCwd,
          true,
          () => syncTerminalCwd.toggle()
        )}
        <div class="space-y-2 border-t border-default pt-4">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p class="text-sm font-medium">{copy.defaultDownloadDir}</p>
              <p class="text-xs text-muted">{copy.defaultDownloadDirHint}</p>
            </div>
            <div class="flex items-center gap-2">
              {#if $defaultDownloadDir}
                <button
                  type="button"
                  class="rounded-full border border-default px-3 py-1 text-xs font-medium text-muted transition hover:bg-surface-inset hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
                  onclick={() => defaultDownloadDir.reset()}
                >
                  {copy.resetDefault}
                </button>
              {/if}
              <button
                type="button"
                disabled={choosingDownloadDir}
                class="rounded-full border border-default bg-surface px-3 py-1 text-xs font-medium text-fg transition hover:border-primary-border hover:bg-primary-soft hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus disabled:opacity-50"
                onclick={() => void chooseDefaultDownloadDir()}
              >
                {copy.chooseFolder}
              </button>
            </div>
          </div>
          <div class="flex items-center gap-2 rounded-lg border border-default bg-surface-inset px-3 py-1.5 text-xs">
            <span class="min-w-0 flex-1 truncate font-mono text-fg" title={$defaultDownloadDir || systemDownloadDir}>
              {$defaultDownloadDir || systemDownloadDir || copy.systemDefaultDir}
            </span>
            {#if !$defaultDownloadDir}
              <span class="shrink-0 rounded bg-surface px-1.5 py-0.5 text-[11px] text-muted">
                {copy.systemDefaultDir}
              </span>
            {/if}
          </div>
        </div>
        {@render traySwitch(
          copy.directDownload,
          copy.directDownloadHint,
          $directDownload,
          true,
          () => directDownload.toggle()
        )}
      </div>
    </Surface>

    <!-- Server resources: default expansion & top-process count (1-6, default 3). -->
    <Surface class="p-5">
      <h2 class="mb-3 text-sm font-semibold">{copy.serverResources}</h2>
      <div class="space-y-4">
        {@render traySwitch(
          copy.resourceDetailsDefaultOpen,
          copy.resourceDetailsDefaultOpenHint,
          $resourceDetailsDefaultOpen,
          true,
          () => resourceDetailsDefaultOpen.toggle()
        )}
        <div class="flex items-center justify-between gap-4 border-t border-default pt-4">
          <div>
            <p class="text-sm">{copy.topProcessCount}</p>
            <p class="text-xs text-muted">{copy.topProcessCountHint}</p>
          </div>
          <WheelPicker
            value={$topProcessCount}
            min={TOP_PROCESS_MIN}
            max={TOP_PROCESS_MAX}
            onChange={(n) => topProcessCount.set(n)}
            itemWidth={refreshCellWidth || undefined}
            label={copy.topProcessCount}
          />
        </div>
      </div>
    </Surface>

    <!-- Keyboard shortcuts (collapsed summary by default) -->
    <Surface class="p-5">
      <ShortcutSettings />
    </Surface>

    <!-- Window: the tray keeps sessions and tunnels up with no window on screen. macOS
         has no minimize event to act on, and keeps minimized windows in the Dock. -->
    <Surface class="p-5">
      <h2 class="mb-3 text-sm font-semibold">{copy.window}</h2>
      <div class="space-y-4">
        {#if !isMac}
          {@render traySwitch(
            copy.minimizeTray,
            $traySupport.available && !$traySupport.minimize
              ? copy.waylandHint
              : copy.minimizeHint,
            $trayBehavior.minimizeToTray && $traySupport.minimize,
            $traySupport.minimize,
            () => trayBehavior.update({ minimizeToTray: !$trayBehavior.minimizeToTray })
          )}
        {/if}
        {@render traySwitch(
          isMac ? copy.closeMenu : copy.closeTray,
          copy.closeHint,
          $trayBehavior.closeToTray && $traySupport.available,
          $traySupport.available,
          () => trayBehavior.update({ closeToTray: !$trayBehavior.closeToTray })
        )}
        {#if !$traySupport.available}
          <p class="text-xs text-status-warn">{copy.noTray}</p>
        {:else if $trayBehavior.minimizeToTray || $trayBehavior.closeToTray}
          <!-- Some desktops keep tray icons out of sight (GNOME without the AppIndicator
               extension, an overflow menu); a second launch always finds the window. -->
          <p class="text-xs text-muted">{copy.noIcon}</p>
        {/if}
        {@render traySwitch(
          copy.askQuit,
          copy.askQuitHint,
          $confirmQuit,
          true,
          () => confirmQuit.toggle()
        )}
      </div>
    </Surface>

    <!-- Updates -->
    <Surface class="p-5">
      <h2 class="mb-3 text-sm font-semibold">{copy.updates}</h2>
      <div class="space-y-4">
        <div class="flex items-center justify-between gap-4">
          <div>
            <p class="text-sm">{copy.startup}</p>
            <p class="text-xs text-muted">{copy.startupHint}</p>
          </div>
          <SwitchThumb
            on={updateConfig?.checkOnStartup ?? false}
            label={copy.startup}
            enabled={!!updateConfig}
            toggle={toggleCheckOnStartup}
          />
        </div>

        <div class="flex items-center justify-between gap-4 border-t border-default pt-4">
          <div class="min-w-0">
            <p class="text-sm">{copy.manual}</p>
            <p class="text-xs text-muted">
              {#if check.kind === 'checking'}{copy.checking}
              {:else if check.kind === 'upToDate'}{copy.upToDate}
              {:else if check.kind === 'available'}{copy.available.replace('{version}', check.version)}
              {:else if check.kind === 'error'}{check.message}
              {:else}{copy.checkHint}
              {/if}
            </p>
          </div>
          <button
            type="button"
            class="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-strong px-4 py-1.5 text-sm text-fg transition hover:border-primary-border hover:bg-primary-soft hover:text-primary disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
            disabled={check.kind === 'checking'}
            onclick={checkNow}
          >
            <Icon name="refresh" size={14} />
            {copy.checkNow}
          </button>
        </div>
      </div>
    </Surface>

    <!-- About: selectable, so the version can be pasted into a bug report -->
    {#if version}
      <Surface class="p-5">
        <h2 class="mb-3 text-sm font-semibold">{copy.about}</h2>
        <div class="flex items-center justify-between gap-4">
          <p class="text-sm">{copy.version}</p>
          <p class="select-text text-sm tabular-nums text-muted">{version}</p>
        </div>
      </Surface>
    {/if}
  </div>
</section>

{#if confirmDisableSplitOnly}
  <DangerConfirmModal
    description={copy.syncSplitOnlyConfirmBody}
    onCancel={() => (confirmDisableSplitOnly = false)}
    onConfirm={confirmAllowBackgroundSync}
  />
{/if}

{#snippet traySwitch(
  label: string,
  hint: string,
  on: boolean,
  enabled: boolean,
  toggle: () => void
)}
  <div class="flex items-center justify-between gap-4">
    <div class="min-w-0">
      <p class="text-sm">{label}</p>
      <p class="text-xs text-muted">{hint}</p>
    </div>
    <SwitchThumb {on} {label} {enabled} {toggle} />
  </div>
{/snippet}
