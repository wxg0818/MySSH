<script lang="ts">
  import { activeEntity } from '$lib/stores/activeEntity';
  import { hosts } from '$lib/stores/hosts';
  import { closeSession } from '$lib/stores/navigation';
  import {
    sessions,
    sessionStatusDot,
    sessionTitle
  } from '$lib/stores/sessions';
  import { displayHostname, streamerMode } from '$lib/stores/streamer';
  import { Icon, StatusDot } from '$lib/theme';

  const TOOLTIP_DELAY_MS = 300;

  let {
    sidePanelOpen = false,
    sidePanelWidth = 22
  }: {
    sidePanelOpen?: boolean;
    sidePanelWidth?: number;
  } = $props();

  let tooltip = $state<{ id: number; left: number; top: number } | null>(null);
  let tooltipTimer: ReturnType<typeof setTimeout> | undefined;

  function connectionSummary(hostName: string): string {
    const host = $hosts.find((entry) => entry.name === hostName);
    if (!host) return '';
    return `${host.user}@${displayHostname(host.hostname, $streamerMode)}:${host.port}`;
  }

  function scheduleTooltip(id: number, event: MouseEvent): void {
    if (tooltipTimer !== undefined) clearTimeout(tooltipTimer);
    const target = event.currentTarget;
    if (!(target instanceof HTMLElement)) return;
    tooltipTimer = setTimeout(() => {
      tooltipTimer = undefined;
      if (!target.isConnected) return;
      const rect = target.getBoundingClientRect();
      tooltip = { id, left: rect.left, top: rect.bottom + 8 };
    }, TOOLTIP_DELAY_MS);
  }

  function hideTooltip(): void {
    if (tooltipTimer !== undefined) {
      clearTimeout(tooltipTimer);
      tooltipTimer = undefined;
    }
    tooltip = null;
  }
</script>

<div
  class="relative z-30 shrink-0 bg-surface pointer-events-none {$sessions.length > 0
    ? 'border-b border-default'
    : ''}"
  style:width={sidePanelOpen ? `calc(100% - ${sidePanelWidth}%)` : undefined}
>
  {#if $sessions.length > 0 && $activeEntity.kind === 'session'}
    <nav
      aria-label="Connections"
      class="pointer-events-none flex h-[var(--sessionbar-h)] min-h-6 items-center gap-2 overflow-x-auto px-3 py-0"
    >
      {#each $sessions.filter((s) => !(s.kind === 'sftp' && s.pairedTo != null)) as s (s.id)}
        {@const active = $activeEntity.kind === 'session' && $activeEntity.id === s.id}
        {@const summary = connectionSummary(s.hostName)}
        <div
          role="group"
          aria-label={sessionTitle(s)}
          class="pointer-events-auto relative flex h-9 w-[calc(var(--rail-w)-0.5rem)] min-w-[calc(var(--rail-w)-0.5rem)] max-w-[calc(var(--rail-w)-0.5rem)] shrink-0 items-center rounded-lg border transition {active
            ? 'border-transparent bg-accent text-accent-fg'
            : 'border-default bg-surface-inset text-muted hover:border-strong hover:text-fg'}"
          onmouseenter={(event) => scheduleTooltip(s.id, event)}
          onmouseleave={hideTooltip}
        >
          <button
            type="button"
            class="flex h-full min-w-0 flex-1 items-center gap-2 rounded-l-lg px-2 py-0 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
            aria-label={sessionTitle(s)}
            aria-current={active ? 'true' : undefined}
            onclick={() => activeEntity.activateSession(s.id)}
          >
            <StatusDot status={sessionStatusDot[s.status]} size={8} />
            <Icon name={s.kind} size={16} />
          </button>
          <button
            type="button"
            class="grid h-full w-7 shrink-0 place-items-center rounded-r-lg opacity-70 transition hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
            title="Close {sessionTitle(s)}"
            aria-label="Close {sessionTitle(s)}"
            onclick={() => closeSession(s.id)}
          >
            <Icon name="close" size={14} />
          </button>
        </div>
      {/each}
    </nav>
  {/if}
  {#if tooltip}
    {@const tooltipSession = $sessions.find((session) => session.id === tooltip?.id)}
    {#if tooltipSession}
      {@const tooltipSummary = connectionSummary(tooltipSession.hostName)}
      <div
        role="tooltip"
        class="pointer-events-none fixed z-[70] max-w-[min(28rem,calc(100vw-1rem))] rounded-lg border border-default bg-surface-raised px-3 py-2 text-xs text-fg shadow-soft"
        style:left={`${tooltip.left}px`}
        style:top={`${tooltip.top}px`}
      >
        <div class="font-medium">{sessionTitle(tooltipSession)}</div>
        {#if tooltipSummary}
          <div class="mt-0.5 break-all font-mono text-muted">{tooltipSummary}</div>
        {/if}
      </div>
    {/if}
  {/if}
</div>
