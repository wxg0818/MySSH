<script lang="ts">
  // Reusable horizontal fluid-droplet highlight wrapper for segmented tabs & radiogroups.
  // Measures the active `[data-fluid-key]` button via offsetLeft/offsetTop/offsetWidth/offsetHeight
  // + ResizeObserver so language changes and responsive resizes stay pixel-flush.
  import type { Snippet } from 'svelte';

  let {
    activeKey,
    order = [],
    class: className = '',
    role,
    ariaLabel,
    ariaLabelledby,
    tabindex,
    onkeydown,
    children
  }: {
    activeKey: string;
    order?: readonly string[];
    class?: string;
    role?: string;
    ariaLabel?: string;
    ariaLabelledby?: string;
    tabindex?: number;
    onkeydown?: (e: KeyboardEvent) => void;
    children: Snippet;
  } = $props();

  let trackEl = $state<HTMLDivElement>();
  let pillRect = $state<{ left: number; top: number; width: number; height: number } | null>(null);
  let pillAnimated = $state(false);
  let pillStretch = $state<'none' | 'near' | 'far'>('none');
  let pillAnimKey = $state(0);
  let previousKey: string | null = null;

  function syncPill(key: string, animate: boolean): void {
    if (!trackEl) return;
    const btn = [...trackEl.querySelectorAll<HTMLElement>('[data-fluid-key]')].find(
      (el) => el.dataset.fluidKey === key
    );
    if (!btn) return;
    const next = {
      left: btn.offsetLeft,
      top: btn.offsetTop,
      width: btn.offsetWidth,
      height: btn.offsetHeight
    };
    if (animate && previousKey !== null && previousKey !== key) {
      const prevIdx = order.indexOf(previousKey);
      const nextIdx = order.indexOf(key);
      const dist = prevIdx >= 0 && nextIdx >= 0 ? Math.abs(nextIdx - prevIdx) : 1;
      pillAnimated = true;
      pillStretch = dist >= 2 ? 'far' : 'near';
      pillAnimKey += 1;
    } else if (!animate) {
      pillAnimated = false;
      pillStretch = 'none';
    }
    pillRect = next;
    previousKey = key;
  }

  $effect(() => {
    const key = activeKey;
    if (!trackEl) return;
    syncPill(key, previousKey !== null && previousKey !== key);
  });

  $effect(() => {
    const el = trackEl;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      syncPill(activeKey, false);
    });
    ro.observe(el);
    return () => ro.disconnect();
  });
</script>

<div
  bind:this={trackEl}
  {role}
  aria-label={ariaLabel}
  aria-labelledby={ariaLabelledby}
  {tabindex}
  {onkeydown}
  class="relative {className}"
>
  {#if pillRect}
    <div
      data-fluid-pill
      aria-hidden="true"
      class="fluid-pill-wrap"
      class:fluid-pill-animated={pillAnimated}
      style:top="{pillRect.top}px"
      style:bottom="auto"
      style:height="{pillRect.height}px"
      style:width="{pillRect.width}px"
      style:transform="translate3d({pillRect.left}px, 0, 0)"
    >
      {#key pillAnimKey}
        <div
          class="fluid-pill-body fluid-pill-rounded-lg {pillStretch === 'far'
            ? 'fluid-pill-stretch-far'
            : pillStretch === 'near'
              ? 'fluid-pill-stretch-near'
              : ''}"
          onanimationend={() => (pillStretch = 'none')}
        ></div>
      {/key}
    </div>
  {/if}
  {@render children()}
</div>
