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
    const allSessions = get(sessions);
    const terminals = allSessions.filter((session) => session.kind === 'terminal');
    if (terminals.length === 0) {
      activeEntity.selectTerminalHome();
      return;
    }
    const terminalById = new Map(terminals.map((session) => [session.id, session]));
    for (const id of activeEntity.recentSessionIds()) {
      const remembered = terminalById.get(id);
      if (remembered) {
        activeEntity.activateSession(remembered.id);
        return;
      }
    }
    activeEntity.activateSession(terminals[0].id);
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
  const terminalActive = $derived(
    $activeEntity.kind === 'terminalHome' ||
      ($activeEntity.kind === 'session' &&
        $sessions.some((session) => session.kind === 'terminal' && session.id === $activeEntity.id))
  );

  type NavKey = 'dashboard' | 'snippets' | 'hidden' | 'terminal';
  const navOrder = $derived<NavKey[]>([...shownSelectors.map((s) => s.kind), 'terminal']);
  const activeNav = $derived<NavKey | null>(
    $activeEntity.kind === 'dashboard'
      ? 'dashboard'
      : $activeEntity.kind === 'snippets'
        ? 'snippets'
        : $activeEntity.kind === 'hidden' && $hiddenAccess
          ? 'hidden'
          : terminalActive
            ? 'terminal'
            : null
  );

  // Vertical fluid droplet highlight pill matching Dashboard's view-switcher motion.
  let navTrackEl = $state<HTMLDivElement>();
  let pillRect = $state<{ top: number; height: number } | null>(null);
  let pillAnimated = $state(false);
  let pillStretch = $state<'none' | 'near' | 'far'>('none');
  let pillAnimKey = $state(0);
  let previousNav: NavKey | null = null;

  function syncNavPill(key: NavKey | null, animate: boolean): void {
    if (!key || !navTrackEl) {
      previousNav = null;
      return;
    }
    const btn = navTrackEl.querySelector<HTMLElement>(`[data-nav-key="${key}"]`);
    if (!btn) return;
    const trackRect = navTrackEl.getBoundingClientRect();
    const btnRect = btn.getBoundingClientRect();
    const next = { top: btnRect.top - trackRect.top, height: btn.offsetHeight };
    if (animate && previousNav && previousNav !== key) {
      const dist = Math.abs(navOrder.indexOf(key) - navOrder.indexOf(previousNav));
      pillAnimated = true;
      pillStretch = dist >= 2 ? 'far' : 'near';
      pillAnimKey += 1;
    } else if (!animate) {
      pillAnimated = false;
      pillStretch = 'none';
    }
    pillRect = next;
    previousNav = key;
  }

  $effect(() => {
    const key = activeNav;
    // Re-run whenever visible nav rows change (e.g. toggling 隐藏主机 in Settings).
    void shownSelectors.length;
    if (!navTrackEl) return;
    syncNavPill(key, previousNav !== null && key !== null && previousNav !== key);
  });

  $effect(() => {
    const el = navTrackEl;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      syncNavPill(activeNav, false);
    });
    ro.observe(el);
    return () => ro.disconnect();
  });

  const rowBase = 'relative z-10 flex w-full items-center overflow-hidden rounded-lg text-sm transition-colors';
  // Semibold in the body colour (2026-12-12), so the entries read clearly at rest.
  const entryRow = `${rowBase} px-3 py-2 font-semibold`;
  // The ring belongs on the focusable element, so it is applied to buttons only —
  // never the session-row wrapper div, where :focus-visible can never match.
  const focusRing = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus';
  const rowState = (active: boolean): string =>
    active
      ? pillRect
        ? 'text-primary'
        : 'bg-primary-soft text-primary'
      : 'text-fg hover:bg-surface-inset';
</script>

<aside
  class="sidebar-shell col-start-1 row-start-1 flex h-full flex-col overflow-hidden border-r border-default bg-surface pt-[var(--titlebar-h)]"
  class:collapsed={$sidebarCollapsed}
