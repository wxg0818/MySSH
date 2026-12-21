// Per-terminal async search controller (doc/terminal-search-design-v2.md §7).
// Coordinates O(N) buffer snapshots, Web Worker matching with separate startup (3s) and
// search (500ms) timeout budgets, anchor-based active match preservation, resize
// invalidation, viewport-only decorations / alt-screen overlay segments, and hidden-tab
// resource suspension.

import type { Terminal } from '@xterm/xterm';
import {
  SEARCH_QUERY_MAX,
  codePointLength,
  isValidRegex,
  type SearchDecorationColors,
  type SearchOptionsState
} from './terminalSearch';
import {
  captureBufferSnapshot,
  captureMatchAnchor,
  collectAltScreenHighlights,
  disposeAnchor,
  disposeSnapshot,
  findMatchNearViewport,
  locateMatch,
  relocateAnchoredMatch,
  renderViewportDecorations,
  scrollToMatch,
  snapshotRowDelta,
  verifyMatchAtSnapshot,
  type ActiveMatchAnchor,
  type AltHighlightSegment,
  type BufferSnapshot,
  type RenderedDecorations
} from './terminalSearchBuffer';
import type { WorkerSearchReply, WorkerSearchRequest } from './terminalSearch.worker';

const WORKER_STARTUP_TIMEOUT_MS = 3000;
const WORKER_TIMEOUT_MS = 500;
const OUTPUT_REFRESH_INTERVAL_MS = 500;

export type SearchErrorCode = 'invalid' | 'tooLong' | 'zeroWidth' | 'timeout' | 'tooLarge' | 'unavailable';

export interface SearchControllerState {
  searching: boolean;
  resultIndex: number;
  resultCount: number;
  error: SearchErrorCode | null;
  matchLost: boolean;
  altHighlights: AltHighlightSegment[];
}

export class TerminalSearchController {
  private term: Terminal;
  private getColors: () => SearchDecorationColors;
  private onState: (state: SearchControllerState) => void;

  private worker: Worker | null = null;
  private workerReady = false;
  private startupTimer: ReturnType<typeof setTimeout> | undefined;
  private pendingPayload: WorkerSearchRequest | null = null;

  private requestId = 0;
  private inFlight = false;
  private workerTimer: ReturnType<typeof setTimeout> | undefined;
  private refreshTimer: ReturnType<typeof setTimeout> | undefined;
  private scrollRaf = 0;

  private active = false;
  private suspended = false;
  private query = '';
  private options: SearchOptionsState = { caseSensitive: false, wholeWord: false, regex: false };
  private lastMode: 'initial' | 'refresh' = 'initial';
  private pendingStep: -1 | 0 | 1 = 0;
  private retriedOnStale = false;
  private dirty = false;
  private lastRefreshAt = 0;
  private blockedOnError = false;
  private disposed = false;

  private snapshot: BufferSnapshot | null = null;
  private activeAnchor: ActiveMatchAnchor | null = null;
  private lineStarts: Uint32Array = new Uint32Array(0);
  private ranges: Uint32Array = new Uint32Array(0);
  private resultIndex = -1;
  private resultCount = 0;
  private matchLost = false;
  private decorations: RenderedDecorations | null = null;
  private altHighlights: AltHighlightSegment[] = [];

  constructor(
    term: Terminal,
    getColors: () => SearchDecorationColors,
    onState: (state: SearchControllerState) => void
  ) {
    this.term = term;
    this.getColors = getColors;
    this.onState = onState;
  }

