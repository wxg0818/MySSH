<script lang="ts">
  // The session bar's 快捷指令 menu (2026-12-11). It works on the one focused
  // terminal, not a choice of hosts: an entry is filled at that terminal's cursor
  // and left there — the user reads it, edits it if need be, and presses Enter.
  // Saved snippets come first, then the built-in templates by category. An entry
  // with values opens a small form in place, with its defaults and a live preview
  // of exactly what will be filled. Every entry can also be copied instead.
  // Multi-host runs stay on the Snippets screen.
  import { tick } from 'svelte';
  import { Icon } from '$lib/theme';
  import { snippets } from '$lib/stores/snippets';
  import { snippetTemplates } from '$lib/stores/snippetTemplates';
  import { language } from '$lib/stores/language';
  import { lastError } from '$lib/stores/notifications';
  import { renderSnippetTemplate } from '$lib/ipc/commands';
  import { alternateScreens, pasteIntoTerminal, prepareFill } from '$lib/stores/terminalInput';
  import { sessions, sessionLabel, type Session } from '$lib/stores/sessions';
  import { terminalSync } from '$lib/stores/terminalSync';
  import { shellCopy } from './shellCopy';
  import { snippetCopy } from '$lib/screens/snippetCopy';
  import {
    buildQuickItems,
    fillText,
    initialValues,
    missingParams,
    type QuickItem
  } from '$lib/screens/quickCommands';

  let { session, onClose }: { session: Session; onClose: () => void } = $props();

  let root: HTMLDivElement;
  let query = $state('');
  let selected = $state(0);
  let expandedId = $state<string | null>(null);
  let values = $state<Record<string, string>>({});
  let copiedId = $state<string | null>(null);
  let notice = $state<string | null>(null);
  let copiedTimer: ReturnType<typeof setTimeout> | undefined;

  const copy = $derived($snippetCopy);
  const items = $derived(buildQuickItems($snippets, $snippetTemplates, $language, copy, query));
  const blocked = $derived(
    session.status !== 'connected' || session.terminalExposed === false
      ? copy.qcNotConnected
      : $alternateScreens.has(session.id)
        ? copy.qcAltScreen
        : null
  );

  function message(e: unknown): string {
    return e instanceof Error ? e.message : String(e);
  }

  function onQuery(): void {
    selected = 0;
    expandedId = null;
    notice = null;
  }

  async function expand(item: QuickItem): Promise<void> {
    expandedId = item.id;
    values = initialValues(item);
    notice = null;
    await tick();
    const inputs = [...root.querySelectorAll<HTMLInputElement>(`[data-param-for="${CSS.escape(item.id)}"]`)];
    (inputs.find((input) => !input.value) ?? inputs[0])?.focus();
  }

  function collapse(): void {
    expandedId = null;
    notice = null;
    root.querySelector<HTMLInputElement>('input[type="search"]')?.focus();
  }

  async function choose(item: QuickItem): Promise<void> {
    if (blocked) return;
    if (item.params.length > 0 && expandedId !== item.id) {
      await expand(item);
      return;
    }
    const current = item.params.length > 0 ? values : {};
    if (missingParams(item, current).length > 0) {
      notice = copy.qcRequired;
      return;
    }
    let text: string;
    try {
      // A template with values goes through the backend's own quoting, the same
      // rendering a one-shot run uses; the preview below mirrors it.
      text =
        item.kind === 'template' && item.params.length > 0
          ? await renderSnippetTemplate(item.key, current)
          : fillText(item, current);
    } catch (e) {
      lastError.set(message(e));
      return;
    }
    if (syncFillActive) {
      const outcome = terminalSync.dispatchPaste(session.id, prepareFill(text));
      if (outcome === 'broadcast' || outcome === 'intercepted') {
        onClose();
        return;
      }
    }
    const result = pasteIntoTerminal(session.id, text);
    if (result === 'ok') onClose();
    else notice = result === 'multiline' ? copy.qcMultiline : copy.qcNotConnected;
  }

  async function copyItem(item: QuickItem): Promise<void> {
    const text = fillText(item, expandedId === item.id ? values : initialValues(item));
    try {
      await navigator.clipboard.writeText(text);
      copiedId = item.id;
      clearTimeout(copiedTimer);
      copiedTimer = setTimeout(() => (copiedId = null), 1500);
    } catch (e) {
      lastError.set(message(e));
    }
  }

  function onSearchKey(e: KeyboardEvent): void {
    if (e.isComposing) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (items.length === 0) return;
      selected = (selected + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      expandedId = null;
      void tick().then(() =>
        root.querySelector(`[data-quick-index="${selected}"]`)?.scrollIntoView({ block: 'nearest' })
      );
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const item = items[selected];
      if (item) void choose(item);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    }
  }

  function onParamKey(e: KeyboardEvent, item: QuickItem): void {
    if (e.isComposing) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      void choose(item);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      collapse();
    }
  }

  const syncFillActive = $derived(
    $terminalSync.phase === 'active' && $terminalSync.memberIds.has(session.id)
  );
  const syncMemberLabels = $derived.by(() => {
    if (!syncFillActive) return '';
    return [...$terminalSync.memberIds]
      .map((id) => {
        const s = $sessions.find((entry) => entry.id === id);
        return s ? sessionLabel(s) : `#${id}`;
      })
      .join('、');
  });

  const iconBtn =
    'grid h-6 w-6 shrink-0 place-items-center rounded-md text-faint transition hover:bg-surface-inset hover:text-fg ' +
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus';
</script>

