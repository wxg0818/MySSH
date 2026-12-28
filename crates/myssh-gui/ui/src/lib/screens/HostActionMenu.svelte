<script lang="ts">
  // Shared host action menu for Card, Icon, and List views. Supports both button-anchored
  // dropdowns (`...`) and pointer-anchored right-click context menus with viewport clamping.
  import type { HostDto } from '$lib/bindings';
  import { Icon } from '$lib/theme';
  import { hiddenAccess } from '$lib/stores/settings';
  import { streamerMode } from '$lib/stores/streamer';
  import { forwardListen, forwardTarget, type ServerCard } from './serverCard';

  type Anchor = { kind: 'button' } | { kind: 'point'; x: number; y: number };

  let {
    card,
    includePrimary = false,
    anchor = { kind: 'button' },
    onClose,
    onConnect,
    onFiles,
    onCopyAddress,
    onEditMeta,
    onToggleTunnel,
    onKeySetup,
    onEdit,
    onCopyPassword,
    onClone,
    onVerifyHostKey,
    onHide,
    onDelete
  }: {
    card: ServerCard;
    /** Surface primary actions (connect, copy address, group/tags) at the top for context menus. */
    includePrimary?: boolean;
    anchor?: Anchor;
    onClose: () => void;
    onConnect: (host: HostDto) => void;
    onFiles: (host: HostDto) => void;
    onCopyAddress: (host: HostDto) => void;
    onEditMeta: (host: HostDto, point?: { x: number; y: number }) => void;
    onToggleTunnel: (hostName: string, running: boolean) => void;
    onKeySetup: (host: HostDto, rerun: boolean) => void;
    onEdit: (host: HostDto) => void;
    onCopyPassword: (host: HostDto) => void;
    onClone: (hostName: string) => void;
    onVerifyHostKey: (card: ServerCard) => void;
    onHide: (host: HostDto, failure?: string) => void;
    onDelete: (host: HostDto) => void;
  } = $props();

  let menuEl = $state<HTMLDivElement>();
  let pos = $state<{ left: number; top: number } | null>(null);

  $effect(() => {
    if (anchor.kind !== 'point' || !menuEl) {
      pos = null;
      return;
    }
    const pad = 8;
    const rect = menuEl.getBoundingClientRect();
    const left = Math.max(pad, Math.min(anchor.x, window.innerWidth - rect.width - pad));
    const top = Math.max(pad, Math.min(anchor.y, window.innerHeight - rect.height - pad));
    pos = { left, top };
  });

  const menuItem =
    'flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm text-muted transition ' +
    'hover:bg-surface-inset hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus';
</script>

<div
  bind:this={menuEl}
  data-action-menu
  role="menu"
  aria-label="{card.host.name} 操作"
  tabindex="-1"
  class="{anchor.kind === 'point'
    ? 'fixed z-50 min-w-48'
    : 'absolute right-0 top-9 z-40 min-w-44'} rounded-xl border border-default bg-surface-raised p-1.5 shadow-soft"
  style:left={anchor.kind === 'point' ? `${pos?.left ?? anchor.x}px` : undefined}
  style:top={anchor.kind === 'point' ? `${pos?.top ?? anchor.y}px` : undefined}
