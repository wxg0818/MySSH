import { get } from 'svelte/store';
import type { HostKeyUpdateDto } from '$lib/bindings';
import { activeEntity, type ActiveEntity } from './activeEntity';
import { firstOfEachName, hosts } from './hosts';
import { hiddenHosts } from './hiddenHosts';
import { removeHostKeySource, type HostKeyDialogSource } from './hostKeyChanges';
import { hostStatusDot } from './palette';
import {
  canSplitLeaf,
  FULL_RECT,
  findGroupContainingSession,
  isAbsorbedSession,
  listLeaves,
  paneLayouts,
  rectFor,
  sessionIdForLeaf,
  type SplitChoice,
  type SplitDirection,
  type SplitTarget
} from './paneLayout';
import { sessions, sessionStatusDot, type Session, type SessionKind } from './sessions';
import { displayHostname, streamerMode } from './streamer';
import { maxSplits } from './settings';
import { statuses } from './statuses';
import { workspaceSize } from './ui';

// Composed navigation actions that keep the sessions list and the active entity in
// step (tech-gui.md §2). A spawn appends a session and makes it active (both spawn
// paths do this); closing the active session falls back to the Dashboard so Content
// is never left pointing at a closed tab.
export function spawnSession(kind: SessionKind, hostName: string, ordinal?: number): Session {
  const session = sessions.spawn(kind, hostName, ordinal);
  if (kind === 'terminal') {
    const sftp = sessions.spawn('sftp', hostName);
    sessions.link(session.id, sftp.id);
  }
  activeEntity.activateSession(session.id);
  return session;
}

/** `index` moved by `step` within `length` items, wrapping at both ends. */
export function cycleIndex(index: number, length: number, step: number): number {
  if (length <= 0) return 0;
  return (((index + step) % length) + length) % length;
}

/** The split group holding the active pane, when it has more than one pane. */
function activeSplitGroup() {
  const active = get(activeEntity);
  if (active.kind !== 'session') return undefined;
  const found = findGroupContainingSession(get(paneLayouts), active.id);
  const layout = found ? paneLayouts.layoutFor(found.groupId) : undefined;
  if (!found || !layout) return undefined;
  const leaves = listLeaves(layout.root);
  return leaves.length > 1 ? { groupId: found.groupId, layout, leaves } : undefined;
}

/** Whether the pane-cycle chord has somewhere to go: the active tab is split. */
export function canCyclePanes(): boolean {
  return activeSplitGroup() != null;
}

/** Focuses the previous (-1) or next (1) pane of the active split, wrapping around
 *  (2026-12-11, ⌘[ / ⌘]). Returns false, doing nothing, outside a split. */
export function focusAdjacentPane(step: -1 | 1): boolean {
  const group = activeSplitGroup();
  if (!group) return false;
  const current = Math.max(0, group.leaves.findIndex((leaf) => leaf.id === group.layout.focusedLeafId));
  const next = group.leaves[cycleIndex(current, group.leaves.length, step)];
  paneLayouts.setFocus(group.groupId, next.id);
  activeEntity.activateSession(next.sessionId);
  return true;
}

/** Splits `originId`'s pane in `direction` — either opening a fresh connection to
 *  the same host (`choice.kind === 'new'`) or moving an already-open tab in
 *  (`choice.kind === 'existing'`). Shared by the tab's right-click "分屏" submenu
 *  and the pane toolbar's split buttons (doc §5/§6, M4) so both go through one
 *  path and can never drift. `originId` is resolved to whichever group it
 *  already belongs to — anchor or an absorbed (non-anchor) leaf alike, since
 *  M4 mounts a toolbar on every pane, not just anchors — falling back to
 *  starting a brand-new group keyed by `originId` only when it isn't part of
 *  any group yet. Lands keyboard/activeEntity focus on the resulting pane
 *  either way. Returns the session id that ended up focused, or `undefined` if
 *  `originId` no longer resolves to a live session (a stale id from a race —
 *  e.g. the pane closed between the menu opening and the pick landing). */
