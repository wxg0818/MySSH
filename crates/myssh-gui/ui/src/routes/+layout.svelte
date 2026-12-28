<script lang="ts">
  import '../app.css';
  import { onMount } from 'svelte';
  import { startEventBridge } from '$lib/ipc/subscribe';
  import { reloadHosts, refreshMetrics, setTrayBehavior } from '$lib/ipc/commands';
  import { theme } from '$lib/stores/theme';
  import { sidebarCollapsed } from '$lib/stores/ui';
  import { streamerMode } from '$lib/stores/streamer';
  import {
    refreshInterval,
    driveMetricsRefresh,
    maxSplits,
    showHiddenFiles,
    syncTerminalCwd,
    defaultDownloadDir,
    directDownload,
    terminalScrollback,
    outputHighlight,
    hiddenAccess,
    syncSplitOnly,
    resourceDetailsDefaultOpen,
    topProcessCount
  } from '$lib/stores/settings';
  import { highlightRules, builtinHighlight } from '$lib/stores/highlightRules';
  import { trayBehavior, driveTray } from '$lib/stores/tray';
  import { dashboardView } from '$lib/stores/dashboardView';
  import { shortcuts } from '$lib/stores/shortcuts';
  import { language } from '$lib/stores/language';
  import { lastError } from '$lib/stores/notifications';
  import { confirmQuit, handleCloseRequested, quitPrompt } from '$lib/stores/quit';
  import QuitConfirm from '$lib/components/QuitConfirm.svelte';

  let { children } = $props();

  onMount(() => {
    let stop: (() => void) | undefined;
    let disposed = false;
    // Reconcile the persisted prefs with their canonical tauri-plugin-store values;
    // the synchronous localStorage mirrors already seeded the first paint (§5.1, §2).
    void theme.hydrate();
    void sidebarCollapsed.hydrate();
    void streamerMode.hydrate();
    void refreshInterval.hydrate();
    void maxSplits.hydrate();
    void showHiddenFiles.hydrate();
    void syncTerminalCwd.hydrate();
    void defaultDownloadDir.hydrate();
    void directDownload.hydrate();
    void terminalScrollback.hydrate();
    void outputHighlight.hydrate();
    void hiddenAccess.hydrate();
    void syncSplitOnly.hydrate();
    void resourceDetailsDefaultOpen.hydrate();
    void topProcessCount.hydrate();
    void highlightRules.hydrate();
    void builtinHighlight.hydrate();
    void trayBehavior.hydrate();
    void dashboardView.hydrate();
    void shortcuts.hydrate();
    void language.hydrate();
    void confirmQuit.hydrate();
    // Force a metric refresh on the user's interval; re-arms when the interval changes.
    const stopRefresh = driveMetricsRefresh(() => {
      void refreshMetrics().catch(() => {});
    });
    // The backend knows nothing of the tray until told, so a close before this
    // lands still quits — never a hidden window with no icon to bring it back.
    const stopTray = driveTray(
      (b) => setTrayBehavior(b.minimizeToTray, b.closeToTray),
      (message) => lastError.set(message)
    );
    // No-op outside Tauri (e.g. a plain `vite preview`); the shell still mounts.
    // Dispose even if the layout unmounts before the subscription resolves. Start
    // the pollers only once listeners are attached, so no status event is missed.
    startEventBridge()
      .then((off) => {
        if (disposed) return off();
        stop = off;
        reloadHosts().catch((err) => lastError.set(err instanceof Error ? err.message : String(err)));
      })
      .catch(() => {});
    // Asks before the window's close ends live work. Off Tauri there is no window.
    let stopClose: (() => void) | undefined;
    import('@tauri-apps/api/window')
      .then(({ getCurrentWindow }) => {
        const win = getCurrentWindow();
        return win.onCloseRequested((e) => handleCloseRequested(e, win));
      })
      .then((off) => {
        if (disposed) return off();
        stopClose = off;
        // The backend's liveness probe reads this before it trusts the page with a close.
        (window as { __mysshAsksOnClose?: boolean }).__mysshAsksOnClose = true;
      })
      .catch(() => {});
    return () => {
      disposed = true;
      stop?.();
      stopClose?.();
      delete (window as { __mysshAsksOnClose?: boolean }).__mysshAsksOnClose;
      stopRefresh();
      stopTray();
    };
  });
</script>

{@render children()}
{#if $quitPrompt !== null}
  <QuitConfirm summary={$quitPrompt} />
{/if}
