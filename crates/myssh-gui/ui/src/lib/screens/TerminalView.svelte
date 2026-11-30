<script lang="ts">
  // A live terminal tab (tech-gui.md §3.1). One instance per terminal session, kept
  // mounted for the session's whole life — hidden, not destroyed, when another entity
  // is active — so scrollback and the byte stream survive tab switches. Raw output
  // arrives on a per-session channel (§3.3/§3.6); keystrokes/resizes go back over the
  // terminal commands. Subscribes to the theme store and re-themes live (§5.1).
  import '@xterm/xterm/css/xterm.css';
  import { onMount, onDestroy } from 'svelte';
  import { fade } from 'svelte/transition';
  import { get } from 'svelte/store';
  import type { Terminal } from '@xterm/xterm';
  import type { FitAddon } from '@xterm/addon-fit';
  import { Channel } from '@tauri-apps/api/core';
  import { theme } from '$lib/stores/theme';
  import { xtermTheme } from '$lib/theme/terminalTheme';
  import { sessions, type Session } from '$lib/stores/sessions';
  import { hosts } from '$lib/stores/hosts';
  import { closeSession } from '$lib/stores/navigation';
  import { terminalDidExit } from '$lib/ipc/router';
  import { lastError } from '$lib/stores/notifications';
  import { dialogs } from '$lib/stores/dialogs';
  import { palette } from '$lib/stores/palette';
  import { isStreamerChord } from '$lib/stores/ui';
  import { activeEntity } from '$lib/stores/activeEntity';
  import {
    terminalOpen,
    terminalWrite,
    terminalResize,
    terminalClose,
    terminalPaste
  } from '$lib/ipc/commands';
  import { shouldFadeTop } from './terminalFade';
  import { DEFAULT_PANEL_WIDTH } from './sftpPanel';
  import { chunkBytes, closesEndedTab, isCopyShortcut, layoutFallback } from './terminalInput';
  import { isMac } from '$lib/platform';
  import type { TerminalBytes } from '$lib/bindings';
  import {
    applyCommandLineInput,
    emptyCommandLine,
    historyScope,
    suggestHistory,
    type CommandLineState,
    type HistoryEntry
  } from './terminalHistory';
  import {
    hydrateCommandHistory,
    historyEntries,
    recordCommand
  } from './commandHistory';

  let {
    session,
    active,
    sidePanelOpen = false,
    sidePanelWidth = DEFAULT_PANEL_WIDTH
  }: {
    session: Session;
    active: boolean;
    /** Reserve the right side for the paired SFTP directory panel. */
    sidePanelOpen?: boolean;
    /** Width percentage reserved for the paired SFTP directory panel. */
    sidePanelWidth?: number;
  } = $props();

  // The Nerd Font families come after the generic `monospace`, not merely after the
  // named system ones: the named list is macOS/Windows-only, so on a Linux desktop a
  // patched font ahead of the generic would become the terminal's Latin face and size
  // its cell from itself. Per-character fallback continues past a generic family, so the
  // Private Use Area glyphs (starship, powerlevel10k, eza --icons) still reach the tail.
  // Within the tail, the single-width variants come first — Nerd Fonts v3 ships icons at
  // double width in the bare family and one cell wide in its `Mono` twin.
  const MONO =
    'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace, ' +
    '"Symbols Nerd Font Mono", "Symbols Nerd Font", "MesloLGS NF", ' +
    '"JetBrainsMono Nerd Font Mono", "JetBrainsMono Nerd Font", ' +
    '"Hack Nerd Font Mono", "Hack Nerd Font", ' +
    '"FiraCode Nerd Font Mono", "FiraCode Nerd Font"';
  // One encoder for the keystroke hot path instead of one per input event.
  const ENCODER = new TextEncoder();

  const PASSWORD_PROMPT =
    /(?:password|passphrase|passcode|verification code|one[- ]time code|otp)[^\n]{0,80}[:：]\s*$/i;
  const ANSI_CSI = /\x1b\[[0-?]*[ -/]*[@-~]/g;
  const ANSI_OSC = /\x1b\][^\x07]*(?:\x07|\x1b\\)/g;

  let terminalFrame: HTMLDivElement;
  let historyKey = '';
  let lineState: CommandLineState = emptyCommandLine();
  let shellPrompt = true;
  let outputTail = '';
  let outputDecoder = new TextDecoder();
  let exactShellCommand: string | undefined;
  let suggestionSuppressed = false;
  let suggestionFrame = 0;
  let suggestionDisposables: Array<{ dispose: () => void }> = [];
  let suggestions = $state<HistoryEntry[]>([]);
  // A matching history row is only a suggestion until the user presses an arrow
  // key. Keeping this at -1 prevents the first row from looking selected while a
  // plain Enter still belongs to the shell.
  let suggestionIndex = $state(-1);
  let historyNavigationActive = $state(false);
  let suggestionPosition = $state({ left: 0, top: 0 });

  function resetSuggestions(): void {
    suggestions = [];
    suggestionIndex = -1;
    historyNavigationActive = false;
  }

  function sessionHistoryKey(): string {
    const host = get(hosts).find((entry) => entry.name === session.hostName);
    return historyScope({
      name: session.hostName,
      user: host?.user,
      hostname: host?.hostname,
      port: host?.port
    });
  }

  function inAlternateScreen(): boolean {
    return term?.buffer.active.type === 'alternate';
  }

  function refreshSuggestions(): void {
    if (
      !historyKey ||
      !active ||
      !ready ||
      !keyboardFree() ||
      !shellPrompt ||
      lineState.sensitive ||
      !lineState.known ||
      inAlternateScreen() ||
      !lineState.text.trim()
    ) {
      resetSuggestions();
      return;
    }
    suggestions = suggestHistory(historyEntries(historyKey), lineState.text);
    if (!historyNavigationActive) {
      suggestionIndex = -1;
    } else {
      suggestionIndex = Math.max(0, Math.min(suggestionIndex, suggestions.length - 1));
    }
    scheduleSuggestionPosition();
  }

  function scheduleSuggestionPosition(): void {
    if (suggestionFrame || suggestions.length === 0) return;
    suggestionFrame = requestAnimationFrame(() => {
      suggestionFrame = 0;
      updateSuggestionPosition();
    });
  }

  function updateSuggestionPosition(): void {
    if (!terminalFrame || !term || suggestions.length === 0) return;
    const frameRect = terminalFrame.getBoundingClientRect();
    const screen = term.element?.querySelector<HTMLElement>('.xterm-screen');
    const screenRect = screen?.getBoundingClientRect() ?? frameRect;
    const cellWidth = screenRect.width / Math.max(1, term.cols);
    const cellHeight = screenRect.height / Math.max(1, term.rows);
    const left = screenRect.left - frameRect.left + term.buffer.active.cursorX * cellWidth;
    const popupHeight = Math.min(260, 12 + suggestions.length * 32);
    const below = screenRect.top - frameRect.top + (term.buffer.active.cursorY + 1) * cellHeight;
    const top =
      below + popupHeight <= frameRect.height
        ? below
        : Math.max(0, screenRect.top - frameRect.top + term.buffer.active.cursorY * cellHeight - popupHeight);
    suggestionPosition = {
      left: Math.max(0, Math.min(left, Math.max(0, frameRect.width - 320))),
      top
    };
  }

  function observeOutput(bytes: Uint8Array): void {
    const text = outputDecoder.decode(bytes, { stream: true });
    const plain = text.replace(ANSI_OSC, '').replace(ANSI_CSI, '').replace(/[\r\n]+/g, '\n');
    outputTail = `${outputTail}${plain}`.slice(-512);
    if (PASSWORD_PROMPT.test(outputTail)) {
      lineState = { ...lineState, sensitive: true };
      resetSuggestions();
    }
  }

  function observeInput(data: string): void {
    // Arrow keys are handled by the custom key handler while history suggestions are
    // visible. Any other input starts a fresh query and leaves history navigation.
    if (!suggestionSuppressed) historyNavigationActive = false;
    const result = applyCommandLineInput({ ...lineState, sensitive: lineState.sensitive }, data);
    lineState = result.state;
    if (historyKey) {
      for (const command of result.submitted) recordCommand(historyKey, command);
    }
    if (result.submitted.length || result.cancelled) {
      outputTail = '';
      shellPrompt = true;
    }
    if (suggestionSuppressed) {
      suggestionSuppressed = false;
      resetSuggestions();
      return;
    }
    refreshSuggestions();
  }

  function observeShellMarker(data: string): boolean {
    const marker = data.split(';', 1)[0];
    if (marker === 'E') {
      const encoded = data.slice(2).split(';', 1)[0] ?? '';
      exactShellCommand = encoded
        .replace(/\\x([0-9a-f]{2})/gi, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)))
        .replace(/\\\\/g, '\\');
      lineState = {
        text: exactShellCommand,
        cursor: exactShellCommand.length,
        known: true,
        sensitive: false
      };
      return true;
    }
    if (marker === 'C' && exactShellCommand) {
      if (historyKey) recordCommand(historyKey, exactShellCommand);
      exactShellCommand = undefined;
    }
    if (marker === 'A' || marker === 'B' || marker === 'D') {
      shellPrompt = true;
      exactShellCommand = undefined;
      lineState = emptyCommandLine();
      resetSuggestions();
    } else if (marker === 'C') {
      shellPrompt = false;
      resetSuggestions();
    }
    return true;
  }

  function cycleSuggestion(step: number): void {
    if (!suggestions.length) return;
    if (!historyNavigationActive) {
      // The first arrow key enters the list and selects its most relevant match.
      // Subsequent arrows move through the remaining history entries.
      historyNavigationActive = true;
      suggestionIndex = 0;
    } else {
      suggestionIndex = (suggestionIndex + step + suggestions.length) % suggestions.length;
    }
    scheduleSuggestionPosition();
  }

  function acceptSuggestion(): void {
    const candidate = suggestions[suggestionIndex]?.command;
    if (!term || !candidate || lineState.cursor !== lineState.text.length) return;
    suggestionSuppressed = true;
    resetSuggestions();
    // Ctrl+U is understood by the common readline shells. The guard above keeps
    // us from leaving a suffix behind when the cursor is in the middle of a line.
    term.input(`\x15${candidate}`);
  }

  // A large paste arrives as one onData; sending it as a single number[] would freeze
  // the UI thread (§9). Split into bounded chunks and await each so paint yields between
  // them; a serialization chain keeps all input strictly in order across events.
  let writeChain: Promise<void> = Promise.resolve();
  function sendInput(bytes: Uint8Array): void {
    if (termId == null || bytes.length === 0 || ended()) return;
    writeChain = writeChain.then(async () => {
      for (const chunk of chunkBytes(bytes)) {
        if (destroyed || termId == null) return;
        try {
          await terminalWrite(termId, Array.from(chunk));
        } catch {
          // Stop this input on a write failure rather than sending a gapped stream.
          return;
        }
      }
    });
  }

  /** No dialog or palette holds the keyboard: keystrokes meant for a key passphrase
   *  must never reach the shell. */
  function keyboardFree(): boolean {
    return get(dialogs).length === 0 && !get(palette).open;
  }

  /** The remote side ended the session: the tab stays for its last output, and the
   *  backend has nothing left to write or resize. Read from the store, which a late
   *  channel message can follow the exit into. */
  function ended(): boolean {
    return get(sessions).some((s) => s.id === session.id && s.status === 'closed');
  }

  let container: HTMLDivElement;
  let term: Terminal | undefined;
  let fitAddon: FitAddon | undefined;
  let termId: number | undefined;
  let destroyed = false;
  let connected = false;
  let hasOutput = $state(false);
  let ready = $state(false);
  let themeUnsub: (() => void) | undefined;
  let resizeObserver: ResizeObserver | undefined;
  let fitScheduled = false;
  // The top-edge fade dissolves scrolled output into the top edge, but never the live
  // prompt: after `clear`/Ctrl+L the cursor homes to the top, so the fade must lift
  // there (see terminalFade). Recomputed after every write too, since those resets
  // move the viewport without firing onScroll.
  let scrolled = $state(false);
  function syncScrolled(): void {
    const buf = term?.buffer.active;
    scrolled = !!buf && shouldFadeTop(buf.viewportY, buf.baseY, buf.cursorY);
  }

  /** Fit the terminal to its container and tell the backend, but only while visible —
   *  a hidden (display:none) container measures 0, so it refits when shown instead. */
  function safeFit(): void {
    if (!term || !fitAddon || !active) return;
    try {
      fitAddon.fit();
    } catch {
      return;
    }
    if (termId != null && !ended()) void terminalResize(termId, term.cols, term.rows).catch(() => {});
  }

  function scheduleFit(): void {
    if (fitScheduled) return;
    fitScheduled = true;
    requestAnimationFrame(() => {
      fitScheduled = false;
      safeFit();
    });
  }

  onMount(() => {
    historyKey = sessionHistoryKey();
    void hydrateCommandHistory();
    void (async () => {
      const [{ Terminal }, { FitAddon }] = await Promise.all([
        import('@xterm/xterm'),
        import('@xterm/addon-fit')
      ]);
      if (destroyed) return;

      term = new Terminal({
        fontFamily: MONO,
        fontSize: 13,
        cursorBlink: true,
        scrollback: 5000
      });
      fitAddon = new FitAddon();
      term.loadAddon(fitAddon);
      term.open(container);
      term.onScroll(syncScrolled);

      // The #1 theme-regression guard (§5.1): push the matching xterm theme to this
      // terminal — including already-open ones — whenever the store flips. Its
      // synchronous first call (pre-paint) also sets the initial theme.
      themeUnsub = theme.subscribe((t) => {
        if (term) term.options.theme = xtermTheme(t);
      });

      // Route raw output into xterm. The channel is typed `number[]`, but the raw path
      // actually delivers an `ArrayBuffer` (§3.3); `Uint8Array` wraps either.
      const channel = new Channel<TerminalBytes>();
      channel.onmessage = (msg) => {
        if (!term) return;
        const bytes = new Uint8Array(msg as unknown as ArrayBuffer);
        observeOutput(bytes);
        term.write(bytes, () => {
          if (destroyed) return;
          if (!connected) {
            connected = true;
            hasOutput = true;
            // A large first chunk travels asynchronously and can land after the exit.
            if (!ended()) sessions.setStatus(session.id, 'connected');
          }
          syncScrolled();
          scheduleSuggestionPosition();
        });
      };

      // Fit before opening so the remote PTY starts at the visible size.
      safeFit();
      const id = await terminalOpen(session.hostName, term.cols || 80, term.rows || 24, channel);
      if (destroyed) {
        void terminalClose(id).catch(() => {});
        return;
      }
      termId = id;
      sessions.setTermId(session.id, id);
      // The remote may have already exited before this id was recorded (fast-fail
      // connect race): terminal-exited couldn't match the tab, so settle it now.
      const exited = terminalDidExit(id);
      if (exited === false) {
        closeSession(session.id);
        return;
      }
      if (exited) sessions.setStatus(session.id, 'closed');

      // Copy takes Ctrl+Shift+C whether or not anything is selected, so the chord never
      // reaches the shell. Returning false only keeps xterm out of it; the default is
      // ours to stop. The write happens inside the keydown, which WebKit requires.
      term.attachCustomKeyEventHandler((e) => {
        // The streamer chord belongs to the window (AppShell), never to the shell, where
        // a ^S would stop its output.
        if (isStreamerChord(e)) return false;
        if (isCopyShortcut(e, isMac)) {
          e.preventDefault();
          if (term?.hasSelection()) {
            navigator.clipboard.writeText(term.getSelection()).catch((err) => {
              lastError.set(`Copy failed: ${err instanceof Error ? err.message : String(err)}`);
            });
          }
          return false;
        }
        // An ended session takes no input: Enter or Esc closes the tab, and xterm gets
        // no other key (`sendInput` drops anything that still gets through).
        if (ended()) {
          if (closesEndedTab(e)) {
            e.preventDefault();
            closeSession(session.id);
          } else if (e.type === 'keydown' && e.key === 'Tab') {
            // xterm no longer takes Tab here, and moving focus off the terminal
            // would hand the Enter that closes the tab to a button.
            e.preventDefault();
          }
          return false;
        }
        if (
          e.type === 'keydown' &&
          keyboardFree() &&
          suggestions.length > 0 &&
          lineState.known &&
          !lineState.sensitive &&
          !inAlternateScreen()
        ) {
          if (e.key === 'ArrowUp') {
            e.preventDefault();
            e.stopPropagation();
            cycleSuggestion(-1);
            return false;
          }
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            e.stopPropagation();
            cycleSuggestion(1);
            return false;
          }
          if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            resetSuggestions();
            return false;
          }
          if (e.key === 'Tab' && lineState.cursor === lineState.text.length) {
            e.preventDefault();
            e.stopPropagation();
            acceptSuggestion();
            return false;
          }
          if (
            e.key === 'Enter' &&
            historyNavigationActive &&
            lineState.cursor === lineState.text.length
          ) {
            e.preventDefault();
            e.stopPropagation();
            // Enter completes only after the user has entered history navigation with
            // an arrow key. A subsequent Enter reaches xterm and submits the line.
            acceptSuggestion();
            return false;
          }
        }
        // Under a non-Latin layout WebKitGTK names no key; the physical one stands in.
        const fallback = layoutFallback(e);
        if (!fallback) return true;
        // As xterm does with a key it handles: nothing else acts on it.
        e.preventDefault();
        e.stopPropagation();
        if (fallback.kind === 'control') {
          term?.input(fallback.data);
        } else {
          terminalPaste().catch((err) => {
            lastError.set(`Paste failed: ${err instanceof Error ? err.message : String(err)}`);
          });
        }
        return false;
      });
      suggestionDisposables.push(term.parser.registerOscHandler(133, observeShellMarker));
      suggestionDisposables.push(term.parser.registerOscHandler(633, observeShellMarker));
      suggestionDisposables.push(term.onCursorMove(scheduleSuggestionPosition));
      suggestionDisposables.push(term.onRender(scheduleSuggestionPosition));
      // Text keystrokes/paste are UTF-8; onBinary carries raw 8-bit sequences
      // (e.g. legacy mouse reporting) that must go byte-for-byte, not re-encoded.
      term.onData((data) => {
        observeInput(data);
        sendInput(ENCODER.encode(data));
      });
      term.onBinary((data) => sendInput(Uint8Array.from(data, (ch) => ch.charCodeAt(0) & 0xff)));

      resizeObserver = new ResizeObserver(() => scheduleFit());
      resizeObserver.observe(container);

      ready = true;
      refreshSuggestions();
      if (active && keyboardFree()) term.focus();
    })().catch((err) => {
      // `terminal_open` itself failed (e.g. the session could not be spawned): no
      // PtyExited follows, so mark the tab failed here instead of leaving it hung.
      lastError.set(err instanceof Error ? err.message : String(err));
      sessions.setStatus(session.id, 'failed');
    });
  });

  onDestroy(() => {
    destroyed = true;
    if (suggestionFrame) cancelAnimationFrame(suggestionFrame);
    suggestionDisposables.forEach((disposable) => disposable.dispose());
    suggestionDisposables = [];
    themeUnsub?.();
    resizeObserver?.disconnect();
    // Idempotent: a remote-exit teardown already dropped this id backend-side (§3.4).
    if (termId != null) void terminalClose(termId).catch(() => {});
    term?.dispose();
    // Null it so a byte still in flight (destroyed-before-open race) can't write to
    // a disposed terminal — the channel callback's `if (!term)` guard then bails.
    term = undefined;
  });

  // Becoming visible: a hidden container measured 0, so refit and take focus. Also
  // when a dialog or the palette closes, and when the active tab is clicked again,
  // which moves focus to the tab without changing `active`. The keyboard check runs
  // in the frame, since a dialog can open before it.
  $effect(() => {
    if (active && ready) {
      void [$dialogs, $palette, $activeEntity];
      requestAnimationFrame(() => {
        safeFit();
        if (keyboardFree()) term?.focus();
        syncScrolled();
        refreshSuggestions();
      });
    }
  });
