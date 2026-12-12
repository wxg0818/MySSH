<script lang="ts">
  // A searchable, tag-filterable checklist of hosts (2026-12-11). Shared by the run
  // dialog, which picks the hosts of one run, and HostMultiSelect, which picks a
  // snippet's saved targets. The caller owns the selection; this list only reports
  // toggles. Rows match the run dialog's long-standing ones (status dot, name,
  // user@address masked in streamer mode), and ↑/↓ move between them.
  //
  // Below the search, tabs (hostPicker.ts): "all hosts", where the list opens, then
  // one per dashboard group that has hosts. A group's tab lists only its hosts and
  // selects them all; on the tab already shown, a fully selected group clears. The
  // hosts stay individually removable, which leaves the tab partly selected. Hosts
  // in no group appear under "all hosts" only.
  import type { HostDto } from '$lib/bindings';
  import { Icon, StatusDot } from '$lib/theme';
  import { statuses } from '$lib/stores/statuses';
  import { hostStatusDot } from '$lib/stores/palette';
  import { streamerMode, displayHostname } from '$lib/stores/streamer';
  import { snippetCopy } from './snippetCopy';
  import { hostGroups } from '$lib/stores/hostGroups';
  import HostGroupGlyph from './HostGroupGlyph.svelte';
  import {
    groupClick,
    groupEntries,
    groupState,
    pickedCount,
    visibleHosts,
    type PickerView
  } from './hostPicker';

  let {
    choices,
    selected,
    onToggle,
    onSelectMany,
    onDeselectMany,
    highlight = null,
    tag = $bindable(null),
    autofocus = false,
    onBackspaceEmpty
  }: {
    /** One row per host name, in host-list order. */
    choices: HostDto[];
    selected: ReadonlySet<string>;
    onToggle: (name: string) => void;
    onSelectMany: (names: string[]) => void;
    /** Deselects a whole group at once; without it, each host is toggled off. */
    onDeselectMany?: (names: string[]) => void;
    /** A host to light up, as the chip of it under the pointer. */
    highlight?: string | null;
    /** The tag the list is filtered to, if any. */
    tag?: string | null;
    autofocus?: boolean;
    /** Backspace in an empty search field (the multi-select drops its last chip). */
    onBackspaceEmpty?: () => void;
  } = $props();

  const copy = $derived($snippetCopy);
  let query = $state('');
  let listEl = $state<HTMLUListElement>();

  const allTags = $derived([...new Set(choices.flatMap((h) => h.tags))].sort((a, b) => a.localeCompare(b)));
  // Not narrowed by the search: a group is always one click away.
  const groups = $derived(groupEntries(choices, $hostGroups));
  // Every open starts on "all hosts" (the panel mounts this list afresh).
  let view = $state<PickerView>('all');
  // A group whose last host went away falls back to "all hosts".
  const current = $derived(view === 'all' || groups.some((g) => g.id === view) ? view : 'all');
  const shown = $derived(
    visibleHosts(choices, $hostGroups, current, query).filter((h) => tag == null || h.tags.includes(tag))
  );

  function clickTab(id: PickerView): void {
    const entry = id === 'all' ? undefined : groups.find((g) => g.id === id);
    if (entry) {
      const { kind, names } = groupClick(entry.members, selected, current === id);
      if (kind === 'add') {
        if (names.length) onSelectMany(names);
      } else if (onDeselectMany) onDeselectMany(names);
      else names.forEach(onToggle);
    }
    view = id;
  }

  const allNames = $derived(choices.map((h) => h.name));
  const tabBase =
    'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium transition ' +
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus';
  const unselectedShown = $derived(shown.filter((h) => !selected.has(h.name)).map((h) => h.name));

  function focusOnMount(node: HTMLInputElement): void {
    if (autofocus) node.focus();
  }

  function onSearchKey(e: KeyboardEvent): void {
    if (e.key === 'Backspace' && !query && onBackspaceEmpty) {
      e.preventDefault();
      onBackspaceEmpty();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      listEl?.querySelector<HTMLElement>('button[role="checkbox"]')?.focus();
    }
  }

  function onListKey(e: KeyboardEvent): void {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const rows = [...(listEl?.querySelectorAll<HTMLElement>('button[role="checkbox"]') ?? [])];
    const at = rows.indexOf(document.activeElement as HTMLElement);
    if (at < 0) return;
    e.preventDefault();
    rows[(at + (e.key === 'ArrowDown' ? 1 : rows.length - 1)) % rows.length]?.focus();
  }

  const chip =
    'rounded-full border px-2 py-0.5 text-[11px] font-medium transition focus-visible:outline-none ' +
    'focus-visible:ring-2 focus-visible:ring-focus';