export function splitSession(originId: number, direction: SplitDirection, choice: SplitChoice): number | undefined {
  const origin = get(sessions).find((s) => s.id === originId);
  if (!origin) return undefined;
  const targetSessionId =
    choice.kind === 'new'
      ? spawnSession(origin.kind, origin.hostName).id
      : choice.kind === 'host'
        ? spawnSession(origin.kind, choice.hostName).id
        : choice.sessionId;
  const found = findGroupContainingSession(get(paneLayouts), originId);
  const groupId = found?.groupId ?? String(originId);
  if (!found) paneLayouts.ensureSingle(groupId, originId);
  paneLayouts.split(groupId, direction, targetSessionId, originId);
  // `spawnSession` (the "new" branch) already activated the fresh session, but for
  // the "existing" branch (an already-open tab moved in) activeEntity still points
  // at wherever it was — land it on the just-split-in pane either way, so the
  // group's own focusedLeafId (set by paneLayouts.split, above) and the app's
  // active entity agree on what the user is looking at.
  activeEntity.activateSession(targetSessionId);
  return targetSessionId;
}

/** Other tabs `originId`'s pane could absorb into a split: anchor-or-plain tabs
 *  only (never another group's own anchor, never a pane already absorbed into
 *  someone else's split, never `originId` itself). Raw sessions — callers map
 *  these into whatever display shape their picker UI needs (status colors,
 *  connection summaries). Shared by the right-click menu and the pane toolbar
 *  (doc §5/§6, M4). */
export function splitCandidates(originId: number): Session[] {
  return tabSessions().filter((s) => s.id !== originId && !get(paneLayouts).has(String(s.id)));
}

/** Every configured host, as a split-target row (doc §5/§6, M4 follow-up,
 *  2026-12-02): the picker used to list only already-open tabs via
 *  `splitCandidates`, which meant an empty candidate list (no other tab open
 *  yet) hid the search box entirely and left only the toolbar's "open a new
 *  connection" top-level button reachable — the reported bug. The list is now
 *  host-identified instead of session-identified: a host that already has a
 *  matching open tab reuses it (same behavior `splitCandidates` offered,
 *  `choice.kind === 'existing'`), everything else spawns a fresh connection on
 *  pick (`choice.kind === 'host'`). Shared by the pane toolbar's split buttons
 *  and the tab's right-click "分屏" submenu so both present the same list.
 *
 *  Filters out hidden hosts (2026-12-02 follow-up #5, a real bug: this list used
 *  to show every configured host unconditionally, including ones the user had
 *  explicitly hidden via "HideAccess" — `hiddenHosts.ts` — so a split would offer
 *  to connect to a host the user deliberately tucked away. `+page.svelte`'s own
 *  Dashboard already filters its host grid the same way (`visibleHosts`); this
 *  was the one other place a host list renders that had never been given the
 *  same filter). */
export function splitTargetsFor(originId: number): SplitTarget[] {
  const openByHost = new Map<string, Session>();
  for (const s of splitCandidates(originId)) {
    if (!openByHost.has(s.hostName)) openByHost.set(s.hostName, s);
  }
  const statusMap = get(statuses);
  const streamerOn = get(streamerMode);
  const hiddenNames = new Set(get(hiddenHosts).map((record) => record.name));
  return firstOfEachName(get(hosts).filter((host) => !hiddenNames.has(host.name))).map((host) => {
    const open = openByHost.get(host.name);
    return {
      key: host.name,
      label: host.name,
      statusDot: open ? sessionStatusDot[open.status] : hostStatusDot(statusMap.get(host.name)),
      summary: `${host.user}@${displayHostname(host.hostname, streamerOn)}:${host.port}`,
      choice: open ? { kind: 'existing', sessionId: open.id } : { kind: 'host', hostName: host.name }
    };
  });
}

