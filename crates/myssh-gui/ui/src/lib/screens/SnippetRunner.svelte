<script lang="ts">
  // Run dialog (tech-gui.md §2.2): collect any declared param values, pick one or
  // more hosts to run on (broadcast), then execute. Host references show their live
  // status dot via the shared server-state palette. Semantic tokens only.
  import { get } from 'svelte/store';
  import type { SnippetDto } from '$lib/bindings';
  import { Button, Icon } from '$lib/theme';
  import Modal from '$lib/components/Modal.svelte';
  import { hosts, firstOfEachName } from '$lib/stores/hosts';
  import { declaredParams, resolveTargets } from './snippetForm';
  import { snippetCopy } from './snippetCopy';
  import HostPickerList from './HostPickerList.svelte';

  /** Terminal tabs one run may open: each is a live SSH session. */
  const MAX_TERMINALS = 5;

  let {
    snippet,
    preselectHost,
    defaults,
    paramLabels,
    required,
    warning,
    mode = 'exec',
    onExecute,
    onCancel
  }: {
    snippet: SnippetDto;
    /** Pre-check this host in addition to whatever the snippet's own scope would
     *  already select — the pane toolbar's "快捷指令" launches a snippet already
     *  scoped to the pane it was opened from (doc §6, M4); `Snippets.svelte`'s own
     *  "Run" button omits this and keeps the scope-only behavior unchanged. */
    preselectHost?: string;
    /** Values the param inputs open with (a template's defaults). */
    defaults?: Record<string, string>;
    /** Human names shown beside each `{{param}}`. */
    paramLabels?: Record<string, string>;
    /** Params that must not be blank: Run stays disabled until they are filled. */
    required?: string[];
    /** Shown above the form, for a command that changes the host. */
    warning?: string;
    /** `terminal`: the caller opens a terminal tab per host instead of running it. */
    mode?: 'exec' | 'terminal';
    onExecute: (hostNames: string[], params: Record<string, string>) => void;
    onCancel: () => void;
  } = $props();

  // Seeded once from `snippet`; the runner is remounted per open, so the prop never
  // changes under a live instance.
  // svelte-ignore state_referenced_locally
  const params = declaredParams(snippet);
  // svelte-ignore state_referenced_locally
  let values = $state<Record<string, string>>(
    Object.fromEntries(params.map((p) => [p, defaults?.[p] ?? '']))
  );
  const missing = $derived((required ?? []).some((p) => !values[p]?.trim()));
  // A host-scoped snippet pre-selects its targets — named hosts and the hosts its
  // tags match — but only configured ones, so we never seed a target the backend
  // can't resolve (which would strand the results panel on "Running…"). Broadcast
  // still lets the user add more.
  // svelte-ignore state_referenced_locally
  let selected = $state<Set<string>>(
    new Set([
      ...resolveTargets(snippet, get(hosts)),
      ...(preselectHost && get(hosts).some((h) => h.name === preselectHost) ? [preselectHost] : [])
    ])
  );
  const tooMany = $derived(mode === 'terminal' && selected.size > MAX_TERMINALS);

  // One row per name, the first: the backend runs a name on its first host, so a
  // second row would only toggle along with it.
  const choices = $derived(firstOfEachName($hosts));

  /** Focus the first param input on open for a keyboard-first run. */
  function autofocus(node: HTMLInputElement, active: boolean): void {
    if (active) node.focus();
  }

  function toggleHost(name: string): void {
    const next = new Set(selected);
    if (next.has(name)) next.delete(name);
    else next.add(name);
    selected = next;
  }

  function selectMany(names: string[]): void {
    selected = new Set([...selected, ...names]);
  }

  function deselectMany(names: string[]): void {
    selected = new Set([...selected].filter((n) => !names.includes(n)));
  }

  function run(): void {
    if (selected.size === 0 || missing || tooMany) return;
    onExecute([...selected], { ...values });
  }

  const copy = $derived($snippetCopy);

  const field =
    'w-full rounded-lg bg-surface-inset px-3 py-2 text-sm text-fg outline-none ' +
    'focus-visible:ring-2 focus-visible:ring-focus placeholder:text-faint';
</script>

<Modal label={copy.runDialog} onClose={onCancel}>
  <header class="border-b border-default px-5 py-3.5">
    <h2 class="truncate text-sm font-semibold">{copy.runTitle(snippet.name)}</h2>
    <p class="mt-0.5 truncate font-mono text-xs text-faint">{snippet.command}</p>
    {#if warning}
      <p class="mt-2 flex items-center gap-1.5 text-xs font-medium text-status-warn">
        <Icon name="warning" size={13} />
        {warning}
      </p>
    {/if}
    {#if mode === 'terminal'}
      <p class="mt-2 flex items-center gap-1.5 text-xs text-muted">
        <Icon name="terminal" size={13} />
        {copy.runsInTerminalHint}
      </p>
    {/if}
  </header>

  <div class="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
    {#if params.length}
      <div class="space-y-3">
        <h3 class="text-[11px] font-medium uppercase tracking-[0.18em] text-faint">{copy.parameters}</h3>
        <!-- Keyed by position: params come from snippets.toml unchanged and the core
             never dedups them, so a name key could throw each_key_duplicate. -->
        {#each params as name, i (i)}
          <label class="block space-y-1 text-xs font-medium text-muted">
            <span class="flex items-baseline gap-2">
              {#if paramLabels?.[name]}<span>{paramLabels[name]}</span>{/if}
              <span class="font-mono {paramLabels?.[name] ? 'text-faint' : ''}">{'{{'}{name}{'}}'}</span>
            </span>
            <input use:autofocus={i === 0} bind:value={values[name]} class={field} placeholder={name} />
          </label>
        {/each}
      </div>
    {/if}

    <div class="space-y-2">
      <h3 class="text-[11px] font-medium uppercase tracking-[0.18em] text-faint">
        {copy.selectedOf(selected.size, choices.length)}
      </h3>
      <HostPickerList
        {choices}
        {selected}
        onToggle={toggleHost}
        onSelectMany={selectMany}
        onDeselectMany={deselectMany}
      />
      {#if tooMany}
        <p class="text-xs font-medium text-status-warn">{copy.terminalLimit(MAX_TERMINALS)}</p>
      {/if}
    </div>
  </div>

  <footer class="flex justify-end gap-2 border-t border-default px-5 py-3">
    <Button variant="ghost" onclick={onCancel}>{copy.cancel}</Button>
    <Button variant="primary" onclick={run} disabled={selected.size === 0 || missing || tooMany}>
      {mode === 'terminal' ? copy.openInTerminals(selected.size) : copy.runOn(selected.size)}
    </Button>
  </footer>
</Modal>