<div
  bind:this={root}
  class="absolute right-0 top-full z-10 mt-1.5 flex max-h-[min(30rem,72vh)] w-[22rem] flex-col rounded-xl border border-default bg-surface-raised shadow-soft"
  role="dialog"
  aria-label={copy.quickCommands}
>
  <div class="border-b border-default p-2">
    {#if syncFillActive}
      <p
        class="mb-1.5 flex items-center gap-1.5 rounded-md bg-status-warn/10 px-2 py-1 text-[11px] text-status-warn"
        title={syncMemberLabels}
      >
        <span class="h-1.5 w-1.5 shrink-0 rounded-full bg-status-warn"></span>
        <span class="truncate">
          {$shellCopy.terminalSync.statusActive($terminalSync.memberIds.size)} · {syncMemberLabels}
        </span>
      </p>
    {:else}
      <p class="mb-1.5 flex items-center gap-1.5 px-0.5 text-[11px] text-muted">
        <span class="h-1.5 w-1.5 shrink-0 rounded-full {blocked ? 'bg-status-off' : 'bg-status-ok'}"></span>
        <span class="truncate">{copy.qcFillTarget(sessionLabel(session))}</span>
      </p>
    {/if}
    <!-- svelte-ignore a11y_autofocus -->
    <input
      type="search"
      bind:value={query}
      oninput={onQuery}
      onkeydown={onSearchKey}
      autofocus
      placeholder={copy.quickSearch}
      aria-label={copy.quickSearch}
      class="w-full rounded-lg bg-surface-inset px-2.5 py-1.5 text-xs text-fg outline-none placeholder:text-faint focus-visible:ring-2 focus-visible:ring-focus"
    />
    {#if blocked || notice}
      <p class="mt-1.5 px-0.5 text-[11px] text-status-warn" role="status">{notice ?? blocked}</p>
    {/if}
  </div>

  <div class="min-h-0 flex-1 overflow-y-auto p-1.5">
    {#each items as item, index (item.id)}
      {@const isSelected = index === selected}
      {#if index === 0 || items[index - 1].group !== item.group}
        <p class="px-2 pb-1 pt-2 text-[10px] font-semibold tracking-[0.06em] text-faint">{item.group}</p>
      {/if}
      <div
        data-quick-index={index}
        class="flex items-start gap-2 rounded-lg px-2 py-1.5 transition {isSelected || expandedId === item.id
          ? 'bg-primary-soft'
          : 'hover:bg-primary-soft'} {blocked ? 'opacity-60' : ''}"
        data-selected={isSelected ? 'true' : undefined}
      >
        <button
          type="button"
          class="flex min-w-0 flex-1 items-start gap-2 text-left focus-visible:outline-none disabled:cursor-not-allowed"
          disabled={blocked != null}
          aria-label={item.name}
          title={item.description || undefined}
          onmouseenter={() => (selected = index)}
          onclick={() => void choose(item)}
        >
          <span class="mt-0.5 text-faint"><Icon name={item.kind === 'template' ? 'layers' : 'code'} size={12} /></span>
          <span class="min-w-0 flex-1">
            <span class="flex items-center gap-1.5 text-xs text-fg">
              <span class="truncate">{item.name}</span>
              {#if item.params.length > 0}
                <span class="shrink-0 text-[10px] text-faint">{copy.qcNeedsParams}</span>
              {/if}
              {#if item.mutating}
                <span class="shrink-0 text-[10px] text-status-warn">{copy.changesHost}</span>
              {/if}
            </span>
            <span class="block truncate font-mono text-[10.5px] text-muted">{item.command}</span>
          </span>
        </button>
        <button
          type="button"
          class="{iconBtn} {copiedId === item.id ? 'text-status-ok' : ''}"
          title={copiedId === item.id ? copy.copied : copy.qcCopy}
          aria-label="{copy.qcCopy} {item.name}"
          onclick={() => void copyItem(item)}
        >
          <Icon name={copiedId === item.id ? 'check' : 'copy'} size={12} />
        </button>
      </div>

      {#if expandedId === item.id}
        <div class="mb-1.5 ml-7 mr-1 rounded-lg border border-primary-border bg-surface p-2">
          {#each item.params as param (param.name)}
            <label class="mb-1.5 flex items-center gap-2 text-[11px] text-muted">
              <span class="w-14 shrink-0 truncate">
                {param.label}{#if item.quoted && param.defaultValue == null}<span class="text-status-crit"> *</span>{/if}
              </span>
              <input
                data-param-for={item.id}
                bind:value={values[param.name]}
                onkeydown={(e) => onParamKey(e, item)}
                class="min-w-0 flex-1 rounded-md border border-default bg-surface px-2 py-1 font-mono text-[11px] text-fg outline-none focus:border-primary"
              />
            </label>
          {/each}
          <p class="mb-2 break-all rounded-md bg-surface-inset px-2 py-1 font-mono text-[10.5px] text-muted">
            {fillText(item, values)}
          </p>
          <div class="flex justify-end gap-1.5">
            <button
              type="button"
              class="rounded-full px-3 py-1 text-[11px] text-muted transition hover:bg-surface-inset hover:text-fg"
              onclick={collapse}
            >
              {copy.cancel}
            </button>
            <button
              type="button"
              class="rounded-full bg-primary px-3 py-1 text-[11px] font-medium text-primary-fg transition hover:opacity-90 disabled:opacity-50"
              disabled={blocked != null || missingParams(item, values).length > 0}
              onclick={() => void choose(item)}
            >
              {copy.qcFill}
            </button>
          </div>
        </div>
      {/if}
    {/each}
    {#if items.length === 0}
      <p class="px-2 py-3 text-xs text-faint">
        {query.trim() ? copy.noQuickMatch(query.trim()) : copy.noSavedSnippets}
      </p>
    {/if}
  </div>

  <div class="flex gap-3 border-t border-default px-3 py-1.5 text-[10.5px] text-faint">
    <span>{copy.qcNav}</span>
    <span>{copy.qcEnter}</span>
    <span>{copy.qcEsc}</span>
  </div>
</div>
