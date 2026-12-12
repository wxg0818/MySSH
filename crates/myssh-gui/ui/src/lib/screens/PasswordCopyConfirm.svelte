<script lang="ts">
  // The copy action keeps password retrieval behind this explicit confirmation. The
  // caller writes the returned value to the system clipboard; edit-form hydration is
  // handled separately by HostEditor.
  import { onMount } from 'svelte';
  import Modal from '$lib/components/Modal.svelte';
  import { Button, Icon } from '$lib/theme';

  let {
    hostName,
    onConfirm,
    onCancel
  }: { hostName?: string; onConfirm: () => void; onCancel: () => void } = $props();

  let actions = $state<HTMLElement>();
  onMount(() => actions?.querySelector('button')?.focus());
</script>

<Modal label="确认复制密码" onClose={onCancel}>
  <div class="space-y-3 px-5 py-4">
    <div class="flex items-start gap-3">
      <span class="mt-0.5 text-status-warn"><Icon name="warning" size={18} /></span>
      <div class="min-w-0 space-y-1">
        <h2 class="text-sm font-semibold">确认复制密码</h2>
        <p class="text-sm text-muted">
          {#if hostName}
            将复制 <span class="font-mono text-fg">{hostName}</span> 的密码到系统剪贴板，请确认当前为安全环境。
          {:else}
            密码将写入到系统剪贴板，请确认当前为安全环境。
          {/if}
        </p>
      </div>
      <button
        type="button"
        class="ml-auto shrink-0 rounded-lg p-1 text-muted transition hover:bg-surface-inset hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
        aria-label="关闭"
        title="关闭"
        onclick={onCancel}
      >
        <Icon name="close" size={15} />
      </button>
    </div>
    <div class="flex justify-end gap-2 pt-1" bind:this={actions}>
      <Button variant="ghost" onclick={onCancel}>取消</Button>
      <Button variant="primary" onclick={onConfirm}>复制密码</Button>
    </div>
  </div>
</Modal>
