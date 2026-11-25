<script lang="ts">
  // Project links are available without leaving the current screen.
  import { Icon, type IconName } from '$lib/theme';
  import Logo from './Logo.svelte';
  import Modal from './Modal.svelte';
  import { support } from '$lib/stores/support';
  import { openExternal } from '$lib/ipc/openExternal';
  import { lastError } from '$lib/stores/notifications';

  type Link = { icon: IconName; title: string; locator: string; url: string };

  const links: Link[] = [
    {
      icon: 'star',
      title: 'Star it on GitHub',
      locator: 'github.com/wxg0818/MySSH',
      url: 'https://github.com/wxg0818/MySSH'
    },
    {
      icon: 'download',
      title: 'View MySSH releases',
      locator: 'github.com/wxg0818/MySSH/releases',
      url: 'https://github.com/wxg0818/MySSH/releases/latest'
    }
  ];

  async function go(url: string): Promise<void> {
    try {
      await openExternal(url);
    } catch (e) {
      lastError.set(e instanceof Error ? e.message : String(e));
    }
  }
</script>

<Modal label="Support MySSH" onClose={support.close}>
  <div class="relative p-6">
    <button
      type="button"
      class="absolute right-4 top-4 rounded-full p-1.5 text-muted transition hover:bg-surface-inset hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
      title="Close"
      aria-label="Close"
      onclick={support.close}
    >
      <Icon name="close" size={16} />
    </button>

    <div class="mb-5 flex items-center gap-2.5">
      <Logo size={20} />
      <span class="text-sm font-bold tracking-wide">MySSH</span>
    </div>

    <h2 class="text-xl font-light leading-snug">
      Free and <span class="font-bold">open source</span>, forever.
    </h2>
    <p class="mt-3 text-sm leading-relaxed text-muted">
      No paid tiers, no ads, no upsells. I build MySSH in the open and I do not plan to
      monetize it.
    </p>

    <p class="mt-5 text-[11px] font-medium uppercase tracking-[0.18em] text-faint">
      Two small things help it grow
    </p>

    <div class="mt-2.5 space-y-2.5">
      {#each links as link (link.url)}
        <button
          type="button"
          class="group flex w-full items-center gap-4 rounded-xl border border-default bg-surface px-4 py-3 text-left transition hover:border-strong hover:bg-surface-inset focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
          onclick={() => go(link.url)}
        >
          <span
            class="grid h-10 w-10 shrink-0 place-items-center rounded-full border border-default text-fg transition group-hover:border-strong"
          >
            <Icon name={link.icon} />
          </span>
          <span class="min-w-0 flex-1">
            <span class="block text-sm font-medium">{link.title}</span>
            <span class="block truncate font-mono text-xs text-muted">{link.locator}</span>
          </span>
          <span
            class="shrink-0 text-muted transition-transform group-hover:translate-x-0.5"
            aria-hidden="true">→</span
          >
        </button>
      {/each}
    </div>

  </div>
</Modal>