/** Whether `originId`'s own pane could still be split in `direction` without
 *  producing a pane too small to use (pane-size review, 2026-12-02, Plan C).
 *  Resolves `originId`'s current rect — the whole workspace if it isn't split
 *  yet — and its group's leaf count, then delegates the actual pixel/count math
 *  to `canSplitLeaf` (paneLayout.logic.ts) against the live `workspaceSize` (a
 *  `ResizeObserver` reading from +page.svelte). Shared by the pane toolbar's
 *  split buttons and the tab's right-click "分屏" submenu (doc §5/§6, M4), so a
 *  user can never bypass the toolbar's limit by going through the other entry
 *  point — both ask this same question before letting a split proceed. The
 *  split-count ceiling itself comes from `settings.ts`'s `maxSplits` (2026-12-02
 *  follow-up), user-configurable in Settings — this is read fresh on every call
 *  rather than cached, so a mid-session Settings change takes effect immediately. */
export function canSplit(originId: number, direction: SplitDirection): boolean {
  const layouts = get(paneLayouts);
  const container = get(workspaceSize);
  const limit = get(maxSplits);
  const found = findGroupContainingSession(layouts, originId);
  if (!found) return canSplitLeaf(FULL_RECT, container, direction, 1, limit);
  const layout = layouts.get(found.groupId);
  if (!layout) return canSplitLeaf(FULL_RECT, container, direction, 1, limit);
  const rect = rectFor(layout.root, found.leafId) ?? FULL_RECT;
  return canSplitLeaf(rect, container, direction, listLeaves(layout.root).length, limit);
}

/** Reconnects `id`'s underlying connection by spawning a fresh session and
 *  retiring the old one — used by both the connect-overlay's "重试连接" and the
 *  tab's own "重新连接" menu item. Pane-aware (doc §9, M3): if `id` is a leaf
 *  inside a split group, the replacement session is swapped into that exact
 *  spot in the tree via `replaceLeafSession`, so the split layout survives the
 *  retry instead of collapsing — going through the group-closing `closeSession`
 *  here would (correctly, for an actual close) tear down every pane in the
 *  group, which a single pane's own reconnect must never do. A plain (never
 *  split) session reconnects exactly as before. */
export function reconnectSession(id: number, kind: SessionKind, hostName: string): Session {
  // A reconnect is the same tab coming back, so it keeps its `#n` (2026-12-11).
  const ordinal = get(sessions).find((s) => s.id === id)?.ordinal;
  const found = findGroupContainingSession(get(paneLayouts), id);
  if (!found) {
    closeSession(id);
    return spawnSession(kind, hostName, ordinal);
  }
  const { groupId, leafId } = found;
  const fresh = sessions.spawn(kind, hostName, ordinal);
  if (kind === 'terminal') {
    const sftp = sessions.spawn('sftp', hostName);
    sessions.link(fresh.id, sftp.id);
  }
  paneLayouts.replaceLeafSession(groupId, leafId, fresh.id);
  if (groupId === String(id)) paneLayouts.rekey(groupId, String(fresh.id));
  // Retire just the old session's own connection (+ its paired SFTP) — the
  // pane-tree bookkeeping above already preserved this pane's *position* in the
  // layout, so this must not go through the group-closing `closeSession`.
  const old = get(sessions).find((s) => s.id === id);
  sessions.close(id);
  if (old?.kind === 'terminal' && old.pairedTo != null) sessions.close(old.pairedTo);
  const active = get(activeEntity);
  // Same paired-SFTP oversight as teardownSession's own check: the active entity
  // can be `id` itself, or the SFTP pane paired to it (the file browser side of
  // a split pane) — both are gone now, so both must land on `fresh.id` or the
  // view is left pointing at a session that no longer exists.
  if (active.kind === 'session' && (active.id === id || active.id === old?.pairedTo)) {
    activeEntity.activateSession(fresh.id);
  }
  return fresh;
}

