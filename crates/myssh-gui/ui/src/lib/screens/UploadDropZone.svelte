<script lang="ts">
  import { tick } from 'svelte';
  import { Icon } from '$lib/theme';
  import { dialogs } from '$lib/stores/dialogs';
  import { palette } from '$lib/stores/palette';

  let {
    active,
    dropActive,
    onChoose
  }: {
    active: boolean;
    dropActive: boolean;
    onChoose: (directory: boolean) => void;
  } = $props();

  let open = $state(false);
  let root: HTMLDivElement;
  let trigger: HTMLButtonElement;
  let menu = $state<HTMLDivElement>();

  $effect(() => {
    if (!active || dropActive || $dialogs.length > 0 || $palette.open) open = false;
  });

  function close(refocus: boolean): void {
    open = false;
    if (refocus) trigger?.focus();
  }

  async function toggle(): Promise<void> {
    if (!active) return;
    if (open) return close(true);
    open = true;
    await tick();
    if (open && active) menu?.querySelector<HTMLButtonElement>('button')?.focus();
  }

  function onWindowPointerDown(event: PointerEvent): void {
    if (open && !root?.contains(event.target as Node)) close(false);
  }

  function onWindowKeyDown(event: KeyboardEvent): void {
    if (!open || event.key !== 'Escape' || $dialogs.length > 0 || $palette.open) return;
    event.preventDefault();
    close(true);
  }

  function onMenuKeyDown(event: KeyboardEvent): void {
    const items = [...(menu?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [])];
    const index = items.indexOf(document.activeElement as HTMLButtonElement);
    let next: number;
    if (event.key === 'ArrowDown') next = (index + 1) % items.length;
    else if (event.key === 'ArrowUp') next = (index - 1 + items.length) % items.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = items.length - 1;
    else return;
    event.preventDefault();
    items[next]?.focus();
  }

  function choose(directory: boolean): void {
    close(false);
    onChoose(directory);
  }

  const itemClass =
    'flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm text-muted ' +
    'hover:bg-surface-inset hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus';
</script>

<svelte:window onpointerdown={onWindowPointerDown} onkeydown={onWindowKeyDown} />

<div bind:this={root} data-drop-zone class="relative mx-3 mb-3 shrink-0">
  <button
    bind:this={trigger}
    type="button"
    aria-label="上传文件或文件夹"
    aria-haspopup="menu"
    aria-expanded={open}
    class="sftp-drop-zone flex w-full flex-col items-center justify-center gap-1 rounded-xl border border-dashed
      px-4 py-4 text-center text-xs text-faint transition hover:border-strong hover:text-fg
      focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus
      {dropActive ? 'border-primary bg-primary-soft text-primary ring-2 ring-primary/30' : 'border-strong'}"
    onclick={() => void toggle()}
  >
    <Icon name="upload" size={18} />
    <span class="sftp-drop-full">点击选择或拖放文件、文件夹上传</span>
    <span class="sftp-drop-short">点击或拖放上传</span>
  </button>

  {#if open && active}
    <div
      bind:this={menu}
      role="menu"
      aria-label="选择上传内容"
      tabindex="-1"
      class="absolute bottom-full right-0 z-30 mb-2 w-full rounded-xl border border-default bg-surface-raised p-1.5 shadow-soft"
      onkeydown={onMenuKeyDown}
    >
      <button type="button" role="menuitem" class={itemClass} onclick={() => choose(false)}>
        <Icon name="file" size={14} />
        选择文件
      </button>
      <button type="button" role="menuitem" class={itemClass} onclick={() => choose(true)}>
        <Icon name="folder" size={14} />
        选择文件夹
      </button>
    </div>
  {/if}
</div>

<style>
  .sftp-drop-short {
    display: none;
  }

  @container (max-width: 150px) {
    .sftp-drop-zone {
      padding: 0.5rem;
    }

    .sftp-drop-full {
      display: none;
    }

    .sftp-drop-short {
      display: inline;
    }
  }
</style>
