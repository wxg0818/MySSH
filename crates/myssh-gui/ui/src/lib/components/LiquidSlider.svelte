<script lang="ts">
  // Liquid slider (track fill + thumb + floating numeric bubble driven by one shared
  // percentage & easing curve). Click/keyboard jumps animate all three parts in unison;
  // pointer-captured drags switch to 0ms direct tracking with subtle velocity tilt.
  import { onDestroy } from 'svelte';

  interface Props {
    value: number;
    min?: number;
    max?: number;
    step?: number;
    label: string;
    valueText?: string;
    onChange: (value: number) => void;
  }

  let { value, min = 0, max = 100, step = 1, label, valueText, onChange }: Props = $props();

  let sliderEl = $state<HTMLDivElement>();
  let railEl = $state<HTMLSpanElement>();
  let dragging = $state(false);
  let bubbleVisible = $state(false);
  let tilt = $state(0);
  let lastClientX = 0;
  let hideTimer: ReturnType<typeof setTimeout> | undefined;

  const pct = $derived(
    max > min ? Math.max(0, Math.min(100, ((value - min) / (max - min)) * 100)) : 0
  );

  function clampStep(raw: number): number {
    const stepped = Math.round((raw - min) / step) * step + min;
    return Math.max(min, Math.min(max, stepped));
  }

  function valueFromPointer(clientX: number): number {
    const el = railEl ?? sliderEl;
    if (!el) return value;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return value;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    return clampStep(min + ratio * (max - min));
  }

  function scheduleHide(delay = 900): void {
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      if (!dragging) bubbleVisible = false;
    }, delay);
  }

  /** Briefly pop the floating numeric bubble (called by companion step buttons). */
  export function pulseBubble(): void {
    bubbleVisible = true;
    tilt = 0;
    scheduleHide(900);
  }

  function onPointerDown(e: PointerEvent): void {
    if (e.button !== 0 || !sliderEl) return;
    e.preventDefault();
    sliderEl.setPointerCapture(e.pointerId);
    const next = valueFromPointer(e.clientX);
    const jumpPct = max > min ? (Math.abs(next - value) / (max - min)) * 100 : 0;
    lastClientX = e.clientX;
    bubbleVisible = true;
    tilt = 0;
    // Clicking far along the track glides fill + thumb + bubble together on the spring curve;
    // pressing near the thumb enters immediate 0ms drag tracking.
    if (jumpPct > 8) {
      dragging = false;
      onChange(next);
      scheduleHide(950);
    } else {
      dragging = true;
      clearTimeout(hideTimer);
      onChange(next);
    }
  }

  function onPointerMove(e: PointerEvent): void {
    if (!sliderEl || !sliderEl.hasPointerCapture(e.pointerId)) return;
    const dx = e.clientX - lastClientX;
    if (!dragging && Math.abs(dx) < 3) return;
    dragging = true;
    bubbleVisible = true;
    clearTimeout(hideTimer);
    tilt = Math.max(-8, Math.min(8, dx * 0.75));
    lastClientX = e.clientX;
    const next = valueFromPointer(e.clientX);
    if (next !== value) onChange(next);
  }

  function endDrag(e: PointerEvent): void {
    if (sliderEl && sliderEl.hasPointerCapture(e.pointerId)) {
      sliderEl.releasePointerCapture(e.pointerId);
    }
    if (dragging) {
      dragging = false;
      tilt = 0;
      scheduleHide(650);
    }
  }

  function onKeydown(e: KeyboardEvent): void {
    const bigStep = Math.max(step, Math.round((max - min) / 10));
    let next: number | null = null;
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') next = clampStep(value + Math.max(step, 5));
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') next = clampStep(value - Math.max(step, 5));
    else if (e.key === 'PageUp') next = clampStep(value + bigStep);
    else if (e.key === 'PageDown') next = clampStep(value - bigStep);
    else if (e.key === 'Home') next = min;
    else if (e.key === 'End') next = max;
    if (next === null) return;
    e.preventDefault();
    dragging = false;
    tilt = 0;
    bubbleVisible = true;
    onChange(next);
    scheduleHide(900);
  }

  onDestroy(() => clearTimeout(hideTimer));
</script>

