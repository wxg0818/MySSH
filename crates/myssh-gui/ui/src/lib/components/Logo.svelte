<script lang="ts">
  // MySSH application mark, shared by the sidebar and support dialog.
  export let size = 24;
  export let color = 'var(--accent)';
  export let title = 'MySSH';
</script>

<span
  class="logo"
  role="img"
  aria-label={title}
  style="--logo-size:{size}px; --logo-color:{color};"
></span>

<style>
  .logo {
    display: inline-block;
    width: var(--logo-size);
    height: var(--logo-size);
    background: var(--logo-color) url(/myssh-icon.png) center / contain no-repeat;
    border-radius: 22%;
  }
</style>
