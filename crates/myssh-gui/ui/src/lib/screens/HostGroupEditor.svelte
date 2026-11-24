<script lang="ts">
  import { onMount } from 'svelte';
  import type { HostGroupDto } from '$lib/bindings';
  import Modal from '$lib/components/Modal.svelte';
  import { Button, Icon } from '$lib/theme';
  import { ALL_HOSTS_LABEL, GROUP_COLORS, GROUP_ICONS, NO_GROUP_LABEL, groupColor, groupIcon } from './hostGroups';
  import HostGroupGlyph from './HostGroupGlyph.svelte';

  let {
    group,
    onSave,
    onClose
  }: {
    group?: HostGroupDto;
    onSave: (group: HostGroupDto) => Promise<void>;
    onClose: () => void;
  } = $props();

  // The editor is created for one group and remounted when opened again.
  // svelte-ignore state_referenced_locally
  let name = $state(group?.name ?? '');
  // svelte-ignore state_referenced_locally
  let icon = $state(groupIcon(group?.icon ?? ''));
  // svelte-ignore state_referenced_locally
  let color = $state(groupColor(group?.color ?? '').id);
  let nameInput: HTMLInputElement;
  let saving = $state(false);
  let error = $state('');
  const title = $derived(group ? '编辑分组' : '新建分组');

  onMount(() => nameInput.focus());

  function newGroupId(): string {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  }

  async function save(): Promise<void> {
    if (saving) return;
    const trimmed = name.trim();
    if (trimmed === ALL_HOSTS_LABEL || trimmed === NO_GROUP_LABEL) {
      error = '此名称已用于系统选项，请使用其他名称';
      return;
    }
    saving = true;
    error = '';
    try {
      await onSave({ id: group?.id ?? newGroupId(), name: trimmed, icon, color });
      onClose();
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      saving = false;
    }
  }

  function close(): void {
    if (!saving) onClose();
  }

  const choice =
    'grid h-9 w-9 place-items-center rounded-lg border transition hover:bg-surface-inset ' +
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus';
  const selected = 'border-connect-border bg-connect-surface';
</script>

<Modal label={title} onClose={close}>
  <form
    class="flex min-h-0 flex-col"
    onsubmit={(e) => {
      e.preventDefault();
      void save();
    }}
  >
    <header class="flex items-center justify-between border-b border-default px-5 py-3">
      <h2 class="text-sm font-semibold">{title}</h2>
      <Button variant="icon" title="关闭" disabled={saving} onclick={close}>
        <Icon name="close" size={16} />
      </Button>
    </header>
    <div class="min-h-0 space-y-4 overflow-y-auto px-5 py-4">
      <label class="block space-y-1.5 text-xs font-medium text-muted">
        <span>分组名称</span>
        <span class="flex items-center gap-2.5">
          <HostGroupGlyph {icon} {color} tile />
          <input
            bind:this={nameInput}
            bind:value={name}
            maxlength="60"
            placeholder="例如 生产环境"
            class="min-w-0 flex-1 rounded-lg bg-surface-inset px-3 py-2 text-sm text-fg outline-none placeholder:text-faint focus-visible:ring-2 focus-visible:ring-focus"
          />
        </span>
      </label>
      <fieldset>
        <legend class="mb-1.5 text-xs font-medium text-muted">颜色</legend>
        <div class="flex flex-wrap gap-1.5">
          {#each GROUP_COLORS as option (option.id)}
            <button
              type="button"
              aria-label={option.label}
              aria-pressed={color === option.id}
              title={option.label}
              class="{choice} {color === option.id ? selected : 'border-transparent'}"
              onclick={() => (color = option.id)}
            >
              <HostGroupGlyph color={option.id} swatch />
            </button>
          {/each}
        </div>
      </fieldset>
      <fieldset>
        <legend class="mb-1.5 text-xs font-medium text-muted">图标</legend>
        <div class="flex flex-wrap gap-1.5">
          {#each GROUP_ICONS as option (option.id)}
            <button
              type="button"
              aria-label={option.label}
              aria-pressed={icon === option.id}
              title={option.label}
              class="{choice} {icon === option.id ? selected : 'border-transparent'}"
              onclick={() => (icon = option.id)}
            >
              <HostGroupGlyph icon={option.id} {color} />
            </button>
          {/each}
        </div>
      </fieldset>
      {#if error}<p role="alert" class="text-xs text-status-crit">{error}</p>{/if}
    </div>
    <footer class="flex justify-end gap-2 border-t border-default px-5 py-3">
      <Button variant="ghost" disabled={saving} onclick={close}>取消</Button>
      <Button variant="primary" type="submit" disabled={saving || !name.trim()}>保存分组</Button>
    </footer>
  </form>
</Modal>
