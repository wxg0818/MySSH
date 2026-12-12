<script lang="ts">
  // Left region (tech-gui.md §2): header (logo + collapse), the selector and terminal
  // entry points, and the footer (theme toggle, §5.1 — the command palette button
  // was removed here 2026-12-02; ⌘K still opens it, see AppShell.svelte). The active
  // highlight is the brand's accent inversion, so exactly one filled row — a
  // selector or a session — is visible at any moment (the §2 invariant, made legible).
  import { get } from 'svelte/store';
  import Logo from './Logo.svelte';
  import ThemeToggle from './ThemeToggle.svelte';
  import { Button, Icon, type IconName } from '$lib/theme';
  import { activeEntity } from '$lib/stores/activeEntity';
  import { sidebarCollapsed } from '$lib/stores/ui';
  import { connectedTerminalCount, sessions } from '$lib/stores/sessions';
  import { support } from '$lib/stores/support';
  import { hiddenAccess } from '$lib/stores/settings';
  import { shellCopy } from './shellCopy';

  function openTerminal(): void {
    const terminal = get(sessions).find((session) => session.kind === 'terminal');
    if (terminal) {
      activeEntity.activateSession(terminal.id);
    } else {
      activeEntity.selectTerminalHome();
    }
  }

  type Selector = { kind: 'dashboard' | 'snippets' | 'hidden'; label: string; icon: IconName };

  // Labels follow the interface language (shellCopy.ts, 2026-12-11).
  const copy = $derived($shellCopy);
  const selectors: Selector[] = $derived([
    { kind: 'dashboard', label: copy.nav.dashboard, icon: 'dashboard' },
    { kind: 'snippets', label: copy.nav.snippets, icon: 'snippets' },
    { kind: 'hidden', label: copy.nav.hidden, icon: 'eye' }
  ]);
  // 隐藏主机 shows only while its Settings switch is on (2026-12-11, default on).
  const shownSelectors = $derived(selectors.filter((sel) => sel.kind !== 'hidden' || $hiddenAccess));
  // The Terminal entry's badge (2026-12-11): connected terminal sessions, split panes
  // included, so open connections stay visible from Dashboard or Snippets too.
  const connectedTerminals = $derived(connectedTerminalCount($sessions));
  const rowBase = 'flex w-full items-center rounded-lg text-sm transition';
  // Semibold in the body colour (2026-12-12), so the entries read clearly at rest.
  const entryRow = `${rowBase} gap-3 px-3 py-2 font-semibold`;
  // The ring belongs on the focusable element, so it is applied to buttons only —
  // never the session-row wrapper div, where :focus-visible can never match.
  const focusRing = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus';
  const rowState = (active: boolean): string =>
    // Light blue, not the black accent block (2026-12-11), for every entry and the gear.
    active ? 'bg-primary-soft text-primary' : 'text-fg hover:bg-surface-inset';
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
      title={$sidebarCollapsed ? copy.expandSidebar : copy.collapseSidebar}
      onclick={() => sidebarCollapsed.toggle()}
    >
      <Icon name={$sidebarCollapsed ? 'expand' : 'collapse'} />
    </Button>
  </header>

  <!-- Entry points stay pinned. Open connections live in the content header. -->
  <nav class="flex min-h-0 flex-1 flex-col py-2 {$sidebarCollapsed ? 'px-1' : 'px-2'}">
    <ul class="shrink-0 space-y-1">
      {#each shownSelectors as sel (sel.kind)}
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
      <li>
        <button
          type="button"
          class="{entryRow} {focusRing} {rowState($activeEntity.kind === 'terminalHome' || ($activeEntity.kind === 'session' && $sessions.some((session) => session.kind === 'terminal' && session.id === $activeEntity.id)))} {$sidebarCollapsed
            ? 'justify-center'
            : ''}"
          title={copy.nav.terminal}
          aria-label={copy.nav.terminal}
          onclick={openTerminal}
        >
          <span class="relative inline-flex">
            <Icon name="terminal" />
            {#if connectedTerminals > 0}
              <span
                data-testid="terminal-count"
                title={copy.connectedTerminals(connectedTerminals)}
                class="absolute -right-2.5 -top-2 grid h-4 min-w-[1rem] place-items-center rounded-full bg-primary px-1 text-[10px] font-semibold leading-none text-primary-fg ring-2 ring-surface"
              >
                {connectedTerminals > 99 ? '99+' : connectedTerminals}
              </span>
            {/if}
          </span>
          {#if !$sidebarCollapsed}<span class="truncate">{copy.nav.terminal}</span>{/if}
        </button>
      </li>
    </ul>

  </nav>

  <footer
    class="border-t border-default px-2 py-3 {$sidebarCollapsed
      ? 'flex flex-col items-center gap-1'
      : 'flex items-center gap-1'}"
  >
    <ThemeToggle />
    <!-- Support/about overlay: free + open-source note and the two ways to help.
         Opens a modal, not a screen, so it holds no highlight and never becomes the
         active entity (§2). Sits left of the gear, icon-only so it survives collapse. -->
    <Button variant="icon" title={copy.support} onclick={() => support.open()}>
      <Icon name="telegram" />
    </Button>
    <!-- Settings is a selector-like screen; the gear holds the active highlight like
         Dashboard/Snippets do, and stays icon-only so it survives collapse (§5.1). -->
    <button
      type="button"
      class="grid h-9 w-9 place-items-center rounded-full transition {focusRing} {$activeEntity.kind ===
      'settings'
        ? 'bg-primary-soft text-primary'
        : 'text-muted hover:bg-surface-inset hover:text-fg'}"
      title={copy.nav.settings}
      aria-label={copy.nav.settings}
      aria-current={$activeEntity.kind === 'settings' ? 'page' : undefined}
      onclick={() => activeEntity.selectSettings()}
    >
      <Icon name="settings" />
    </button>
  </footer>
</aside>