/** Tears down one session's own PTY/SFTP connection and its paired SFTP, with no
 *  pane-tree awareness — the primitive both `closeSession` (tab-level) and
 *  `closePane` (pane-level, doc §9/M3) build on. Never call this directly from UI
 *  code on a session that might be a group's anchor: it only closes that one
 *  session, leaving any sibling panes in its group's tree dangling with no owner. */
function teardownSession(id: number): void {
  const active = get(activeEntity);
  const target = get(sessions).find((session) => session.id === id);
  // The active entity can be `id` itself, OR its paired SFTP pane (the user had
  // the file browser focused, not the terminal) — both get removed from the
  // store below, so both must be checked here. Missing the paired-id case left
  // `activeEntity` pointing at a session that no longer exists: Content then
  // renders nothing (not the Dashboard, not any session) until the user
  // manually navigates elsewhere, which reads as "closing did nothing".
  if (active.kind === 'session' && (active.id === id || active.id === target?.pairedTo)) {
    activeEntity.selectDashboard();
  }
  if (target) {
    removeHostKeySource({ kind: target.kind, sessionId: id });
  }
  sessions.close(id);
  if (target?.kind === 'terminal' && target.pairedTo != null) {
    removeHostKeySource({ kind: 'sftp', sessionId: target.pairedTo });
    sessions.close(target.pairedTo);
  }
}

/** Closes "the tab" at `id` — the SessionBar entry, the tab-strip X button, the
 *  right-click "关闭标签" item, and ⌘W all mean this. For a plain (never split)
 *  session this is exactly the old single-session close. For a *group's anchor*
 *  (doc §3/§9, M3) a tab on the strip represents the whole split, so closing it
 *  tears down every pane in that group — the multiplexer convention (a dedicated
 *  per-pane close is `closePane`, used by the pane's own close button, not this).
 *  `id` should never itself be an absorbed (non-anchor) leaf from UI code — those
 *  have no strip entry to click close on — but if it ever is, this still degrades
 *  correctly to closing just that one pane via `closePane`. */
export function closeSession(id: number): void {
  const tabsBeforeClose = tabSessions();
  const indexBeforeClose = tabsBeforeClose.findIndex((s) => s.id === id);
  const wasOnDashboardAlready = get(activeEntity).kind === 'dashboard';
  const groupId = String(id);
  const layout = paneLayouts.layoutFor(groupId);
  if (layout) {
    // Each teardownSession call below re-fetches activeEntity itself, so whichever
    // leaf (if any) happens to be the active one still correctly falls back to the
    // Dashboard — no need to pre-compute that here.
    for (const leaf of listLeaves(layout.root)) teardownSession(leaf.sessionId);
    paneLayouts.removeGroup(groupId);
    settleAfterTabGone(tabsBeforeClose, indexBeforeClose, wasOnDashboardAlready);
    return;
  }
  const found = findGroupContainingSession(get(paneLayouts), id);
  if (found) {
    closePane(found.groupId, found.leafId, id);
    return;
  }
  teardownSession(id);
  settleAfterTabGone(tabsBeforeClose, indexBeforeClose, wasOnDashboardAlready);
}

/** Picks the tab to focus once `closedTabIndex`'s tab is gone — the shared fix
 *  behind "closing a tab must not bounce the view to the Dashboard while other
 *  tabs are still open" (2026-12-02), including the whole-group case (closing a
 *  tab whose split group had no surviving panes). `tabsBeforeClose`/
 *  `closedTabIndex` must be captured BEFORE the close runs, since `tabSessions()`
 *  has nothing left to compute a neighbor from afterward — mirrors the "next tab
 *  slides into the same visual slot, or the new last tab if it was the last one"
 *  convention `reactivateKeptTab` already uses for the batch closes, generalized
 *  to a single close. `wasOnDashboardAlready` is the guard that keeps this from
 *  ever *leaving* a Dashboard the user was intentionally on when they closed some
 *  OTHER (non-active) tab from the strip — only `teardownSession`'s own match on
 *  the closed session flips `activeEntity` to Dashboard in the first place, so if
 *  it was already there beforehand, this close is not what caused it and must not
 *  react to it. */
