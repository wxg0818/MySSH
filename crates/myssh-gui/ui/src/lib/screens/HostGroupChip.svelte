<script lang="ts">
  // A host's dashboard group on its card: the group's own colour, tinted behind its
  // icon and name. Tones come from hostGroups.ts, like HostGroupGlyph.
  import { groupColor } from './hostGroups';
  import HostGroupGlyph from './HostGroupGlyph.svelte';

  let { name, icon, color }: { name: string; icon: string; color: string } = $props();
  const tone = $derived(groupColor(color));
</script>

<span
  class="chip inline-flex max-w-full items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium"
  style:--group-light={tone.light}
  style:--group-dark={tone.dark}
  title="分组：{name}"
  aria-label="分组 {name}"
>
  <HostGroupGlyph {icon} {color} />
  <span class="truncate">{name}</span>
</span>

<style>
  .chip {
    color: var(--group-light);
    background: color-mix(in srgb, var(--group-light) 12%, transparent);
  }

  :global(:root[data-theme='dark']) .chip {
    color: var(--group-dark);
    background: color-mix(in srgb, var(--group-dark) 16%, transparent);
  }
</style>
