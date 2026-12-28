<script lang="ts">
  // Shared toggle switch (track + thumb) used by every Settings switch
  // (streamer mode, update check-on-startup, tray hidden-host access, ...).
  // Extracted so the elastic-capsule thumb animation (app.css
  // `.switch-thumb` / `.switch-thumb-animate`) lives and is tuned in one
  // place instead of three copies of the same Tailwind class string drifting
  // apart over time.
  //
  // The animation is one-shot: `.switch-thumb-animate` is added only for the
  // duration of the CSS animation and removed on `animationend`, so the thumb
  // is a plain static circle at rest and a later toggle re-triggers the same
  // keyframes from a clean state rather than being skipped because the class
  // was already present.
  interface Props {
    on: boolean;
    label: string;
    enabled?: boolean;
    toggle: () => void;
  }
  let { on, label, enabled = true, toggle }: Props = $props();

  let animating = $state(false);

  function handleClick() {
    toggle();
    animating = true;
  }
</script>

<button
  type="button"
  role="switch"
  aria-checked={on}
  aria-label={label}
  disabled={!enabled}
  onclick={handleClick}
  class="relative h-6 w-[3.25rem] shrink-0 rounded-full transition disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus {on
    ? 'bg-primary'
    : 'bg-surface-inset'}"
>
  <span
    class="switch-thumb {animating ? 'switch-thumb-animate' : ''}"
    data-on={on}
    onanimationend={() => (animating = false)}
  ></span>
</button>
