<script lang="ts">
  // The copy action keeps password retrieval behind this explicit high-risk confirmation.
  // The caller writes the returned value to the system clipboard; edit-form hydration is
  // handled separately by HostEditor.
  import DangerConfirmModal from '$lib/components/DangerConfirmModal.svelte';
  import { language } from '$lib/stores/language';

  let {
    hostName,
    onConfirm,
    onCancel
  }: { hostName?: string; onConfirm: () => void; onCancel: () => void } = $props();

  const isZh = $derived($language === 'zh-CN');
</script>

<DangerConfirmModal {onConfirm} {onCancel}>
  {#snippet descriptionSlot()}
    {#if isZh}
      {#if hostName}
        即将复制 <span class="font-mono font-semibold text-fg">{hostName}</span> 的明文密码到系统剪贴板，可能带来凭据泄露等不可逆的安全影响，请确认是否继续？
      {:else}
        即将把明文密码写入系统剪贴板，可能带来凭据泄露等不可逆的安全影响，请确认是否继续？
      {/if}
    {:else if hostName}
      The plaintext password for <span class="font-mono font-semibold text-fg">{hostName}</span> will be copied to the system clipboard, which may cause irreversible credential exposure. Continue?
    {:else}
      The plaintext password will be copied to the system clipboard, which may cause irreversible credential exposure. Continue?
    {/if}
  {/snippet}
</DangerConfirmModal>