</script>

{#snippet tab(id: PickerView, name: string, members: string[], entry?: (typeof groups)[number])}
  {@const mark = groupState(members, selected)}
  {@const picked = pickedCount(members, selected)}
  {@const active = current === id}
  <button
    type="button"
    role="tab"
    aria-selected={active}
    aria-label={id === 'all' ? name : copy.groupChip(name)}
    title={id === 'all' ? undefined : copy.groupChipTitle(name, picked, members.length)}
    class="{tabBase} {id !== 'all' && mark === 'full'
      ? `bg-primary-soft text-connect ${active ? 'border-primary' : 'border-primary-border'}`
      : active
        ? 'border-transparent bg-surface-inset text-fg'
        : 'border-default bg-surface text-fg hover:border-strong'}"
    onclick={() => clickTab(id)}
  >
    {#if entry}
      <HostGroupGlyph icon={entry.group.icon} color={entry.group.color} />
    {:else}
      <Icon name="layers" size={13} />
    {/if}
    <span class="max-w-[8rem] truncate">{name}</span>
    <span class="font-mono text-[11px] tabular-nums {id !== 'all' && mark === 'full' ? 'opacity-80' : 'text-faint'}">
      {mark === 'mixed' ? `${picked}/${members.length}` : members.length}
    </span>
  </button>
{/snippet}

<div class="space-y-2">
  <label
    class="flex items-center gap-2 rounded-lg border border-default bg-surface px-3 py-2 text-sm transition focus-within:border-primary"
  >
    <span class="text-faint"><Icon name="search" size={13} /></span>
    <!-- `type="search"`: a searchbox, so it never reads as one of the run dialog's
         parameter fields. -->
    <input
      type="search"
      use:focusOnMount
      bind:value={query}
      onkeydown={onSearchKey}
      class="min-w-0 flex-1 bg-transparent text-fg outline-none placeholder:text-faint"
      placeholder={copy.searchHosts}
      aria-label={copy.searchHosts}
    />
  </label>

  {#if groups.length}
    <div class="flex flex-wrap items-center gap-1.5" role="tablist" aria-label={copy.groupsLabel}>
      {@render tab('all', copy.allHostsTab, allNames)}
      {#each groups as entry (entry.id)}
        {@render tab(entry.id, entry.group.name, entry.members, entry)}
      {/each}
    </div>
  {/if}

  {#if allTags.length}
    <div class="flex flex-wrap items-center gap-1.5" role="group" aria-label={copy.hostTagsLabel}>
      {#each allTags as t (t)}
        <button
          type="button"
          aria-pressed={tag === t}
          class="{chip} {tag === t
            ? 'border-primary-border bg-primary-soft text-primary'
            : 'border-default text-muted hover:border-strong hover:text-fg'}"
          onclick={() => (tag = tag === t ? null : t)}
        >
          {t}
        </button>
      {/each}
    </div>
  {/if}

  {#if unselectedShown.length > 0 && (tag != null || query.trim())}
    <button
      type="button"
      class="text-xs font-medium text-muted underline-offset-2 hover:text-fg hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
      onclick={() => onSelectMany(unselectedShown)}
    >
      {copy.selectShown(unselectedShown.length)}
    </button>
  {/if}

  {#if shown.length === 0}
    <p class="px-1 py-2 text-sm text-muted">{choices.length ? copy.noHostMatch : copy.noHosts}</p>
  {:else}
    <ul class="space-y-1" bind:this={listEl}>
      {#each shown as host (host.name)}
        {@const checked = selected.has(host.name)}
        <li>
          <button
            type="button"
            role="checkbox"
            aria-checked={checked}
            aria-label={host.name}
            class="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm text-fg transition
              focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus
              {host.name === highlight
              ? 'bg-primary-hl'
              : checked
                ? 'bg-primary-soft hover:bg-primary-hl'
                : 'hover:bg-surface-inset'}"
            onclick={() => onToggle(host.name)}
            onkeydown={onListKey}
          >
            <span
              class="grid h-4 w-4 shrink-0 place-items-center rounded border {checked
                ? 'border-primary bg-primary text-primary-fg'
                : 'border-strong'}"
            >
              {#if checked}<Icon name="check" size={11} />{/if}
            </span>
            <StatusDot status={hostStatusDot($statuses.get(host.name))} />
            <span class="min-w-0 flex-1 truncate font-semibold">{host.name}</span>
            <span class="shrink-0 truncate font-mono text-xs text-muted">
              {host.user}@{displayHostname(host.hostname, $streamerMode)}
            </span>
          </button>
        </li>
      {/each}
    </ul>
  {/if}
</div>