function settleAfterTabGone(
  tabsBeforeClose: Session[],
  closedTabIndex: number,
  wasOnDashboardAlready: boolean
): void {
  if (wasOnDashboardAlready || closedTabIndex < 0 || get(activeEntity).kind !== 'dashboard') return;
  const remaining = tabsBeforeClose.filter((_, i) => i !== closedTabIndex);
  const neighbor = remaining[Math.min(closedTabIndex, remaining.length - 1)];
  if (neighbor) activateTabOrFocusedLeaf(neighbor);
}

/** Activates `tab` itself, or whichever pane is currently focused inside it if
 *  it anchors a split group — same rule `reactivateKeptTab`/`SessionBar`'s own
 *  `activateTab` already use, so landing on a neighbor tab after a close is
 *  indistinguishable from the user having clicked it directly. */
function activateTabOrFocusedLeaf(tab: Session): void {
  const layout = paneLayouts.layoutFor(String(tab.id));
  const target = layout ? sessionIdForLeaf(layout, layout.focusedLeafId) ?? tab.id : tab.id;
  activeEntity.activateSession(target);
}

/** Closes exactly one pane within a split group, leaving the rest — the pane's own
 *  close affordance inside `PaneSplitter`, not the tab-level close above. If the
 *  closed pane was the group's anchor, the group is rekeyed to a surviving
 *  session's id so it stays reachable by `String(sessionId)` lookups (doc §9's
 *  "anchor closed" case). If it was the group's last pane, the group reverts to
 *  "no entry" the same as `closeSession` on a plain tab — and, since that means
 *  the whole tab this group lived under is now gone too, the same
 *  "land on a neighbor tab, not the Dashboard" fix `closeSession` applies also
 *  applies here (2026-12-02, the split-mode half of that request). */
export function closePane(groupId: string, leafId: string, sessionId: number): void {
  const tabsBeforeClose = tabSessions();
  const indexBeforeClose = tabsBeforeClose.findIndex((s) => String(s.id) === groupId);
  const wasOnDashboardAlready = get(activeEntity).kind === 'dashboard';
  // Captured BEFORE `teardownSession` runs below (2026-12-02 follow-up #5, a real
  // bug this surfaced): `teardownSession` itself flips `activeEntity` to Dashboard
  // the instant it sees the closed session was the active one — so reading
  // `get(activeEntity)` AFTER that call, as this used to, always saw 'dashboard'
  // by then and the `active.kind === 'session'` check below could never be true.
  // The net effect: closing the active pane in a 2-pane split landed on Dashboard
  // and stayed there, even though a perfectly good surviving pane was right there —
  // exactly the behavior report ("点其中一个分屏的X...不应该跳转到Dashboard页面").
  // Mirrors `teardownSession`'s own check (closed session OR its paired sftp, since
  // the active entity could be either half of that pair).
  const activeBefore = get(activeEntity);
  const target = get(sessions).find((s) => s.id === sessionId);
  const closedWasActive =
    activeBefore.kind === 'session' && (activeBefore.id === sessionId || activeBefore.id === target?.pairedTo);
  const survivorSessionId = paneLayouts.closeLeaf(groupId, leafId);
  if (survivorSessionId != null && groupId === String(sessionId)) {
    paneLayouts.rekey(groupId, String(survivorSessionId));
  }
  teardownSession(sessionId);
  if (survivorSessionId != null) {
    if (closedWasActive) activeEntity.activateSession(survivorSessionId);
    return;
  }
  // No survivor: this pane was the group's last, so the tab it anchored is gone.
  settleAfterTabGone(tabsBeforeClose, indexBeforeClose, wasOnDashboardAlready);
}

