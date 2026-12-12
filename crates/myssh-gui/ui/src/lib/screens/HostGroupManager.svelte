<script lang="ts">
  import { onMount, tick } from 'svelte';
  import type { HostGroupDto } from '$lib/bindings';
  import Modal from '$lib/components/Modal.svelte';
  import { Button, Icon } from '$lib/theme';
  import HostGroupEditor from './HostGroupEditor.svelte';
  import HostGroupGlyph from './HostGroupGlyph.svelte';

  let {
    groups,
    onSave,
    onDelete,
    onClose
  }: {
    groups: readonly HostGroupDto[];
    onSave: (group: HostGroupDto) => Promise<void>;
    onDelete: (id: string) => Promise<void>;
    onClose: () => void;
  } = $props();

  let editing = $state<{ group?: HostGroupDto } | null>(null);
  let removing = $state<HostGroupDto | null>(null);
  let busy = $state(false);
  let error = $state('');
  let addButton: HTMLButtonElement;
  let removeCancel = $state<HTMLButtonElement>();
  let returnFocus: HTMLElement | null = null;

  onMount(() => addButton.focus());

  function openEditor(button: EventTarget | null, group?: HostGroupDto): void {
    returnFocus = button instanceof HTMLElement ? button : null;
    editing = { group };
  }

  async function openRemove(button: EventTarget | null, group: HostGroupDto): Promise<void> {
    returnFocus = button instanceof HTMLElement ? button : null;
    error = '';
    removing = group;
    await tick();
    removeCancel?.focus();
  }

  async function closeChild(): Promise<void> {
    if (busy) return;
    editing = null;
    removing = null;
    await tick();
    (returnFocus?.isConnected ? returnFocus : addButton)?.focus();
  }

  async function remove(): Promise<void> {
    if (!removing || busy) return;
    busy = true;
    error = '';
    try {
      await onDelete(removing.id);
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      busy = false;
    }
    if (!error) await closeChild();
  }

  const iconButton =
    'grid h-8 w-8 shrink-0 place-items-center rounded-lg text-muted transition hover:bg-surface-inset ' +
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus';
</script>

<Modal label="管理分组" onClose={onClose}>
  <div class="flex min-h-0 flex-col" inert={editing !== null || removing !== null}>
    {@render managerContent()}
  </div>
</Modal>

{#snippet managerContent()}
  <header class="flex shrink-0 items-center justify-between border-b border-default px-5 py-3">
    <h2 class="text-sm font-semibold">管理分组</h2>
    <Button variant="icon" title="关闭" onclick={onClose}>
      <Icon name="close" size={16} />
    </Button>
  </header>
  <div class="min-h-0 overflow-y-auto px-5 py-4">
    {#if groups.length}
      <ul class="divide-y divide-default">
        {#each groups as group (group.id)}
          <li class="flex items-center gap-2.5 py-2">
            <HostGroupGlyph icon={group.icon} color={group.color} tile />
            <span class="min-w-0 flex-1 truncate text-sm font-medium" title={group.name}>{group.name}</span>
            <button
              type="button"
              class="{iconButton} hover:text-fg"
              aria-label="编辑分组 {group.name}"
              title="编辑分组"
              onclick={(e) => openEditor(e.currentTarget, group)}
            >
              <Icon name="edit" size={15} />
            </button>
            <button
              type="button"
              class="{iconButton} hover:text-status-crit"
              aria-label="删除分组 {group.name}"
              title="删除分组"
              onclick={(e) => void openRemove(e.currentTarget, group)}
            >
              <Icon name="trash" size={15} />
            </button>
          </li>
        {/each}
      </ul>
    {:else}
      <p class="py-4 text-center text-sm text-muted">暂无自定义分组</p>
    {/if}
  </div>
  <footer class="flex shrink-0 justify-end border-t border-default px-5 py-3">
    <button
      bind:this={addButton}
      type="button"
      class="inline-flex items-center gap-2 rounded-full bg-primary px-4 py-2 text-sm font-medium text-primary-fg hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
      onclick={(e) => openEditor(e.currentTarget)}
    >
      <Icon name="plus" size={15} />
      新建分组
    </button>
  </footer>
{/snippet}

{#if editing}
  <HostGroupEditor group={editing.group} {onSave} onClose={() => void closeChild()} />
{:else if removing}
  <Modal label="删除分组" onClose={() => void closeChild()}>
    <div class="space-y-3 px-5 py-4">
      <h2 class="text-sm font-semibold">删除分组</h2>
      <p class="break-words text-sm text-muted">删除「{removing.name}」后，仍可在「全部主机」中查看其中的主机。</p>
      {#if error}<p role="alert" class="text-xs text-status-crit">{error}</p>{/if}
      <div class="flex justify-end gap-2 pt-1">
        <button
          bind:this={removeCancel}
          type="button"
          class="rounded-full px-4 py-2.5 text-sm text-muted hover:bg-surface-inset focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
          disabled={busy}
          onclick={() => void closeChild()}
        >取消</button>
        <Button variant="primary" disabled={busy} onclick={() => void remove()}>确认删除分组</Button>
      </div>
    </div>
  </Modal>
{/if}
