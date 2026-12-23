<script lang="ts">
  // Settings → 终端 → 输出高亮 (2026-12-11, 第二期): the built-in groups, each with
  // its own switch, and the user's own rules — add, edit, delete, enable, reorder —
  // with JSON import/export through the clipboard, and a live preview.
  import { Icon } from '$lib/theme';
  import Modal from './Modal.svelte';
  import HighlightRuleEditor from './HighlightRuleEditor.svelte';
  import HighlightPreview from './HighlightPreview.svelte';
  import {
    BUILTIN_CATEGORIES,
    BUILTIN_RULES,
    MAX_RULES,
    type BuiltinCategory,
    type HighlightRule
  } from '$lib/screens/terminalHighlight';
  import {
    builtinHighlight,
    compiledHighlightRules,
    exportRules,
    highlightRules,
    importRules,
    newRuleId
  } from '$lib/stores/highlightRules';
  import { HL_BG, SAMPLE_LOG, lookClass } from '$lib/screens/highlightView';
  import { highlightCopy } from '$lib/screens/highlightCopy';
  import { lastError } from '$lib/stores/notifications';

  let { active = true }: { active?: boolean } = $props();

  const copy = $derived($highlightCopy);
  let editing = $state<{ rule: HighlightRule; isNew: boolean } | null>(null);
  let importing = $state(false);
  let importText = $state('');
  let importError = $state<string | null>(null);
  let notice = $state<string | null>(null);
  let noticeTimer: ReturnType<typeof setTimeout> | undefined;

  /** The colour of a category's dot: its first built-in rule's. */
  const dot = (c: BuiltinCategory) => HL_BG[BUILTIN_RULES.find((r) => r.category === c)?.color ?? 'gray'];

  function flash(text: string): void {
    notice = text;
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => (notice = null), 2500);
  }

  function blankRule(): HighlightRule {
    return {
      id: newRuleId(),
      name: '',
      pattern: '',
      color: 'yellow',
      bold: false,
      underline: false,
      ignoreCase: false,
      wholeLine: false,
      enabled: true
    };
  }

  function save(rule: HighlightRule): void {
    const isNew = editing?.isNew ?? true;
    highlightRules.update((list) =>
      isNew ? [...list, rule].slice(0, MAX_RULES) : list.map((r) => (r.id === rule.id ? rule : r))
    );
    editing = null;
  }

  function move(index: number, step: -1 | 1): void {
    highlightRules.update((list) => {
      const to = index + step;
      if (to < 0 || to >= list.length) return list;
      const next = [...list];
      [next[index], next[to]] = [next[to], next[index]];
      return next;
    });
  }

  async function exportToClipboard(): Promise<void> {
    try {
      await navigator.clipboard.writeText(exportRules($highlightRules));
      flash(copy.exported);
    } catch (e) {
      lastError.set(e instanceof Error ? e.message : String(e));
    }
  }

  function runImport(): void {
    try {
      const result = importRules($highlightRules, importText);
      highlightRules.set(result.rules);
      importing = false;
      importText = '';
      importError = null;
      flash(copy.imported(result.added, result.skipped));
    } catch {
      importError = copy.importBad;
    }
  }

  const smallSwitch = (on: boolean) =>
    `relative h-[18px] w-8 shrink-0 rounded-full transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus ${on ? 'bg-primary' : 'bg-surface-inset'}`;
  const knob = (on: boolean) =>
    `absolute top-0.5 h-3.5 w-3.5 rounded-full bg-surface shadow-soft transition-[left] ${on ? 'left-4' : 'left-0.5'}`;
  const pill =
    'inline-flex items-center gap-1 rounded-full border border-default px-2.5 py-1 text-xs text-muted transition ' +
    'hover:border-primary-border hover:bg-primary-soft hover:text-primary disabled:opacity-50 disabled:hover:bg-transparent';
  const iconBtn =
    'grid h-7 w-7 shrink-0 place-items-center rounded-md text-muted transition hover:bg-surface-inset hover:text-fg ' +
    'disabled:opacity-30 disabled:hover:bg-transparent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus';
</script>

<div
  class="grid transition-[grid-template-rows,opacity,margin] duration-[280ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none {active
    ? 'mt-4 grid-rows-[1fr] opacity-100'
    : 'mt-0 grid-rows-[0fr] opacity-0'}"
  aria-hidden={!active}
  inert={!active}