>
  {#if includePrimary}
    <button
      type="button"
      role="menuitem"
      class="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm font-medium text-connect transition hover:bg-connect-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
      aria-label="快速连接 {card.host.name}"
      onclick={() => {
        const host = card.host;
        onClose();
        onConnect(host);
      }}
    >
      <Icon name="link" size={16} />
      快速连接
    </button>
  {/if}
  <button
    type="button"
    role="menuitem"
    class={menuItem}
    aria-label="文件管理 {card.host.name}"
    onclick={() => {
      const host = card.host;
      onClose();
      onFiles(host);
    }}
  >
    <Icon name="sftp" size={16} />
    文件管理
  </button>
  {#if includePrimary}
    <button
      type="button"
      role="menuitem"
      class={menuItem}
      aria-label="复制 {card.host.name} 的地址"
      onclick={() => {
        const host = card.host;
        onCopyAddress(host);
        onClose();
      }}
    >
      <Icon name="copy" size={16} />
      复制地址
    </button>
    <button
      type="button"
      role="menuitem"
      class={menuItem}
      aria-label="设置 {card.host.name} 的分组和标签"
      onclick={() => {
        const host = card.host;
        const point = anchor.kind === 'point' ? { x: anchor.x, y: anchor.y } : undefined;
        onClose();
        onEditMeta(host, point);
      }}
    >
      <Icon name="tag" size={16} />
      设置分组和标签
    </button>
    <div class="my-1 border-t border-default" role="separator"></div>
  {/if}
  {#if card.tunnel}
    {@const tunnel = card.tunnel}
    <button
      type="button"
      role="menuitem"
      class={menuItem}
      aria-label="{tunnel.running ? '停止' : '启动'} {card.host.name} 的隧道"
      title={[
        tunnel.label,
        ...(tunnel.autostart ? ['Starts when MySSH opens'] : []),
        ...tunnel.forwards.map((forward) =>
          `${forwardListen(forward, $streamerMode)} → ${forwardTarget(forward, $streamerMode)}`
        ),
        ...(tunnel.message ? [$streamerMode ? '主播模式下不显示详情' : tunnel.message] : [])
      ].join('\n')}
      onclick={() => {
        const hostName = card.host.name;
        const running = tunnel.running;
        onClose();
        onToggleTunnel(hostName, running);
      }}
    >
      <Icon name="tunnel" size={16} />
      {tunnel.running ? '停止隧道' : '启动隧道'}
      <span class="ml-auto text-xs text-faint">{tunnel.label}</span>
    </button>
  {/if}
  {#if card.host.passwordAuthDisabled === false}
    <button
      type="button"
      role="menuitem"
      class={menuItem}
      onclick={() => {
        const host = card.host;
        onClose();
        onKeySetup(host, true);
      }}
    >
      <Icon name="key" size={16} />
      密钥
    </button>
  {:else if card.host.source === 'manual' && !card.host.hasKey}
    <button
      type="button"
      role="menuitem"
      class={menuItem}
      onclick={() => {
        const host = card.host;
        onClose();
        onKeySetup(host, false);
      }}
    >
      <Icon name="key" size={16} />
      密钥
    </button>
  {/if}
  <button
    type="button"
    role="menuitem"
    class={menuItem}
    onclick={() => {
      const host = card.host;
      onClose();
      onEdit(host);
    }}
  >
    <Icon name="edit" size={16} />
    编辑
  </button>
  <button
    type="button"
    role="menuitem"
    class={menuItem}
    onclick={() => {
      const host = card.host;
      onClose();
      onCopyPassword(host);
    }}
  >
    <Icon name="key" size={16} />
    复制密码
  </button>
  <button
    type="button"
    role="menuitem"
    class={menuItem}
    onclick={() => {
      const hostName = card.host.name;
      onClose();
      onClone(hostName);
    }}
  >
    <Icon name="copy" size={16} />
    克隆
  </button>
  {#if card.failure}
    <p class="select-text break-words px-3 py-2 text-xs text-status-crit">
      {$streamerMode ? '主播模式下不显示详情' : card.failure}
    </p>
  {/if}
  {#if card.hostKey}
    <button
      type="button"
      role="menuitem"
      class="{menuItem} text-status-warn hover:text-status-warn"
      onclick={(e) => {
        e.stopPropagation();
        const current = card;
        onClose();
        onVerifyHostKey(current);
      }}
    >
      <Icon name="shield" size={16} />
      核验主机密钥
    </button>
  {/if}
  <!-- 隐藏 only while the 隐藏主机 switch is on (2026-12-11). -->
  {#if card.failure && $hiddenAccess}
    <button
      type="button"
      role="menuitem"
      class={menuItem}
      onclick={() => {
        const host = card.host;
        const failure = card.failure;
        onClose();
        onHide(host, failure);
      }}
    >
      <Icon name="eye" size={16} />
      隐藏
    </button>
  {/if}
  {#if card.host.source === 'manual'}
    <button
      type="button"
      role="menuitem"
      class="{menuItem} text-status-crit hover:text-status-crit"
      onclick={() => {
        const host = card.host;
        onClose();
        onDelete(host);
      }}
    >
      <Icon name="trash" size={16} />
      删除
    </button>
  {/if}
</div>
