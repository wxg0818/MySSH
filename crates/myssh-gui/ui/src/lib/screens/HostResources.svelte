<script lang="ts">
  // The compact file manager shares the dashboard's existing per-host monitoring
  // data. This section stays visible above the directory listing.
  import { hosts } from '$lib/stores/hosts';
  import { metrics } from '$lib/stores/metrics';
  import { statuses } from '$lib/stores/statuses';
  import { hostStatusDot } from '$lib/stores/palette';
  import { displayHostname, maskText, streamerMode } from '$lib/stores/streamer';
  import { Icon, StatusDot, type IconName } from '$lib/theme';

  let { hostName }: { hostName: string } = $props();

  type Resource = {
    id: 'cpu' | 'memory' | 'disk';
    label: string;
    icon: IconName;
    color: string;
    value: number | null;
  };

  const host = $derived($hosts.find((entry) => entry.name === hostName));
  const sample = $derived($metrics.get(hostName));
  const connection = $derived($statuses.get(hostName));
  const osInfo = $derived(sample?.osInfo ? $maskText(sample.osInfo) : '—');

  /** A missing sample stays unknown; do not turn it into 0%. */
  function percentage(value: number | null | undefined): number | null {
    return typeof value === 'number' && Number.isFinite(value)
      ? Math.round(Math.max(0, Math.min(100, value)))
      : null;
  }

  const resources: Resource[] = $derived([
    { id: 'cpu', label: 'CPU', icon: 'cpu', color: 'var(--resource-cpu)', value: percentage(sample?.cpuPercent) },
    { id: 'memory', label: '内存', icon: 'memory', color: 'var(--resource-memory)', value: percentage(sample?.ramPercent) },
    { id: 'disk', label: '磁盘', icon: 'disk', color: 'var(--resource-disk)', value: percentage(sample?.diskPercent) }
  ]);
</script>

<section aria-label="服务器资源" class="resource-overview mt-2">
  <div class="resource-summary mb-2 flex min-w-0 items-start gap-2 rounded-xl bg-surface-inset px-2.5 py-2">
    <span class="mt-1"><StatusDot status={hostStatusDot(connection)} size={8} label="服务器状态" /></span>
    <div class="resource-identity min-w-0 flex-1">
      <div class="truncate text-xs font-semibold" title={hostName}>{hostName}</div>
      <div class="truncate font-mono text-xs text-muted" title={sample?.osInfo ? osInfo : undefined}>
        {#if host}{host.user}@{displayHostname(host.hostname, $streamerMode)} · {/if}{osInfo}
      </div>
    </div>
    <div class="resource-uptime shrink-0 text-right text-[10px] text-faint">
      <div>运行时间</div>
      <div class="mt-1 text-muted">{sample?.uptime ?? '—'}</div>
    </div>
  </div>

  {#if resources.every((resource) => resource.value == null)}
    <p class="mb-2 text-xs text-faint">暂无资源数据</p>
  {/if}
  <div class="resource-grid grid grid-cols-2 gap-2">
    {#each resources as resource (resource.id)}
      <section
        aria-label="{resource.label}利用率"
        data-resource={resource.id}
        class="resource-card min-w-0 rounded-xl border border-default bg-surface-inset px-1.5 py-2 {resource.id === 'disk' ? 'col-span-full' : ''}"
      >
        <div class="resource-card-heading mb-2 flex min-w-0 items-center gap-0.5">
          <span class="shrink-0" style:color={resource.color}><Icon name={resource.icon} size={12} /></span>
          <span class="whitespace-nowrap text-[10px] text-muted">{resource.label}</span>
          <span class="resource-value ml-auto text-xs font-semibold tabular-nums" style:color={resource.color}>
            {resource.value == null ? '—' : `${resource.value}%`}
          </span>
        </div>
        <div
          role="progressbar"
          aria-label="{resource.label}利用率"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={resource.value ?? undefined}
          aria-valuetext={resource.value == null ? '暂无数据' : `${resource.value}%`}
          class="h-1.5 overflow-hidden rounded-full bg-surface"
        >
          {#if resource.value != null}
            <div class="h-full rounded-full" style:width="{resource.value}%" style:background-color={resource.color}></div>
          {/if}
        </div>
      </section>
    {/each}
  </div>
</section>

<style>
  @container (max-width: 200px) {
    .resource-card:not([data-resource='disk']) .resource-card-heading {
      flex-wrap: wrap;
    }

    .resource-card:not([data-resource='disk']) .resource-value {
      flex-basis: 100%;
      text-align: right;
    }
  }

  @container (max-width: 150px) {
    .resource-overview {
      margin-top: 0.25rem;
    }

    .resource-summary {
      flex-wrap: wrap;
      gap: 0.25rem;
      margin-bottom: 0.25rem;
      padding: 0.25rem 0.375rem;
    }

    .resource-identity {
      flex-basis: calc(100% - 1rem);
    }

    .resource-uptime {
      display: flex;
      flex-wrap: wrap;
      gap: 0.25rem;
      margin-left: 1rem;
      max-width: calc(100% - 1rem);
      text-align: left;
    }

    .resource-uptime div {
      margin-top: 0;
    }

    .resource-grid {
      gap: 0.25rem;
    }

    .resource-card {
      padding: 0.25rem;
    }

    .resource-card-heading {
      margin-bottom: 0.25rem;
    }

  }
</style>
