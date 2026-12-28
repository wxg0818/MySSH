<script lang="ts">
  // A horizontal "wheel" picker — swipe/scroll left-right to change a bounded
  // integer, like a native horizontal picker strip. Back to horizontal
  // (2026-12-02 follow-up #9, reverting #8's switch to a vertical 1-row
  // strip): a vertical layout only avoiding the earlier height problem by
  // collapsing to one row loses the "see the neighbors" feel entirely: the
  // explicit ask here is to go back to always showing three values at once
  // (1/2/3 resting on 2) — a vertical 3-row strip did that but was visibly
  // taller than the 自动刷新间隔 segmented row beside it (the very complaint
  // follow-up #8 fixed); turning the SAME three-visible-items idea sideways
  // keeps the row-height footprint of #8 (one itemHeight tall) while still
  // showing three values side by side, so neither complaint reopens the
  // other. Pure CSS scroll-snap-x + a settle-detecting scroll listener, same
  // as the vertical version before it — no external dependency, same
  // philosophy as the rest of this app's custom interaction code
  // (sftpPanel.ts, paneLayout.logic.ts).
  import { tick } from 'svelte';

  export interface WheelOption {
    value: number;
    label: string;
  }

  let {
    value,
    min = 0,
    max = 0,
    options,
    onChange,
    itemWidth = 40,
    itemHeight = 32,
    visibleCols = 3,
    label
  }: {
    value: number;
    min?: number;
    max?: number;
    /** Optional discrete value/label pairs; when omitted, integers `min..=max` are used. */
    options?: readonly WheelOption[];
    onChange: (value: number) => void;
    /** Width of one column. Settings.svelte measures the refresh-interval
     *  row's own selected button and passes its width here, so each column
     *  reads as the same size unit as that row's buttons — not a hardcoded
     *  guess at "how wide one digit needs". */
    itemWidth?: number;
    /** Row height — this control is exactly one row tall regardless of
     *  `visibleCols`, since going horizontal (rather than back to a taller
     *  vertical multi-row strip) is the whole point of this pass: showing
     *  more values never grows the control's HEIGHT, only its width. */
    itemHeight?: number;
    /** Must be odd so one column sits exactly centered. 3 by explicit request
     *  (2026-12-02 follow-up #9): rest state shows 1/2/3 around a selection
     *  of 2, nothing more. */
    visibleCols?: number;
    label?: string;
  } = $props();

  const items = $derived<WheelOption[]>(
    options
      ? [...options]
      : Array.from({ length: max - min + 1 }, (_, i) => {
          const n = min + i;
          return { value: n, label: String(n) };
        })
  );
  const selectedIndex = $derived(
    Math.max(
      0,
      items.findIndex((item) => item.value === value)
    )
  );
  const padCols = $derived(Math.floor(visibleCols / 2));
  const containerWidth = $derived(itemWidth * visibleCols);

  let container = $state<HTMLDivElement>();
  let settleTimer: ReturnType<typeof setTimeout> | undefined;
  // Set while this component itself drives scrollLeft (the initial sync, or a
  // click/keyboard pick's own scroll) so the scroll listener doesn't read its
  // own motion as a fresh user pick and re-fire onChange redundantly.
  let programmatic = false;
  // Tracks the value this component last scrolled to, so the $effect below (which
  // reacts to the *prop*) can tell "the store changed under us" apart from "we
  // just told the caller about a pick and the prop echoed back" — both look like
  // `value` changing from this component's point of view.
  // svelte-ignore state_referenced_locally
  let lastSyncedValue = value;
  let wheelStretch = $state<'none' | 'near' | 'far'>('none');
  let wheelAnimKey = $state(0);

  function triggerDroplet(fromIndex: number, toIndex: number): void {
    const dist = Math.abs(toIndex - fromIndex);
    if (dist === 0) return;
    wheelStretch = dist >= 2 ? 'far' : 'near';
    wheelAnimKey += 1;
  }

  function indexForValue(v: number): number {
    const idx = items.findIndex((item) => item.value === v);
    return idx < 0 ? 0 : idx;
  }

  function scrollToValue(v: number, smooth: boolean): void {
    if (!container) return;
    const idx = indexForValue(v);
    programmatic = true;
    if (smooth) {
      container.scrollTo({ left: idx * itemWidth, behavior: 'smooth' });
    } else {
      // Direct property write, not scrollTo({behavior:'instant'}): some WebKit
      // versions (Tauri's engine on macOS) defer 'instant' scrollTo by a frame,
      // so this is what actually guarantees the position lands before paint.
      container.scrollLeft = idx * itemWidth;
    }
  }

  // Re-centers (instantly, no animation) whenever the geometry that scrollLeft
  // is computed from changes — not just once on mount (2026-12-02 follow-up
  // #10): Settings.svelte's `refreshCellWidth` starts at 0 before its hidden
  // measuring span reports a real width, so `itemWidth` itself changes from
  // its 40px default to the real measured value shortly AFTER this component
  // first mounts. `scrollLeft` is a plain DOM property, not reactive — a
  // one-shot mount effect set it once under the stale 40px width and never
  // revisited it. `lastSyncedItemWidth` starts undefined, so this effect
  // already covers the first mount too — no separate one-shot flag needed.
  let lastSyncedItemWidth: number | undefined;
  $effect(() => {
    if (!container || lastSyncedItemWidth === itemWidth) return;
    lastSyncedItemWidth = itemWidth;
    scrollToValue(value, false);
    // The scroll above is synchronous now, but still release the guard on the
    // next frame rather than inline — a stray scroll event from the browser
    // settling scroll-snap after a synchronous write is still possible, and
    // this keeps that from being misread as a user scroll.
    requestAnimationFrame(() => (programmatic = false));
  });

  // An external change to `value` (Settings hydrating the store after this
  // component already mounted, or another instance of this same control) re-centers
  // the strip on it — but skips the re-center when the change is this component's
  // own pick echoing back through the prop, since it is already sitting there.
  $effect(() => {
    if (value !== lastSyncedValue) {
      const prevIdx = indexForValue(lastSyncedValue);
      const nextIdx = indexForValue(value);
      lastSyncedValue = value;
      triggerDroplet(prevIdx, nextIdx);
      scrollToValue(value, true);
    }
  });

  function onScroll(): void {
    if (programmatic || !container) return;
    if (settleTimer !== undefined) clearTimeout(settleTimer);
    // Debounce to "scrolling has stopped" — every intermediate position during a
    // swipe/drag is not itself a pick; only where it comes to rest is.
    settleTimer = setTimeout(() => {
      if (!container || items.length === 0) return;
      const index = Math.min(
        items.length - 1,
        Math.max(0, Math.round(container.scrollLeft / itemWidth))
      );
      const picked = items[index].value;
      const prevIdx = indexForValue(lastSyncedValue);
      lastSyncedValue = picked;
      triggerDroplet(prevIdx, index);
      onChange(picked);
      // Snap precisely even if the browser's own scroll-snap landed a px off.
      scrollToValue(picked, true);
    }, 120);
  }

  async function pick(v: number): Promise<void> {
    if (v === value) return;
    const prevIdx = selectedIndex;
    const nextIdx = indexForValue(v);
    lastSyncedValue = v;
    triggerDroplet(prevIdx, nextIdx);
    onChange(v);
    await tick();
    scrollToValue(v, true);
  }

  function onKeydown(e: KeyboardEvent): void {
    if (items.length === 0) return;
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      const prev = items[Math.max(0, selectedIndex - 1)];
      if (prev) void pick(prev.value);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      const next = items[Math.min(items.length - 1, selectedIndex + 1)];
      if (next) void pick(next.value);
    }
  }
