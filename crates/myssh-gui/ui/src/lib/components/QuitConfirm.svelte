<script lang="ts">
  // Asks before a quit cuts off live work (stores/quit.ts). Cancel holds the focus, so
  // a stray Enter or a key meant for the terminal never quits.
  //
  // Localized (2026-12-02 follow-up): this dialog stayed English under a zh-CN
  // interface — it had never been given a `$language`-driven `copy` object, the
  // pattern Settings.svelte/SftpView.svelte already use. `summary` itself now
  // arrives pre-localized from quit.ts's `describeLiveWork` (which reads
  // `$language` at the moment the dialog opens); this component only needed to
  // localize the surrounding chrome — title, checkbox, the tray/menu-bar link,
  // and the two buttons.
  import Modal from './Modal.svelte';
  import { confirmQuit, quitPrompt } from '$lib/stores/quit';
  import { traySupport } from '$lib/stores/tray';
  import { activeEntity } from '$lib/stores/activeEntity';
  import { language } from '$lib/stores/language';
  import { isMac } from '$lib/platform';

  let { summary }: { summary: string } = $props();

  let dontAsk = $state(false);
  let quitting = $state(false);
  let cancelButton = $state<HTMLButtonElement>();

  const COPY = {
    en: {
      title: 'Quit MySSH?',
      body: (s: string) => `${s} will be closed.`,
      dontAskAgain: "Don't ask again",
      keepMenuBar: 'Keep running in the menu bar instead',
      keepTray: 'Keep running in the tray instead',
      cancel: 'Cancel',
      quit: 'Quit'
    },
    zh: {
      title: '退出 MySSH？',
      body: (s: string) => `将关闭 ${s}。`,
      dontAskAgain: '不再询问',
      keepMenuBar: '改为保留在菜单栏中运行',
      keepTray: '改为保留在系统托盘中运行',
      cancel: '取消',
      quit: '退出'
    }
  } as const;
  const copy = $derived($language === 'zh-CN' ? COPY.zh : COPY.en);

  // `autofocus` yields to whatever holds the focus, often a live terminal.
  $effect(() => cancelButton?.focus());

  function cancel(): void {
    quitPrompt.set(null);
  }

  function keepRunning(): void {
    cancel();
    activeEntity.selectSettings();
  }

  async function quit(): Promise<void> {
    quitting = true;
    try {
      if (dontAsk) await confirmQuit.set(false);
      const { getCurrentWindow } = await import('@tauri-apps/api/window');
      await getCurrentWindow().destroy();
    } catch {
      quitting = false;
    }
  }

  const button =
    'inline-flex items-center justify-center rounded-full px-7 py-2.5 text-sm font-medium transition ' +
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus disabled:opacity-50';
</script>

<Modal label={copy.title} onClose={cancel}>
  <div class="space-y-3 px-5 py-4">
    <h2 class="text-sm font-semibold">{copy.title}</h2>
    <p class="text-sm text-muted">{copy.body(summary)}</p>
    <label class="flex items-center gap-2 text-sm text-muted">
      <input type="checkbox" class="accent-primary" bind:checked={dontAsk} />
      {copy.dontAskAgain}
    </label>
    {#if $traySupport.available}
      <button
        type="button"
        class="text-left text-sm text-fg underline underline-offset-2 hover:text-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
        onclick={keepRunning}
      >
        {isMac ? copy.keepMenuBar : copy.keepTray}
      </button>
    {/if}
    <div class="flex justify-end gap-2 pt-1">
      <button
        bind:this={cancelButton}
        type="button"
        class="{button} text-muted hover:bg-surface-inset hover:text-fg"
        onclick={cancel}
      >
        {copy.cancel}
      </button>
      <button
        type="button"
        class="{button} bg-status-crit text-bg hover:opacity-90 active:scale-[0.98]"
        disabled={quitting}
        onclick={quit}
      >
        {copy.quit}
      </button>
    </div>
  </div>
</Modal>
