<script lang="ts">
  // Sample text coloured the way a terminal would colour it (2026-12-11).
  import type { Rule } from '$lib/screens/terminalHighlight';
  import { previewLines } from '$lib/screens/highlightView';

  let { text, rules, label }: { text: string; rules: readonly Rule[]; label: string } = $props();
  const lines = $derived(previewLines(text, rules));
</script>

<pre
  class="max-h-56 select-text overflow-auto whitespace-pre-wrap break-all rounded-lg border border-default bg-surface px-3 py-2 font-mono text-[11.5px] leading-relaxed text-fg"
  aria-label={label}>{#each lines as line, i (i)}{#each line as piece, j (j)}{#if piece.cls}<span class={piece.cls}>{piece.text}</span>{:else}{piece.text}{/if}{/each}{#if i < lines.length - 1}{'\n'}{/if}{/each}</pre>
