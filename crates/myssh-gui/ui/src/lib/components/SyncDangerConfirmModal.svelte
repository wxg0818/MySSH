<script lang="ts">
  // Global confirmation modal for high-risk commands, unknown command lines, or
  // multi-line pastes during synchronized terminal input (M1).
  // Default focus is always on Cancel so double-pressing Enter can never accidentally
  // execute a destructive command across all hosts.
  import { tick } from 'svelte';
  import Modal from '$lib/components/Modal.svelte';
  import { StatusDot } from '$lib/theme';
  import { hosts } from '$lib/stores/hosts';
  import { language } from '$lib/stores/language';
  import { sessions, sessionLabel, sessionStatusDot } from '$lib/stores/sessions';
  import { displayHostname, maskText, streamerMode } from '$lib/stores/streamer';
  import { terminalSync } from '$lib/stores/terminalSync';
  import { shellCopy } from './shellCopy';

  const copy = $derived($shellCopy.terminalSync);
  const pending = $derived($terminalSync.pendingConfirmation);

  let cancelBtn = $state<HTMLButtonElement>();

  $effect(() => {
    if (pending) {
      void tick().then(() => cancelBtn?.focus());
    }
  });

  const isCritical = $derived(pending?.risk?.level === 'critical');

  const title = $derived.by(() => {
    if (!pending) return '';
    if (pending.risk?.level === 'critical') return copy.dangerTitleCritical;
    if (pending.risk?.level === 'warning') return copy.dangerTitleWarning;
    if (pending.multiLinePaste) return copy.dangerTitleMultiLine;
    return copy.dangerTitleUnknown;
  });

  const reasonText = $derived.by(() => {
    if (!pending) return '';
    if (pending.risk) {
      return $language === 'en' ? pending.risk.reasonEn : pending.risk.reasonZh;
    }
    if (pending.multiLinePaste) return copy.dangerMultiLineHint;
    return copy.dangerUnknownHint;
  });

  const affected = $derived.by(() => {
    if (!pending) return [];
    const cwdMap = new Map(pending.memberCwds.map((m) => [m.sessionId, m.cwd]));
    return pending.targetIds.map((id) => {
      const s = $sessions.find((entry) => entry.id === id);
      const host = s ? $hosts.find((h) => h.name === s.hostName) : undefined;
      return {
        id,
        label: s ? sessionLabel(s) : `#${id}`,
        status: s ? sessionStatusDot[s.status] : ('unknown' as const),
        address: host ? `${host.user}@${displayHostname(host.hostname, $streamerMode)}` : '',
        cwd: $maskText(cwdMap.get(id) ?? ''),
        isSource: id === pending.sourceId
      };
    });
  });
</script>

{#if pending}
  <Modal label={title} onClose={() => terminalSync.cancelConfirmation()}>
    <div class="space-y-4 p-5">
      <div class="space-y-1">
        <h2 class="text-sm font-semibold {isCritical ? 'text-status-crit' : 'text-status-warn'}">
          {title}
        </h2>
        <p class="text-xs text-muted">{copy.dangerSubtitle(pending.targetIds.length)}</p>
      </div>

      <!-- Command preview -->
      <pre
        class="max-h-36 overflow-auto rounded-lg border {isCritical
          ? 'border-status-crit/40 bg-status-crit/5'
          : 'border-status-warn/40 bg-status-warn/5'} px-3 py-2 font-mono text-xs text-fg whitespace-pre-wrap break-all"
      >{$maskText(pending.commandPreview)}</pre>

      <!-- Risk explanation -->
      <p class="text-xs leading-relaxed text-muted">{reasonText}</p>

      <!-- Affected terminals -->
      <div class="space-y-1.5">
        <div class="text-[11px] font-semibold text-faint">{copy.affectedHosts}</div>
        <div class="max-h-32 divide-y divide-default overflow-y-auto rounded-lg border border-default bg-surface-inset/50">
          {#each affected as item (item.id)}
            <div class="flex items-center justify-between gap-2 px-3 py-1.5 text-xs">
              <div class="flex min-w-0 items-center gap-2">
                <StatusDot status={item.status} size={7} />
                <span class="truncate font-medium text-fg">{item.label}</span>
                {#if item.address}
                  <span class="truncate font-mono text-[11px] text-muted">{item.address}</span>
                {/if}
              </div>
              <div class="flex shrink-0 items-center gap-1.5">
                {#if item.cwd}
                  <span class="max-w-28 truncate font-mono text-[10.5px] text-faint" title={item.cwd}>
                    {item.cwd}
                  </span>
                {/if}
                {#if item.isSource}
                  <span class="rounded bg-primary-soft px-1.5 py-0.5 text-[10px] text-primary">
                    {copy.badgeSource}
                  </span>
                {/if}
              </div>
            </div>
          {/each}
        </div>
      </div>

      <!-- Actions: Cancel has default focus -->
      <div class="flex flex-wrap items-center justify-end gap-2 border-t border-default pt-3">
        <button
          bind:this={cancelBtn}
          type="button"
          class="rounded-md border border-default bg-surface px-3 py-1.5 text-xs font-medium text-fg transition hover:bg-surface-inset focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
          onclick={() => terminalSync.cancelConfirmation()}
        >
          {copy.cancel}
        </button>
        <button
          type="button"
          title={copy.confirmCurrentHint}
          class="rounded-md border border-default bg-surface px-3 py-1.5 text-xs font-medium text-muted transition hover:bg-surface-inset hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
          onclick={() => terminalSync.confirmCurrent()}
        >
          {copy.confirmCurrent}
        </button>
        <button
          type="button"
          class="rounded-md px-3 py-1.5 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus {isCritical
            ? 'bg-status-crit text-white hover:opacity-90'
            : 'bg-primary text-primary-fg hover:opacity-90'}"
          onclick={() => terminalSync.confirmAll()}
        >
          {copy.confirmAll}
        </button>
      </div>
    </div>
  </Modal>
{/if}
