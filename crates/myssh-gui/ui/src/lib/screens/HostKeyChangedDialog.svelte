<script lang="ts">
  // Shared host-key change verification modal (doc §9). Mounted once in AppShell.
  import Modal from '$lib/components/Modal.svelte';
  import { Button, Icon } from '$lib/theme';
  import { language } from '$lib/stores/language';
  import { streamerMode } from '$lib/stores/streamer';
  import { passwordQueue } from '$lib/stores/password';
  import { passphraseQueue } from '$lib/stores/passphrase';
  import { sessions } from '$lib/stores/sessions';
  import { lastError } from '$lib/stores/notifications';
  import {
    activeHostKeyDialog,
    dismissCurrentHostKeyDialog,
    markHostKeySettled,
    removeHostKeySource
  } from '$lib/stores/hostKeyChanges';
  import {
    captureHostKeyReconnectSnapshot,
    executeHostKeyReconnects,
    reconnectSession
  } from '$lib/stores/navigation';
  import {
    HostKeyUpdateError,
    refreshHostMetrics,
    trustChangedHostKey
  } from '$lib/ipc/commands';
  import {
    canSubmitHostKeyUpdate,
    evaluateVerificationText,
    formatEndpointAddress,
    localizedReason,
    localizedUpdateError
  } from './hostKeyVerification';

  const zh = $derived($language === 'zh-CN');

  // Wait behind password/passphrase modals so we never stack over them (doc §9.3.1).
  const blockedByAuthModal = $derived(
    $passwordQueue.length > 0 || $passphraseQueue.length > 0
  );
  const entry = $derived(blockedByAuthModal ? null : $activeHostKeyDialog);

  let manualConfirmed = $state(false);
  let verificationText = $state('');
  let helpExpanded = $state(false);
  let otherKeysExpanded = $state(false);
  let busy = $state(false);
  let submitError = $state<string | null>(null);
  let terminalInvalid = $state(false);
  let copiedKey = $state<'fp' | 'cmd' | null>(null);
  let nowTick = $state(typeof performance !== 'undefined' ? performance.now() : Date.now());
  let prevHadInput = false;

  let cancelBtn = $state<HTMLButtonElement>();
  let container = $state<HTMLDivElement>();
  let opener: Element | null = null;

  // Reset form state whenever the active candidate changes or becomes invalidated.
  const entryKey = $derived(entry?.key ?? null);
  const invalidatedReason = $derived(entry?.invalidatedReason ?? null);
  $effect(() => {
    void entryKey;
    manualConfirmed = false;
    verificationText = '';
    helpExpanded = false;
    otherKeysExpanded = false;
    busy = false;
    submitError = null;
    terminalInvalid = false;
    copiedKey = null;
    prevHadInput = false;
    nowTick = typeof performance !== 'undefined' ? performance.now() : Date.now();
  });

  $effect(() => {
    if (invalidatedReason) {
      manualConfirmed = false;
      verificationText = '';
      prevHadInput = false;
      terminalInvalid = true;
    }
  });

  // Immediately clear sensitive inputs if streamer mode is toggled on while open (doc §9.1).
  $effect(() => {
    if ($streamerMode) {
      manualConfirmed = false;
      verificationText = '';
      prevHadInput = false;
    }
  });

  // Uncheck manual confirmation when pasted text transitions from non-empty to empty (doc §5.2).
  $effect(() => {
    const hasInput = verificationText.trim().length > 0;
    if (prevHadInput && !hasInput) {
      manualConfirmed = false;
    }
    prevHadInput = hasInput;
  });

  // Countdown tick while an actionable candidate is displayed.
  $effect(() => {
    if (!entry || entry.change.action === 'reviewOnly' || !entry.change.changeId) return;
    const timer = setInterval(() => {
      nowTick = typeof performance !== 'undefined' ? performance.now() : Date.now();
    }, 1000);
    return () => clearInterval(timer);
  });

  // Restore focus to opener when closing (mirrors PasswordPrompt.svelte).
  const isOpen = $derived(entry !== null);
  $effect.pre(() => {
    if (isOpen) {
      opener = document.activeElement;
    } else {
      const here =
        document.activeElement === document.body ||
        container?.contains(document.activeElement);
      if (here && opener instanceof HTMLElement) opener.focus();
      opener = null;
    }
  });

  $effect(() => {
    if (isOpen) {
      cancelBtn?.focus();
    }
  });

  const remainingMs = $derived.by(() => {
    if (!entry || !entry.change.changeId) return 0;
    const elapsed = Math.max(0, nowTick - entry.receivedAtMs);
    return Math.max(0, entry.change.remainingMs - elapsed);
  });

  const expired = $derived(
    Boolean(entry?.change.changeId) && remainingMs <= 0
  );

  const verificationStatus = $derived.by(() => {
    if (!entry) return { kind: 'empty' as const };
    return evaluateVerificationText(
      verificationText,
      entry.change.newFingerprint,
      entry.change.keyType
    );
  });

  const canSubmit = $derived.by(() => {
    if (!entry) return false;
    return canSubmitHostKeyUpdate({
      action: entry.change.action,
      changeId: entry.change.changeId,
      expired,
      invalidated: Boolean(entry.invalidatedReason) || terminalInvalid,
      streamerMode: $streamerMode,
      busy,
      manualConfirmed,
      verificationText,
      expectedFingerprint: entry.change.newFingerprint,
      expectedKeyType: entry.change.keyType
    });
  });

  const showSubmitButton = $derived(
    Boolean(entry) &&
      entry!.change.action !== 'reviewOnly' &&
      Boolean(entry!.change.changeId) &&
      !entry!.invalidatedReason &&
      !expired &&
      !terminalInvalid &&
      !$streamerMode
  );

  const affectedHostNames = $derived.by(() => {
    if (!entry) return [];
    const names = new Set<string>();
    if (entry.change.targetName) names.add(entry.change.targetName);
    for (const s of entry.sources) {
      if (s.hostName) names.add(s.hostName);
    }
    return [...names];
  });

  const otherSavedKeys = $derived.by(() => {
    if (!entry) return [];
    const oldFp = entry.change.oldFingerprint;
    if (!oldFp) return entry.change.savedKeys;
    return entry.change.savedKeys.filter((k) => k.fingerprint !== oldFp);
  });

  const title = $derived.by(() => {
    if (!entry) return '';
    if (entry.change.isJump) {
      return zh ? '跳板机主机密钥已变更' : 'Jump host key changed';
    }
    return zh ? '主机密钥已变更' : 'Host key changed';
  });

  function formatRemaining(ms: number): string {
    const secs = Math.ceil(ms / 1000);
    const m = Math.floor(secs / 60);
    const s = secs % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
  }

  async function copyText(text: string, which: 'fp' | 'cmd'): Promise<void> {
    if ($streamerMode) return;
    try {
      await navigator.clipboard.writeText(text);
      copiedKey = which;
      setTimeout(() => {
        if (copiedKey === which) copiedKey = null;
      }, 1600);
    } catch {
      // Clipboard may be unavailable in headless tests.
    }
  }

  function handleClose(): void {
    if (busy) return;
    manualConfirmed = false;
    verificationText = '';
    dismissCurrentHostKeyDialog();
  }

  async function handleRecheck(): Promise<void> {
    if (busy || !entry) return;
    const sources = [...entry.sources];
    manualConfirmed = false;
    verificationText = '';
    submitError = null;
    dismissCurrentHostKeyDialog();

    const triggeredMonitors = new Set<string>();
    const triggeredTerminals = new Set<number>();
    const triggeredSftps = new Set<number>();

    for (const src of sources) {
      if (src.kind === 'terminal' && !triggeredTerminals.has(src.sessionId)) {
        triggeredTerminals.add(src.sessionId);
        removeHostKeySource({ kind: 'terminal', sessionId: src.sessionId });
        reconnectSession(src.sessionId, 'terminal', src.hostName);
      } else if (src.kind === 'sftp' && !triggeredSftps.has(src.sessionId)) {
        triggeredSftps.add(src.sessionId);
        removeHostKeySource({ kind: 'sftp', sessionId: src.sessionId });
        sessions.bumpSftpRetry(src.sessionId);
      } else if (src.kind === 'monitor' && !triggeredMonitors.has(src.hostName)) {
        triggeredMonitors.add(src.hostName);
        await refreshHostMetrics(src.hostName).catch((err) => {
          lastError.set(err instanceof Error ? err.message : String(err));
        });
      }
    }
  }

  async function handleSubmit(): Promise<void> {
    if (!entry || !canSubmit) return;
    const change = entry.change;
    if (!change.changeId || !change.oldFingerprint) return;

    const snapshot = captureHostKeyReconnectSnapshot(change.changeId, entry.sources);
    busy = true;
    submitError = null;

    try {
      const result = await trustChangedHostKey({
        changeId: change.changeId,
        targetName: change.targetName,
        oldFingerprint: change.oldFingerprint,
        newFingerprint: change.newFingerprint,
        manualConfirmed,
        verificationText
      });
      manualConfirmed = false;
      verificationText = '';
      markHostKeySettled(change.changeId);
      executeHostKeyReconnects(snapshot, result);
    } catch (err) {
      if (err instanceof HostKeyUpdateError) {
        submitError = localizedUpdateError(err.code, zh, err.backupPath);
        if (
          err.code === 'expired' ||
          err.code === 'stale' ||
          err.code === 'conflict' ||
          err.code === 'routeChanged' ||
          err.code === 'protected' ||
          err.code === 'commitUncertain'
        ) {
          terminalInvalid = true;
          manualConfirmed = false;
        }
      } else {
        submitError = localizedUpdateError('transport', zh);
      }
    } finally {
      busy = false;
    }
  }
