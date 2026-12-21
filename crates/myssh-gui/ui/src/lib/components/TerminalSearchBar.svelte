<script lang="ts">
  // The terminal's find bar (v1.0.0, P1). Presentational: TerminalView owns the xterm
  // SearchAddon and passes the state in and the intents out, so this has no xterm
  // dependency. It floats at the top-right of the terminal frame, below the connect
  // overlay (z-30).
  import { Icon } from '$lib/theme';
  import { isMac } from '$lib/platform';
  import { shellCopy } from './shellCopy';
  import {
    formatSearchCount,
    isSearchChord,
    searchStep,
    type SearchOptionsState
  } from '$lib/screens/terminalSearch';
  import type { SearchErrorCode } from '$lib/screens/terminalSearchController';

  let {
    query = $bindable(''),
    options,
    searching = false,
    resultIndex,
    resultCount,
    error = null,
    altScreen = false,
    matchLost = false,
    highlightUnavailable = false,
    onQuery,
    onToggle,
    onStep,
    onClose,
    onFocusChange,
    onReady
  }: {
    query: string;
    options: SearchOptionsState;
    /** Worker search is currently running; show "Searching…" instead of "No results". */
    searching?: boolean;
    resultIndex: number;
    resultCount: number;
    error?: SearchErrorCode | null;
    /** A full-screen program owns the screen: only what is visible is searched. */
    altScreen?: boolean;
    /** The previously focused match was evicted from scrollback during live output. */
    matchLost?: boolean;
    /** Highlight overlay could not be positioned (e.g. unmeasurable alternate screen). */
    highlightUnavailable?: boolean;
    onQuery: (value: string) => void;
    onToggle: (key: keyof SearchOptionsState) => void;
    onStep: (direction: -1 | 1) => void;
    onClose: () => void;
    /** Reports whether focus currently resides anywhere inside the search bar. */
    onFocusChange?: (focused: boolean) => void;
    /** Hands the input back so the owner can focus and select it. */
    onReady?: (input: HTMLInputElement) => void;
  } = $props();

  let input: HTMLInputElement | undefined = $state();
  let composing = false;

  $effect(() => {
    if (input) onReady?.(input);
  });

  const hasError = $derived(error !== null);
  const errorMessage = $derived.by(() => {
    switch (error) {
      case 'invalid':
        return $shellCopy.searchInvalidRegex;
      case 'tooLong':
        return $shellCopy.searchTooLong;
      case 'zeroWidth':
        return $shellCopy.searchZeroWidth;
      case 'timeout':
        return $shellCopy.searchTimeout;
      case 'tooLarge':
        return $shellCopy.searchTooLarge;
      case 'unavailable':
        return $shellCopy.searchUnavailable;
      default:
        return undefined;
    }
  });
  const count = $derived(
    hasError
      ? ''
      : searching
        ? $shellCopy.searchPending
        : formatSearchCount(query, false, resultIndex, resultCount, $shellCopy.searchNoResults)
  );
  const noMatch = $derived(query !== '' && !searching && !hasError && resultCount <= 0);
  const canStep = $derived(query !== '' && !searching && !hasError && resultCount > 0);

  function onBarKeydown(e: KeyboardEvent): void {
    // Nothing typed here may reach the terminal or the window (Esc would also leave
    // full-screen in AppShell).
    e.stopPropagation();
    if (composing || e.isComposing || e.keyCode === 229) return;
    if (isSearchChord(e, isMac)) {
      e.preventDefault();
      input?.focus();
      input?.select();
      return;
    }
    const step = searchStep(e, isMac);
    if (step !== 0) {
      e.preventDefault();
      if (canStep) onStep(step);
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    }
  }

  function onInputKeydown(e: KeyboardEvent): void {
    if (composing || e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      if (!hasError && query !== '') onStep(e.shiftKey ? -1 : 1);
    }
  }

  function onFocusOut(e: FocusEvent): void {
    const bar = e.currentTarget as HTMLElement | null;
    const next = e.relatedTarget as Node | null;
    if (!bar || !next || !bar.contains(next)) {
      onFocusChange?.(false);
    }
  }

  const toggles: Array<{ key: keyof SearchOptionsState; label: string; text: string }> = $derived([
    { key: 'caseSensitive', label: $shellCopy.searchCaseSensitive, text: 'Aa' },
    { key: 'wholeWord', label: $shellCopy.searchWholeWord, text: 'ab' },
    { key: 'regex', label: $shellCopy.searchRegex, text: '.*' }
  ]);
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div
  class="absolute right-3 top-2 z-20 flex max-w-[calc(100%-1.5rem)] flex-wrap items-center gap-1 rounded-lg border border-default bg-surface-raised px-2 py-1 shadow-soft"
  role="search"
  aria-label={$shellCopy.searchPlaceholder}
  data-terminal-search
  onkeydown={onBarKeydown}
  onfocusin={() => onFocusChange?.(true)}
  onfocusout={onFocusOut}