</script>

<!-- Two-layer structure (2026-12-02 follow-up #11 — the actual root cause of
     "1 looks boxed instead of 2", not the itemWidth timing addressed in
     follow-up #10): the highlight band used to be an `absolute` child placed
     directly INSIDE the scrolling element itself (the one with
     `overflow-x-auto`, which is also its own containing block). A plain
     `position: absolute` descendant of its own scrolling ancestor scrolls
     away WITH the rest of that ancestor's content — it is not pinned to the
     visible viewport. (This is exactly the gap `position: sticky` exists to
     close; if plain `absolute` already stayed glued to the viewport during
     scroll, `sticky` would never have been needed.) So every time the strip
     scrolled by one `itemWidth`, the highlight band moved by the same
     amount instead of staying centered — at rest on value 2, that drift was
     exactly enough for the highlight to land on column 1 instead.
     The fix: the highlight now lives in this OUTER wrapper, which owns the
     fixed size/background/rounding and never scrolls itself. The actual
     `overflow-x-auto` element is the INNER div below, a sibling of the
     highlight rather than its parent — so the highlight's containing block
     is this non-scrolling outer box, and `left: 50%` now really does stay
     fixed at the visual center regardless of how far the inner strip has
     scrolled. -->
<div
  class="relative flex overflow-hidden rounded-xl bg-surface-inset"
  style:height="{itemHeight}px"
  style:width="{containerWidth}px"
>
  <div
    class="pointer-events-none absolute inset-y-1 left-1/2 -translate-x-1/2"
    style:width="{itemWidth}px"
  >
    {#key wheelAnimKey}
      <div
        data-wheel-fluid-pill
        class="fluid-pill-body fluid-pill-rounded-lg {wheelStretch === 'far'
          ? 'fluid-pill-stretch-far'
          : wheelStretch === 'near'
            ? 'fluid-pill-stretch-near'
            : ''}"
        onanimationend={() => (wheelStretch = 'none')}
      ></div>
    {/key}
  </div>

  <!-- `relative` here (not just decorative) is what makes this div, a
       positioned descendant, paint ABOVE the highlight above despite coming
       later in the stacking order resolution for non-negative z-index —
       positioned boxes always paint over non-positioned ones; dropping this
       would let the highlight's background cover the button text instead of
       sitting behind it. -->
  <div
    bind:this={container}
    class="wheel-picker relative flex h-full w-full overflow-x-auto overscroll-contain snap-x snap-mandatory {padCols ===
    0
      ? 'no-fade'
      : ''}"
    role="spinbutton"
    aria-label={label}
    aria-valuemin={options ? 0 : min}
    aria-valuemax={options ? Math.max(0, items.length - 1) : max}
    aria-valuenow={options ? selectedIndex : value}
    aria-valuetext={items[selectedIndex]?.label}
    tabindex="0"
    onscroll={onScroll}
    onkeydown={onKeydown}
  >
    <!-- Padding columns left/right so the first/last real item can still
         scroll-snap to the horizontal center, the same trick a native picker
         wheel uses. -->
    <div class="shrink-0" style:width="{itemWidth * padCols}px"></div>
    {#each items as item, idx (item.value)}
      <!-- Per-item fade with distance from the live `value`: rows further from
           the centered selection read progressively dimmer, matching the
           reference look from the earlier vertical pass — carried over
           unchanged, just along the horizontal axis now. -->
      {@const distance = Math.abs(idx - selectedIndex)}
      {@const selected = item.value === value}
      <button
        type="button"
        tabindex="-1"
        aria-pressed={selected}
        class="relative flex shrink-0 items-center justify-center whitespace-nowrap snap-center tabular-nums transition-colors {item.label.length > 3
          ? 'text-xs'
          : 'text-sm'} {selected
          ? 'font-semibold text-primary'
          : 'text-muted'}"
        style:width="{itemWidth}px"
        style:opacity={selected ? 1 : Math.max(0.2, 1 - distance * 0.3)}
        onclick={() => void pick(item.value)}
      >
        {item.label}
      </button>
    {/each}
    <div class="shrink-0" style:width="{itemWidth * padCols}px"></div>
  </div>
