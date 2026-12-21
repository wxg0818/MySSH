<script lang="ts">
  // Popover for choosing which connected terminals participate in synchronized input (M1).
  // Uses a draft selection so checking boxes never broadcasts accidentally until the
  // user explicitly clicks "Start sync" or "Apply changes".
  import { onMount } from 'svelte';
  import { Icon, StatusDot } from '$lib/theme';
  import { hosts } from '$lib/stores/hosts';
  import { sessions, sessionLabel, sessionStatusDot, type Session } from '$lib/stores/sessions';
  import { findGroupContainingSession, listLeaves, paneLayouts } from '$lib/stores/paneLayout';
  import { displayHostname, streamerMode } from '$lib/stores/streamer';
  import { terminalSync } from '$lib/stores/terminalSync';
  import { syncSplitOnly } from '$lib/stores/settings';
  import { shellCopy } from './shellCopy';

  let {
    focusedSessionId = null,
    onClose
  }: {
    focusedSessionId?: number | null;
    onClose: () => void;
  } = $props();

  const copy = $derived($shellCopy.terminalSync);

  // Determine which terminal session ids belong to the currently visible split group.
  const currentSplitIds = $derived.by(() => {
    const set = new Set<number>();
    if (focusedSessionId == null) return set;
    const found = findGroupContainingSession($paneLayouts, focusedSessionId);
    const layout = found ? $paneLayouts.get(found.groupId) : undefined;
    if (layout) {
      for (const leaf of listLeaves(layout.root)) {
        set.add(leaf.sessionId);
      }
    } else {
      set.add(focusedSessionId);
    }
    return set;
  });

  interface Candidate {
    session: Session;
    label: string;
    address: string;
    inCurrentSplit: boolean;
    selectable: boolean;
    disabledReason: string | null;
  }

  const candidates: Candidate[] = $derived.by(() => {
    void $terminalSync;
    const list: Candidate[] = [];
    for (const s of $sessions) {
      if (s.kind !== 'terminal') continue;
      const host = $hosts.find((h) => h.name === s.hostName);
      const address = host ? `${host.user}@${displayHostname(host.hostname, $streamerMode)}` : '';
      const snap = terminalSync.getEndpointStatus(s.id);
      let disabledReason: string | null = null;
      if (s.status !== 'connected' || !snap?.available) {
        disabledReason = copy.badgeUnavailable;
      } else if (snap.sensitive) {
        disabledReason = copy.badgeSensitive;
      } else if (snap.altScreen) {
        disabledReason = copy.badgeAltScreen;
      }
      const inCurrentSplit = currentSplitIds.has(s.id);
      if ($syncSplitOnly && !inCurrentSplit) continue;
      list.push({
        session: s,
        label: sessionLabel(s),
        address,
        inCurrentSplit,
        selectable: disabledReason === null,
        disabledReason
      });
    }
    return list;
  });

  let search = $state('');
  let draftIds = $state<Set<number>>(new Set());

  onMount(() => {
    if ($terminalSync.phase !== 'idle' && $terminalSync.memberIds.size > 0) {
      draftIds = new Set($terminalSync.memberIds);
    } else {
      // Seed draft with selectable terminals in the current split if >= 2, otherwise empty.
      const splitSelectable = candidates
        .filter((c) => c.inCurrentSplit && c.selectable)
        .map((c) => c.session.id);
      draftIds = new Set(splitSelectable.length >= 2 ? splitSelectable : []);
    }
  });

  const filtered = $derived.by(() => {
    const q = search.trim().toLowerCase();
    if (!q) return candidates;
    return candidates.filter(
      (c) => c.label.toLowerCase().includes(q) || c.address.toLowerCase().includes(q)
    );
  });

  const splitGroup = $derived(filtered.filter((c) => c.inCurrentSplit));
  const otherGroup = $derived(filtered.filter((c) => !c.inCurrentSplit));

  const backgroundCount = $derived.by(() => {
    let n = 0;
    for (const id of draftIds) {
      if (!currentSplitIds.has(id)) n += 1;
    }
    return n;
  });

  const canConfirm = $derived(draftIds.size >= 2);
  const isRunning = $derived($terminalSync.phase !== 'idle');
  const resumeBlockedReason = $derived.by(() => {
    if ($terminalSync.sensitiveIds.size > 0) {
      const names = [...$terminalSync.sensitiveIds]
        .map((id) => {
          const s = $sessions.find((entry) => entry.id === id);
          return s ? sessionLabel(s) : `#${id}`;
        })
        .join(', ');
      return copy.statusPausedSensitive(names);
    }
    if ($terminalSync.altScreenIds.size > 0) {
      return copy.statusPausedAlt;
    }
    return undefined;
  });

  function toggleId(id: number): void {
    const next = new Set(draftIds);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    draftIds = next;
  }

  function selectCurrentSplit(): void {
    draftIds = new Set(
      candidates.filter((c) => c.inCurrentSplit && c.selectable).map((c) => c.session.id)
    );
  }

  function selectAll(): void {
    draftIds = new Set(candidates.filter((c) => c.selectable).map((c) => c.session.id));
  }

  function clearDraft(): void {
    draftIds = new Set();
  }

  function applySelection(): void {
    if (!canConfirm) return;
    const ok = isRunning ? terminalSync.updateMembers(draftIds) : terminalSync.start(draftIds);
    if (ok) onClose();
  }

  function onWindowKeydown(e: KeyboardEvent): void {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
    }
  }