  private ensureWorker(): Worker | null {
    if (this.disposed) return null;
    if (this.worker) return this.worker;
    try {
      const w = new Worker(new URL('./terminalSearch.worker.ts', import.meta.url), {
        type: 'module'
      });
      this.workerReady = false;
      w.onmessage = (event: MessageEvent<WorkerSearchReply>) => {
        this.handleWorkerReply(event.data);
      };
      w.onerror = () => {
        this.terminateWorker();
        this.inFlight = false;
        this.clearWorkerTimer();
        this.blockedOnError = true;
        this.emitError('unavailable');
      };
      this.worker = w;
      this.clearStartupTimer();
      this.startupTimer = setTimeout(() => {
        if (this.disposed || this.worker !== w || this.workerReady) return;
        this.startupTimer = undefined;
        this.terminateWorker();
        this.inFlight = false;
        this.clearWorkerTimer();
        this.blockedOnError = true;
        this.emitError('unavailable');
      }, WORKER_STARTUP_TIMEOUT_MS);
      return w;
    } catch {
      this.blockedOnError = true;
      this.emitError('unavailable');
      return null;
    }
  }

  private terminateWorker(): void {
    this.clearStartupTimer();
    this.workerReady = false;
    this.pendingPayload = null;
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
  }

  private clearStartupTimer(): void {
    if (this.startupTimer !== undefined) {
      clearTimeout(this.startupTimer);
      this.startupTimer = undefined;
    }
  }

  private clearWorkerTimer(): void {
    if (this.workerTimer !== undefined) {
      clearTimeout(this.workerTimer);
      this.workerTimer = undefined;
    }
  }

  private clearRefreshTimer(): void {
    if (this.refreshTimer !== undefined) {
      clearTimeout(this.refreshTimer);
      this.refreshTimer = undefined;
    }
  }

  private clearDecorations(): void {
    this.decorations?.dispose();
    this.decorations = null;
    this.altHighlights = [];
  }

  private clearAnchor(): void {
    disposeAnchor(this.activeAnchor);
    this.activeAnchor = null;
  }

  private clearResults(preserveAnchor = false): void {
    this.clearDecorations();
    disposeSnapshot(this.snapshot);
    this.snapshot = null;
    if (!preserveAnchor) {
      this.clearAnchor();
      this.matchLost = false;
    }
    this.lineStarts = new Uint32Array(0);
    this.ranges = new Uint32Array(0);
    this.resultIndex = -1;
    this.resultCount = 0;
  }

  private emit(state: SearchControllerState): void {
    if (!this.disposed) this.onState(state);
  }

  private emitCurrent(searching = false, error: SearchErrorCode | null = null): void {
    this.emit({
      searching,
      resultIndex: this.resultIndex,
      resultCount: this.resultCount,
      error,
      matchLost: this.matchLost,
      altHighlights: this.altHighlights
    });
  }

  private emitError(code: SearchErrorCode): void {
    this.clearResults();
    this.pendingStep = 0;
    this.retriedOnStale = false;
    this.emit({
      searching: false,
      resultIndex: -1,
      resultCount: 0,
      error: code,
      matchLost: false,
      altHighlights: []
    });
  }

  private updateAnchorForIndex(index: number): void {
    this.clearAnchor();
    if (index < 0 || !this.snapshot) return;
    const match = locateMatch(this.lineStarts, this.ranges, index);
    if (!match) return;
    this.activeAnchor = captureMatchAnchor(
      this.term,
      this.snapshot,
      match,
      snapshotRowDelta(this.snapshot)
    );
  }

  private dispatchSearchPayload(payload: WorkerSearchRequest): void {
    const worker = this.worker;
    if (!worker || this.disposed || payload.requestId !== this.requestId) return;
    this.pendingPayload = null;
    this.clearWorkerTimer();
    const reqId = payload.requestId;
    this.workerTimer = setTimeout(() => {
      if (this.disposed || reqId !== this.requestId) return;
      this.workerTimer = undefined;
      this.inFlight = false;
      this.blockedOnError = true;
      this.terminateWorker();
      this.emitError('timeout');
    }, WORKER_TIMEOUT_MS);
    worker.postMessage(payload);
  }

