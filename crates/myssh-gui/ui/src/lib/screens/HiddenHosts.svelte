<script lang="ts">
  import { hiddenHosts, type HiddenHostRecord } from '$lib/stores/hiddenHosts';
  import { hosts } from '$lib/stores/hosts';
  import { statuses } from '$lib/stores/statuses';
  import { Chip, Icon, StatusDot, Surface } from '$lib/theme';
  import { shellCopy } from '$lib/components/shellCopy';

  type HiddenRow = {
    record: HiddenHostRecord;
    current?: (typeof $hosts)[number];
    failure?: string;
    connected: boolean;
  };

  const rows = $derived(
    $hiddenHosts.map((record): HiddenRow => {
      const current = $hosts.find((host) => host.name === record.name);
      const status = $statuses.get(record.name);
      return {
        record,
        current,
        failure: status?.kind === 'failed' ? status.message : record.failure,
        connected: status?.kind === 'connected'
      };
    })
  );

  const item =
    'flex items-center gap-3 rounded-full border border-default px-3 py-1.5 text-xs font-medium ' +
    'text-muted transition hover:border-primary-border hover:bg-primary-soft hover:text-primary ' +
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus';
</script>

<section class="flex h-full flex-col px-6 pb-6 pt-3">
  <div class="mb-5 flex items-center gap-3">
    <div>
      <h1 class="text-lg font-semibold tracking-tight">{$shellCopy.nav.hidden}</h1>
      <p class="mt-1 text-xs text-muted">隐藏的 SSH 别名和最近一次连接信息</p>
    </div>
    <span class="ml-auto text-xs text-faint">{$hiddenHosts.length} 个</span>
  </div>

  {#if rows.length === 0}
    <div class="flex flex-1 flex-col items-center justify-center gap-2 text-center">
      <Icon name="eye" size={24} />
      <p class="font-medium">暂无隐藏主机</p>
      <p class="text-sm text-muted">Dashboard 中连接失败的主机可以从卡片操作中隐藏。</p>
    </div>
  {:else}
    <ul class="min-h-0 flex-1 space-y-2 overflow-y-auto">
      {#each rows as row (row.record.name)}
        {@const host = row.current ?? row.record}
        <li>
          <Surface class="flex items-center gap-4 p-4">
            <StatusDot
              status={row.connected ? 'ok' : row.failure ? 'off' : 'unknown'}
              label="{row.record.name} status"
            />
            <div class="min-w-0 flex-1">
              <div class="flex flex-wrap items-center gap-2">
                <span class="truncate font-medium" title={row.record.name}>{row.record.name}</span>
                <Chip>{host.source === 'sshConfig' ? 'ssh config' : 'manual'}</Chip>
                {#if !row.current}<Chip variant="outline">配置已移除</Chip>{/if}
              </div>
              <p class="mt-1 truncate font-mono text-xs text-muted">
                {host.user}@{host.hostname}:{host.port}
              </p>
              {#if row.failure}
                <p class="mt-2 break-words text-xs text-status-crit">{row.failure}</p>
              {:else if row.connected}
                <p class="mt-2 text-xs text-status-ok">SSH connection successful</p>
              {:else}
                <p class="mt-2 text-xs text-faint">隐藏记录保留，等待下一次状态更新</p>
              {/if}
            </div>
            <button
              type="button"
              class={item}
              title={row.current ? `Restore ${row.record.name}` : `Remove ${row.record.name}`}
              aria-label={row.current ? `Restore ${row.record.name}` : `Remove ${row.record.name}`}
              onclick={() => hiddenHosts.restore(row.record.name)}
            >
              <Icon name="eye" size={13} />
              {row.current ? '恢复显示' : '清除记录'}
            </button>
          </Surface>
        </li>
      {/each}
    </ul>
  {/if}
</section>
