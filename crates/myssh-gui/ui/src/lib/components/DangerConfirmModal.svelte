<script lang="ts">
  // Unified high-risk action confirmation dialog: red warning header, explicit
  // risk-acknowledgement checkbox that gates the destructive action, neutral
  // cancel button (focused by default), and solid red primary confirmation button.
  import { onMount, type Snippet } from 'svelte';
  import Modal from '$lib/components/Modal.svelte';
  import { Icon } from '$lib/theme';
  import { language } from '$lib/stores/language';

  let {
    title,
    description,
    descriptionSlot,
    ackLabel,
    cancelLabel,
    confirmLabel,
    closeLabel,
    onConfirm,
    onCancel
  }: {
    title?: string;
    description?: string;
    descriptionSlot?: Snippet;
    ackLabel?: string;
    cancelLabel?: string;
    confirmLabel?: string;
    closeLabel?: string;
    onConfirm: () => void;
    onCancel: () => void;
  } = $props();

  const isZh = $derived($language === 'zh-CN');
  const resolvedTitle = $derived(title ?? (isZh ? '高危操作确认' : 'High-risk action confirmation'));
  const resolvedAck = $derived(
    ackLabel ?? (isZh ? '我已了解此操作的风险' : 'I understand the risks of this action')
  );
  const resolvedCancel = $derived(cancelLabel ?? (isZh ? '取消' : 'Cancel'));
  const resolvedConfirm = $derived(confirmLabel ?? (isZh ? '仍要继续' : 'Continue anyway'));
  const resolvedClose = $derived(closeLabel ?? (isZh ? '关闭' : 'Close'));

  let acknowledged = $state(false);
  let cancelBtn = $state<HTMLButtonElement>();

  onMount(() => {
    cancelBtn?.focus();
  });

  function handleConfirm(): void {
    if (!acknowledged) return;
    onConfirm();
  }
</script>

<Modal label={resolvedTitle} onClose={onCancel}>
  <!-- Red danger header -->
  <div
    class="relative overflow-hidden px-5 py-5"
    style="background: linear-gradient(135deg, color-mix(in srgb, var(--status-crit) 6%, transparent) 0%, color-mix(in srgb, var(--status-crit) 12%, transparent) 60%, color-mix(in srgb, var(--status-crit) 18%, transparent) 100%);"
  >
    <!-- Subtle decorative wave -->
    <svg
      class="pointer-events-none absolute right-0 top-0 h-full w-48 text-status-crit opacity-15"
      viewBox="0 0 200 120"
      fill="none"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <path
        d="M40 120 C75 65, 115 32, 165 48 C185 55, 195 62, 200 68 L200 120 Z"
        fill="currentColor"
      />
      <path
        d="M90 120 C125 45, 165 10, 200 24 L200 120 Z"
        fill="currentColor"
        fill-opacity="0.55"
      />
    </svg>

    <button
      type="button"
      class="absolute right-3.5 top-3.5 grid h-7 w-7 place-items-center rounded-lg text-muted transition hover:bg-surface-inset hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
      aria-label={resolvedClose}
      title={resolvedClose}
      onclick={onCancel}
    >
      <Icon name="close" size={15} />
    </button>

    <div class="relative flex items-center gap-4 pr-7">
      <div
        class="grid h-14 w-14 shrink-0 place-items-center rounded-full text-status-crit"
        style="background-color: color-mix(in srgb, var(--status-crit) 12%, transparent);"
      >
        <svg width="34" height="34" viewBox="0 0 36 36" fill="none" aria-hidden="true">
          <path
            d="M15.42 5.42c1.15-2 4.01-2 5.16 0l11.9 20.62c1.15 2-.29 4.46-2.58 4.46H6.1c-2.29 0-3.73-2.46-2.58-4.46L15.42 5.42z"
            fill="currentColor"
          />
          <rect x="16.75" y="12.5" width="2.5" height="8.5" rx="1.25" fill="var(--primary-fg)" />
          <circle cx="18" cy="24.5" r="1.5" fill="var(--primary-fg)" />
        </svg>
      </div>
      <div class="min-w-0 space-y-1">
        <h2 class="text-base font-bold tracking-tight text-fg">{resolvedTitle}</h2>
        <p class="text-sm leading-relaxed text-muted">
          {#if descriptionSlot}
            {@render descriptionSlot()}
          {:else if description}
            {description}
          {/if}
        </p>
      </div>
    </div>
  </div>

  <!-- Risk acknowledgement + actions footer -->
  <div class="flex flex-wrap items-center justify-between gap-3 border-t border-default bg-surface-raised px-5 py-3.5">
    <label class="inline-flex cursor-pointer select-none items-center gap-2 text-sm text-muted">
      <input
        type="checkbox"
        bind:checked={acknowledged}
        class="h-4 w-4 cursor-pointer rounded accent-status-crit"
      />
      <span>{resolvedAck}</span>
    </label>

    <div class="ml-auto flex items-center gap-2.5">
      <button
        bind:this={cancelBtn}
        type="button"
        class="rounded-lg border border-strong bg-surface px-4 py-2 text-sm font-medium text-fg transition hover:bg-surface-inset focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
        onclick={onCancel}
      >
        {resolvedCancel}
      </button>
      <button
        type="button"
        disabled={!acknowledged}
        class="inline-flex items-center gap-1.5 rounded-lg bg-status-crit px-4 py-2 text-sm font-semibold text-primary-fg shadow-soft transition hover:opacity-90 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus disabled:cursor-not-allowed disabled:opacity-40 disabled:shadow-none"
        onclick={handleConfirm}
      >
        <svg width="15" height="15" viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <path
            d="M8.57 3.01c.64-1.11 2.22-1.11 2.86 0l6.61 11.46c.64 1.11-.16 2.48-1.43 2.48H3.39c-1.27 0-2.07-1.37-1.43-2.48L8.57 3.01z"
            fill="currentColor"
          />
          <rect x="9.3" y="7" width="1.4" height="4.8" rx="0.7" fill="var(--status-crit)" />
          <circle cx="10" cy="13.8" r="0.85" fill="var(--status-crit)" />
        </svg>
        <span>{resolvedConfirm}</span>
      </button>
    </div>
  </div>
</Modal>
