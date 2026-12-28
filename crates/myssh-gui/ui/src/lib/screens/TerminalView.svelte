<script lang="ts">
  // A live terminal tab (tech-gui.md §3.1). One instance per terminal session, kept
  // mounted for the session's whole life — hidden, not destroyed, when another entity
  // is active — so scrollback and the byte stream survive tab switches. Terminal
  // bytes use a per-session WebSocket. Resizes use a terminal command, and the
  // theme follows the live theme store (§5.1).
  import '@xterm/xterm/css/xterm.css';
  import { onMount, onDestroy, tick } from 'svelte';
  import { fade } from 'svelte/transition';
  import { get } from 'svelte/store';
  import type { Terminal } from '@xterm/xterm';
  import type { FitAddon } from '@xterm/addon-fit';
  import { theme } from '$lib/stores/theme';
  import { searchDecorations, xtermTheme } from '$lib/theme/terminalTheme';
  import { sessions, type Session } from '$lib/stores/sessions';
  import { hosts } from '$lib/stores/hosts';
  import { canCyclePanes, closeSession, reconnectSession } from '$lib/stores/navigation';
  import type { Snippet } from 'svelte';
  import {
    applyTerminalExitToSession,
    consumeTerminalExit,
    terminalConnectProgressDidMap
  } from '$lib/ipc/router';
  import { openHostKeyDialog } from '$lib/stores/hostKeyChanges';
  import { lastError } from '$lib/stores/notifications';
  import { dialogs } from '$lib/stores/dialogs';
  import { palette } from '$lib/stores/palette';
  import {
    isKeyboardFree as keyboardFree,
    shouldTerminalYieldGlobalShortcut
  } from '$lib/stores/shortcuts';
  import { outputHighlight, terminalScrollback } from '$lib/stores/settings';
  import { compiledHighlightRules } from '$lib/stores/highlightRules';
  import { OutputHighlighter } from './terminalHighlight';
  import { shellCopy } from '$lib/components/shellCopy';
  import {
    prepareFill,
    registerTerminalSink,
    setAlternateScreen,
    wouldRunLines
  } from '$lib/stores/terminalInput';
  import { activeEntity } from '$lib/stores/activeEntity';
  import { maskText, streamerMode } from '$lib/stores/streamer';
  import { terminalSync } from '$lib/stores/terminalSync';
  import { isSensitivePrompt, looksLikeShellPrompt } from './terminalSensitive';
  import { wrapForTerminalPaste } from './terminalSyncInput';
  import { Icon } from '$lib/theme';
  import {
    terminalOpen,
    terminalWrite,
    terminalResize,
    terminalClose,
    terminalPaste
  } from '$lib/ipc/commands';
  import { shouldFadeTop } from './terminalFade';
  import { DEFAULT_PANEL_WIDTH } from './sftpPanel';
  import {
    defaultHomeDir,
    isCdErrorOutput,
    parseCdCommand,
    parseOsc633Cwd,
    parseOsc7Path,
    parsePromptCwd,
    resolveCdTarget
  } from './terminalCwd';
  import TerminalSearchBar from '$lib/components/TerminalSearchBar.svelte';
  import {
    isSearchChord,
    loadSearchOptions,
    registerTerminalSearchOpener,
    saveSearchOptions,
    searchStep,
    seedFromSelection,
    type SearchOptionsState
  } from './terminalSearch';
  import {
    TerminalSearchController,
    type SearchErrorCode
  } from './terminalSearchController';
  import type { AltHighlightSegment } from './terminalSearchBuffer';
  import { chunkBytes, closesEndedTab, isCopyShortcut, layoutFallback } from './terminalInput';
  import { isMac } from '$lib/platform';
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
    focused = active,
    sidePanelOpen = false,
    sidePanelWidth = DEFAULT_PANEL_WIDTH,
    sidePanelDragging = false,
    framed = false,
    header
  }: {
    session: Session;
    /** Rendered in a visible position — may be one of several panes visible at
     *  once in a split group (doc §7, M3). */
    active: boolean;
    /** The one pane (among possibly several visible ones) that owns keyboard
     *  input right now. Defaults to `active` so a plain, never-split tab — the
     *  overwhelming common case — behaves exactly as before: the only visible
     *  pane is also the focused one. */
    focused?: boolean;
    /** Reserve the right side for the paired SFTP directory panel. */
    sidePanelOpen?: boolean;
    /** Width percentage reserved for the paired SFTP directory panel. */
    sidePanelWidth?: number;
    /** True while the user is actively dragging the SFTP divider (disables transition). */
    sidePanelDragging?: boolean;
    /** A pane of a split group (2026-12-11): drawn as an inset rounded card whose
     *  frame turns blue while it is the `focused` pane. */
    framed?: boolean;
    /** The pane header (PaneHeader.svelte), drawn above the terminal. Its height comes
     *  out of the terminal's own box, which the ResizeObserver below refits. */
    header?: Snippet;
  } = $props();

  const CONNECT_STAGES = [
    { id: 'connecting', label: '建立连接' },
    { id: 'authenticating', label: '身份验证' },
    { id: 'openingChannel', label: '打开通道' },
    { id: 'ready', label: '连接就绪' }
  ] as const;

  function connectStageIndex(stage: Session['connectStage']): number {
    const index = CONNECT_STAGES.findIndex((item) => item.id === stage);
    return index < 0 ? 0 : index;
  }

  // The backend reports stage transitions at wire speed: for a host with saved keys
  // on a fast network, connecting → authenticating → openingChannel → ready can all
  // land within a couple hundred milliseconds of each other. Rendering each stage the
  // instant its event arrives makes the last two steps (opening the channel, ready)
  // flash past faster than a human can read them — the overlay looks like it skips
  // straight from "authenticating" to gone. `displayStageIndex` is what the dialog
  // actually renders; it trails the real `session.connectStage` and advances at most
  // one step every MIN_STAGE_VISIBLE_MS, so every stage gets its moment on screen even
  // when the connection itself is effectively instant. This paces the *display* only —
  // it never delays the real connection, input, or the first terminal byte.
  const READY_INDEX = CONNECT_STAGES.length - 1;
  const MIN_STAGE_VISIBLE_MS = 350;

  let displayStageIndex = $state(0);
  let readyMinDwellElapsed = $state(false);
  let stageAdvanceTimer: ReturnType<typeof setTimeout> | undefined;
  let lastStageChangeAt = Date.now();

  function scheduleStageAdvance(): void {
    if (stageAdvanceTimer) return;
    const target = connectStageIndex(session.connectStage);
    const elapsed = Date.now() - lastStageChangeAt;
    const wait = Math.max(0, MIN_STAGE_VISIBLE_MS - elapsed);
    if (displayStageIndex < target) {
      stageAdvanceTimer = setTimeout(() => {
        stageAdvanceTimer = undefined;
        displayStageIndex = Math.min(displayStageIndex + 1, READY_INDEX);
        lastStageChangeAt = Date.now();
        scheduleStageAdvance();
      }, wait);
    } else if (displayStageIndex === READY_INDEX && !readyMinDwellElapsed) {
      // Give the final "ready" checkmark its own minimum dwell too, so it is never
      // the step that gets cut short right before the overlay disappears.
      stageAdvanceTimer = setTimeout(() => {
        stageAdvanceTimer = undefined;
        readyMinDwellElapsed = true;
      }, wait);
    }
  }

  // The backend's `ready` stage only means the remote accepted the shell request —
  // not that any byte has arrived yet (banner/MOTD/prompt still take a beat over the
  // network). Hiding the connect overlay the instant `ready` lands can expose a blank
  // terminal for a few hundred ms. Gate the overlay on having actually seen output too,
  // with a short grace timeout so a remote that is legitimately silent until the first
  // keystroke doesn't wedge the overlay open forever.
  let receivedOutput = $state(false);
  let overlayGraceElapsed = $state(false);
  let overlayGraceTimer: ReturnType<typeof setTimeout> | undefined;

  function armOverlayGrace(): void {
    if (overlayGraceTimer || receivedOutput) return;
    overlayGraceTimer = setTimeout(() => {
      overlayGraceTimer = undefined;
      overlayGraceElapsed = true;
    }, 900);
  }

  function markOutputReceived(): void {
    if (receivedOutput) return;
    receivedOutput = true;
    if (overlayGraceTimer) {
      clearTimeout(overlayGraceTimer);
      overlayGraceTimer = undefined;
    }
  }

  // Arm the grace timeout the moment the backend reports `ready`, whichever tab this
  // is — including one currently hidden behind another active tab.
  $effect(() => {
    void session.connectStage;
    if (session.connectStage === 'ready') armOverlayGrace();
    scheduleStageAdvance();
  });

  // Plan-1 two-state separation (方案一，2026-12-04): whether the REAL terminal
  // underneath the connect overlay may actually be seen/used, as opposed to
  // merely being covered by the overlay's z-index. Mirrors the overlay's own
  // hide condition exactly (the overlay shows <=> this is false), but is also
  // applied directly to the terminal host itself (opacity + pointer-events, see
  // markup below) so there is a real, CSS-level guarantee that no
  // connecting/authenticating/openingChannel content (banner, password-prompt
  // echo, partial shell output) is ever visible before the backend has actually
  // reported Ready — not just "usually covered by an opaque card". Keyboard
  // focus/input still reaches the hidden terminal while this is false (opacity,
  // unlike visibility/display, does not block focus or events), which is
  // required for the existing inline password/passphrase prompt (pty.rs's
  // `InlinePrompt`) to keep working exactly as before.
  const terminalExposed = $derived(
    !(session.status === 'connecting' || session.status === 'connected') ||
      (displayStageIndex >= READY_INDEX && readyMinDwellElapsed && (receivedOutput || overlayGraceElapsed))
  );

  // Mirror `terminalExposed` into the shared session store (2026-12-04 follow-up):
  // +page.svelte's docked SFTP side panel has no access to this component's own
  // internal pacing state (displayStageIndex, readyMinDwellElapsed, etc.), so it
  // reads `session.terminalExposed` instead of reimplementing this logic. Written
  // on every change, not just true->false, so a reconnect (fresh session, starts
  // back at false) is reflected too.
  //
  // Guarded with a local `lastReportedExposed` (2026-12-04 regression fix): this
  // effect reads `terminalExposed`, which reads `session.status` off the `session`
  // prop — the very prop that a `sessions` store write replaces for this id
  // (`{#each $sessions as s (s.id)}` in +page.svelte passes the new object down
  // as a changed prop). Calling the store setter on every run, even when the
  // value hadn't actually changed, fed a reference back in that looked like a
  // genuine prop change and re-triggered this same effect — forever, pegging the
  // thread so hard that real backend connect-progress events and button clicks
  // never got a turn to run. The store setter itself now also no-ops on an
  // unchanged value (belt-and-suspenders), but this local check means the
  // store function isn't even called repeatedly in the first place.
  let lastReportedExposed: boolean | undefined;
  $effect(() => {
    if (lastReportedExposed === terminalExposed) return;
    lastReportedExposed = terminalExposed;
    sessions.setTerminalExposed(session.id, terminalExposed);
  });

  // A "run in a terminal" template (2026-12-11, a log follow) leaves its command on
  // the session: type it, with Enter, the first time the real terminal is exposed —
  // after Ready and the connect overlay, so nothing reaches a login or auto-login
  // prompt — then clear it, so a reconnect does not run it again.
  let pendingInputSent = false;
  $effect(() => {
    const command = session.pendingInput;
    if (!command || pendingInputSent || !terminalExposed || termId == null || ended()) return;
    pendingInputSent = true;
    sendInput(ENCODER.encode(`${command}\r`));
    sessions.setPendingInput(session.id, undefined);
  });

  function cancelConnection(): void {
    closeSession(session.id);
  }

  function retryConnection(): void {
    reconnectSession(session.id, 'terminal', session.hostName);
  }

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
  let terminalHomeDir = '/';
  let currentCwd = '/';
  let prevCwd: string | null = null;
  let cwdBaselineSet = false;
  let pendingCdTarget: string | null = null;
  let pendingCdTimer: ReturnType<typeof setTimeout> | undefined;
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
      !frontendReady ||
      !keyboardFree() ||
      searchOpen ||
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

  function clearPendingCd(): void {
    pendingCdTarget = null;
    if (pendingCdTimer !== undefined) {
      clearTimeout(pendingCdTimer);
      pendingCdTimer = undefined;
    }
  }

  function commitCwd(next: string, notify = true): void {
    cwdBaselineSet = true;
    if (next === currentCwd) return;
    prevCwd = currentCwd;
    currentCwd = next;
    if (notify) {
      sessions.setTerminalCwd(session.id, next);
    }
  }

  function clearSyncSensitive(): void {
    awaitingSensitiveExit = false;
    if (syncSensitive) {
      syncSensitive = false;
      terminalSync.setSensitive(session.id, false);
    }
  }

  function observeOutput(bytes: Uint8Array): void {
    // Only the trailing bytes can match PASSWORD_PROMPT (last 80 chars of outputTail).
    // Skipping the rest avoids decoding/regex-scanning 32KB+ log bursts on the UI thread.
    const tailBytes = bytes.length > 512 ? bytes.subarray(bytes.length - 512) : bytes;
    const text = outputDecoder.decode(tailBytes, { stream: bytes.length <= 512 });
    const plain = text.replace(ANSI_OSC, '').replace(ANSI_CSI, '').replace(/[\r\n]+/g, '\n');
    outputTail = `${outputTail}${plain}`.slice(-512);
    if (PASSWORD_PROMPT.test(outputTail) || isSensitivePrompt(outputTail)) {
      lineState = { ...lineState, sensitive: true };
      syncSensitive = true;
      awaitingSensitiveExit = false;
      terminalSync.setSensitive(session.id, true);
      resetSuggestions();
      return;
    }
    if (syncSensitive && awaitingSensitiveExit && plain.trim().length > 0) {
      clearSyncSensitive();
    }
    if (pendingCdTarget && isCdErrorOutput(plain)) {
      clearPendingCd();
      return;
    }
    if (!inAlternateScreen()) {
      const lastLine = outputTail.split('\n').at(-1) ?? '';
      const promptPath = parsePromptCwd(lastLine, terminalHomeDir);
      if (syncSensitive && (promptPath || looksLikeShellPrompt(lastLine))) {
        clearSyncSensitive();
      }
      if (promptPath) {
        if (pendingCdTarget) {
          clearPendingCd();
          commitCwd(promptPath, true);
        } else if (!cwdBaselineSet) {
          // Record the initial login prompt as baseline without jumping SFTP on connect.
          commitCwd(promptPath, false);
        } else if (promptPath !== currentCwd) {
          commitCwd(promptPath, true);
        }
      }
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
    if (result.submitted.length > 0 && !lineState.sensitive && !inAlternateScreen()) {
      for (const command of result.submitted) {
        const target = parseCdCommand(command);
        if (!target) continue;
        const resolved = resolveCdTarget(currentCwd, target, terminalHomeDir, prevCwd);
        if (!resolved) continue;
        clearPendingCd();
        pendingCdTarget = resolved;
        pendingCdTimer = setTimeout(() => {
          const next = pendingCdTarget;
          clearPendingCd();
          if (!destroyed && next && !isCdErrorOutput(outputTail)) {
            commitCwd(next, true);
          }
        }, 250);
      }
    }
    if (result.submitted.length || result.cancelled || data.includes('\r') || data.includes('\n')) {
      outputTail = '';
      shellPrompt = true;
      if (syncSensitive) {
        awaitingSensitiveExit = true;
      }
    }
    if (suggestionSuppressed) {
      suggestionSuppressed = false;
      resetSuggestions();
      return;
    }
    refreshSuggestions();
  }

  function observeShellMarker(data: string): boolean {
    const osc633Cwd = parseOsc633Cwd(data);
    if (osc633Cwd) {
      const hadPendingCd = pendingCdTarget !== null;
      clearPendingCd();
      commitCwd(osc633Cwd, cwdBaselineSet || hadPendingCd);
      return true;
    }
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
      clearSyncSensitive();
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
      clearSyncSensitive();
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
  let pendingWsInput: Uint8Array[] = [];
  function sendInput(bytes: Uint8Array): void {
    if (termId == null || bytes.length === 0 || ended()) return;
    if (ws) {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(bytes);
        return;
      }
      if (ws.readyState === WebSocket.CONNECTING) {
        pendingWsInput.push(bytes);
        return;
      }
    }
    // Fallback to Tauri command when WebSocket is absent (e.g. test stubs).
    if (bytes.length === 1 && bytes[0] === 0x03) {
      void terminalWrite(termId, [0x03]).catch(() => {});
      return;
    }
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

  // `keyboardFree` is imported from `$lib/stores/shortcuts` (`isKeyboardFree`) so all
  // shortcut guards share a single dialogs + palette check.

  /** Clicking genuinely blank chrome around the terminal (2026-12-02, "点击空白处
   *  后续会输入不上指令"): xterm mounts its own `.xterm` element inside `container`
   *  and only THAT element's own mousedown handler re-focuses its hidden input
   *  textarea. `container`'s surrounding padding (the inset wrapper right below
   *  this comment's own markup, added so FitAddon doesn't slide the last row under
   *  the status bar) and any pixel-rounding gap where `.xterm`'s own size doesn't
   *  exactly fill `container` both sit OUTSIDE that element's DOM — a mousedown
   *  there is on a plain, non-focusable `<div>`, which is enough for the browser's
   *  default behavior to blur whatever was focused (the hidden textarea) and move
   *  focus to `<body>`, with nothing in this component re-focusing it afterward.
   *  Every following keystroke then has nowhere to land. This steps in for exactly
   *  that gap, leaving an actual click inside `.xterm` to xterm's own handler.
   *
   *  2026-12-02 follow-up (the first pass of this fix did not actually work):
   *  calling `term.focus()` alone is not enough. A mousedown's own DEFAULT
   *  action -- the browser deciding where focus goes next, since the actual
   *  click target is a plain unfocusable `<div>` -- runs AFTER every mousedown
   *  listener has returned, including this one. So the explicit `term.focus()`
   *  call above landed focus on the hidden textarea for an instant, and the
   *  browser's own default action then immediately blurred it again (back to
   *  `<body>`), silently undoing it. `e.preventDefault()` on the mousedown
   *  event is what actually suppresses that default refocus-elsewhere
   *  behavior, which is why it is now called first, before xterm's own
   *  focus() -- the same prevent-then-focus order any focus-trap/dropdown
   *  implementation needs for a mousedown outside its own focusable target.
   *
   *  2026-12-02 second follow-up (the mousedown+preventDefault pass still did
   *  not reliably work): this app runs under WKWebView on macOS (Tauri's
   *  engine here), and WebKit does not reliably honor `preventDefault()` on
   *  `mousedown` to suppress its own default blur-the-focused-element
   *  behavior the way Chrome/Firefox do -- several other WebKit-specific
   *  workarounds already exist elsewhere in this codebase (WheelPicker.svelte's
   *  `scrollLeft` instead of `scrollTo({behavior:'instant'})`; the
   *  `-webkit-mask-image` prefixes). Moved off `mousedown` entirely: refocusing
   *  on `click` instead runs AFTER the browser has already finished deciding
   *  where focus goes for this interaction, so there is nothing left to race
   *  or fail to suppress -- `term.focus()` here is simply the last word. No
   *  `preventDefault()` needed for that same reason. */
  function focusOnBlankPaneClick(e: MouseEvent): void {
    if (e.target instanceof Element && e.target.closest('.xterm, [data-terminal-search]')) {
      return;
    }
    if (!focused || !keyboardFree() || ended()) return;
    term?.focus();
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
  let searchController: TerminalSearchController | undefined;
  let termId: number | undefined;
  let ws: WebSocket | undefined;
  let destroyed = false;
  let pendingOutputChunks: Uint8Array[] = [];
  let pendingOutputBytes = 0;
  let outputFlushTimer: ReturnType<typeof setTimeout> | undefined;
  let searchOpen = $state(false);
  let searchQuery = $state('');
  let searchOptions = $state<SearchOptionsState>(loadSearchOptions());
  let searchPending = $state(false);
  let searchResultIndex = $state(-1);
  let searchResultCount = $state(0);
  let searchError = $state<SearchErrorCode | null>(null);
  let searchAltScreen = $state(false);
  let searchMatchLost = $state(false);
  let searchAltHighlights = $state<AltHighlightSegment[]>([]);
  let searchAltOverlayRect = $state<{
    left: number;
    top: number;
    cellWidth: number;
    cellHeight: number;
  } | null>(null);
  let searchHighlightUnavailable = $state(false);
  let searchBarFocused = false;
  let searchInput: HTMLInputElement | undefined;
  let searchDebounceTimer: ReturnType<typeof setTimeout> | undefined;
  let unregisterSearchOpener: (() => void) | undefined;
  let streamerUnsub: (() => void) | undefined;

  function measureAltOverlay(): void {
    if (!term || !terminalFrame || !container) {
      searchAltOverlayRect = null;
      searchHighlightUnavailable = searchAltScreen && searchAltHighlights.length > 0;
      return;
    }
    const screen = container.querySelector('.xterm-screen') as HTMLElement | null;
    if (!screen) {
      searchAltOverlayRect = null;
      searchHighlightUnavailable = searchAltScreen && searchAltHighlights.length > 0;
      return;
    }
    const frameRect = terminalFrame.getBoundingClientRect();
    const screenRect = screen.getBoundingClientRect();
    if (screenRect.width <= 0 || screenRect.height <= 0 || term.cols <= 0 || term.rows <= 0) {
      searchAltOverlayRect = null;
      searchHighlightUnavailable = searchAltScreen && searchAltHighlights.length > 0;
      return;
    }
    searchAltOverlayRect = {
      left: screenRect.left - frameRect.left,
      top: screenRect.top - frameRect.top,
      cellWidth: screenRect.width / term.cols,
      cellHeight: screenRect.height / term.rows
    };
    searchHighlightUnavailable = false;
  }

  function clearSearchTimers(): void {
    if (searchDebounceTimer !== undefined) {
      clearTimeout(searchDebounceTimer);
      searchDebounceTimer = undefined;
    }
  }

  function ensureSearchController(): TerminalSearchController | undefined {
    if (!term || destroyed) return undefined;
    if (!searchController) {
      searchController = new TerminalSearchController(
        term,
        () => searchDecorations(get(theme)),
        (next) => {
          searchPending = next.searching;
          searchResultIndex = next.resultIndex;
          searchResultCount = next.resultCount;
          searchError = next.error;
          searchMatchLost = next.matchLost;
          searchAltHighlights = next.altHighlights;
          if (next.altHighlights.length > 0) {
            measureAltOverlay();
          } else {
            searchHighlightUnavailable = false;
          }
        }
      );
    }
    return searchController;
  }

  function runSearch(mode: 'initial' | 'refresh' = 'initial', pendingStep: -1 | 0 | 1 = 0): void {
    clearSearchTimers();
    if (!searchOpen) return;
    const ctrl = ensureSearchController();
    ctrl?.search(searchQuery, searchOptions, mode, pendingStep);
  }

  function scheduleSearch(query: string): void {
    searchQuery = query;
    clearSearchTimers();
    if (!query) {
      runSearch('initial');
      return;
    }
    // Show "Searching…" during debounce so typing never flashes stale "No results".
    searchPending = true;
    searchError = null;
    const delay = searchOptions.regex ? 300 : 120;
    searchDebounceTimer = setTimeout(() => {
      searchDebounceTimer = undefined;
      runSearch('initial');
    }, delay);
  }

  function stepSearch(direction: -1 | 1): void {
    if (searchDebounceTimer !== undefined) {
      runSearch('initial', direction);
      return;
    }
    searchController?.step(direction);
  }

  function toggleSearchOption(key: keyof SearchOptionsState): void {
    searchOptions = { ...searchOptions, [key]: !searchOptions[key] };
    saveSearchOptions(searchOptions);
    if (searchQuery) runSearch('initial');
  }

  function openSearch(): void {
    if (!term || !active || !terminalExposed || session.status === 'failed' || !keyboardFree()) {
      return;
    }
    resetSuggestions();
    searchAltScreen = inAlternateScreen();
    if (!searchOpen) {
      const seeded = get(streamerMode) ? null : seedFromSelection(term.getSelection(), searchOptions.regex);
      if (seeded !== null) searchQuery = seeded;
      searchPending = Boolean(searchQuery);
      searchError = null;
      searchOpen = true;
      void tick().then(() => {
        if (destroyed || !searchOpen) return;
        searchInput?.focus();
        searchInput?.select();
        if (searchQuery) runSearch('initial');
      });
    } else {
      searchInput?.focus();
      searchInput?.select();
    }
  }

  function closeSearch(restoreFocus = true): void {
    clearSearchTimers();
    if (!searchOpen) return;
    searchOpen = false;
    searchBarFocused = false;
    searchPending = false;
    searchError = null;
    searchMatchLost = false;
    searchAltHighlights = [];
    searchHighlightUnavailable = false;
    searchResultIndex = -1;
    searchResultCount = 0;
    searchController?.clear();
    if (restoreFocus) {
      void tick().then(() => {
        if (!destroyed && active && focused && keyboardFree()) term?.focus();
      });
    }
  }
  // Frontend xterm initialization complete — NOT the same thing as the backend's
  // SSH `Ready` stage (session.connectStage === 'ready'). Renamed from the old
  // `ready` (2026-12-04, 方案一) so the two can never be confused again; see
  // `terminalExposed` below for the flag that actually gates on SSH readiness.
  let frontendReady = $state(false);
  let themeUnsub: (() => void) | undefined;
  let scrollbackUnsub: (() => void) | undefined;
  let resizeObserver: ResizeObserver | undefined;
  // Output highlighting (2026-12-11): remote bytes are decoded as a stream — a
  // character split across two chunks stays whole — and plain log lines coloured
  // before xterm draws them (terminalHighlight.ts). Off in Settings means drawn as
  // sent; the highlighter keeps following the stream either way.
  const outputTextDecoder = new TextDecoder();
  const highlighter = new OutputHighlighter();
  // One subscription, so the rules are compiled once per Settings change, not per flush.
  let highlightRuleSet = get(compiledHighlightRules);
  const unsubscribeHighlightRules = compiledHighlightRules.subscribe((rules) => (highlightRuleSet = rules));
  let unregisterSink: (() => void) | undefined;
  let unregisterSyncEndpoint: (() => void) | undefined;
  let syncSensitive = false;
  let awaitingSensitiveExit = false;

  function readLiveCommandLine(): string {
    if (!term || inAlternateScreen()) return '';
    try {
      const buf = term.buffer.active;
      const MAX_ROWS = 64;
      let row = buf.baseY + buf.cursorY;
      let back = 0;
      while (row > 0 && back < MAX_ROWS && buf.getLine(row)?.isWrapped) {
        row -= 1;
        back += 1;
      }
      const parts: string[] = [];
      let count = 0;
      while (row < buf.length && count < MAX_ROWS) {
        const line = buf.getLine(row);
        if (!line) break;
        const next = row + 1 < buf.length ? buf.getLine(row + 1) : undefined;
        const wrappedNext = Boolean(next && next.isWrapped);
        parts.push(line.translateToString(!wrappedNext));
        row += 1;
        count += 1;
        if (!wrappedNext) break;
      }
      const fullLine = parts.join('').trim();
      if (!fullLine) return '';
      // Strip standard shell prompt prefixes (`user@host:~$ `, `[root@host dir]# `, `❯ `, etc.).
      const promptMatch = fullLine.match(/^.*?[#$%>❯]\s+(.*)$/);
      return (promptMatch ? promptMatch[1] : fullLine).trim();
    } catch {
      return '';
    }
  }

  const isSyncMember = $derived(
    $terminalSync.phase !== 'idle' && $terminalSync.memberIds.has(session.id)
  );

  // Remove this session from the sync group immediately on disconnect (even when the
  // tab stays open with retained output rather than unmounting).
  $effect(() => {
    if (session.status !== 'connected' && $terminalSync.memberIds.has(session.id)) {
      terminalSync.removeMember(session.id);
    }
  });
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
    const prevCols = term.cols;
    const prevRows = term.rows;
    try {
      fitAddon.fit();
    } catch {
      return;
    }
    if (termId != null && !ended()) void terminalResize(termId, term.cols, term.rows).catch(() => {});
    if (searchOpen) {
      if (term.cols !== prevCols || (searchAltScreen && term.rows !== prevRows)) {
        searchController?.handleResize(term.cols);
      }
      if (searchAltScreen && searchAltHighlights.length > 0) {
        measureAltOverlay();
      }
    }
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
    const hostEntry = get(hosts).find((entry) => entry.name === session.hostName);
    terminalHomeDir = defaultHomeDir(hostEntry?.user);
    currentCwd = terminalHomeDir;
    void hydrateCommandHistory();
    void (async () => {
      const [{ Terminal }, { FitAddon }, { WebglAddon }] = await Promise.all([
        import('@xterm/xterm'),
        import('@xterm/addon-fit'),
        import('@xterm/addon-webgl')
      ]);
      if (destroyed) return;

      term = new Terminal({
        fontFamily: MONO,
        fontSize: 13,
        cursorBlink: true,
        // The pane without the keyboard shows a hollow cursor (2026-12-11), so in a
        // split the pane that will take the next keystroke is plain to see.
        cursorStyle: 'block',
        cursorInactiveStyle: 'outline',
        scrollback: get(terminalScrollback),
        allowProposedApi: true
      });
      scrollbackUnsub = terminalScrollback.subscribe((lines) => {
        if (term) term.options.scrollback = lines;
      });
      fitAddon = new FitAddon();
      term.loadAddon(fitAddon);
      unregisterSearchOpener = registerTerminalSearchOpener(session.id, openSearch);
      let prevStreamer = get(streamerMode);
      streamerUnsub = streamerMode.subscribe((on) => {
        if (on && !prevStreamer && searchOpen) {
          searchQuery = '';
          closeSearch(false);
        }
        prevStreamer = on;
      });
      term.open(container);
      try {
        const webgl = new WebglAddon();
        webgl.onContextLoss(() => {
          webgl.dispose();
        });
        term.loadAddon(webgl);
      } catch {
        // Fallback to xterm's default renderer when WebGL is unavailable.
      }
      term.onScroll(() => {
        syncScrolled();
        searchController?.scheduleScrollRedraw();
      });
      suggestionDisposables.push(
        term.onWriteParsed(() => {
          searchController?.markOutputDirty(active && focused);
        })
      );

      // The #1 theme-regression guard (§5.1): push the matching xterm theme to this
      // terminal — including already-open ones — whenever the store flips. Its
      // synchronous first call (pre-paint) also sets the initial theme.
      themeUnsub = theme.subscribe((t) => {
        if (term) term.options.theme = xtermTheme(t);
        if (searchOpen) searchController?.redrawDecorations();
      });

      // Attach local keyboard handling right after `term.open` so even a session that
      // exits before `terminalOpen` settles (fast-fail / ended-with-output) still
      // supports search, copy, and Esc/Enter tab closing.
      term.attachCustomKeyEventHandler((e) => {
        // Step 1 (must precede Step 2): active global shortcuts (including allowWhenBlocked
        // chords such as ⌘K / ⌘⇧S) return `false` WITHOUT calling `stopPropagation()`, so
        // xterm does not send them to the PTY while native DOM bubbling still delivers them
        // to window-level listeners in AppShell / CommandPalette.
        if (shouldTerminalYieldGlobalShortcut(e, canCyclePanes())) return false;
        // Step 2: when a modal dialog or the command palette owns the keyboard, block xterm
        // and terminal-local shortcuts without stopping propagation so Esc / ⌘K still bubble.
        if (!keyboardFree()) return false;
        // Step 3: terminal-local shortcuts (search preserves stopPropagation; copy/ended do not).
        if (isSearchChord(e, isMac)) {
          e.preventDefault();
          e.stopPropagation();
          openSearch();
          return false;
        }
        if (searchOpen) {
          const step = searchStep(e, isMac);
          if (step !== 0) {
            e.preventDefault();
            e.stopPropagation();
            stepSearch(step);
            return false;
          }
          if (e.type === 'keydown' && e.key === 'Escape' && !e.isComposing && e.keyCode !== 229) {
            e.preventDefault();
            e.stopPropagation();
            closeSearch(true);
            return false;
          }
        }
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
            if (historyNavigationActive && suggestionIndex >= 0) {
              e.preventDefault();
              e.stopPropagation();
              acceptSuggestion();
              return false;
            }
            // No history suggestion was explicitly selected: dismiss the popup and let
            // Tab pass through to the remote shell for native file/directory completion.
            resetSuggestions();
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

      function flushOutput(): void {
        if (outputFlushTimer !== undefined) {
          clearTimeout(outputFlushTimer);
          outputFlushTimer = undefined;
        }
        if (!term || destroyed || pendingOutputChunks.length === 0) {
          pendingOutputChunks = [];
          pendingOutputBytes = 0;
          return;
        }
        let merged: Uint8Array;
        if (pendingOutputChunks.length === 1) {
          merged = pendingOutputChunks[0];
        } else {
          merged = new Uint8Array(pendingOutputBytes);
          let offset = 0;
          for (const chunk of pendingOutputChunks) {
            merged.set(chunk, offset);
            offset += chunk.byteLength;
          }
        }
        pendingOutputChunks = [];
        pendingOutputBytes = 0;
        observeOutput(merged);
        const text = highlighter.push(
          outputTextDecoder.decode(merged, { stream: true }),
          get(outputHighlight),
          inAlternateScreen(),
          highlightRuleSet
        );
        term.write(text, () => {
          if (destroyed) return;
          syncScrolled();
          scheduleSuggestionPosition();
        });
      }

      // Fit before opening so the remote PTY starts at the visible size.
      safeFit();
      const opened = await terminalOpen(session.hostName, term.cols || 80, term.rows || 24);
      const id = opened.sessionId;
      terminalConnectProgressDidMap(id, session.id);
      if (destroyed) {
        void terminalClose(id).catch(() => {});
        return;
      }
      termId = id;
      sessions.setTermId(session.id, id);

      if (opened.wsUrl) {
        const socket = new WebSocket(opened.wsUrl);
        socket.binaryType = 'arraybuffer';
        ws = socket;
        let socketOpened = false;
        socket.onopen = () => {
          if (destroyed || ws !== socket) {
            socket.close();
            return;
          }
          socketOpened = true;
          if (pendingWsInput.length > 0) {
            for (const chunk of pendingWsInput) {
              socket.send(chunk);
            }
            pendingWsInput = [];
          }
        };
        socket.onmessage = (event) => {
          if (!term || destroyed || !(event.data instanceof ArrayBuffer)) return;
          const bytes = new Uint8Array(event.data);
          markOutputReceived();
          pendingOutputChunks.push(bytes);
          pendingOutputBytes += bytes.byteLength;
          // Small interactive echoes flush immediately for zero typing latency;
          // high-throughput bursts coalesce up to 16ms / 128KB to keep the UI responsive.
          if (
            (pendingOutputChunks.length === 1 && bytes.byteLength <= 1024) ||
            pendingOutputBytes >= 128 * 1024
          ) {
            flushOutput();
          } else if (outputFlushTimer === undefined) {
            outputFlushTimer = setTimeout(flushOutput, 16);
          }
        };
        socket.onclose = () => {
          if (ws !== socket) return;
          ws = undefined;
          pendingWsInput = [];
          flushOutput();
          if (!socketOpened && !destroyed) {
            void terminalClose(id).catch(() => {});
            const message = '无法建立本机终端连接';
            lastError.set(message);
            sessions.setConnectProgress(session.id, 'failed', message);
          }
        };
      }
      // The remote may have already exited before this id was recorded (fast-fail
      // connect race): terminal-exited couldn't match the tab, so settle it now
      // via the shared merge helper (doc §8.2.4).
      const earlyExit = consumeTerminalExit(id);
      if (earlyExit) {
        applyTerminalExitToSession(session.id, earlyExit);
        return;
      }

      suggestionDisposables.push(
        term.parser.registerOscHandler(7, (data) => {
          const next = parseOsc7Path(data);
          if (next) {
            const hadPendingCd = pendingCdTarget !== null;
            clearPendingCd();
            commitCwd(next, cwdBaselineSet || hadPendingCd);
          }
          return true;
        })
      );
      suggestionDisposables.push(term.parser.registerOscHandler(133, observeShellMarker));
      suggestionDisposables.push(term.parser.registerOscHandler(633, observeShellMarker));
      suggestionDisposables.push(term.onCursorMove(scheduleSuggestionPosition));
      suggestionDisposables.push(term.onRender(scheduleSuggestionPosition));
      // Text keystrokes/paste are UTF-8; onBinary carries raw 8-bit sequences
      // (e.g. legacy mouse reporting) that must go byte-for-byte, not re-encoded.
      term.onData((data) => {
        const outcome = terminalSync.dispatch(session.id, data);
        if (outcome === 'broadcast' || outcome === 'intercepted' || outcome === 'blocked') {
          return;
        }
        observeInput(data);
        sendInput(ENCODER.encode(data));
      });
      term.onBinary((data) => sendInput(Uint8Array.from(data, (ch) => ch.charCodeAt(0) & 0xff)));

      // The session bar's 快捷指令 fill (2026-12-11): a command typed at the cursor
      // through xterm's own paste — after whatever is already on the line, bracketed
      // when the shell asked for it — and never Enter, so the user runs it. Refused
      // while a full-screen program owns the screen, or when a multi-line command
      // would run line by line without bracketed paste.
      suggestionDisposables.push(
        term.buffer.onBufferChange((buf) => {
          const alt = buf.type === 'alternate';
          setAlternateScreen(session.id, alt);
          terminalSync.setAlternateScreen(session.id, alt);
          searchAltScreen = alt;
          if (searchOpen) {
            searchController?.clear();
            if (searchQuery) runSearch('initial');
          }
        })
      );
      unregisterSyncEndpoint = terminalSync.registerEndpoint(session.id, {
        getStatus: () => ({
          available:
            !destroyed &&
            Boolean(term) &&
            termId != null &&
            !ended() &&
            session.status === 'connected',
          sensitive: syncSensitive || lineState.sensitive,
          altScreen: inAlternateScreen()
        }),
        getSnapshot: () => ({
          available:
            !destroyed &&
            Boolean(term) &&
            termId != null &&
            !ended() &&
            session.status === 'connected',
          sensitive: syncSensitive || lineState.sensitive,
          altScreen: inAlternateScreen(),
          bracketedPaste: Boolean(term?.modes.bracketedPasteMode),
          lineState: { ...lineState },
          liveCommandLine: readLiveCommandLine(),
          cwd: currentCwd
        }),
        writeInput: (data) => {
          if (destroyed || ended()) return;
          observeInput(data);
          sendInput(ENCODER.encode(data));
        },
        pasteText: (text) => {
          if (destroyed || ended()) return;
          const wrapped = wrapForTerminalPaste(text, Boolean(term?.modes.bracketedPasteMode));
          observeInput(text);
          sendInput(ENCODER.encode(wrapped));
        }
      });
      unregisterSink = registerTerminalSink(session.id, (text) => {
        const t = term;
        if (!t || ended() || inAlternateScreen()) return 'unavailable';
        const filled = prepareFill(text);
        if (wouldRunLines(filled, t.modes.bracketedPasteMode)) return 'multiline';
        if (searchOpen) closeSearch(false);
        t.paste(filled);
        requestAnimationFrame(() => t.focus());
        return 'ok';
      });

      resizeObserver = new ResizeObserver(() => scheduleFit());
      resizeObserver.observe(container);

      frontendReady = true;
      refreshSuggestions();
      // Only the designated focused pane steals the DOM focus — several panes in
      // a split group can be `active` (visible) at once, but only one is meant to
      // receive keystrokes until the user clicks another (doc §7, M3).
      if (focused && keyboardFree()) term.focus();
    })().catch((err) => {
      if (destroyed) return;
      if (termId != null) void terminalClose(termId).catch(() => {});
      const message = err instanceof Error ? err.message : String(err);
      lastError.set(message);
      sessions.setConnectProgress(session.id, 'failed', message);
    });
  });

  onDestroy(() => {
    destroyed = true;
    clearSearchTimers();
    clearPendingCd();
    if (stageAdvanceTimer) clearTimeout(stageAdvanceTimer);
    if (overlayGraceTimer) clearTimeout(overlayGraceTimer);
    if (suggestionFrame) cancelAnimationFrame(suggestionFrame);
    if (outputFlushTimer !== undefined) clearTimeout(outputFlushTimer);
    pendingOutputChunks = [];
    pendingOutputBytes = 0;
    pendingWsInput = [];
    const socket = ws;
    ws = undefined;
    suggestionDisposables.forEach((disposable) => disposable.dispose());
    suggestionDisposables = [];
    themeUnsub?.();
    scrollbackUnsub?.();
    streamerUnsub?.();
    resizeObserver?.disconnect();
    unregisterSink?.();
    unregisterSyncEndpoint?.();
    unregisterSearchOpener?.();
    unsubscribeHighlightRules();
    setAlternateScreen(session.id, false);
    // Idempotent: a remote-exit teardown already dropped this id backend-side (§3.4).
    if (termId != null) {
      void terminalClose(termId).catch(() => {}).finally(() => socket?.close());
    } else {
      socket?.close();
    }
    searchController?.dispose();
    searchController = undefined;
    term?.dispose();
    // Null it so a byte still in flight (destroyed-before-open race) can't write to
    // a disposed terminal.
    term = undefined;
  });

  // Hidden tab resource reclamation (#9): release worker, snapshot, and decorations
  // while keeping query/options and a lightweight normal-buffer anchor for resume.
  $effect(() => {
    if (!active && searchOpen) {
      searchController?.suspend();
    }
  });

  // Becoming visible: a hidden container measured 0, so refit (every visible pane
  // needs this). Only the focused pane also takes keyboard focus — several panes
  // can be visible at once in a split group (doc §7, M3), and must not fight over
  // DOM focus whenever a dialog/palette/activeEntity dependency merely ticks.
  $effect(() => {
    if (active && frontendReady) {
      void [$dialogs, $palette, $activeEntity];
      requestAnimationFrame(() => {
        safeFit();
        if (searchOpen) searchController?.resume();
        if (focused && keyboardFree() && !searchBarFocused) term?.focus();
        syncScrolled();
        refreshSuggestions();
      });
    }
  });
</script>

<!-- bg-surface fills behind the macOS traffic lights (no seam). Text selection stays
     disabled app-wide (app.css); the terminal is the one selectable surface, handled
     by xterm's own selection (not CSS). `role="presentation"` matches
     +page.svelte's own per-pane focus wrapper for its onpointerdown: marks this
     click as chrome-level delegation, not a custom interactive widget needing
     its own keyboard equivalent -- xterm's own focusable textarea remains the
     real control the user interacts with. -->
<div
  class="absolute overflow-hidden bg-surface {framed
    ? `bottom-1 left-1 top-1 rounded-xl border-[1.5px] transition-colors ${focused ? 'border-primary' : 'border-default'}`
    : 'term-panel-sync inset-y-0 left-0'} {active ? 'flex flex-col' : 'hidden'}"
  data-panel-open={!framed && sidePanelOpen && active ? 'true' : 'false'}
  data-panel-dragging={sidePanelDragging ? 'true' : 'false'}
  style:right={framed ? '0.25rem' : sidePanelOpen && active ? `${sidePanelWidth}%` : '0%'}
  data-pane-focused={framed && focused ? 'true' : undefined}
  ontransitionend={(e) => {
    if (!framed && e.target === e.currentTarget && e.propertyName === 'right') {
      scheduleFit();
    }
  }}
  onclick={focusOnBlankPaneClick}
  role="presentation"
>
  {@render header?.()}

  {#if isSyncMember}
    <div
      aria-hidden="true"
      data-sync-border={$terminalSync.phase}
      class="pointer-events-none absolute inset-0 z-20 rounded-[inherit] transition-colors {$terminalSync.phase === 'confirming'
        ? 'ring-2 ring-inset ring-status-crit/85'
        : $terminalSync.phase === 'paused'
          ? 'border-2 border-dashed border-status-warn/65'
          : focused
            ? 'ring-2 ring-inset ring-status-warn'
            : 'ring-1 ring-inset ring-status-warn/70'}"
    ></div>
  {/if}

  <!-- Inset via this wrapper, not the xterm host: padding on the element xterm mounts
       into makes FitAddon over-size, sliding the last row under the status bar. The top
       inset clears the macOS traffic-light strip; the bottom gap clears the footer. -->
  <div class="min-h-0 w-full flex-1" style:padding={header ? '0.5rem 0.5rem 0.75rem' : '0.75rem 0.5rem 1rem'}>
    <div bind:this={terminalFrame} class="relative h-full w-full">
      <!-- Plan-1 (方案一，2026-12-04): the host xterm mounts into stays opacity-gated
           by `terminalExposed`, not merely "underneath" the connect overlay below —
           opacity (not visibility/display) so the hidden terminal stays focusable and
           keeps receiving keystrokes (needed for the inline password/passphrase
           prompt) while being guaranteed invisible until SSH is actually Ready. -->
      <div
        bind:this={container}
        class="h-full w-full transition-opacity duration-150"
        class:term-fade={scrolled && !searchOpen}
        class:opacity-0={!terminalExposed}
        class:pointer-events-none={!terminalExposed}
      ></div>
      {#if active && searchOpen && searchAltScreen && searchAltHighlights.length > 0 && searchAltOverlayRect}
        {@const colors = searchDecorations($theme)}
        <div
          class="pointer-events-none absolute inset-0 z-10 overflow-hidden"
          aria-hidden="true"
          data-search-alt-overlay
        >
          {#each searchAltHighlights as seg, i (i)}
            <div
              class="absolute box-border"
              style:left="{searchAltOverlayRect.left + seg.col * searchAltOverlayRect.cellWidth}px"
              style:top="{searchAltOverlayRect.top + seg.row * searchAltOverlayRect.cellHeight}px"
              style:width="{seg.width * searchAltOverlayRect.cellWidth}px"
              style:height="{searchAltOverlayRect.cellHeight}px"
              style:background-color={seg.active ? colors.activeMatchBackground : colors.matchBackground}
              style:outline="1px solid {seg.active ? colors.activeMatchBorder : colors.matchBorder}"
              style:opacity={seg.active ? '0.65' : '0.45'}
            ></div>
          {/each}
        </div>
      {/if}
      {#if active && searchOpen && terminalExposed}
        <TerminalSearchBar
          bind:query={searchQuery}
          options={searchOptions}
          searching={searchPending}
          resultIndex={searchResultIndex}
          resultCount={searchResultCount}
          error={searchError}
          altScreen={searchAltScreen}
          matchLost={searchMatchLost}
          highlightUnavailable={searchHighlightUnavailable}
          onQuery={scheduleSearch}
          onToggle={toggleSearchOption}
          onStep={stepSearch}
          onClose={() => closeSearch(true)}
          onFocusChange={(isFocused) => (searchBarFocused = isFocused)}
          onReady={(el) => (searchInput = el)}
        />
      {/if}
      <!-- `sessions.ts`'s setConnectProgress flips `status` to 'connected' in the very
           same update that sets `connectStage` to 'ready' — the two are atomic. Gating
           this overlay on `status === 'connecting'` alone meant it vanished the instant
           the backend reported ready, before the paced `displayStageIndex` below ever
           got a chance to catch up — the openingChannel/ready steps were never actually
           rendered. Allow 'connected' through too, and let the paced/output gating be
           what decides when the overlay is actually done. -->
      {#if active && (session.status === 'connecting' || session.status === 'connected') && (displayStageIndex < READY_INDEX || !readyMinDwellElapsed || (!receivedOutput && !overlayGraceElapsed))}
        <!-- Rendered off `displayStageIndex`, not the raw `session.connectStage`: the
             paced display (see scheduleStageAdvance) is what must stay on screen long
             enough to read, even though the real backend stage may already be ahead. -->
        {@const currentStage = displayStageIndex}
        <div
          transition:fade={{ duration: 160 }}
          class="pointer-events-none absolute inset-0 z-30 flex items-center justify-center bg-surface p-6"
          role="dialog"
          aria-modal="true"
          aria-label={$shellCopy.connectProgress}
        >
          <div class="pointer-events-auto w-full max-w-2xl rounded-2xl border border-default bg-surface-raised p-5 shadow-soft">
            <div class="flex items-start justify-between gap-4">
              <div class="flex min-w-0 items-center gap-3">
                <div class="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-connect-surface text-connect">
                  <Icon name="terminal" size={18} />
                </div>
                <div class="min-w-0">
                  <h2 class="truncate text-base font-semibold">SSH 连接中…</h2>
                  <p class="mt-1 truncate font-mono text-xs text-muted">{session.hostName}</p>
                </div>
              </div>
              <button
                type="button"
                class="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-muted transition hover:bg-surface-inset hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
                aria-label="取消连接"
                onclick={cancelConnection}
              >
                <Icon name="close" size={16} />
              </button>
            </div>

            <!-- A flex "stepper" row, NOT a CSS grid with an absolutely-positioned
                 connector span. The grid+calc() approach (see old comment, kept
                 below for the record) computed out as correct on paper — center of
                 one column to center of the next — but kept reading as invisible
                 in the actual app regardless. Rather than keep chasing a possible
                 cache/specificity ghost in that approach, this is the standard
                 "stepper" construction every UI kit uses: each connector is its
                 own flex child, a sibling of the circle+label block instead of a
                 child positioned on top of it, so there is no percentage math and
                 no ambiguity about which element's width a `calc()` is relative
                 to. `mt-3` on the connector is simply "half of the circle's own
                 height" (h-6 = 1.5rem, half = 0.75rem = mt-3), which lines its
                 flat 0-height line up with the circle's vertical center given
                 both are `items-start`-aligned flex siblings starting from the
                 same top edge. -->
            <div class="mt-6 flex items-start" aria-label="连接阶段">
              {#each CONNECT_STAGES as stage, index}
                {@const done = index < currentStage}
                {@const activeStage = index === currentStage}
                {#if index > 0}
                  <!-- A segment is "done" (solid, colored) once the stage it LEADS
                       INTO has itself started — i.e. once the stage to its left is
                       done. Using `index - 1 < currentStage` (not `index <=
                       currentStage`) means the segment lights up in lockstep with
                       its left-hand circle's own checkmark, never a step ahead of it. -->
                  <div
                    class="mt-3 h-0.5 flex-1 rounded-full {index - 1 < currentStage ? 'bg-connect' : 'bg-surface-inset'}"
                    aria-hidden="true"
                  ></div>
                {/if}
                <div class="flex shrink-0 flex-col items-center gap-2 text-center text-[11px] {done || activeStage ? 'text-fg' : 'text-faint'}">
                  <span
                    class="grid h-6 w-6 shrink-0 place-items-center rounded-full border {done
                      ? 'border-status-ok bg-status-ok/15 text-status-ok'
                      : activeStage
                        ? 'border-connect bg-connect-surface text-connect'
                        : 'border-default bg-surface-raised text-faint'}"
                  >
                    {#if done}<Icon name="check" size={13} />{:else}{index + 1}{/if}
                  </span>
                  <span class="whitespace-nowrap">{stage.label}</span>
                </div>
              {/each}
            </div>

            <div
              class="mt-5 h-44 overflow-y-auto rounded-xl border border-default bg-surface-inset p-3 font-mono text-xs leading-6"
              role="log"
              aria-live="polite"
              aria-label="连接日志"
            >
              {#if session.connectLogs.length === 0}
                <p class="text-muted">正在准备连接…</p>
              {:else}
                {#each session.connectLogs as line (line)}
                  <p class="text-muted">{$maskText(line)}</p>
                {/each}
                <span class="inline-block h-3.5 w-1.5 animate-pulse bg-connect align-[-2px]" aria-hidden="true"></span>
              {/if}
            </div>

            <div class="mt-4 flex items-center justify-between gap-3">
              <p class="text-xs text-muted">
                {$maskText(session.connectLogs.at(-1) ?? '正在等待 SSH 服务端响应…')}
              </p>
              <button
                type="button"
                class="shrink-0 rounded-lg bg-status-crit px-4 py-2 text-sm font-medium text-white transition hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
                onclick={cancelConnection}
              >
                取消连接
              </button>
            </div>
          </div>
        </div>
      {:else if active && session.status === 'failed' && session.connectError}
        <div
          transition:fade={{ duration: 160 }}
          class="absolute inset-0 z-30 flex items-center justify-center bg-surface/95 p-6"
          role="alert"
        >
          <div class="w-full max-w-xl rounded-2xl border border-status-crit/40 bg-surface-raised p-5 shadow-soft">
            <div class="flex items-start gap-3">
              <Icon name="close" size={20} />
              <div class="min-w-0">
                <h2 class="text-base font-semibold">SSH 连接失败</h2>
                <p class="mt-2 break-words text-sm text-muted">{$maskText(session.connectError)}</p>
              </div>
            </div>
            <div class="mt-4 flex justify-end gap-2">
              {#if session.hostKey}
                <button
                  type="button"
                  class="rounded-lg bg-connect-surface px-4 py-2 text-sm font-medium text-connect transition hover:bg-connect-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
                  onclick={() =>
                    openHostKeyDialog(session.hostKey!, {
                      kind: 'terminal',
                      sessionId: session.id,
                      hostName: session.hostName
                    })
                  }
                >
                  核验主机密钥
                </button>
              {/if}
              <button
                type="button"
                class="rounded-lg {session.hostKey
                  ? 'border border-default text-fg hover:bg-surface-inset'
                  : 'bg-connect-surface font-medium text-connect hover:bg-connect-hover'} px-4 py-2 text-sm transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
                onclick={retryConnection}
              >
                {session.hostKey ? '重新检测' : '重试连接'}
              </button>
              <button
                type="button"
                class="rounded-lg border border-default px-4 py-2 text-sm text-fg transition hover:bg-surface-inset focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
                onclick={cancelConnection}
              >
                关闭
              </button>
            </div>
          </div>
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
                ? 'bg-primary-soft text-primary'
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
  .term-panel-sync {
    transition: right 340ms cubic-bezier(0.4, 0, 0.2, 1);
    will-change: right;
  }
  .term-panel-sync[data-panel-open='true'] {
    transition: right 420ms cubic-bezier(0.22, 1, 0.36, 1);
  }
  .term-panel-sync[data-panel-dragging='true'] {
    transition: none;
  }
  @media (prefers-reduced-motion: reduce) {
    .term-panel-sync,
    .term-panel-sync[data-panel-open='true'] {
      transition: none;
    }
  }
</style>
