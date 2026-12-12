<script lang="ts">
  // A host-scoped snippet's targets (2026-12-11): picked hosts and, optionally, tags
  // matched when the snippet runs. Chips show the choice; the panel below them opens
  // the shared HostPickerList. A filtered tag can be kept as a target itself, so
  // hosts that gain the tag later are included too. A host that has since been
  // deleted or renamed stays a chip, marked, until the user removes it.
  import type { HostDto } from '$lib/bindings';
  import { Icon } from '$lib/theme';
  import HostPickerList from './HostPickerList.svelte';
  import { snippetCopy } from './snippetCopy';

  let {
    choices,
    hosts = $bindable([]),
    hostTags = $bindable([]),
    labelledby
  }: {
    choices: HostDto[];
    hosts: string[];
    hostTags: string[];
    /** Id of the field label. */
    labelledby: string;
  } = $props();

  const copy = $derived($snippetCopy);
  let open = $state(false);
  // The chip under the pointer, lit in the list too.
  let hovered = $state<string | null>(null);
  let tag = $state<string | null>(null);
  const selected = $derived(new Set(hosts));
  const known = $derived(new Set(choices.map((h) => h.name)));

  function toggle(name: string): void {
    hosts = hosts.includes(name) ? hosts.filter((h) => h !== name) : [...hosts, name];
  }

  function selectMany(names: string[]): void {
    hosts = [...hosts, ...names.filter((n) => !hosts.includes(n))];
  }

  function deselectMany(names: string[]): void {
    hosts = hosts.filter((h) => !names.includes(h));
  }

  function toggleTag(t: string): void {
    hostTags = hostTags.includes(t) ? hostTags.filter((x) => x !== t) : [...hostTags, t];
  }

  function dropLast(): void {
    if (hostTags.length) hostTags = hostTags.slice(0, -1);
    else if (hosts.length) hosts = hosts.slice(0, -1);
  }

  // Escape closes the panel, not the dialog it sits in.
  function onPanelKey(e: KeyboardEvent): void {
    if (e.key === 'Escape') {
      e.stopPropagation();
      open = false;
    }
  }

  const chipBase = 'inline-flex max-w-full items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium';
  const removeBtn =
    'grid h-4 w-4 shrink-0 place-items-center rounded-full opacity-70 hover:opacity-100 ' +
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus';
</script>

<div class="space-y-2">
  <div
    class="flex max-h-[5.75rem] min-h-[2.375rem] w-full flex-wrap items-center gap-1.5 overflow-y-auto rounded-lg border bg-surface px-2 py-1.5 transition
      {open ? 'border-primary' : 'border-default'}"
    role="group"
    aria-labelledby={labelledby}
  >
    {#each hosts as name (name)}
      {@const gone = !known.has(name)}
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <!-- The hover only lights the matching row in the list; nothing to operate. -->
      <span
        class="{chipBase} transition {gone
          ? 'bg-surface-inset text-faint line-through'
          : hovered === name
            ? 'bg-primary-soft text-connect'
            : 'bg-surface-inset text-fg'}"
        title={name}
        onmouseenter={() => (hovered = name)}
        onmouseleave={() => (hovered = null)}
      >
        <span class="truncate">{name}</span>
        {#if gone}<span class="no-underline">· {copy.missingHost}</span>{/if}
        <button type="button" class={removeBtn} aria-label={copy.removeTarget(name)} onclick={() => toggle(name)}>
          <Icon name="close" size={10} />
        </button>
      </span>
    {/each}
    {#each hostTags as t (t)}
      <span class="{chipBase} border border-default text-muted">
        <span class="truncate">{copy.tagTarget(t)}</span>
        <button type="button" class={removeBtn} aria-label={copy.removeTarget(copy.tagTarget(t))} onclick={() => toggleTag(t)}>
          <Icon name="close" size={10} />
        </button>
      </span>
    {/each}
    <button
      type="button"
      class="ml-auto inline-flex min-w-0 flex-1 items-center justify-end gap-1 rounded px-1 text-left text-sm text-faint hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
      aria-label={copy.chooseHostsLabel}
      aria-expanded={open}
      onclick={() => (open = !open)}
    >
      {#if !hosts.length && !hostTags.length}<span class="flex-1 truncate">{copy.chooseHosts}</span>{/if}
      <span class="text-faint transition {open ? 'rotate-180' : ''}"><Icon name="chevron" size={14} /></span>
    </button>
  </div>

  {#if open}
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div class="space-y-2 rounded-xl border border-default bg-surface p-2.5 shadow-soft" onkeydown={onPanelKey}>
      <HostPickerList
        {choices}
        {selected}
        onToggle={toggle}
        onSelectMany={selectMany}
        onDeselectMany={deselectMany}
        highlight={hovered}
        bind:tag
        autofocus
        onBackspaceEmpty={dropLast}
      />
      {#if tag}
        {@const kept = hostTags.includes(tag)}
        <button
          type="button"
          role="checkbox"
          aria-checked={kept}
          class="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-muted hover:bg-surface-inset hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
          onclick={() => tag && toggleTag(tag)}
        >
          <span class="grid h-4 w-4 shrink-0 place-items-center rounded border border-current">
            {#if kept}<Icon name="check" size={11} />{/if}
          </span>
          {copy.matchTag(tag)}
        </button>
      {/if}
      <div class="flex justify-end">
        <button
          type="button"
          class="rounded-full px-3 py-1 text-xs font-medium text-muted hover:bg-surface-inset hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
          onclick={() => (open = false)}
        >
          {copy.done}
        </button>
      </div>
    </div>
  {/if}
</div>