</div>

<style>
  /* Scrollbar is pure chrome for a picker the user operates by swipe/scroll or by
     clicking an item directly — showing it adds visual noise without adding
     anything scroll-snap + the center highlight don't already convey. */
  .wheel-picker {
    scrollbar-width: none;
    /* Edge fade along the horizontal axis: items near the left/right edge
       fade toward fully transparent rather than cutting off sharply, so the
       strip reads as a continuous band scrolling past a window. Stays on
       this inner scrolling element (2026-12-02 follow-up #11) rather than
       moving to the outer wrapper — the fade should only ever apply to the
       items as they approach the edge, never to the highlight band, which
       now lives in the outer wrapper precisely so it is NOT subject to this
       element's scroll or clipping. Both prefixes are needed — WebKit
       (Tauri's engine on macOS) only recognizes the prefixed property. */
    -webkit-mask-image: linear-gradient(to right, transparent 0%, black 22%, black 78%, transparent 100%);
    mask-image: linear-gradient(to right, transparent 0%, black 22%, black 78%, transparent 100%);
  }
  /* Cancels the mask above when there are no padding columns to fade INTO
     (visibleCols === 1) — kept for parity with the vertical version's guard,
     even though this control is used at visibleCols=3 today. */
  .wheel-picker.no-fade {
    -webkit-mask-image: none;
    mask-image: none;
  }
  .wheel-picker::-webkit-scrollbar {
    display: none;
  }
</style>
