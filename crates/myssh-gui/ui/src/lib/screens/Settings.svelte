<script lang="ts">
  // Minimal settings (tech-gui.md §4.3): the light/dark theme mirrored from the sidebar
  // (§5.1), the metric auto-refresh interval and the tray (tauri-plugin-store UI prefs),
  // and the update preferences (`check_on_startup`) + a manual update check. Update prefs
  // persist to the shared config via `save_update_config`; the rest are frontend prefs.
  import { onMount } from 'svelte';
  import type { UpdateConfigDto } from '$lib/bindings';
  import { Surface, Icon } from '$lib/theme';
  import { theme } from '$lib/stores/theme';
  import { language } from '$lib/stores/language';
  import { streamerMode } from '$lib/stores/streamer';
  import { refreshInterval, REFRESH_OPTIONS } from '$lib/stores/settings';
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
  type CheckState =
    | { kind: 'idle' }
    | { kind: 'checking' }
    | { kind: 'upToDate' }
    | { kind: 'available'; version: string }
    | { kind: 'error'; message: string };
  let check = $state<CheckState>({ kind: 'idle' });

  onMount(async () => {
    // Not awaited, so the update prefs never wait on it; a failed read leaves the row out.
    installedVersion().then((v) => (version = v), () => {});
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
    'rounded-lg px-3 py-1.5 text-sm transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus';
  const segState = (active: boolean): string =>
    active ? 'bg-accent text-accent-fg' : 'text-muted hover:bg-surface-inset hover:text-fg';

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
      streamer: 'Streamer mode',
      streamerHint: 'Mask host addresses with realistic fakes, so real IPs stay off-screen while recording.',
      dashboard: 'Dashboard',
      refresh: 'Auto-refresh interval',
      refreshHint: 'How often the dashboard forces a metric refresh.',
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
      streamer: '演示模式',
      streamerHint: '录制时使用虚拟地址遮盖真实主机地址。',
      dashboard: '仪表盘',
      refresh: '自动刷新间隔',
      refreshHint: '仪表盘强制刷新指标的时间间隔。',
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
        <div class="flex gap-1 rounded-xl bg-surface-inset p-1">
          <button
            type="button"
            class="{seg} {segState($theme === 'light')}"
            aria-pressed={$theme === 'light'}
            onclick={() => theme.set('light')}
          >
            <span class="flex items-center gap-1.5"><Icon name="sun" size={14} /> {copy.light}</span>
          </button>
          <button
            type="button"
            class="{seg} {segState($theme === 'dark')}"
            aria-pressed={$theme === 'dark'}
            onclick={() => theme.set('dark')}
          >
            <span class="flex items-center gap-1.5"><Icon name="moon" size={14} /> {copy.dark}</span>
          </button>
        </div>
      </div>
    </Surface>

    <!-- Language -->
    <Surface class="p-5">
      <h2 class="mb-3 text-sm font-semibold">{copy.language}</h2>
      <div class="flex items-center justify-between gap-4">
        <div class="min-w-0">
          <p class="text-sm">{copy.interfaceLanguage}</p>
          <p class="text-xs text-muted">{copy.languageHint} {copy.current}: {currentLanguage}.</p>
        </div>
        <div class="flex flex-wrap justify-end gap-1 rounded-xl bg-surface-inset p-1">
          <button
            type="button"
            class="{seg} {segState($language === 'en')}"
            aria-pressed={$language === 'en'}
            onclick={() => language.set('en')}
          >English</button>
          <button
            type="button"
            class="{seg} {segState($language === 'zh-CN')}"
            aria-pressed={$language === 'zh-CN'}
            onclick={() => language.set('zh-CN')}
          >
            简体中文
          </button>
        </div>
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
        <button
          type="button"
          role="switch"
          aria-checked={$streamerMode}
          aria-label={copy.streamer}
          onclick={() => streamerMode.toggle()}
          class="relative h-6 w-11 shrink-0 rounded-full transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus {$streamerMode
            ? 'bg-accent'
            : 'bg-surface-inset'}"
        >
          <span
            class="absolute top-0.5 h-5 w-5 rounded-full bg-surface shadow-soft transition-[left] {$streamerMode
              ? 'left-[1.375rem]'
              : 'left-0.5'}"
          ></span>
        </button>
      </div>
    </Surface>

    <!-- Dashboard -->
    <Surface class="p-5">
      <h2 class="mb-3 text-sm font-semibold">{copy.dashboard}</h2>
      <div class="flex items-center justify-between gap-4">
        <div>
          <p class="text-sm">{copy.refresh}</p>
          <p class="text-xs text-muted">{copy.refreshHint}</p>
        </div>
        <div class="flex flex-wrap justify-end gap-1 rounded-xl bg-surface-inset p-1">
          {#each REFRESH_OPTIONS as secs (secs)}
            <button
              type="button"
              class="{seg} tabular-nums {segState($refreshInterval === secs)}"
              aria-pressed={$refreshInterval === secs}
              onclick={() => refreshInterval.set(secs)}
            >
              {formatInterval(secs)}
            </button>
          {/each}
        </div>
      </div>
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
          <button
            type="button"
            role="switch"
            aria-checked={updateConfig?.checkOnStartup ?? false}
            aria-label={copy.startup}
            disabled={!updateConfig}
            onclick={toggleCheckOnStartup}
            class="relative h-6 w-11 shrink-0 rounded-full transition disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus {updateConfig?.checkOnStartup
              ? 'bg-accent'
              : 'bg-surface-inset'}"
          >
            <span
              class="absolute top-0.5 h-5 w-5 rounded-full bg-surface shadow-soft transition-[left] {updateConfig?.checkOnStartup
                ? 'left-[1.375rem]'
                : 'left-0.5'}"
            ></span>
          </button>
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
            class="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-strong px-4 py-1.5 text-sm text-fg transition hover:bg-accent hover:text-accent-fg disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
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
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={!enabled}
      onclick={toggle}
      class="relative h-6 w-11 shrink-0 rounded-full transition disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus {on
        ? 'bg-accent'
        : 'bg-surface-inset'}"
    >
      <span
        class="absolute top-0.5 h-5 w-5 rounded-full bg-surface shadow-soft transition-[left] {on
          ? 'left-[1.375rem]'
          : 'left-0.5'}"
      ></span>
    </button>
  </div>
{/snippet}
