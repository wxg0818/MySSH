<script lang="ts">
  import { Button, Icon, Surface } from '$lib/theme';
  import { palette } from '$lib/stores/palette';
  import { spawnSession } from '$lib/stores/navigation';

  async function openRemoteTerminal(): Promise<void> {
    const host = await palette.pickHost();
    if (host) spawnSession('terminal', host.name);
  }
</script>

<section class="flex min-h-full items-center justify-center px-6 py-10">
  <Surface class="w-full max-w-4xl p-6 sm:p-8">
    <div class="border-b border-default pb-5">
      <div class="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 class="text-lg font-semibold tracking-tight">创建你的第一个终端会话</h1>
          <p class="mt-1 text-sm text-muted">支持本地终端、SSH 与串口，会话可持久保存</p>
        </div>
        <div class="flex gap-2">
          <span class="rounded-lg border border-default px-3 py-1.5 text-xs text-muted">本地与远程支持</span>
          <span class="rounded-lg border border-default px-3 py-1.5 text-xs text-muted">多标签与分屏</span>
        </div>
      </div>
    </div>

    <div class="mt-6 grid gap-4 lg:grid-cols-3">
      <Surface variant="inset" class="flex min-h-40 flex-col p-4">
        <h2 class="text-sm font-semibold">本地终端（默认）</h2>
        <p class="mt-2 text-sm leading-6 text-muted">
          使用设置中的默认壳。未设置时按系统选择。
        </p>
        <Button variant="primary" disabled title="本地终端">
          <Icon name="terminal" size={15} />
          新建本地终端
        </Button>
      </Surface>

      <Surface variant="inset" class="flex min-h-40 flex-col p-4">
        <h2 class="text-sm font-semibold">选择本地壳</h2>
        <p class="mt-2 text-sm leading-6 text-muted">从常用壳中选择并立即启动一个会话。</p>
        <div class="mt-auto flex flex-wrap gap-2 pt-4">
          <span class="rounded-lg border border-default px-3 py-1.5 font-mono text-xs text-muted">/bin/zsh</span>
          <span class="rounded-lg border border-default px-3 py-1.5 font-mono text-xs text-muted">/bin/bash</span>
        </div>
      </Surface>

      <Surface variant="inset" class="flex min-h-40 flex-col p-4">
        <h2 class="text-sm font-semibold">远程 / 串口会话</h2>
        <p class="mt-2 text-sm leading-6 text-muted">从主机列表中选择目标，快速创建 SSH 或串口会话。</p>
        <div class="mt-auto flex gap-2 pt-4">
          <Button variant="secondary" title="选择主机并创建会话" onclick={() => void openRemoteTerminal()}>
            选择主机并创建会话
          </Button>
          <Button variant="secondary" disabled title="串口">
            串口
          </Button>
        </div>
      </Surface>
    </div>
  </Surface>
</section>