</script>

<svelte:window onkeydown={onWindowKeydown} />

<div
  role="dialog"
  aria-label={copy.title}
  tabindex="-1"
  onkeydown={onWindowKeydown}
  class="absolute right-0 top-9 z-50 flex w-80 max-w-[calc(100vw-24px)] flex-col overflow-hidden rounded-xl border border-default bg-surface-raised shadow-soft"
>
  <!-- Header -->
  <div class="flex items-center justify-between gap-2 border-b border-default px-3.5 py-2.5">
    <div class="min-w-0">
      <div class="flex items-center gap-2">
        <span class="text-xs font-semibold text-fg">{copy.title}</span>
        {#if $terminalSync.phase === 'active'}
          <span class="rounded-full bg-status-warn/15 px-1.5 py-0.5 text-[10px] font-medium text-status-warn">
            {copy.badgeSynced}
          </span>
        {:else if $terminalSync.phase === 'paused'}
          <span class="rounded-full bg-surface-inset px-1.5 py-0.5 text-[10px] font-medium text-muted">
            {copy.badgePaused}
          </span>
        {/if}
      </div>
      <p class="mt-0.5 truncate text-[11px] text-muted">{copy.subtitle}</p>
    </div>
    <button
      type="button"
      class="grid h-6 w-6 shrink-0 place-items-center rounded text-muted transition hover:bg-surface-inset hover:text-fg"
      aria-label={copy.cancel}
      onclick={onClose}
    >
      <Icon name="close" size={14} />
    </button>
  </div>

  <!-- Running controls -->
  {#if isRunning}
    <div class="flex items-center gap-1.5 border-b border-default bg-surface-inset/50 px-3.5 py-2 text-xs">
      {#if $terminalSync.phase === 'paused'}
        <button
          type="button"
          class="flex-1 rounded-md bg-primary px-2.5 py-1 text-xs font-medium text-primary-fg transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
          disabled={Boolean(resumeBlockedReason)}
          title={resumeBlockedReason}
          onclick={() => {
            if (terminalSync.resume()) onClose();
          }}
        >
          {copy.resume}
        </button>
      {:else}
        <button
          type="button"
          class="flex-1 rounded-md border border-default bg-surface px-2.5 py-1 text-xs font-medium text-fg transition hover:bg-surface-inset"
          onclick={() => terminalSync.pause('manual')}
        >
          {copy.pause}
        </button>
      {/if}
      <button
        type="button"
        class="rounded-md border border-status-crit/40 bg-status-crit/10 px-2.5 py-1 text-xs font-medium text-status-crit transition hover:bg-status-crit/20"
        onclick={() => {
          terminalSync.stop();
          onClose();
        }}
      >
        {copy.stop}
      </button>
    </div>
  {/if}

  <!-- Quick actions + Search -->
  <div class="space-y-2 border-b border-default px-3.5 py-2">
    <div class="flex items-center gap-1.5 text-[11px]">
      <button
        type="button"
        class="rounded-md border border-default bg-surface px-2 py-0.5 text-muted transition hover:bg-surface-inset hover:text-fg"
        onclick={selectCurrentSplit}
      >
        {copy.selectSplit}
      </button>
      {#if !$syncSplitOnly}
        <button
          type="button"
          class="rounded-md border border-default bg-surface px-2 py-0.5 text-muted transition hover:bg-surface-inset hover:text-fg"
          onclick={selectAll}
        >
          {copy.selectAll}
        </button>
      {/if}
      <button
        type="button"
        class="ml-auto rounded-md px-1.5 py-0.5 text-muted transition hover:text-fg"
        onclick={clearDraft}
      >
        {copy.clear}
      </button>
    </div>
    {#if candidates.length > 4}
      <input
        type="text"
        bind:value={search}
        placeholder={copy.searchPlaceholder}
        class="h-7 w-full rounded-md border border-default bg-surface px-2 text-xs text-fg outline-none focus:border-primary"
      />
    {/if}
  </div>

  <!-- Candidate list -->
  <div class="max-h-60 overflow-y-auto px-2 py-1.5 text-xs">
    {#snippet renderRow(c: Candidate)}
      {@const checked = draftIds.has(c.session.id)}
      {@const canToggle = c.selectable || checked}
      <label
        class="flex items-center gap-2 rounded-lg px-2 py-1.5 transition {canToggle
          ? 'cursor-pointer hover:bg-surface-inset/70'
          : 'cursor-not-allowed opacity-50'} {!c.selectable && checked ? 'opacity-75' : ''}"
      >
        <input
          type="checkbox"
          class="accent-primary"
          checked={checked}
          disabled={!canToggle}
          onchange={() => toggleId(c.session.id)}
        />
        <StatusDot status={sessionStatusDot[c.session.status]} size={7} />
        <div class="min-w-0 flex-1">
          <div class="flex items-center gap-1.5">
            <span class="truncate font-medium text-fg">{c.label}</span>
            {#if c.session.id === focusedSessionId}
              <span class="shrink-0 rounded bg-primary-soft px-1 py-0.5 text-[10px] text-primary">
                {copy.badgeFocused}
              </span>
            {:else if !c.inCurrentSplit}
              <span class="shrink-0 rounded bg-surface-inset px-1 py-0.5 text-[10px] text-muted">
                {copy.badgeBackground}
              </span>
            {/if}
            {#if c.disabledReason}
              <span class="ml-auto shrink-0 rounded bg-status-warn/15 px-1 py-0.5 text-[10px] text-status-warn">
                {c.disabledReason}
              </span>
            {/if}
          </div>
          {#if c.address}
            <div class="truncate font-mono text-[10.5px] text-muted">{c.address}</div>
          {/if}
        </div>
      </label>
    {/snippet}

    {#if splitGroup.length > 0}
      <div class="px-2 py-1 text-[10.5px] font-semibold text-faint">{copy.groupCurrentSplit}</div>
      {#each splitGroup as c (c.session.id)}
        {@render renderRow(c)}
      {/each}
    {/if}

    {#if otherGroup.length > 0}
      <div class="mt-1 px-2 py-1 text-[10.5px] font-semibold text-faint">{copy.groupOtherTabs}</div>
      {#each otherGroup as c (c.session.id)}
        {@render renderRow(c)}
      {/each}
    {/if}

    {#if filtered.length === 0}
      <p class="py-6 text-center text-xs text-faint">{copy.minTwoHint}</p>
    {/if}
  </div>

  <!-- Footer -->
  <div class="border-t border-default bg-surface-inset/40 px-3.5 py-2.5 space-y-2">
    <div class="text-[11px] {canConfirm ? 'text-muted' : 'text-status-warn'}">
      {#if canConfirm}
        {copy.selectedSummary(draftIds.size, backgroundCount)}
      {:else}
        {copy.minTwoHint}
      {/if}
    </div>
    <div class="flex items-center justify-end gap-1.5">
      <button
        type="button"
        class="rounded-md px-2.5 py-1 text-xs text-muted transition hover:bg-surface-inset hover:text-fg"
        onclick={onClose}
      >
        {copy.cancel}
      </button>
      <button
        type="button"
        disabled={!canConfirm}
        class="rounded-md bg-primary px-3 py-1 text-xs font-medium text-primary-fg transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
        onclick={applySelection}
      >
        {isRunning ? copy.apply : copy.start}
      </button>
    </div>
  </div>
</div>