  /** Starts a new search or refreshes results after options/buffer/resize changes. */
  search(
    query: string,
    options: SearchOptionsState,
    mode: 'initial' | 'refresh' = 'initial',
    pendingStep: -1 | 0 | 1 = 0
  ): void {
    if (this.disposed) return;
    this.active = true;
    this.suspended = false;
    this.query = query;
    this.options = { ...options };
    this.lastMode = mode;
    this.pendingStep = pendingStep;
    this.dirty = false;
    this.clearRefreshTimer();

    if (!query) {
      this.requestId += 1;
      this.inFlight = false;
      this.blockedOnError = false;
      this.retriedOnStale = false;
      this.pendingPayload = null;
      this.clearWorkerTimer();
      this.clearResults();
      this.emitCurrent(false, null);
      return;
    }

    if (codePointLength(query) > SEARCH_QUERY_MAX) {
      this.requestId += 1;
      this.inFlight = false;
      this.blockedOnError = true;
      this.pendingPayload = null;
      this.clearWorkerTimer();
      this.emitError('tooLong');
      return;
    }

    if (options.regex && !isValidRegex(query)) {
      this.requestId += 1;
      this.inFlight = false;
      this.blockedOnError = true;
      this.pendingPayload = null;
      this.clearWorkerTimer();
      this.emitError('invalid');
      return;
    }

    this.blockedOnError = false;

    const nextSnapshot = captureBufferSnapshot(this.term);
    if (nextSnapshot.tooLarge) {
      disposeSnapshot(nextSnapshot);
      this.requestId += 1;
      this.inFlight = false;
      this.blockedOnError = true;
      this.pendingPayload = null;
      this.clearWorkerTimer();
      this.emitError('tooLarge');
      return;
    }

    const worker = this.ensureWorker();
    if (!worker) {
      disposeSnapshot(nextSnapshot);
      return;
    }

    // For a fresh user query, clear stale results/anchor and show "Searching…" immediately
    // instead of flashing "No results" before the worker responds.
    if (mode === 'initial') {
      this.clearAnchor();
      this.matchLost = false;
      this.resultIndex = -1;
      this.clearDecorations();
      this.emit({
        searching: true,
        resultIndex: -1,
        resultCount: 0,
        error: null,
        matchLost: false,
        altHighlights: []
      });
    }

    disposeSnapshot(this.snapshot);
    this.snapshot = nextSnapshot;

    const reqId = ++this.requestId;
    this.inFlight = true;
    this.lastRefreshAt = Date.now();

    const payload: WorkerSearchRequest = {
      requestId: reqId,
      lines: nextSnapshot.lines,
      query,
      caseSensitive: options.caseSensitive,
      wholeWord: options.wholeWord,
      regex: options.regex
    };

    if (this.workerReady) {
      this.dispatchSearchPayload(payload);
    } else {
      // Wait for worker `{ kind: 'ready' }` before starting the 500ms search timer.
      this.pendingPayload = payload;
    }
  }