</script>

<!-- bg-surface fills behind the macOS traffic lights (no seam). Text selection stays
     disabled app-wide (app.css); the terminal is the one selectable surface, handled
     by xterm's own selection (not CSS). -->
<div
  class="absolute inset-y-0 left-0 overflow-hidden bg-surface
    right-0 {active ? '' : 'hidden'}"
  style:right={sidePanelOpen && active ? `${sidePanelWidth}%` : '0%'}
>
  <!-- Inset via this wrapper, not the xterm host: padding on the element xterm mounts
       into makes FitAddon over-size, sliding the last row under the status bar. The top
       inset clears the macOS traffic-light strip; the bottom gap clears the footer. -->
  <div class="h-full w-full" style="padding: 0.75rem 0.5rem 1rem;">
    <div bind:this={terminalFrame} class="relative h-full w-full">
      <div bind:this={container} class="h-full w-full" class:term-fade={scrolled}></div>
      {#if active && !hasOutput && session.status === 'connecting'}
        <div
          transition:fade={{ duration: 160 }}
          class="pointer-events-none absolute inset-0 z-10 flex items-center justify-center bg-surface"
          role="status"
          aria-live="polite"
        >
          <p class="rounded-full border border-default bg-surface-raised px-4 py-2 text-sm text-muted">
            Connecting to {session.hostName}…
          </p>
        </div>
      {/if}
      {#if active && suggestions.length > 0}
        <div
          role="listbox"
          aria-label="历史命令提示"
          class="pointer-events-none absolute z-20 w-80 max-w-[calc(100%-1rem)] overflow-hidden rounded-xl border border-default bg-surface-raised p-1.5 text-sm shadow-soft"
          style:left="{suggestionPosition.left}px"
          style:top="{suggestionPosition.top}px"
        >
          {#each suggestions as suggestion, index (suggestion.command)}
            <div
              role="option"
              aria-selected={historyNavigationActive && index === suggestionIndex}
              class="truncate rounded-lg px-2.5 py-2 font-mono {historyNavigationActive && index === suggestionIndex
                ? 'bg-accent text-accent-fg'
                : 'text-muted'}"
            >
              {suggestion.command}
            </div>
          {/each}
        </div>
      {/if}
    </div>
  </div>
</div>

<style>
  /* Scrolled output dissolves into the top edge instead of hard-clipping (on only while
     scrolled, so the first line stays crisp). black/transparent are mask alphas. */
  .term-fade {
    -webkit-mask-image: linear-gradient(to bottom, transparent, black 2.25rem);
    mask-image: linear-gradient(to bottom, transparent, black 2.25rem);
  }
</style>