// The session bar's tab right-click menu (§2, §3.5): "close tabs to the
// right/left/others/all" act on tab order, not raw session order. A paired SFTP
// session has no tab of its own — it rides along inside its terminal's side panel —
// and neither does a pane absorbed into another tab's split (doc §5/§9, M3) — so
// both must be excluded here the same way SessionBar excludes them from the strip,
// or "close right" would count (and close) a tab the user never sees as one.
export function tabSessions(): Session[] {
  const layouts = get(paneLayouts);
  return get(sessions).filter(
    (s) => !(s.kind === 'sftp' && s.pairedTo != null) && !isAbsorbedSession(layouts, s.id)
  );
}

/** Re-focuses the tab a batch-close action was told to keep (`id`), after closing
 *  everything else around it. `closeSession` on each *other* tab only resets
 *  `activeEntity` to the Dashboard when the tab it closes happens to be the one
 *  currently active — the common case, since the user is usually looking at some
 *  OTHER tab while right-clicking the one they want to keep. Without this, the
 *  kept tab stays alive in `$sessions` but the view is stranded on the
 *  Dashboard, and SessionBar hides its entire tab strip whenever `activeEntity`
 *  isn't a session — which reads as "closing others did nothing" even though it
 *  did, just not visibly. Mirrors SessionBar's own `activateTab`: a split
 *  group's anchor activates whichever pane is currently focused inside it, not
 *  blindly the anchor itself. */
function reactivateKeptTab(id: number): void {
  const layout = paneLayouts.layoutFor(String(id));
  const target = layout ? sessionIdForLeaf(layout, layout.focusedLeafId) ?? id : id;
  activeEntity.activateSession(target);
}

/** Closes every tab after `id` in tab order. `closeSession` already closes a
 *  terminal's paired SFTP alongside it, so looping the (paired-excluded) tab list
 *  alone never double-closes anything. */
export function closeTabsAfter(id: number): void {
  const tabs = tabSessions();
  const index = tabs.findIndex((s) => s.id === id);
  if (index < 0) return;
  for (const tab of tabs.slice(index + 1)) closeSession(tab.id);
  reactivateKeptTab(id);
}

/** Closes every tab before `id` in tab order. */
export function closeTabsBefore(id: number): void {
  const tabs = tabSessions();
  const index = tabs.findIndex((s) => s.id === id);
  if (index < 0) return;
  for (const tab of tabs.slice(0, index)) closeSession(tab.id);
  reactivateKeptTab(id);
}

/** Closes every tab except `id`. */
export function closeOtherTabs(id: number): void {
  for (const tab of tabSessions()) {
    if (tab.id !== id) closeSession(tab.id);
  }
  reactivateKeptTab(id);
}

/** Closes every open tab. */
export function closeAllTabs(): void {
  for (const tab of tabSessions()) closeSession(tab.id);
}

// ---------------------------------------------------------------------------
// Targeted host-key-change session recovery (doc §10)
// ---------------------------------------------------------------------------

export interface HostKeySnapshotSession {
  sessionId: number;
  kind: SessionKind;
  hostName: string;
  pairedTo?: number;
}

export interface HostKeyReconnectSnapshot {
  changeId: string;
  sessions: HostKeySnapshotSession[];
  activeBefore: ActiveEntity;
}

export type HostKeyReconnectAction =
  | {
      kind: 'terminalWithPair';
      sessionId: number;
      hostName: string;
      pairedSftpId?: number;
    }
  | {
      kind: 'terminalPreservePair';
      sessionId: number;
      hostName: string;
      pairedSftpId: number;
    }
  | {
      kind: 'sftpInPlace';
      sessionId: number;
      hostName: string;
    };

const recoveredChangeIds = new Set<string>();

/** Captures the failing interactive sessions and focus at the moment the user
 *  clicks "Update key and reconnect" (doc §10.1). */