  private handleWorkerReply(reply: WorkerSearchReply): void {
    if (this.disposed) return;

    if (reply.kind === 'ready') {
      this.clearStartupTimer();
      this.workerReady = true;
      if (this.pendingPayload && this.pendingPayload.requestId === this.requestId && this.active && !this.suspended) {
        this.dispatchSearchPayload(this.pendingPayload);
      }
      return;
    }

    if (!this.active || this.suspended || reply.requestId !== this.requestId) return;
    this.clearWorkerTimer();
    this.inFlight = false;

    if (reply.kind === 'error') {
      this.blockedOnError = true;
      this.emitError(reply.code);
      return;
    }

    this.lineStarts = reply.lineStarts;
    this.ranges = reply.ranges;
    const total = reply.lineStarts.length > 0 ? reply.lineStarts[reply.lineStarts.length - 1] : 0;
    this.resultCount = total;

    if (total === 0) {
      this.resultIndex = -1;
      this.matchLost = false;
      this.pendingStep = 0;
      this.retriedOnStale = false;
      this.clearAnchor();
      this.clearDecorations();
      this.emitCurrent(false, null);
      this.scheduleDeferredRefreshIfDirty();
      return;
    }

    const stepDir = this.pendingStep;
    const wasStaleRetry = this.retriedOnStale;
    this.pendingStep = 0;
    this.retriedOnStale = false;

    let shouldScroll = false;

    if (stepDir !== 0) {
      if (wasStaleRetry && this.snapshot) {
        const relocated = this.activeAnchor
          ? relocateAnchoredMatch(this.term, this.snapshot, this.lineStarts, this.ranges, this.activeAnchor)
          : -1;
        this.resultIndex =
          relocated >= 0
            ? (relocated + stepDir + total) % total
            : findMatchNearViewport(this.term, this.snapshot, this.lineStarts, this.ranges, stepDir);
      } else {
        this.resultIndex = stepDir === -1 ? total - 1 : 0;
      }
      this.matchLost = false;
      shouldScroll = true;
      this.updateAnchorForIndex(this.resultIndex);
    } else if (this.lastMode === 'initial') {
      this.resultIndex = 0;
      this.matchLost = false;
      shouldScroll = true;
      this.updateAnchorForIndex(0);
    } else if (this.activeAnchor && this.snapshot) {
      // Background refresh / resize / resume: keep the exact anchored match without jumping.
      const relocated = relocateAnchoredMatch(
        this.term,
        this.snapshot,
        this.lineStarts,
        this.ranges,
        this.activeAnchor
      );
      if (relocated >= 0) {
        this.resultIndex = relocated;
        this.matchLost = false;
        this.updateAnchorForIndex(relocated);
      } else {
        this.clearAnchor();
        this.resultIndex = -1;
        this.matchLost = true;
      }
    } else {
      // No prior anchor (e.g. previously 0 matches or already lost): never jump the viewport.
      this.resultIndex = -1;
    }

    if (shouldScroll && this.snapshot && this.resultIndex >= 0) {
      const match = locateMatch(this.lineStarts, this.ranges, this.resultIndex);
      if (match) {
        scrollToMatch(this.term, this.snapshot, match, snapshotRowDelta(this.snapshot));
      }
    }

    this.redrawDecorations();
    this.emitCurrent(false, null);
    this.scheduleDeferredRefreshIfDirty();
  }

  /** Navigates to the next or previous match with wrap-around, verifying target text first. */
  step(direction: -1 | 1): void {
    if (this.disposed || !this.active || this.suspended) return;
    if (this.inFlight) {
      this.pendingStep = direction;
      return;
    }
    if (this.resultCount <= 0 || !this.snapshot) return;

    const nextIndex =
      this.resultIndex < 0
        ? findMatchNearViewport(this.term, this.snapshot, this.lineStarts, this.ranges, direction)
        : (this.resultIndex + direction + this.resultCount) % this.resultCount;

    if (nextIndex < 0) return;

    const match = locateMatch(this.lineStarts, this.ranges, nextIndex);
    const rowDelta = snapshotRowDelta(this.snapshot);
    if (match && !verifyMatchAtSnapshot(this.term, this.snapshot, match, rowDelta)) {
      if (!this.retriedOnStale) {
        this.retriedOnStale = true;
        this.search(this.query, this.options, 'refresh', direction);
        return;
      }
    }

    this.retriedOnStale = false;
    this.resultIndex = nextIndex;
    this.matchLost = false;
    if (match) {
      scrollToMatch(this.term, this.snapshot, match, rowDelta);
      this.updateAnchorForIndex(nextIndex);
    }
    this.redrawDecorations();
    this.emitCurrent(false, null);
  }

  /** Invalidates stale column coordinates on terminal resize and rebuilds the snapshot. */
  handleResize(cols: number): void {
    if (this.disposed || !this.active || this.suspended) return;
    if (this.snapshot && this.snapshot.cols !== cols) {
      this.clearDecorations();
      if (this.query && !this.blockedOnError) {
        this.search(this.query, this.options, 'refresh');
      } else {
        disposeSnapshot(this.snapshot);
        this.snapshot = null;
        this.emitCurrent(false, null);
      }
      return;
    }
    if (this.resultCount > 0) {
      this.redrawDecorations();
      this.emitCurrent(false, null);
    }
  }

