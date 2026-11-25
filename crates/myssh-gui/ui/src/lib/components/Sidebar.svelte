<script lang="ts">
  // Left region (tech-gui.md §2): header (logo + collapse), the four entry points
  // (two selectors that hold a highlight, two spawners that open sessions), and the
  // footer (palette + theme toggle, §5.1). The active
  // highlight is the brand's accent inversion, so exactly one filled row — a
  // selector or a session — is visible at any moment (the §2 invariant, made legible).
  import Logo from './Logo.svelte';
  import ThemeToggle from './ThemeToggle.svelte';
  import { Button, Icon, type IconName } from '$lib/theme';
  import { activeEntity } from '$lib/stores/activeEntity';
  import type { SessionKind } from '$lib/stores/sessions';
  import { sidebarCollapsed } from '$lib/stores/ui';
  import { spawnSession } from '$lib/stores/navigation';
  import { palette } from '$lib/stores/palette';
  import { support } from '$lib/stores/support';

  // Action-first spawn (tech-gui.md §2): a spawner opens the host-picker, then creates
  // a session of its kind for the chosen host. A dismissed picker spawns nothing.
  async function pickAndSpawn(kind: SessionKind): Promise<void> {
    const host = await palette.pickHost();
    if (host) spawnSession(kind, host.name);
  }

  type Selector = { kind: 'dashboard' | 'snippets' | 'hidden'; label: string; icon: IconName };
  type Spawner = { kind: SessionKind; label: string; icon: IconName };

  const selectors: Selector[] = [
    { kind: 'dashboard', label: 'Dashboard', icon: 'dashboard' },
    { kind: 'snippets', label: 'Snippets', icon: 'snippets' },
    { kind: 'hidden', label: 'HidenAccess', icon: 'eye' }
  ];
  const spawners: Spawner[] = [
    { kind: 'sftp', label: 'SFTP', icon: 'sftp' },
    { kind: 'terminal', label: 'Terminal', icon: 'terminal' }
  ];

  const rowBase = 'flex w-full items-center rounded-lg text-sm transition';
  const entryRow = `${rowBase} gap-3 px-3 py-2`;
  // The ring belongs on the focusable element, so it is applied to buttons only —
  // never the session-row wrapper div, where :focus-visible can never match.
  const focusRing = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus';
  const rowState = (active: boolean): string =>
    active ? 'bg-accent text-accent-fg' : 'text-muted hover:bg-surface-inset hover:text-fg';
</script>

<aside
  class="col-start-1 row-start-1 flex h-full flex-col overflow-hidden border-r border-default bg-surface pt-[var(--titlebar-h)]"
>
  <header class="flex shrink-0 items-center py-4 {$sidebarCollapsed ? 'justify-center gap-0.5 px-1' : 'gap-2.5 px-3'}">
    <span class="inline-flex shrink-0"><Logo size={22} /></span>
    {#if !$sidebarCollapsed}
      <span class="flex-1 truncate text-sm font-bold tracking-wide">MySSH</span>
    {/if}
    <Button
      variant="icon"
      title={$sidebarCollapsed ? 'Expand sidebar (⌘B)' : 'Collapse sidebar (⌘B)'}
      onclick={() => sidebarCollapsed.toggle()}
    >
      <Icon name={$sidebarCollapsed ? 'expand' : 'collapse'} />
    </Button>
  </header>

  <!-- Entry points stay pinned. Open connections live in the content header. -->
  <nav class="flex min-h-0 flex-1 flex-col py-2 {$sidebarCollapsed ? 'px-1' : 'px-2'}">
    <ul class="shrink-0 space-y-1">
      {#each selectors as sel (sel.kind)}
        <li>
          <button
            type="button"
            class="{entryRow} {focusRing} {rowState($activeEntity.kind === sel.kind)} {$sidebarCollapsed
              ? 'justify-center'
              : ''}"
            title={sel.label}
            aria-current={$activeEntity.kind === sel.kind ? 'page' : undefined}
            onclick={() => {
              if (sel.kind === 'dashboard') activeEntity.selectDashboard();
              else if (sel.kind === 'snippets') activeEntity.selectSnippets();
              else activeEntity.selectHidden();
            }}
          >
            <Icon name={sel.icon} />
            {#if !$sidebarCollapsed}<span class="truncate">{sel.label}</span>{/if}
          </button>
        </li>
      {/each}
      {#each spawners as sp (sp.kind)}
        <li>
          <button
            type="button"
            class="{entryRow} {focusRing} {rowState(false)} {$sidebarCollapsed ? 'justify-center' : ''}"
            title={sp.label}
            onclick={() => pickAndSpawn(sp.kind)}
          >
            <Icon name={sp.icon} />
            {#if !$sidebarCollapsed}<span class="truncate">{sp.label}</span>{/if}
          </button>
        </li>
      {/each}
    </ul>

  </nav>

  <footer
    class="border-t border-default px-2 py-3 {$sidebarCollapsed
      ? 'flex flex-col items-center gap-1'
      : 'flex items-center gap-1'}"
  >
    <Button variant="icon" title="Command palette (⌘K)" onclick={() => palette.open()}>
      <Icon name="command" />
    </Button>
    <ThemeToggle />
    <!-- Support/about overlay: free + open-source note and the two ways to help.
         Opens a modal, not a screen, so it holds no highlight and never becomes the
         active entity (§2). Sits left of the gear, icon-only so it survives collapse. -->
    <Button variant="icon" title="Support MySSH" onclick={() => support.open()}>
      <Icon name="telegram" />
    </Button>
    <!-- Settings is a selector-like screen; the gear holds the active highlight like
         Dashboard/Snippets do, and stays icon-only so it survives collapse (§5.1). -->
    <button
      type="button"
      class="grid h-9 w-9 place-items-center rounded-full transition {focusRing} {$activeEntity.kind ===
      'settings'
        ? 'bg-accent text-accent-fg'
        : 'text-muted hover:bg-surface-inset hover:text-fg'}"
      title="Settings"
      aria-label="Settings"
      aria-current={$activeEntity.kind === 'settings' ? 'page' : undefined}
      onclick={() => activeEntity.selectSettings()}
    >
      <Icon name="settings" />
    </button>
  </footer>
</aside>