export function captureHostKeyReconnectSnapshot(
  changeId: string,
  sources: readonly HostKeyDialogSource[]
): HostKeyReconnectSnapshot {
  const all = get(sessions);
  const byId = new Map(all.map((s) => [s.id, s]));
  const seen = new Set<number>();
  const snapped: HostKeySnapshotSession[] = [];

  for (const src of sources) {
    if (src.kind === 'monitor') continue;
    if (seen.has(src.sessionId)) continue;
    const live = byId.get(src.sessionId);
    if (!live || live.status !== 'failed' || live.hostKey?.changeId !== changeId) continue;
    seen.add(src.sessionId);
    snapped.push({
      sessionId: live.id,
      kind: live.kind,
      hostName: live.hostName,
      pairedTo: live.pairedTo
    });
  }

  return {
    changeId,
    sessions: snapped,
    activeBefore: get(activeEntity)
  };
}

/** Pure planner (doc §10.1): selects which live failed sessions to recover and
 *  whether each terminal preserves a healthy paired SFTP or recreates both. */
export function planHostKeyReconnects(
  snapshot: HostKeyReconnectSnapshot,
  retryTargets: readonly string[],
  liveSessions: readonly Session[]
): HostKeyReconnectAction[] {
  const allowedHosts = new Set(retryTargets);
  const liveById = new Map(liveSessions.map((s) => [s.id, s]));
  const actions: HostKeyReconnectAction[] = [];
  const coveredSftpIds = new Set<number>();
  const seenSessionIds = new Set<number>();

  // 1. Terminals first.
  for (const entry of snapshot.sessions) {
    if (entry.kind !== 'terminal' || seenSessionIds.has(entry.sessionId)) continue;
    const live = liveById.get(entry.sessionId);
    if (
      !live ||
      live.kind !== 'terminal' ||
      live.status !== 'failed' ||
      live.hostKey?.changeId !== snapshot.changeId ||
      !allowedHosts.has(live.hostName)
    ) {
      continue;
    }
    seenSessionIds.add(live.id);

    const paired = live.pairedTo != null ? liveById.get(live.pairedTo) : undefined;
    if (paired && paired.kind === 'sftp') {
      const pairedFailedSameChange =
        paired.status === 'failed' && paired.hostKey?.changeId === snapshot.changeId;
      if (pairedFailedSameChange) {
        coveredSftpIds.add(paired.id);
        actions.push({
          kind: 'terminalWithPair',
          sessionId: live.id,
          hostName: live.hostName,
          pairedSftpId: paired.id
        });
      } else {
        // Paired SFTP is connected, connecting, transferring, or failed for
        // another reason — preserve it and re-link to the replacement terminal!
        actions.push({
          kind: 'terminalPreservePair',
          sessionId: live.id,
          hostName: live.hostName,
          pairedSftpId: paired.id
        });
      }
    } else {
      actions.push({
        kind: 'terminalWithPair',
        sessionId: live.id,
        hostName: live.hostName
      });
    }
  }

  // 2. Remaining failed SFTP sessions (standalone, or paired to a healthy terminal).
  for (const entry of snapshot.sessions) {
    if (entry.kind !== 'sftp' || seenSessionIds.has(entry.sessionId)) continue;
    if (coveredSftpIds.has(entry.sessionId)) continue;
    const live = liveById.get(entry.sessionId);
    if (
      !live ||
      live.kind !== 'sftp' ||
      live.status !== 'failed' ||
      live.hostKey?.changeId !== snapshot.changeId ||
      !allowedHosts.has(live.hostName)
    ) {
      continue;
    }
    seenSessionIds.add(live.id);
    actions.push({
      kind: 'sftpInPlace',
      sessionId: live.id,
      hostName: live.hostName
    });
  }

  return actions;
}

/** Replaces a failed terminal in place (preserving split layout or tab list
 *  position, ordinal, and optionally its healthy paired SFTP) without stealing
 *  focus from another tab unless `oldId` was the active session. */