<div
  bind:this={sliderEl}
  role="slider"
  tabindex="0"
  aria-label={label}
  aria-valuemin={min}
  aria-valuemax={max}
  aria-valuenow={value}
  aria-valuetext={valueText ?? String(value)}
  class="liquid-slider relative flex h-7 w-40 cursor-pointer select-none items-center px-2 touch-none outline-none sm:w-48"
  class:dragging
  class:show-bubble={bubbleVisible}
  style:--pct="{pct}%"
  style:--tilt="{tilt.toFixed(1)}deg"
  onpointerdown={onPointerDown}
  onpointermove={onPointerMove}
  onpointerup={endDrag}
  onpointercancel={endDrag}
  onkeydown={onKeydown}
>
  <!-- Rail containing block: fill, thumb, and floating numeric bubble all share exact 0..100% bounds -->
  <span bind:this={railEl} class="liquid-track relative block w-full rounded-full bg-surface-inset">
    <span
      data-liquid-bubble
      aria-hidden="true"
      class="liquid-bubble pointer-events-none absolute whitespace-nowrap rounded-lg bg-primary px-2.5 py-1 text-xs font-semibold tabular-nums text-primary-fg shadow-soft"
    >
      {value}
    </span>
    <span class="liquid-fill absolute inset-y-0 left-0 rounded-full bg-primary"></span>
    <span class="liquid-thumb absolute top-1/2 rounded-full border-2 border-primary bg-surface shadow-soft"></span>
  </span>
</div>

<style>
  .liquid-slider {
    --slider-dur: 260ms;
    --slider-ease: cubic-bezier(0.22, 1, 0.36, 1);
  }

  .liquid-slider.dragging {
    --slider-dur: 0ms;
  }

  .liquid-track {
    height: 0.375rem;
    transition: height 160ms ease;
  }

  .liquid-slider:hover .liquid-track,
  .liquid-slider.dragging .liquid-track {
    height: 0.5rem;
  }

  .liquid-fill {
    width: var(--pct);
    transition: width var(--slider-dur) var(--slider-ease);
  }

  .liquid-thumb {
    left: var(--pct);
    width: 1.0625rem;
    height: 1.0625rem;
    transform: translate(-50%, -50%) scale(1);
    transition:
      left var(--slider-dur) var(--slider-ease),
      transform 180ms cubic-bezier(0.34, 1.56, 0.64, 1),
      box-shadow 180ms ease;
  }

  .liquid-slider:focus-visible .liquid-thumb {
    box-shadow:
      0 0 0 3px var(--focus-ring),
      var(--shadow-soft);
  }

  .liquid-slider:hover .liquid-thumb {
    transform: translate(-50%, -50%) scale(1.08);
  }

  .liquid-slider.dragging .liquid-thumb {
    transform: translate(-50%, -50%) scaleX(1.18) scaleY(0.92);
    box-shadow:
      0 0 0 4px color-mix(in srgb, var(--primary) 18%, transparent),
      var(--shadow-soft);
  }

  .liquid-bubble {
    left: var(--pct);
    bottom: calc(100% + 0.85rem);
    opacity: 0;
    transform: translateX(-50%) translateY(0.35rem) scale(0.86) rotate(var(--tilt, 0deg));
    transition:
      left var(--slider-dur) var(--slider-ease),
      opacity 180ms ease,
      transform 220ms cubic-bezier(0.34, 1.56, 0.64, 1);
  }

  .liquid-bubble::after {
    content: '';
    position: absolute;
    left: 50%;
    top: 100%;
    width: 0.45rem;
    height: 0.45rem;
    background: var(--primary);
    border-radius: 1px;
    transform: translate(-50%, -50%) rotate(45deg);
  }

  .liquid-slider.show-bubble .liquid-bubble,
  .liquid-slider.dragging .liquid-bubble {
    opacity: 1;
    transform: translateX(-50%) translateY(0) scale(1) rotate(var(--tilt, 0deg));
  }

  @media (prefers-reduced-motion: reduce) {
    .liquid-slider,
    .liquid-track,
    .liquid-fill,
    .liquid-thumb,
    .liquid-bubble {
      --slider-dur: 0ms;
      transition: none !important;
    }
  }
</style>
