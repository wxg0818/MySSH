<script lang="ts">
  // Add or edit one output-highlight rule (2026-12-11). The regular expression is
  // checked as it is typed, and the test text below shows the result live, with the
  // user's other rules and the built-ins applied, in the order the terminal uses.
  import { untrack } from 'svelte';
  import Modal from './Modal.svelte';
  import HighlightPreview from './HighlightPreview.svelte';
  import {
    HIGHLIGHT_COLORS,
    MAX_PATTERN,
    compileRules,
    highlightSpans,
    ruleProblem,
    type BuiltinToggles,
    type HighlightRule
  } from '$lib/screens/terminalHighlight';
  import { HL_TEXT, SAMPLE_LOG } from '$lib/screens/highlightView';
  import { highlightCopy, problemText } from '$lib/screens/highlightCopy';

  let {
    initial,
    others,
    builtins,
    isNew,
    onSave,
    onCancel
  }: {
    initial: HighlightRule;
    /** All rules, with this one's place marked by its id (absent when new). */
    others: readonly HighlightRule[];
    builtins: BuiltinToggles;
    isNew: boolean;
    onSave: (rule: HighlightRule) => void;
    onCancel: () => void;
  } = $props();

  let draft = $state<HighlightRule>(untrack(() => ({ ...initial, enabled: true })));
  let sample = $state(SAMPLE_LOG);
  let nameTouched = $state(false);
  const copy = $derived($highlightCopy);
  const problem = $derived(ruleProblem(draft));
  const patternProblem = $derived(problem && problem.kind !== 'nameRequired' ? problem : null);

  // The draft in its place among the user's rules (at the end when new); left out
  // of the preview while it is invalid.
  const previewRules = $derived.by(() => {
    const list = isNew
      ? [...others, draft]
      : others.map((r) => (r.id === draft.id ? draft : r));
    return compileRules(problem ? list.filter((r) => r.id !== draft.id) : list, builtins);
  });

  // A slow expression (catastrophic backtracking) cannot be interrupted, so it is
  // timed on the test text: a warning, not a refusal.
  const slow = $derived.by(() => {
    if (problem) return false;
    const [rule] = compileRules([{ ...draft, enabled: true }], builtins);
    const lines = sample.split(/\r?\n/).slice(0, 200);
    const start = performance.now();
    for (let i = 0; i < 5; i++) for (const line of lines) highlightSpans(line, [rule]);
    return performance.now() - start > 40;
  });

  const field =
    'w-full rounded-lg border border-default bg-surface px-3 py-1.5 text-sm text-fg outline-none focus:border-primary';
</script>

<Modal label={isNew ? copy.addTitle : copy.editTitle} onClose={onCancel} size="wide">
  <form
    class="space-y-3 px-5 py-4"
    onsubmit={(e) => {
      e.preventDefault();
      nameTouched = true;
      if (!problem) onSave({ ...draft, name: draft.name.trim() });
    }}
  >
    <h2 class="text-sm font-semibold">{isNew ? copy.addTitle : copy.editTitle}</h2>

    <label class="block space-y-1">
      <span class="text-xs text-muted">{copy.name}</span>
      <input
        class={field}
        bind:value={draft.name}
        placeholder={copy.namePlaceholder}
        onblur={() => (nameTouched = true)}
      />
      {#if nameTouched && problem?.kind === 'nameRequired'}
        <p class="text-xs text-status-crit">{copy.problems.nameRequired}</p>
      {/if}
    </label>

    <label class="block space-y-1">
      <span class="text-xs text-muted">{copy.pattern} <span class="text-faint">（{copy.patternHint}）</span></span>
      <input
        class="{field} font-mono {draft.pattern && patternProblem ? 'border-status-crit' : ''}"
        bind:value={draft.pattern}
        placeholder={copy.patternPlaceholder}
        maxlength={MAX_PATTERN + 50}
        spellcheck="false"
        autocapitalize="off"
        aria-invalid={draft.pattern !== '' && patternProblem != null}
      />
      {#if draft.pattern && patternProblem}
        <p class="text-xs text-status-crit" role="alert">{problemText(copy, patternProblem, MAX_PATTERN)}</p>
      {:else if slow}
        <p class="text-xs text-status-warn">{copy.slowRule}</p>
      {/if}
    </label>

    <div class="space-y-1">
      <span class="text-xs text-muted">{copy.color}</span>
      <div class="flex flex-wrap gap-1.5" role="radiogroup" aria-label={copy.color}>
        {#each HIGHLIGHT_COLORS as color (color)}
          <button
            type="button"
            role="radio"
            aria-checked={draft.color === color}
            aria-label={copy.colors[color]}
            title={copy.colors[color]}
            class="grid h-8 w-8 place-items-center rounded-lg border-2 font-mono text-sm font-bold transition {HL_TEXT[color]} {draft.color === color
              ? 'border-primary bg-primary-soft'
              : 'border-transparent bg-surface-inset'}"
            onclick={() => (draft.color = color)}
          >
            A
          </button>
        {/each}
      </div>
    </div>

    <div class="space-y-1">
      <span class="text-xs text-muted">{copy.style}</span>
      <div class="flex flex-wrap items-center gap-4 text-sm">
        <label class="flex items-center gap-1.5"><input type="checkbox" class="accent-primary" bind:checked={draft.bold} />{copy.bold}</label>
        <label class="flex items-center gap-1.5"><input type="checkbox" class="accent-primary" bind:checked={draft.underline} />{copy.underline}</label>
        <label class="flex items-center gap-1.5"><input type="checkbox" class="accent-primary" bind:checked={draft.ignoreCase} />{copy.ignoreCase}</label>
        <span class="flex items-center gap-2">
          <span class="text-muted">{copy.scope}</span>
          <span class="inline-flex overflow-hidden rounded-full border border-default" role="radiogroup" aria-label={copy.scope}>
            {#each [false, true] as whole (whole)}
              <button
                type="button"
                role="radio"
                aria-checked={draft.wholeLine === whole}
                class="px-3 py-1 text-xs transition {draft.wholeLine === whole
                  ? 'bg-primary-soft font-semibold text-primary'
                  : 'text-muted hover:text-fg'}"
                onclick={() => (draft.wholeLine = whole)}
              >
                {whole ? copy.scopeLine : copy.scopeMatch}
              </button>
            {/each}
          </span>
        </span>
      </div>
    </div>

    <label class="block space-y-1">
      <span class="text-xs text-muted">{copy.sampleText} <span class="text-faint">（{copy.sampleHint}）</span></span>
      <textarea class="{field} font-mono text-xs" rows="4" bind:value={sample} spellcheck="false"></textarea>
    </label>
    <HighlightPreview text={sample} rules={previewRules} label={copy.preview} />

    <div class="flex justify-end gap-2 pt-1">
      <button
        type="button"
        class="rounded-full px-4 py-2 text-sm text-muted transition hover:bg-surface-inset hover:text-fg"
        onclick={onCancel}
      >
        {copy.cancel}
      </button>
      <button
        type="submit"
        class="rounded-full bg-primary px-5 py-2 text-sm font-medium text-primary-fg transition hover:opacity-90 disabled:opacity-50"
        disabled={problem != null}
      >
        {copy.save}
      </button>
    </div>
  </form>
</Modal>
