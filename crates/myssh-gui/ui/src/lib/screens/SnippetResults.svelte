<script lang="ts">
  // Per-host snippet results (tech-gui.md §2.2), driven by the `snippetRun` store:
  // each target host shows pending → ok/failed with its output. Colour lives only in
  // the status dot, per the brandbook. Rendered while a run is active and not dismissed.
  import { StatusDot, Button, Icon, type Status } from '$lib/theme';
  import Modal from '$lib/components/Modal.svelte';
  import { snippetRun, clearRun, type SnippetResultEntry } from '$lib/stores/snippets';
  import { maskText } from '$lib/stores/streamer';
  import { snippetCopy } from './snippetCopy';

  const copy = $derived($snippetCopy);

  function dot(entry: SnippetResultEntry): Status {
    if (entry.pending) return 'unknown';
    return entry.ok ? 'ok' : 'crit';
  }

  /** Past this many lines the output box grows to most of the window, so a few
   *  hundred lines of logs read without a tiny scroll box. */
  const TALL_AFTER_LINES = 50;

  /** What the box shows, so a copy is exactly that: an error is masked in streamer mode. */
  function shown(entry: SnippetResultEntry, mask: (s: string) => string): string {
    return entry.ok ? entry.output : mask(entry.output);
  }

  function lineCount(output: string): number {
    return output.replace(/\n+$/, '').split('\n').length;
  }

  // Long output opens at its end, where the latest log lines are.
  function stickToBottom(node: HTMLElement, _output: string): { update: () => void } {
    node.scrollTop = node.scrollHeight;
    return { update: () => (node.scrollTop = node.scrollHeight) };
  }

  let copiedHost = $state<string | null>(null);
  let copiedTimer: ReturnType<typeof setTimeout> | undefined;
  async function copyOutput(hostName: string, text: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
      copiedHost = hostName;
      clearTimeout(copiedTimer);
      copiedTimer = setTimeout(() => (copiedHost = null), 1500);
    } catch {
      // Clipboard refused (no focus, no permission): nothing to report beyond no change.
    }
  }

  function stateLabel(entry: SnippetResultEntry): string {
    if (entry.pending) return copy.runState.running;
    return entry.ok ? copy.runState.ok : copy.runState.failed;
  }
</script>

{#if $snippetRun && !$snippetRun.dismissed}
  {@const run = $snippetRun}
  <Modal label={copy.resultsDialog} onClose={clearRun}>
    <header class="border-b border-default px-5 py-3.5">
      <h2 class="truncate text-sm font-semibold">{copy.resultsTitle(run.label ?? run.snippetName)}</h2>
    </header>

    <div class="min-h-0 flex-1 space-y-3 overflow-y-auto px-5 py-4">
      {#each run.entries as entry (entry.hostName)}
        {@const text = shown(entry, $maskText)}
        {@const lines = entry.pending || !entry.output.trim() ? 0 : lineCount(entry.output)}
        <div class="rounded-lg border border-default">
          <div class="flex items-center gap-2.5 border-b border-default px-3 py-2">
            <StatusDot status={dot(entry)} label="{entry.hostName} {stateLabel(entry)}" />
            <span class="min-w-0 flex-1 truncate text-sm font-medium">{entry.hostName}</span>
            {#if lines > 0}
              <span class="shrink-0 text-[11px] tabular-nums text-faint">{copy.lineCount(lines)}</span>
              <button
                type="button"
                class="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-muted hover:bg-surface-inset hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
                title={copy.copyOutput}
                aria-label="{copy.copyOutput} {entry.hostName}"
                onclick={() => copyOutput(entry.hostName, text)}
              >
                <Icon name={copiedHost === entry.hostName ? 'check' : 'copy'} size={12} />
                {copiedHost === entry.hostName ? copy.copied : copy.copyOutput}
              </button>
            {/if}
            <span class="shrink-0 text-[11px] uppercase tracking-wider text-faint">{stateLabel(entry)}</span>
          </div>
          {#if entry.pending}
            <p class="px-3 py-2 text-xs text-faint">{copy.runningBody}</p>
          {:else if entry.output.trim()}
            <!-- A failed entry's output is the backend's error (connect or command), so it
                 is masked; a success is the command's own stdout, shown as it came. -->
            <pre
              use:stickToBottom={text}
              class="{lines > TALL_AFTER_LINES ? 'max-h-[60vh]' : 'max-h-52'} select-text overflow-auto whitespace-pre-wrap break-words px-3 py-2 font-mono text-xs {entry.ok
                ? 'text-muted'
                : 'text-status-crit'}">{text}</pre>
          {:else}
            <p class="px-3 py-2 text-xs text-faint">{copy.noOutput}</p>
          {/if}
        </div>
      {/each}
    </div>

    <footer class="flex justify-end border-t border-default px-5 py-3">
      <Button variant="secondary" onclick={clearRun}>{copy.close}</Button>
    </footer>
  </Modal>
{/if}
