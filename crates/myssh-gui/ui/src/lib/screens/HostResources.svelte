<script lang="ts">
  // Compact per-host resource monitor shown above the SFTP directory listing.
  // Renders inside a single unified card: header + 3 horizontal resource rows
  // (icon + label + full-width bar + right-aligned percentage), with collapsible
  // single-line summary and inline details (OS, uptime, loadAvg, topProcesses).
  import { hosts } from '$lib/stores/hosts';
  import { metrics } from '$lib/stores/metrics';
  import { statuses } from '$lib/stores/statuses';
  import { hostStatusDot } from '$lib/stores/palette';
  import { displayHostname, maskText, streamerMode } from '$lib/stores/streamer';
  import { resourceDetailsDefaultOpen, topProcessCount } from '$lib/stores/settings';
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
  const topProcesses = $derived(sample?.topProcesses ?? []);
  const loadParts = $derived.by(() => {
    const raw = sample?.loadAvg?.trim();
    if (!raw) return null;
    const parts = raw.split(/\s+/);
    return parts.length === 3 ? (parts as [string, string, string]) : null;
  });

  let collapsed = $state(false);
  let userToggledDetails = $state(false);
  let manualDetailsOpen = $state(false);
  const detailsOpen = $derived(userToggledDetails ? manualDetailsOpen : $resourceDetailsDefaultOpen);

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
  {#if collapsed}
    <button
      type="button"
      class="collapsed-bar group w-full overflow-hidden rounded-xl border border-default bg-surface-inset text-left transition hover:bg-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
      aria-label="展开资源"
      aria-expanded="false"
      title="{hostName} · 点击展开服务器资源"
      onclick={() => (collapsed = false)}
    >
      <span class="shrink-0">
        <StatusDot status={hostStatusDot(connection)} size={8} label="服务器状态" />
      </span>
      <span class="collapsed-host min-w-0 truncate text-xs font-semibold text-fg" title={hostName}>
        {hostName}
      </span>
      <div class="collapsed-metrics flex min-w-0 items-center justify-end gap-2 font-mono text-[11px] tabular-nums whitespace-nowrap">
        {#each resources as resource (resource.id)}
          <span
            class="collapsed-pill inline-flex items-center justify-center whitespace-nowrap"
            style:--res-color={resource.color}
            style:color={resource.color}
            title="{resource.label}利用率 {resource.value == null ? '暂无数据' : `${resource.value}%`}"
          >
            <span class="collapsed-icon shrink-0" aria-hidden="true">
              <Icon name={resource.icon} size={11} />
            </span>
            <span class="collapsed-label">{resource.label}</span>
            <span>{resource.value == null ? '—' : `${resource.value}%`}</span>
          </span>
        {/each}
      </div>
      <span
        class="collapsed-chevron grid shrink-0 place-items-center justify-self-end text-muted transition-colors group-hover:text-fg"
        aria-hidden="true"
      >
        <Icon name="chevron" size={14} />
      </span>
    </button>
  {:else}
    <div class="rounded-xl border border-default bg-surface-inset px-3 py-2.5 space-y-2.5">
      <!-- Single-line header: status + host + address + clear text actions -->
      <div class="flex min-w-0 items-center gap-2">
        <span class="shrink-0"><StatusDot status={hostStatusDot(connection)} size={8} label="服务器状态" /></span>
        <div class="flex min-w-0 flex-1 items-baseline gap-1.5">
          <span class="min-w-0 truncate text-xs font-semibold text-fg" title={hostName}>{hostName}</span>
          {#if host}
            <span class="min-w-0 truncate font-mono text-[11px] text-muted">
              {host.user}@{displayHostname(host.hostname, $streamerMode)}
            </span>
          {/if}
        </div>
        <div class="flex shrink-0 items-center gap-1">
          <button
            type="button"
            class="rounded px-1.5 py-0.5 text-[11px] text-muted transition hover:bg-surface hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
            aria-label={detailsOpen ? '隐藏详情' : '资源详情'}
            aria-expanded={detailsOpen}
            onclick={() => {
              const next = !detailsOpen;
              userToggledDetails = true;
              manualDetailsOpen = next;
            }}
          >
            {detailsOpen ? '隐藏详情' : '详情'}
          </button>
          <button
            type="button"
            class="rounded px-1.5 py-0.5 text-[11px] text-muted transition hover:bg-surface hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
            aria-label="折叠资源"
            aria-expanded="true"
            onclick={() => {
              collapsed = true;
              userToggledDetails = true;
              manualDetailsOpen = false;
            }}
          >
            收起
          </button>
        </div>
      </div>

      {#if resources.every((resource) => resource.value == null)}
        <p class="text-xs text-faint">暂无资源数据</p>
      {/if}

      <!-- Horizontal 3-row resource bars: [Icon] [Label] [Progress bar] [%] -->
      <div class="space-y-2">
        {#each resources as resource (resource.id)}
          <section
            aria-label="{resource.label}利用率"
            data-resource={resource.id}
            class="grid grid-cols-[1rem_2.25rem_minmax(0,1fr)_2.5rem] items-center gap-2 text-xs"
          >
            <span class="grid place-items-center" style:color={resource.color}>
              <Icon name={resource.icon} size={14} />
            </span>
            <span class="whitespace-nowrap text-muted">{resource.label}</span>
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
                <div
                  class="h-full rounded-full transition-[width] duration-200"
                  style:width="{resource.value}%"
                  style:background-color={resource.color}
                ></div>
              {/if}
            </div>
            <span class="text-right font-mono font-medium tabular-nums text-fg">
              {resource.value == null ? '—' : `${resource.value}%`}
            </span>
          </section>
        {/each}
      </div>

      <!-- Inline details section (no duplicate header fields, no "0s前更新", clear process columns) -->
      {#if detailsOpen}
        <div
          class="space-y-2 border-t border-default pt-2.5 text-xs"
          data-resource-details
        >
          <dl class="grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-1.5 text-muted">
            <dt class="text-faint">系统</dt>
            <dd class="truncate font-mono text-fg" title={sample?.osInfo ? osInfo : undefined}>{osInfo}</dd>
            <dt class="text-faint">运行</dt>
            <dd class="truncate text-fg">{sample?.uptime ?? '—'}</dd>
            {#if sample?.loadAvg}
              <dt class="text-faint">负载</dt>
              {#if loadParts}
                <dd
                  class="flex flex-wrap items-center gap-1.5"
                  title="系统平均负载：过去 1 分钟 {loadParts[0]} · 5 分钟 {loadParts[1]} · 15 分钟 {loadParts[2]}"
                >
                  {#each [['1m', loadParts[0]], ['5m', loadParts[1]], ['15m', loadParts[2]]] as [period, val] (period)}
                    <span class="inline-flex items-center gap-1 rounded-md border border-default bg-surface px-1.5 py-0.5 font-mono text-[11px] tabular-nums">
                      <span class="text-faint">{period}</span>
                      <span class="font-semibold text-fg">{val}</span>
                    </span>
                  {/each}
                </dd>
              {:else}
                <dd class="truncate font-mono text-fg">{sample.loadAvg}</dd>
              {/if}
            {/if}
          </dl>

          {#if topProcesses.length > 0}
            <div class="space-y-1 border-t border-default pt-2">
              <div class="grid grid-cols-[minmax(0,1fr)_3.25rem_3.25rem] text-[11px] text-faint">
                <span>高占用进程</span>
                <span class="text-right">CPU</span>
                <span class="text-right">内存</span>
              </div>
              <ul class="space-y-0.5 font-mono text-[11px] tabular-nums">
                {#each topProcesses.slice(0, $topProcessCount) as proc, i (i)}
                  <li class="grid grid-cols-[minmax(0,1fr)_3.25rem_3.25rem] items-center">
                    <span class="truncate text-fg">{$maskText(proc.name)}</span>
                    <span class="text-right font-medium text-fg">{proc.cpuPercent.toFixed(1)}%</span>
                    <span class="text-right text-muted">{proc.memPercent.toFixed(1)}%</span>
                  </li>
                {/each}
              </ul>
            </div>
          {/if}
        </div>
      {/if}
    </div>
  {/if}
</section>

<style>
  .resource-overview {
    container-type: inline-size;
    container-name: host-resources;
  }

  .collapsed-bar {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto auto;
    align-items: center;
    gap: 0.5rem;
    padding: 0.5rem 0.625rem;
  }

  .collapsed-pill {
    gap: 0.25rem;
  }

  .collapsed-icon {
    display: none;
  }

  /* Mid-narrow panel (~225px-295px): hide hostName, keep full Chinese labels */
  @container host-resources (max-width: 270px) {
    .collapsed-bar {
      grid-template-columns: auto minmax(0, 1fr) auto;
      gap: 0.375rem;
      padding: 0.5rem 0.5rem;
    }

    .collapsed-host {
      display: none;
    }

    .collapsed-metrics {
      gap: 0.4375rem;
    }
  }

  /* Ultra-narrow panel (<240px): strict single-row Grid with dedicated chevron column
     and lightweight icon-capsule pills so metrics never collide with the expand icon. */
  @container host-resources (max-width: 215px) {
    .collapsed-bar {
      grid-template-columns: 8px minmax(0, 1fr) 14px;
      gap: 0.25rem;
      padding: 0.375rem 0.375rem;
    }

    .collapsed-label {
      display: none;
    }

    .collapsed-icon {
      display: inline-flex;
    }

    .collapsed-metrics {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 0.1875rem;
      overflow: hidden;
    }

    .collapsed-pill {
      gap: 0.125rem;
      padding: 0.125rem 0.125rem;
      border-radius: 9999px;
      background: color-mix(in srgb, var(--res-color) 12%, transparent);
      font-size: 11px;
      line-height: 1.2;
    }
  }
</style>