>
  <input
    bind:this={input}
    bind:value={query}
    oninput={() => {
      if (!composing) onQuery(query);
    }}
    oncompositionstart={() => {
      composing = true;
    }}
    oncompositionend={() => {
      composing = false;
      onQuery(query);
    }}
    onkeydown={onInputKeydown}
    type="text"
    spellcheck="false"
    autocomplete="off"
    autocorrect="off"
    autocapitalize="off"
    placeholder={$shellCopy.searchPlaceholder}
    aria-label={$shellCopy.searchPlaceholder}
    aria-invalid={hasError}
    title={errorMessage ?? (altScreen ? $shellCopy.searchAltScreen : undefined)}
    class="h-7 w-44 min-w-0 rounded-md border bg-surface px-2 text-sm text-fg outline-none focus:border-primary
      {hasError ? 'border-status-crit bg-status-crit/5' : noMatch ? 'border-status-crit/60 bg-status-crit/5' : 'border-default'}"
  />
  {#each toggles as t (t.key)}
    <button
      type="button"
      class="h-6 min-w-6 rounded px-1 text-xs font-semibold text-muted transition hover:bg-surface-inset focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus
        {options[t.key] ? 'bg-primary-soft text-primary' : ''}"
      title={t.label}
      aria-label={t.label}
      aria-pressed={options[t.key]}
      onclick={() => onToggle(t.key)}
    >
      {t.text}
    </button>
  {/each}
  {#if altScreen}
    <span
      class="rounded bg-surface-inset px-1.5 py-0.5 text-[10px] text-muted"
      title={highlightUnavailable ? $shellCopy.searchNoHighlight : $shellCopy.searchAltScreen}
      data-search-alt-screen
    >
      {highlightUnavailable ? $shellCopy.searchNoHighlight : $shellCopy.searchAltScreenBadge}
    </span>
  {/if}
  {#if errorMessage}
    <span class="max-w-36 truncate px-1 text-xs text-status-crit" role="status" data-search-error>
      {errorMessage}
    </span>
  {:else}
    <span
      class="min-w-12 px-1 text-center text-xs tabular-nums {noMatch ? 'text-status-crit' : 'text-muted'}"
      aria-live="polite"
      title={matchLost ? $shellCopy.searchMatchLost : undefined}
      data-search-count
    >
      {count}
    </span>
    {#if matchLost && resultCount > 0}
      <span
        class="max-w-28 truncate rounded bg-surface-inset px-1.5 py-0.5 text-[10px] text-muted"
        role="status"
        title={$shellCopy.searchMatchLost}
        data-search-match-lost
      >
        {$shellCopy.searchMatchLost}
      </span>
    {/if}
  {/if}
  <button
    type="button"
    class="grid h-6 w-6 place-items-center rounded text-muted transition hover:bg-surface-inset focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus disabled:cursor-not-allowed disabled:opacity-40"
    title={$shellCopy.searchPrev}
    aria-label={$shellCopy.searchPrev}
    disabled={!canStep}
    onclick={() => onStep(-1)}
  >
    <Icon name="collapse" size={14} />
  </button>
  <button
    type="button"
    class="grid h-6 w-6 place-items-center rounded text-muted transition hover:bg-surface-inset focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus disabled:cursor-not-allowed disabled:opacity-40"
    title={$shellCopy.searchNext}
    aria-label={$shellCopy.searchNext}
    disabled={!canStep}
    onclick={() => onStep(1)}
  >
    <Icon name="expand" size={14} />
  </button>
  <button
    type="button"
    class="grid h-6 w-6 place-items-center rounded text-muted transition hover:bg-surface-inset focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
    title={$shellCopy.searchClose}
    aria-label={$shellCopy.searchClose}
    onclick={onClose}
  >
    <Icon name="close" size={14} />
  </button>
</div>