>
  <div class="min-h-0 overflow-hidden">
    <div class="space-y-4">
  <section class="space-y-2" aria-label={copy.builtinTitle}>
    <p class="text-xs font-semibold text-muted">
      {copy.builtinTitle} <span class="font-normal text-faint">{copy.builtinHint}</span>
    </p>
    <div class="flex flex-wrap gap-1.5">
      {#each BUILTIN_CATEGORIES as category (category)}
        {@const on = $builtinHighlight[category] !== false}
        <span class="inline-flex items-center gap-2 rounded-full border border-default py-1 pl-2.5 pr-1.5 text-xs">
          <span class="h-2 w-2 rounded-full {dot(category)}"></span>
          {copy.categories[category]}
          <button
            type="button"
            role="switch"
            aria-checked={on}
            aria-label={copy.toggleBuiltin(copy.categories[category])}
            class={smallSwitch(on)}
            onclick={() => builtinHighlight.update((t) => ({ ...t, [category]: !on }))}
          >
            <span class={knob(on)}></span>
          </button>
        </span>
      {/each}
    </div>
  </section>

  <section class="space-y-2" aria-label={copy.mineTitle}>
    <div class="flex flex-wrap items-center gap-2">
      <p class="text-xs font-semibold text-muted">
        {copy.mineTitle} <span class="font-normal text-faint">{copy.mineHint}</span>
      </p>
      <span class="ml-auto flex items-center gap-1.5">
        {#if notice}<span class="text-xs text-status-ok" role="status">{notice}</span>{/if}
        <button type="button" class={pill} onclick={() => ((importing = true), (importError = null))}>
          {copy.importRules}
        </button>
        <button type="button" class={pill} disabled={$highlightRules.length === 0} onclick={() => void exportToClipboard()}>
          {copy.exportRules}
        </button>
        <button
          type="button"
          class={pill}
          disabled={$highlightRules.length >= MAX_RULES}
          title={$highlightRules.length >= MAX_RULES ? copy.limitReached(MAX_RULES) : undefined}
          onclick={() => (editing = { rule: blankRule(), isNew: true })}
        >
          <Icon name="plus" size={12} />
          {copy.addRule}
        </button>
      </span>
    </div>

    <ul class="overflow-hidden rounded-lg border border-default">
      {#each $highlightRules as rule, index (rule.id)}
        <li class="flex items-center gap-2.5 border-t border-default px-2.5 py-2 first:border-t-0">
          <span class="w-16 shrink-0 font-mono text-xs {lookClass(rule)}">{copy.sample}</span>
          <div class="min-w-0 flex-1 {rule.enabled ? '' : 'opacity-50'}">
            <p class="flex items-center gap-1.5 text-[13px] font-medium text-fg">
              <span class="truncate">{rule.name}</span>
              {#if rule.wholeLine}<span class="shrink-0 rounded border border-default px-1 text-[10px] font-normal text-faint">{copy.wholeLineTag}</span>{/if}
              {#if rule.ignoreCase}<span class="shrink-0 rounded border border-default px-1 text-[10px] font-normal text-faint">{copy.ignoreCaseTag}</span>{/if}
            </p>
            <p class="truncate font-mono text-[11px] text-muted" title={rule.pattern}>{rule.pattern}</p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={rule.enabled}
            aria-label={copy.enableRule(rule.name)}
            class={smallSwitch(rule.enabled)}
            onclick={() => highlightRules.update((list) => list.map((r) => (r.id === rule.id ? { ...r, enabled: !r.enabled } : r)))}
          >
            <span class={knob(rule.enabled)}></span>
          </button>
          <button type="button" class={iconBtn} aria-label={copy.moveUp(rule.name)} title={copy.moveUp(rule.name)} disabled={index === 0} onclick={() => move(index, -1)}>
            <span class="inline-flex rotate-180"><Icon name="chevron" size={13} /></span>
          </button>
          <button type="button" class={iconBtn} aria-label={copy.moveDown(rule.name)} title={copy.moveDown(rule.name)} disabled={index === $highlightRules.length - 1} onclick={() => move(index, 1)}>
            <Icon name="chevron" size={13} />
          </button>
          <button type="button" class={iconBtn} aria-label={copy.editRule(rule.name)} title={copy.editRule(rule.name)} onclick={() => (editing = { rule, isNew: false })}>
            <Icon name="edit" size={13} />
          </button>
          <button
            type="button"
            class="{iconBtn} hover:bg-status-crit/10 hover:text-status-crit"
            aria-label={copy.deleteRule(rule.name)}
            title={copy.deleteRule(rule.name)}
            onclick={() => highlightRules.update((list) => list.filter((r) => r.id !== rule.id))}
          >
            <Icon name="trash" size={13} />
          </button>
        </li>
      {:else}
        <li class="px-3 py-4 text-center text-xs text-faint">{copy.noRules}</li>
      {/each}
    </ul>
  </section>

  <section class="space-y-2">
    <p class="text-xs font-semibold text-muted">{copy.preview}</p>
    <HighlightPreview text={SAMPLE_LOG} rules={active ? $compiledHighlightRules : []} label={copy.preview} />
  </section>
    </div>
  </div>
</div>

{#if editing}
  <HighlightRuleEditor
    initial={editing.rule}
    isNew={editing.isNew}
    others={$highlightRules}
    builtins={$builtinHighlight}
    onSave={save}
    onCancel={() => (editing = null)}
  />
{/if}

{#if importing}
  <Modal label={copy.importTitle} onClose={() => (importing = false)}>
    <div class="space-y-3 px-5 py-4">
      <h2 class="text-sm font-semibold">{copy.importTitle}</h2>
      <p class="text-xs text-muted">{copy.importHint}</p>
      <textarea
        class="w-full rounded-lg border border-default bg-surface px-3 py-2 font-mono text-xs text-fg outline-none focus:border-primary"
        rows="8"
        bind:value={importText}
        spellcheck="false"
        aria-label={copy.importTitle}
      ></textarea>
      {#if importError}<p class="text-xs text-status-crit" role="alert">{importError}</p>{/if}
      <div class="flex justify-end gap-2">
        <button type="button" class="rounded-full px-4 py-2 text-sm text-muted transition hover:bg-surface-inset hover:text-fg" onclick={() => (importing = false)}>
          {copy.cancel}
        </button>
        <button
          type="button"
          class="rounded-full bg-primary px-5 py-2 text-sm font-medium text-primary-fg transition hover:opacity-90 disabled:opacity-50"
          disabled={!importText.trim()}
          onclick={runImport}
        >
          {copy.importButton}
        </button>
      </div>
    </div>
  </Modal>
{/if}
