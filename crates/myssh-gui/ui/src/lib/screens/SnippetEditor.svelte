<script lang="ts">
  // Add/edit snippet form (tech-gui.md §2.2). Validation mirrors the TUI via
  // `formToSnippet`; on submit the parent persists + refreshes, and a rejected save
  // surfaces inline without closing. Semantic tokens only.
  import { onMount, tick } from 'svelte';
  import type { SnippetDto } from '$lib/bindings';
  import { Button, Icon } from '$lib/theme';
  import Modal from '$lib/components/Modal.svelte';
  import Select from '$lib/components/Select.svelte';
  import { formToSnippet, withUsedParams, type FormError, type SnippetFormFields } from './snippetForm';
  import { highlightCommand } from './commandHighlight';
  import { snippetCopy } from './snippetCopy';
  import HostMultiSelect from './HostMultiSelect.svelte';
  import { hosts, firstOfEachName } from '$lib/stores/hosts';

  let {
    mode,
    initial,
    previousName,
    onSubmit,
    onCancel
  }: {
    mode: 'add' | 'edit';
    initial: SnippetFormFields;
    previousName?: string;
    onSubmit: (snippet: SnippetDto, previousName: string | undefined) => Promise<void>;
    onCancel: () => void;
  } = $props();

  // Seeded once from `initial`; the editor is remounted per open, so the prop never
  // changes under a live instance.
  // svelte-ignore state_referenced_locally
  let fields = $state<SnippetFormFields>({ ...initial });
  // A validation failure is kept as its code, so it shows in the interface
  // language; a rejected save is the backend's own message, shown as it came.
  let error = $state<{ code: FormError } | { message: string } | null>(null);
  const copy = $derived($snippetCopy);
  const hostChoices = $derived(firstOfEachName($hosts));
  const hostsLabelId = `snippet-hosts-${Math.random().toString(36).slice(2)}`;
  let saving = $state(false);
  let nameEl = $state<HTMLInputElement>();
  let commandEl = $state<HTMLTextAreaElement>();
  let highlightEl = $state<HTMLElement>();
  const commandId = `snippet-command-${Math.random().toString(36).slice(2)}`;
  const segments = $derived(highlightCommand(fields.command));

  // `</>`: a `{{}}` at the caret, the caret between the braces. The name typed there
  // joins the params on save (`withUsedParams`).
  async function insertParam(): Promise<void> {
    const el = commandEl;
    const at = el?.selectionStart ?? fields.command.length;
    const end = el?.selectionEnd ?? at;
    fields.command = `${fields.command.slice(0, at)}{{}}${fields.command.slice(end)}`;
    await tick();
    el?.focus();
    el?.setSelectionRange(at + 2, at + 2);
  }

  function syncScroll(): void {
    if (highlightEl && commandEl) highlightEl.scrollTop = commandEl.scrollTop;
  }

  onMount(() => nameEl?.focus());

  async function save(): Promise<void> {
    fields = withUsedParams(fields);
    const result = formToSnippet(fields);
    if (!result.ok) {
      error = { code: result.error };
      return;
    }
    error = null;
    saving = true;
    try {
      await onSubmit(result.snippet, previousName);
    } catch (e) {
      error = { message: e instanceof Error ? e.message : String(e) };
    } finally {
      saving = false;
    }
  }

  const label = 'block space-y-1 text-xs font-medium text-muted';
  const field =
    'w-full rounded-lg border border-default bg-surface px-3 py-2 text-sm text-fg outline-none transition ' +
    'focus:border-primary placeholder:text-faint';
  // The command field draws its text on a layer behind a transparent textarea, so
  // both must share one box: font, padding, wrapping.
  const commandBox = 'm-0 w-full whitespace-pre-wrap break-words px-3 py-2 pr-10 font-mono text-sm leading-6';
</script>

{#snippet required()}
  <span aria-hidden="true" class="ml-1 inline-block h-1.5 w-1.5 rounded-full bg-status-crit align-middle"></span>
{/snippet}

<Modal label={mode === 'add' ? copy.newTitle : copy.editTitle} onClose={onCancel}>
  <form
    onsubmit={(e) => {
      e.preventDefault();
      void save();
    }}
    class="flex min-h-0 flex-col"
  >
    <header class="border-b border-default px-5 py-3.5">
      <h2 class="text-sm font-semibold">{mode === 'add' ? copy.newTitle : copy.editTitle}</h2>
    </header>

    <div class="min-h-0 flex-1 space-y-3.5 overflow-y-auto px-5 py-4">
      <label class={label}>
        <span>{copy.name}{@render required()}</span>
        <input bind:this={nameEl} bind:value={fields.name} class={field} placeholder="restart-service" />
      </label>

      <div class="space-y-1">
        <label for={commandId} class="block text-xs font-medium text-muted">{copy.command}{@render required()}</label>
        <div class="relative rounded-lg border border-default bg-surface transition focus-within:border-primary">
          <pre
            bind:this={highlightEl}
            aria-hidden="true"
            class="{commandBox} pointer-events-none absolute inset-0 overflow-hidden text-fg">{#each segments as seg, s (s)}<span
                class={seg.kind === 'cmd' ? 'text-connect' : seg.kind === 'param' ? 'text-status-warn' : ''}
                >{seg.text}</span
              >{/each}{'\n'}</pre>
          <textarea
            bind:this={commandEl}
            id={commandId}
            bind:value={fields.command}
            onscroll={syncScroll}
            rows="3"
            spellcheck="false"
            class="{commandBox} relative block resize-y bg-transparent text-transparent caret-fg outline-none placeholder:text-faint"
            placeholder="systemctl restart {'{{service}}'}"
          ></textarea>
          <button
            type="button"
            class="absolute right-2 top-2 grid h-6 w-6 place-items-center rounded text-faint transition hover:bg-surface-inset hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
            title={copy.insertParam}
            aria-label={copy.insertParam}
            onclick={insertParam}
          >
            <Icon name="code" size={14} />
          </button>
        </div>
      </div>

      <label class={label}>
        <span>{copy.scope}</span>
        <Select bind:value={fields.scope} class={field}>
          <option value="global">{copy.scopeGlobalOption}</option>
          <option value="host">{copy.scopeHostOption}</option>
        </Select>
      </label>

      {#if fields.scope === 'host'}
        <div class="space-y-1">
          <span id={hostsLabelId} class="block text-xs font-medium text-muted">{copy.hostRequired}{@render required()}</span>
          <HostMultiSelect
            choices={hostChoices}
            bind:hosts={fields.hosts}
            bind:hostTags={fields.hostTags}
            labelledby={hostsLabelId}
          />
        </div>
      {/if}

      <label class={label}>
        <span>{copy.tags}</span>
        <input bind:value={fields.tags} class={field} placeholder="ops, deploy" />
      </label>

      <div class="space-y-1">
        <label class={label}>
          <span>{copy.params}</span>
          <input bind:value={fields.params} class={field} placeholder="service, timeout" />
        </label>
        <p class="text-[11px] text-faint">{copy.paramsHint}</p>
      </div>

      {#if error}
        <p class="text-xs text-status-crit">
          {'code' in error ? copy.formErrors[error.code] : error.message}
        </p>
      {/if}
    </div>

    <footer class="flex justify-end gap-2 border-t border-default px-5 py-3">
      <Button variant="ghost" onclick={onCancel}>{copy.cancel}</Button>
      <Button variant="primary" type="submit" disabled={saving}>
        {mode === 'add' ? copy.addSnippet : copy.save}
      </Button>
    </footer>
  </form>
</Modal>
