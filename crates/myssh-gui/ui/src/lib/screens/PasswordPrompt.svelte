<script lang="ts">
  // Asks for the login password a connection waits on (tech-gui.md §4.2). The
  // server checks it; a refused one comes back as a new prompt marked `retry`.
  // The password is dropped here as soon as it is sent.
  //
  // Localized (2026-12-02 follow-up — same sweep as QuitConfirm.svelte, the
  // reported bug): this dialog pops up unbidden during a normal connect flow,
  // same "surprise dialog stuck in English" category.
  import Modal from '$lib/components/Modal.svelte';
  import { Button, Icon } from '$lib/theme';
  import { displayLogin, passwordPrompt, settlePassword } from '$lib/stores/password';
  import { streamerMode } from '$lib/stores/streamer';
  import { lastError } from '$lib/stores/notifications';
  import { language } from '$lib/stores/language';
  import { answerPassword } from '$lib/ipc/commands';

  let password = $state('');
  let input = $state<HTMLInputElement>();

  const COPY = {
    en: {
      title: 'SSH login',
      titleFor: (host: string) => `SSH login — ${host}`,
      password: 'Password',
      kept: 'Kept in memory until you quit MySSH, never written to disk.',
      retry: 'Permission denied, please try again.',
      newHostKey: (key: string) => `First connection to this server. Its host key was recorded: ${key}`,
      cancel: 'Cancel',
      logIn: 'Log in',
      stoppedWaiting: 'That login stopped waiting for a password. Open it again.'
    },
    zh: {
      title: 'SSH 登录',
      titleFor: (host: string) => `SSH 登录 — ${host}`,
      password: '密码',
      kept: '密码仅保存在内存中，退出 MySSH 后即清除，不会写入磁盘。',
      retry: '权限被拒绝，请重试。',
      newHostKey: (key: string) => `首次连接此服务器，已记录其主机密钥：${key}`,
      cancel: '取消',
      logIn: '登录',
      stoppedWaiting: '该登录已停止等待密码，请重新打开连接。'
    }
  } as const;
  const copy = $derived($language === 'zh-CN' ? COPY.zh : COPY.en);

  // A fresh, focused form per request. Focus is taken outright: autofocus yields to
  // whatever holds it, often a live terminal, which would then get the password.
  const requestId = $derived($passwordPrompt?.requestId);
  $effect(() => {
    void requestId;
    password = '';
    input?.focus();
  });

  // The dialog opens unbidden: focus goes back when the last prompt closes.
  // Pre-effect, so it is read before the input takes it.
  const open = $derived($passwordPrompt !== null);
  let opener: Element | null = null;
  let form = $state<HTMLFormElement>();
  $effect.pre(() => {
    if (open) {
      opener = document.activeElement;
    } else {
      // Only if the keyboard is still here: a dialog opened on top of this one
      // keeps it, or its keys would go to the opener (often a terminal).
      const here = document.activeElement === document.body || form?.contains(document.activeElement);
      if (here && opener instanceof HTMLElement) opener.focus();
      opener = null;
    }
  });

  async function answer(secret: string | null): Promise<void> {
    const id = requestId;
    if (id === undefined) return;
    password = '';
    // Settled first either way: the answer goes once. A login that stopped
    // waiting (it gives up after a few minutes) refuses it; say so, or a typed
    // password would vanish without a word.
    settlePassword(id);
    await answerPassword(id, secret).catch(() => lastError.set(copy.stoppedWaiting));
  }

  function submit(): void {
    if (password) void answer(password);
  }

  const field =
    'w-full rounded-lg bg-surface-inset px-3 py-2 text-sm text-fg outline-none ' +
    'focus-visible:ring-2 focus-visible:ring-focus placeholder:text-faint';
</script>

{#if $passwordPrompt}
  {@const prompt = $passwordPrompt}
  <!-- A stray click beside it must not cancel the login. -->
  <Modal label={copy.title} onClose={() => void answer(null)} backdropCloses={false}>
    <form
      bind:this={form}
      class="space-y-4 px-5 py-4"
      onsubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <div class="space-y-1">
        <div class="flex items-center gap-2.5">
          <Icon name="key" size={16} />
          <h2 class="min-w-0 truncate text-sm font-semibold">{copy.titleFor(prompt.hostName)}</h2>
        </div>
        <p class="break-all font-mono text-xs text-muted">
          {displayLogin(prompt.login, $streamerMode)}
        </p>
      </div>
      <label class="block space-y-1 text-xs font-medium text-muted">
        <span>{copy.password}</span>
        <input
          type="password"
          bind:this={input}
          bind:value={password}
          class={field}
          autocomplete="off"
        />
      </label>
      <p class="text-xs text-faint">
        {copy.kept}
      </p>
      {#if prompt.retry}
        <p class="text-xs text-status-crit">{copy.retry}</p>
      {:else if prompt.newHostKey}
        <p class="break-all text-xs text-status-warn">
          {copy.newHostKey(prompt.newHostKey)}
        </p>
      {/if}
      <div class="flex justify-end gap-2">
        <Button variant="ghost" type="button" onclick={() => void answer(null)}>{copy.cancel}</Button>
        <Button variant="primary" type="submit" disabled={!password}>{copy.logIn}</Button>
      </div>
    </form>
  </Modal>
{/if}
