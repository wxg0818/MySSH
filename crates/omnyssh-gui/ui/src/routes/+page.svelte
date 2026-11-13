<!-- Content follows the active entity (tech-gui.md §2): exactly one of Dashboard,
     Snippets, or one session. Terminal and SFTP tabs live in a persistent layer so
     their scrollback / byte stream (terminal) and pane state (SFTP) survive switching
     away — only visibility toggles. The list_hosts call feeds the status-bar count. -->
<script lang="ts">
  import { onMount } from 'svelte';
  import { listHosts } from '$lib/ipc/commands';
  import { hosts } from '$lib/stores/hosts';
  import { lastError } from '$lib/stores/notifications';
  import { activeEntity } from '$lib/stores/activeEntity';
  import { sessions } from '$lib/stores/sessions';
  import { hiddenHosts } from '$lib/stores/hiddenHosts';
  import { Icon } from '$lib/theme';
  import AppShell from '$lib/components/AppShell.svelte';
  import Dashboard from '$lib/screens/Dashboard.svelte';
  import Snippets from '$lib/screens/Snippets.svelte';
  import HiddenHosts from '$lib/screens/HiddenHosts.svelte';
  import Settings from '$lib/screens/Settings.svelte';
  import TerminalView from '$lib/screens/TerminalView.svelte';
  import SftpView from '$lib/screens/SftpView.svelte';

  onMount(async () => {
    void hiddenHosts.hydrate();
    try {
      hosts.set(await listHosts());
    } catch (err) {
      lastError.set(err instanceof Error ? err.message : String(err));
    }
  });

  const activeSessionId = $derived($activeEntity.kind === 'session' ? $activeEntity.id : null);
  const activeTerminal = $derived(
    activeSessionId == null
      ? undefined
      : $sessions.find((s) => s.id === activeSessionId && s.kind === 'terminal')
  );
  const pairedSftpId = $derived(activeTerminal?.pairedTo);
  let sidePanelVisible = $state(true);
  const sidePanelOpen = $derived(
    activeTerminal != null && pairedSftpId != null && sidePanelVisible
  );
  // A selector (Dashboard/Snippets) owns the overlay; a session owns the persistent
  // layer. The two are mutually exclusive — the §2 exactly-one-active invariant.
  const selectorActive = $derived(
    $activeEntity.kind === 'dashboard' ||
      $activeEntity.kind === 'snippets' ||
      $activeEntity.kind === 'hidden' ||
      $activeEntity.kind === 'settings'
  );
</script>

<AppShell>
  <div class="relative h-full">
    {#each $sessions as s (s.id)}
      {#if s.kind === 'terminal'}
        <TerminalView
          session={s}
          active={activeSessionId === s.id}
          sidePanelOpen={activeSessionId === s.id && sidePanelOpen}
        />
      {:else}
        <SftpView
          session={s}
          active={
            (activeSessionId === s.id || pairedSftpId === s.id) &&
            (pairedSftpId !== s.id || sidePanelVisible)
          }
          compact={activeTerminal != null && pairedSftpId === s.id}
        />
      {/if}
    {/each}

    {#if activeTerminal && pairedSftpId != null}
      {#if sidePanelOpen}
        <div
          data-sftp-divider
          class="group absolute inset-y-0 z-50 w-8 translate-x-1/2"
          style="right: 36%"
        >
          <button
            type="button"
            class="pointer-events-none absolute left-1/2 top-1/2 grid h-8 w-8 -translate-x-1/2 -translate-y-1/2
              place-items-center rounded-full border border-default bg-surface text-muted opacity-0 shadow-soft
              transition-opacity hover:bg-surface-inset hover:text-fg group-hover:pointer-events-auto group-hover:opacity-100"
            title="Hide directory panel"
            aria-label="Hide directory panel"
            onclick={() => (sidePanelVisible = false)}
          >
            <Icon name="expand" size={15} />
          </button>
        </div>
      {:else}
        <button
          type="button"
          class="absolute right-2 top-1/2 z-50 grid h-8 w-8 -translate-y-1/2 place-items-center rounded-full
            border border-default bg-surface text-muted shadow-soft transition hover:bg-surface-inset hover:text-fg"
          title="Show directory panel"
          aria-label="Show directory panel"
          onclick={() => (sidePanelVisible = true)}
        >
          <Icon name="collapse" size={15} />
        </button>
      {/if}
    {/if}

    {#if selectorActive}
      <!-- Inset the scroll container (not the content) below the macOS title-bar strip,
           so selector content scrolls within its pane and never under the traffic lights. -->
      <div class="absolute inset-0 pt-[var(--titlebar-h)]">
        <div class="h-full overflow-auto overscroll-contain">
          {#if $activeEntity.kind === 'dashboard'}
            <Dashboard />
          {:else if $activeEntity.kind === 'snippets'}
            <Snippets />
          {:else if $activeEntity.kind === 'hidden'}
            <HiddenHosts />
          {:else if $activeEntity.kind === 'settings'}
            <Settings />
          {/if}
        </div>
      </div>
    {/if}
  </div>
</AppShell>
