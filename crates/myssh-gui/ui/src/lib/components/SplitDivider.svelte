<script lang="ts">
  // Draggable divider between two panes (doc/split-pane-implementation.md §8).
  // Positioned by the caller (routes/+page.svelte) as a thin absolutely-placed
  // overlay — percentage math from paneLayout.logic.ts's ratioFromPointer, same
  // as the terminal/SFTP side-panel divider, generalized to either axis.
  //
  // This divider is NOT nested inside a flex container that happens to equal its
  // own split node's rect (that was the earlier design, retired along with
  // PaneSplitter.svelte — see paneLayout.logic.ts's collectDividers for why: a
  // flex-nested renderer physically relocates leaf CONTENT into a different part
  // of the component tree on every split, which makes Svelte treat a live
  // TerminalView as a brand new instance and silently reconnects it). Dividers
  // hold no live state, so being told their own split node's rect explicitly
  // (rather than measuring a flex-container ancestor via the DOM) is both safer
  // and sufficient.
  import type { SplitDirection } from '$lib/stores/paneLayout';
  import { MAX_RATIO, MIN_RATIO, clampRatio, ratioFromPointer } from '$lib/stores/paneLayout.logic';

  let {
    direction,
    ratio,
    rect,
    getContainerRect,
    onRatio
  }: {
    direction: SplitDirection;
    /** The first child's current share (0-100); this divider reports the dragged
     *  value back up, it never holds state of its own. */
    ratio: number;
    /** The percentage rect, within the whole workspace, that this divider's own
     *  split node occupies (both its children's combined area) — needed to
     *  translate a workspace-relative pointer position into this split's own
     *  0-100 ratio. */
    rect: { top: number; left: number; width: number; height: number };
    /** Returns the workspace element's current pixel rect. Called fresh on every
     *  pointer move (never cached), so a window resize mid-drag is handled for
     *  free. */
    getContainerRect: () => DOMRect;
    onRatio: (ratio: number) => void;
  } = $props();

  let pointerId: number | undefined;
  let dragging = $state(false);

  function start(e: PointerEvent): void {
    if (e.button !== 0) return;
    e.preventDefault();
    pointerId = e.pointerId;
    dragging = true;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  }

  function move(e: PointerEvent): void {
    if (!dragging || pointerId !== e.pointerId) return;
    const container = getContainerRect();
    const next =
      direction === 'row'
        ? ratioFromPointer(
            'row',
            e.clientX,
            container.left + (rect.left / 100) * container.width,
            (rect.width / 100) * container.width
          )
        : ratioFromPointer(
            'column',
            e.clientY,
            container.top + (rect.top / 100) * container.height,
            (rect.height / 100) * container.height
          );
    onRatio(next);
  }

  function end(e: PointerEvent): void {
    if (pointerId !== e.pointerId) return;
    const target = e.currentTarget as HTMLElement;
    if (target.hasPointerCapture(e.pointerId)) target.releasePointerCapture(e.pointerId);
    pointerId = undefined;
    dragging = false;
  }

  function byKeyboard(e: KeyboardEvent): void {
    const step = e.shiftKey ? 5 : 2;
    let next: number | undefined;
    if (direction === 'row') {
      if (e.key === 'ArrowLeft') next = ratio - step;
      else if (e.key === 'ArrowRight') next = ratio + step;
    } else {
      if (e.key === 'ArrowUp') next = ratio - step;
      else if (e.key === 'ArrowDown') next = ratio + step;
    }
    if (next === undefined) return;
    e.preventDefault();
    onRatio(clampRatio(next));
  }
</script>

<div
  role="slider"
  tabindex="0"
  aria-label={direction === 'row' ? '调整左右分屏比例' : '调整上下分屏比例'}
  aria-orientation={direction === 'row' ? 'vertical' : 'horizontal'}
  aria-valuemin={MIN_RATIO}
  aria-valuemax={MAX_RATIO}
  aria-valuenow={Math.round(ratio)}
  class="group absolute inset-0 touch-none bg-transparent p-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus {direction ===
  'row'
    ? 'cursor-col-resize'
    : 'cursor-row-resize'}"
  onpointerdown={start}
  onpointermove={move}
  onpointerup={end}
  onpointercancel={end}
  onkeydown={byKeyboard}
>
  <!-- Two layers, not one: a wide translucent BAND (bg-surface-inset, a real top-
       level `colors` key, 8px) that reads as a clear "seam" / channel between the
       two panes at rest, plus a crisp 2px line (border-strong — NOT border-default,
       which is barely a shade off the surrounding surface and reads as no line at
       all) centered inside it. Either layer alone was the previous "can't see any
       boundary" complaint: the hairline-only version depended entirely on one low-
       contrast 2px line; a band-only version would have no crisp edge. Both
       brighten further via `group-hover`/the dragging override. -->
  <span
    class="pointer-events-none absolute bg-surface-inset transition-colors group-hover:bg-connect-surface {direction ===
    'row'
      ? 'inset-y-0 left-1/2 w-2 -translate-x-1/2'
      : 'inset-x-0 top-1/2 h-2 -translate-y-1/2'}"
    class:bg-connect-surface={dragging}
  ></span>
  <span
    class="pointer-events-none absolute border-strong transition-colors group-hover:border-primary {direction === 'row'
      ? 'inset-y-0 left-1/2 w-0 -translate-x-1/2 border-l-2'
      : 'inset-x-0 top-1/2 h-0 -translate-y-1/2 border-t-2'}"
    class:border-primary={dragging}
  ></span>
</div>