function replaceTerminalForHostKey(
  oldId: number,
  hostName: string,
  preservePairedSftpId: number | undefined,
  activeBefore: ActiveEntity
): Session | undefined {
  const all = get(sessions);
  const oldIndex = all.findIndex((s) => s.id === oldId);
  if (oldIndex < 0) return undefined;
  const old = all[oldIndex];
  const ordinal = old.ordinal;
  const found = findGroupContainingSession(get(paneLayouts), oldId);
  const currentActive = get(activeEntity);
  const userMovedFocus =
    currentActive.kind !== activeBefore.kind ||
    (currentActive.kind === 'session' &&
      activeBefore.kind === 'session' &&
      currentActive.id !== activeBefore.id);

  // Spawn replacement terminal at original list index (or split slot), keeping ordinal.
  const fresh = sessions.spawnAt('terminal', hostName, oldIndex, ordinal);
  if (preservePairedSftpId != null) {
    sessions.link(fresh.id, preservePairedSftpId);
  } else {
    const freshSftp = sessions.spawn('sftp', hostName);
    sessions.link(fresh.id, freshSftp.id);
  }

  if (found) {
    const { groupId, leafId } = found;
    paneLayouts.replaceLeafSession(groupId, leafId, fresh.id);
    if (groupId === String(oldId)) paneLayouts.rekey(groupId, String(fresh.id));
  }

  // Close old terminal (and old paired SFTP ONLY if we didn't preserve it).
  removeHostKeySource({ kind: 'terminal', sessionId: oldId });
  sessions.close(oldId);
  if (preservePairedSftpId == null && old.pairedTo != null) {
    removeHostKeySource({ kind: 'sftp', sessionId: old.pairedTo });
    sessions.close(old.pairedTo);
  }

  // Focus rule (doc §10.1): if the active session itself was replaced, move
  // focus to its replacement; otherwise respect whatever the user focused.
  const activeWasReplaced =
    currentActive.kind === 'session' &&
    (currentActive.id === oldId ||
      (preservePairedSftpId == null && currentActive.id === old.pairedTo));
  if (activeWasReplaced && !userMovedFocus) {
    activeEntity.activateSession(fresh.id);
  } else if (activeWasReplaced) {
    activeEntity.activateSession(fresh.id);
  }

  return fresh;
}

/** Executes the planned host-key recovery actions once per `changeId` (doc §10.1). */
export function executeHostKeyReconnects(
  snapshot: HostKeyReconnectSnapshot,
  result: HostKeyUpdateDto
): HostKeyReconnectAction[] {
  if (recoveredChangeIds.has(snapshot.changeId)) return [];
  recoveredChangeIds.add(snapshot.changeId);
  if (recoveredChangeIds.size > 256) {
    const first = recoveredChangeIds.values().next().value;
    if (first !== undefined) recoveredChangeIds.delete(first);
  }

  const actions = planHostKeyReconnects(snapshot, result.retryTargets, get(sessions));
  for (const action of actions) {
    // Re-check existence before each action so a stale component cannot collide.
    const live = get(sessions).find((s) => s.id === action.sessionId);
    if (!live || live.status !== 'failed' || live.hostKey?.changeId !== snapshot.changeId) {
      continue;
    }
    if (action.kind === 'terminalPreservePair') {
      replaceTerminalForHostKey(
        action.sessionId,
        action.hostName,
        action.pairedSftpId,
        snapshot.activeBefore
      );
    } else if (action.kind === 'terminalWithPair') {
      replaceTerminalForHostKey(
        action.sessionId,
        action.hostName,
        undefined,
        snapshot.activeBefore
      );
    } else if (action.kind === 'sftpInPlace') {
      removeHostKeySource({ kind: 'sftp', sessionId: action.sessionId });
      sessions.bumpSftpRetry(action.sessionId);
    }
  }
  return actions;
}

/** Resets recovery deduplication state (for unit tests). */
export function resetHostKeyReconnectTracking(): void {
  recoveredChangeIds.clear();
}