>
  <header class="sidebar-header flex shrink-0 items-center justify-between px-3 py-4">
    <div class="flex min-w-0 items-center">
      <span class="inline-flex shrink-0"><Logo size={22} /></span>
      <span
        class="brand-title ml-2.5 overflow-hidden whitespace-nowrap text-sm font-bold tracking-wide"
        aria-hidden={$sidebarCollapsed}
      >
        MySSH
      </span>
    </div>
    <span class="sidebar-toggle-wrap inline-flex shrink-0">
      <Button
        variant="icon"
        title={$sidebarCollapsed ? copy.expandSidebar : copy.collapseSidebar}
        onclick={() => sidebarCollapsed.toggle()}
      >
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.75"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
          class="sidebar-chev-svg overflow-visible"
        >
          <g class="chev-group">
            <polyline class="chev-front" points="11 17 6 12 11 7" />
            <polyline class="chev-back" points="18 17 13 12 18 7" />
          </g>
        </svg>
      </Button>
    </span>
  </header>

  <!-- Entry points stay pinned. Open connections live in the content header. -->
  <nav class="flex min-h-0 flex-1 flex-col px-2 py-2">
    <div bind:this={navTrackEl} class="relative shrink-0">
      {#if pillRect}
        <div
          data-sidebar-fluid-pill
          aria-hidden="true"
          class="fluid-pill-v-wrap"
          class:fluid-pill-animated={pillAnimated}
          style:height="{pillRect.height}px"
          style:opacity={activeNav ? 1 : 0}
          style:transform="translate3d(0, {pillRect.top}px, 0)"
        >
          {#key pillAnimKey}
            <div
              class="fluid-pill-v-body {pillStretch === 'far'
                ? 'fluid-pill-v-stretch-far'
                : pillStretch === 'near'
                  ? 'fluid-pill-v-stretch-near'
                  : ''}"
              onanimationend={() => (pillStretch = 'none')}
            ></div>
          {/key}
        </div>
      {/if}
      <ul class="space-y-1">
        {#each shownSelectors as sel, idx (sel.kind)}
          <li>
            <button
              type="button"
              data-nav-key={sel.kind}
              class="{entryRow} {focusRing} {rowState($activeEntity.kind === sel.kind)}"
              title={sel.label}
              aria-current={$activeEntity.kind === sel.kind ? 'page' : undefined}
              onclick={() => {
                if (sel.kind === 'dashboard') activeEntity.selectDashboard();
                else if (sel.kind === 'snippets') activeEntity.selectSnippets();
                else activeEntity.selectHidden();
              }}
            >
              <span class="nav-icon-wrap">
                <Icon name={sel.icon} />
              </span>
              <span
                class="nav-label truncate"
                style="--stagger: {idx * 25}ms;"
                aria-hidden={$sidebarCollapsed}
              >
                {sel.label}
              </span>
            </button>
          </li>
        {/each}
        <li>
          <button
            type="button"
            data-nav-key="terminal"
            class="{entryRow} {focusRing} {rowState(terminalActive)}"
            title={copy.nav.terminal}
            aria-label={copy.nav.terminal}
            onclick={openTerminal}
          >
            <span class="nav-icon-wrap relative">
              <Icon name="terminal" />
              {#if connectedTerminals > 0}
                <span
                  data-testid="terminal-count"
                  title={copy.connectedTerminals(connectedTerminals)}
                  class="term-badge absolute -right-2.5 -top-2 grid h-4 min-w-[1rem] place-items-center rounded-full bg-primary px-1 text-[10px] font-semibold leading-none text-primary-fg ring-2 ring-surface"
                >
                  {connectedTerminals > 99 ? '99+' : connectedTerminals}
                </span>
              {/if}
            </span>
            <span
              class="nav-label truncate"
              style="--stagger: {shownSelectors.length * 25}ms;"
              aria-hidden={$sidebarCollapsed}
            >
              {copy.nav.terminal}
            </span>
          </button>
        </li>
      </ul>
    </div>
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

<style>
  .sidebar-shell {
    --sb-dur: 320ms;
    --sb-ease: cubic-bezier(0.34, 1.24, 0.64, 1);
    --sb-icon-ease: cubic-bezier(0.34, 1.35, 0.64, 1);
  }

  .sidebar-header {
    transition: padding var(--sb-dur) var(--sb-ease);
  }
  .sidebar-shell.collapsed .sidebar-header {
    padding-left: 0.5rem;
    padding-right: 0.375rem;
  }

  .brand-title {
    max-width: 8rem;
    opacity: 1;
    transform: translateX(0);
    transition:
      max-width var(--sb-dur) var(--sb-ease),
      opacity 180ms ease 80ms,
      transform var(--sb-dur) var(--sb-ease),
      margin var(--sb-dur) var(--sb-ease);
  }
  .sidebar-shell.collapsed .brand-title {
    max-width: 0;
    opacity: 0;
    margin-left: 0;
    transform: translateX(-8px);
    pointer-events: none;
    transition:
      max-width var(--sb-dur) var(--sb-ease),
      opacity 115ms ease 0ms,
      transform 160ms ease 0ms,
      margin var(--sb-dur) var(--sb-ease);
  }

  .chev-group {
    transform-origin: 12px 12px;
    transition: transform var(--sb-dur) var(--sb-icon-ease);
  }
  .chev-front {
    transform-origin: 12px 12px;
    transition: transform 295ms var(--sb-icon-ease);
  }
  .chev-back {
    transform-origin: 12px 12px;
    transition: transform 345ms var(--sb-icon-ease) 26ms;
  }
  .sidebar-shell.collapsed .chev-front,
  .sidebar-shell.collapsed .chev-back {
    transform: rotate(180deg);
  }
  .sidebar-toggle-wrap:hover .chev-group {
    transform: scale(1.08);
  }
  .sidebar-toggle-wrap:active .chev-group {
    transform: scale(0.92);
  }

  .nav-icon-wrap {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 1rem;
    height: 1rem;
    flex-shrink: 0;
    transform: translateX(0);
    transition: transform var(--sb-dur) var(--sb-ease);
  }
  /* Collapsed rail width is `var(--rail-w)`; nav has 0.5rem horizontal padding and
     each row has 0.75rem left padding, so shifting by `var(--rail-w)/2 - 1.75rem`
     smoothly glides the 1rem icon to exact horizontal center on macOS and non-macOS. */
  .sidebar-shell.collapsed .nav-icon-wrap {
    transform: translateX(calc(var(--rail-w) / 2 - 1.75rem));
  }

  .nav-label {
    margin-left: 0.75rem;
    white-space: nowrap;
    opacity: 1;
    transform: translateX(0);
    transition:
      opacity 190ms ease calc(65ms + var(--stagger, 0ms)),
      transform var(--sb-dur) var(--sb-ease) var(--stagger, 0ms);
  }
  .sidebar-shell.collapsed .nav-label {
    opacity: 0;
    transform: translateX(-10px);
    pointer-events: none;
    transition:
      opacity 110ms ease 0ms,
      transform 150ms ease 0ms;
  }

  .term-badge {
    transition: transform var(--sb-dur) var(--sb-icon-ease);
  }
  .sidebar-shell.collapsed .term-badge {
    transform: scale(1.04);
  }

  @media (prefers-reduced-motion: reduce) {
    .sidebar-header,
    .brand-title,
    .chev-group,
    .chev-front,
    .chev-back,
    .nav-icon-wrap,
    .nav-label,
    .term-badge {
      transition: none !important;
    }
  }
</style>