  /** Re-renders only visible decorations (called on viewport scroll or theme switch). */
  redrawDecorations(): void {
    this.clearDecorations();
    if (this.disposed || !this.active || this.suspended || !this.snapshot || this.resultCount <= 0) return;
    if (this.snapshot.bufferType === 'alternate') {
      this.altHighlights = collectAltScreenHighlights(
        this.term,
        this.snapshot,
        this.lineStarts,
        this.ranges,
        this.resultIndex
      );
      return;
    }
    this.decorations = renderViewportDecorations(
      this.term,
      this.snapshot,
      this.lineStarts,
      this.ranges,
      this.resultIndex,
      this.getColors()
    );
  }

  scheduleScrollRedraw(): void {
    if (this.disposed || !this.active || this.suspended || this.resultCount <= 0 || this.scrollRaf) return;
    this.scrollRaf = requestAnimationFrame(() => {
      this.scrollRaf = 0;
      this.redrawDecorations();
      if (this.snapshot?.bufferType === 'alternate') {
        this.emitCurrent(false, null);
      }
    });
  }

  /** Marks buffer output as dirty and throttles background refreshes to >= 500 ms so
   *  streaming logs never starve the UI thread or jump the user's current match. */
  markOutputDirty(canRefresh: boolean): void {
    if (this.disposed || !this.active || this.suspended || !this.query || this.blockedOnError) return;
    this.dirty = true;
    if (!canRefresh || this.inFlight) return;
    this.scheduleDeferredRefreshIfDirty();
  }

  private scheduleDeferredRefreshIfDirty(): void {
    if (
      !this.dirty ||
      !this.active ||
      this.suspended ||
      !this.query ||
      this.blockedOnError ||
      this.refreshTimer !== undefined
    ) {
      return;
    }
    const elapsed = Date.now() - this.lastRefreshAt;
    const wait = Math.max(0, OUTPUT_REFRESH_INTERVAL_MS - elapsed);
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = undefined;
      if (!this.disposed && this.active && !this.suspended && this.dirty && this.query && !this.blockedOnError) {
        this.search(this.query, this.options, 'refresh');
      }
    }, wait);
  }

  /** Releases worker, snapshot, and decorations while the tab is hidden, keeping only
   *  the query/options and a lightweight normal-buffer anchor marker for resume. */
  suspend(): void {
    if (this.disposed || !this.active || this.suspended) return;
    this.suspended = true;
    this.inFlight = false;
    this.pendingStep = 0;
    this.retriedOnStale = false;
    this.requestId += 1;
    this.clearWorkerTimer();
    this.clearRefreshTimer();
    if (this.scrollRaf) {
      cancelAnimationFrame(this.scrollRaf);
      this.scrollRaf = 0;
    }
    this.clearDecorations();
    disposeSnapshot(this.snapshot);
    this.snapshot = null;
    this.lineStarts = new Uint32Array(0);
    this.ranges = new Uint32Array(0);
    this.terminateWorker();
    this.emitCurrent(false, null);
  }

  /** Rebuilds search results after a hidden tab becomes visible again (called post-fit). */
  resume(): void {
    if (this.disposed || !this.active || !this.suspended) return;
    this.suspended = false;
    if (this.query && !this.blockedOnError) {
      this.search(this.query, this.options, 'refresh');
    }
  }

  /** Stops searching and clears decorations without destroying the reusable controller. */
  clear(): void {
    this.active = false;
    this.suspended = false;
    this.dirty = false;
    this.inFlight = false;
    this.blockedOnError = false;
    this.pendingStep = 0;
    this.retriedOnStale = false;
    this.pendingPayload = null;
    this.requestId += 1;
    this.clearWorkerTimer();
    this.clearRefreshTimer();
    if (this.scrollRaf) {
      cancelAnimationFrame(this.scrollRaf);
      this.scrollRaf = 0;
    }
    this.clearResults();
    this.emitCurrent(false, null);
  }

  dispose(): void {
    if (this.disposed) return;
    this.clear();
    this.disposed = true;
    this.terminateWorker();
  }
}