</script>

{#if entry}
  {@const change = entry.change}
  <Modal label={title} onClose={handleClose} backdropCloses={false}>
    <div bind:this={container} class="flex min-h-0 flex-1 flex-col">
      <!-- Header -->
      <div class="border-b border-default px-5 py-4">
        <div class="flex items-center justify-between gap-3">
          <div class="flex min-w-0 items-center gap-2.5">
            <Icon name="shield" size={18} />
            <h2 class="truncate text-sm font-semibold">{title}</h2>
          </div>
          {#if change.changeId && !entry.invalidatedReason && !expired && !terminalInvalid}
            <span class="shrink-0 font-mono text-xs text-muted">
              {formatRemaining(remainingMs)}
            </span>
          {/if}
        </div>
        <p class="mt-1.5 text-xs text-muted">
          {#if zh}
            服务器提供的主机密钥与本机保存的记录不同。请通过服务器控制台或管理员核对新指纹。
          {:else}
            The server presented a different host key than saved locally. Verify the new fingerprint via your server console or administrator.
          {/if}
        </p>
      </div>

      <!-- Scrollable body -->
      <div class="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4 text-xs">
        {#if $streamerMode}
          <div class="rounded-lg border border-status-warn/40 bg-surface-inset p-3 text-status-warn">
            {#if zh}
              主播模式已开启，已隐藏真实地址、记录路径和完整指纹。请退出主播模式后再核验并更新主机密钥。
            {:else}
              Streamer mode is active. Addresses, file paths, and full fingerprints are hidden. Exit streamer mode to verify and update this host key.
            {/if}
          </div>
        {/if}

        <!-- Metadata summary -->
        <dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2">
          <dt class="text-muted">{zh ? '连接配置' : 'Host config'}</dt>
          <dd class="font-medium text-fg">
            {change.targetName}
            {#if change.isJump}
              <span class="ml-1.5 rounded bg-surface-inset px-1.5 py-0.5 text-[11px] text-muted">
                {zh ? `第 ${change.hopIndex + 1} 跳` : `Hop #${change.hopIndex + 1}`}
              </span>
            {/if}
          </dd>

          <dt class="text-muted">{zh ? '核验对象' : 'Endpoint'}</dt>
          <dd class="flex flex-wrap items-center gap-2 font-mono text-fg">
            <span>{formatEndpointAddress(change.host, change.port, $streamerMode)}</span>
            <span class="rounded bg-surface-inset px-1.5 py-0.5 text-[11px] text-muted">
              {change.keyType}
            </span>
          </dd>

          {#if change.oldFingerprint}
            <dt class="text-muted">{zh ? '原指纹（将被替换）' : 'Saved fingerprint'}</dt>
            <dd class="select-text break-all font-mono text-muted">
              {$streamerMode ? 'SHA256:••••••••••••••••' : change.oldFingerprint}
            </dd>
          {/if}

          <dt class="text-muted">{zh ? '新指纹（服务器提供）' : 'New fingerprint'}</dt>
          <dd class="flex items-start gap-2">
            <span class="min-w-0 flex-1 select-text break-all font-mono text-fg">
              {$streamerMode ? 'SHA256:••••••••••••••••' : change.newFingerprint}
            </span>
            {#if !$streamerMode}
              <Button
                variant="ghost"
                type="button"
                onclick={() => void copyText(change.newFingerprint, 'fp')}
              >
                {copiedKey === 'fp' ? (zh ? '已复制' : 'Copied') : (zh ? '复制' : 'Copy')}
              </Button>
            {/if}
          </dd>

          <dt class="text-muted">{zh ? '记录文件' : 'Known hosts'}</dt>
          <dd class="break-all font-mono text-muted">
            {$streamerMode ? '~/.ssh/known_hosts' : change.file}
          </dd>

          {#if change.action === 'pinPrimary' && change.writeFile}
            <dt class="text-muted">{zh ? '保存位置' : 'Save to'}</dt>
            <dd class="space-y-1">
              <div class="break-all font-mono text-fg">
                {$streamerMode ? '~/.ssh/known_hosts' : change.writeFile}
              </div>
              <p class="text-[11px] text-muted">
                {zh
                  ? '将在标准文件保存核验过的新密钥，旧版记录仍保留。'
                  : 'The verified key will be saved to the standard file; the legacy entry remains untouched.'}
              </p>
            </dd>
          {/if}
        </dl>

        {#if otherSavedKeys.length > 0 && !$streamerMode}
          <div class="rounded-lg border border-default bg-surface-inset/50 p-2.5">
            <button
              type="button"
              class="flex w-full items-center justify-between text-left font-medium text-muted hover:text-fg"
              onclick={() => (otherKeysExpanded = !otherKeysExpanded)}
            >
              <span>
                {zh
                  ? `其他已保存密钥 (${otherSavedKeys.length})`
                  : `Other saved keys (${otherSavedKeys.length})`}
              </span>
              <span>{otherKeysExpanded ? '▾' : '▸'}</span>
            </button>
            {#if otherKeysExpanded}
              <ul class="mt-2 space-y-1.5 font-mono text-[11px] text-muted">
                {#each otherSavedKeys as saved (saved.fingerprint)}
                  <li class="break-all">
                    <span class="mr-1.5 text-fg">{saved.keyType}</span>
                    <span class="select-text">{saved.fingerprint}</span>
                  </li>
                {/each}
              </ul>
            {/if}
          </div>
        {/if}

        {#if affectedHostNames.length > 1 || entry.sources.length > 1}
          <p class="text-[11px] text-muted">
            {#if zh}
              确认后将恢复关联的失败会话：{affectedHostNames.join('、')}（共 {entry.sources.length} 个来源）。
            {:else}
              Updating will recover affected failed sessions: {affectedHostNames.join(', ')} ({entry.sources.length} sources).
            {/if}
          </p>
        {/if}

        <!-- Reason banner for reviewOnly / invalidated / expired -->
        {#if entry.invalidatedReason}
          <div
            role="status"
            aria-live="polite"
            class="rounded-lg border border-status-crit/40 bg-surface-inset p-3 text-status-crit"
          >
            {localizedReason(entry.invalidatedReason, zh)}
          </div>
        {:else if expired}
          <div
            role="status"
            aria-live="polite"
            class="rounded-lg border border-status-crit/40 bg-surface-inset p-3 text-status-crit"
          >
            {localizedReason('expired', zh)}
          </div>
        {:else if change.action === 'reviewOnly'}
          <div
            role="status"
            aria-live="polite"
            class="rounded-lg border border-status-warn/40 bg-surface-inset p-3 text-status-warn"
          >
            {localizedReason(change.reason, zh)}
          </div>
        {/if}

        <!-- Verification help + paste input -->
        {#if !$streamerMode}
          <div class="rounded-lg border border-default bg-surface-inset/50 p-3">
            <button
              type="button"
              class="flex w-full items-center justify-between text-left font-medium text-fg"
              onclick={() => (helpExpanded = !helpExpanded)}
            >
              <span>{zh ? '如何核验主机指纹？' : 'How to verify the host fingerprint?'}</span>
              <span>{helpExpanded ? '▾' : '▸'}</span>
            </button>

            {#if helpExpanded}
              <div class="mt-2.5 space-y-2.5">
                {#if change.verifyCommand}
                  <div class="space-y-1">
                    <div class="flex items-center justify-between text-muted">
                      <span>{zh ? '在可信的服务器控制台执行' : 'Run on a trusted server console'}</span>
                      <Button
                        variant="ghost"
                        type="button"
                        onclick={() => void copyText(change.verifyCommand!, 'cmd')}
                      >
                        {copiedKey === 'cmd'
                          ? (zh ? '已复制' : 'Copied')
                          : (zh ? '复制命令' : 'Copy command')}
                      </Button>
                    </div>
                    <pre class="select-text overflow-x-auto rounded bg-surface px-2.5 py-1.5 font-mono text-[11px] text-fg">{change.verifyCommand}</pre>
                  </div>
                {/if}

                {#if change.action !== 'reviewOnly' && !entry.invalidatedReason && !expired && !terminalInvalid}
                  <label class="block space-y-1">
                    <span class="text-muted">
                      {zh
                        ? '粘贴从控制台取得的指纹或整行输出（可选）'
                        : 'Paste fingerprint or full ssh-keygen -lf output (optional)'}
                    </span>
                    <input
                      type="text"
                      bind:value={verificationText}
                      disabled={busy}
                      autocomplete="off"
                      spellcheck="false"
                      placeholder="SHA256:..."
                      class="w-full rounded-lg bg-surface px-3 py-2 font-mono text-xs text-fg outline-none focus-visible:ring-2 focus-visible:ring-focus placeholder:text-faint"
                    />
                  </label>
                {/if}
              </div>
            {/if}

            <!-- Keep paste validation status visible even if help section is collapsed (doc §9.2) -->
            <div aria-live="polite" class="mt-2">
              {#if verificationStatus.kind === 'matched'}
                <p class="font-medium text-status-ok">
                  {zh ? '指纹一致' : 'Fingerprint matches'}
                </p>
              {:else if verificationStatus.kind === 'mismatch'}
                <p class="font-medium text-status-crit">
                  {zh
                    ? '指纹不一致，请确认连接地址或联系管理员'
                    : 'Fingerprint mismatch. Verify the server address or contact your administrator.'}
                </p>
              {:else if verificationStatus.kind === 'invalid'}
                <p class="font-medium text-status-crit">
                  {zh
                    ? '无法识别该指纹格式，请粘贴完整的 SHA256:... 或单行 ssh-keygen -lf 输出'
                    : 'Unrecognized fingerprint format. Paste a full SHA256:... value or one line of ssh-keygen -lf output.'}
                </p>
              {/if}
            </div>
          </div>
        {/if}

        <!-- Manual confirmation checkbox -->
        {#if showSubmitButton}
          <div class="space-y-1.5">
            <label class="flex cursor-pointer items-start gap-2 text-fg">
              <input
                type="checkbox"
                bind:checked={manualConfirmed}
                disabled={busy}
                class="mt-0.5 h-3.5 w-3.5 shrink-0 accent-current"
              />
              <span>
                {zh
                  ? '我已通过可信渠道核对新指纹，确认信任此主机'
                  : 'I have verified the new fingerprint through a trusted channel and trust this host'}
              </span>
            </label>
            <p class="pl-5 text-[11px] text-muted">
              {zh
                ? '此次更新也会影响共用此记录的系统 SSH 客户端。'
                : 'This update also affects system SSH clients sharing this known_hosts file.'}
            </p>
          </div>
        {/if}

        <!-- Submission error -->
        {#if submitError}
          <div
            role="alert"
            aria-live="polite"
            class="rounded-lg border border-status-crit/40 bg-surface-inset p-3 text-status-crit"
          >
            {submitError}
          </div>
        {/if}
      </div>

      <!-- Fixed footer -->
      <div class="flex items-center justify-end gap-2 border-t border-default px-5 py-3">
        <button
          bind:this={cancelBtn}
          type="button"
          disabled={busy}
          onclick={handleClose}
          class="rounded-lg px-3 py-1.5 text-xs font-medium text-muted transition hover:bg-surface-inset hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus disabled:opacity-50"
        >
          {zh ? '取消' : 'Cancel'}
        </button>
        <Button
          variant="ghost"
          type="button"
          disabled={busy}
          onclick={() => void handleRecheck()}
        >
          {zh ? '重新检测' : 'Re-check'}
        </Button>
        {#if showSubmitButton}
          <Button
            variant="primary"
            type="button"
            disabled={!canSubmit}
            onclick={() => void handleSubmit()}
          >
            {#if busy}
              {zh ? '正在保存…' : 'Saving…'}
            {:else}
              {zh ? '更新密钥并重连' : 'Update key and reconnect'}
            {/if}
          </Button>
        {/if}
      </div>
    </div>
  </Modal>
{/if}
