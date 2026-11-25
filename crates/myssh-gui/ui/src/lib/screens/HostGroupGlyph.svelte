<script lang="ts">
  import { Icon } from '$lib/theme';
  import { groupColor, groupIcon } from './hostGroups';

  let {
    icon = 'folder',
    color = 'slate',
    swatch = false,
    tile = false
  }: { icon?: string; color?: string; swatch?: boolean; tile?: boolean } = $props();

  const tone = $derived(groupColor(color));
</script>

<span
  aria-hidden="true"
  class="glyph inline-grid shrink-0 place-items-center"
  class:swatch
  class:tile
  style:--group-light={tone.light}
  style:--group-dark={tone.dark}
>
  {#if !swatch}
    <Icon name={groupIcon(icon)} size={tile ? 18 : 15} />
  {/if}
</span>

<style>
  .glyph {
    color: var(--group-light);
  }

  :global(:root[data-theme='dark']) .glyph {
    color: var(--group-dark);
  }

  .swatch {
    width: 1.25rem;
    height: 1.25rem;
    border-radius: 50%;
    background: currentColor;
  }

  .tile {
    width: 2.25rem;
    height: 2.25rem;
    border-radius: 0.625rem;
    background: var(--surface-inset);
    background: color-mix(in srgb, currentColor 12%, transparent);
  }
</style>
