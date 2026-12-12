import { describe, expect, it, vi } from 'vitest';
import { get } from 'svelte/store';

// A fresh module graph per test isolates the sessions id counter and the active
// entity singleton (tech-gui.md §2). navigation, sessions and activeEntity share
// the graph, so re-importing all three keeps them consistent.
async function fresh() {
  vi.resetModules();
  const nav = await import('./navigation');
  const { sessions } = await import('./sessions');
  const { activeEntity } = await import('./activeEntity');
  const paneLayout = await import('./paneLayout');
  return { ...nav, sessions, activeEntity, paneLayouts: paneLayout.paneLayouts };
}

describe('navigation actions', () => {
  it('spawning a session appends it and makes it active', async () => {
    const { spawnSession, sessions, activeEntity } = await fresh();
    const s = spawnSession('terminal', 'web-1');
    const list = get(sessions);
    expect(list).toHaveLength(2);
    expect(list.find((entry) => entry.id === s.id)?.pairedTo).toBe(list.find((entry) => entry.kind === 'sftp')?.id);
    expect(get(activeEntity)).toEqual({ kind: 'session', id: s.id });
  });

  it('allocates unique, monotonic ids', async () => {
    const { spawnSession } = await fresh();
    const a = spawnSession('terminal', 'a');
    const b = spawnSession('sftp', 'b');
    expect(b.id).toBeGreaterThan(a.id);
  });

  it('closing the active session removes only it and activates the remaining tab', async () => {
    const { spawnSession, closeSession, sessions, activeEntity } = await fresh();
    const a = spawnSession('sftp', 'a');
    const b = spawnSession('sftp', 'b'); // b becomes the active session
    closeSession(b.id);
    expect(get(sessions).map((s) => s.id)).toEqual([a.id]);
    expect(get(activeEntity)).toEqual({ kind: 'session', id: a.id });
  });

  it('closing an inactive session leaves the active entity untouched', async () => {
    const { spawnSession, closeSession, activeEntity } = await fresh();
    const a = spawnSession('terminal', 'a');
    const b = spawnSession('sftp', 'b'); // b active
    closeSession(a.id);
    expect(get(activeEntity)).toEqual({ kind: 'session', id: b.id });
  });
});

// Regression coverage for a bug caught while investigating "关闭全部"/"关闭其他"
// reportedly doing nothing: closing a terminal whose *paired SFTP pane* (not the
// terminal itself) is the active entity must still fall back to the Dashboard —
// otherwise activeEntity is left pointing at a session that no longer exists and
// Content renders nothing at all until the user manually navigates elsewhere.
describe('closing a terminal whose active entity is its paired SFTP pane', () => {
  it('falls back to the Dashboard, not a dangling activeEntity', async () => {
    const { spawnSession, closeSession, sessions, activeEntity } = await fresh();
    const term = spawnSession('terminal', 'web-1'); // spawns its own paired sftp too
    const paired = get(sessions).find((s) => s.kind === 'sftp' && s.pairedTo === term.id);
    expect(paired).toBeDefined();
    activeEntity.activateSession(paired!.id); // user has the file browser focused

    closeSession(term.id); // closes the terminal AND its paired sftp

    expect(get(sessions)).toHaveLength(0);
    expect(get(activeEntity)).toEqual({ kind: 'dashboard' });
  });
});

// Pane-aware closing (doc §9, M3): a tab on the strip can represent a whole split
// group, not just one session, so closing it must close every pane in the group —
// and a pane's own close (closePane) must only ever remove that one pane.
describe('pane-aware closing', () => {
  it("closing a group's anchor tab tears down every pane in the group", async () => {
    const { spawnSession, closeSession, sessions, paneLayouts } = await fresh();
    const anchor = spawnSession('sftp', 'anchor');
    const second = spawnSession('sftp', 'second');
    paneLayouts.ensureSingle(String(anchor.id), anchor.id);
    paneLayouts.split(String(anchor.id), 'row', second.id, anchor.id);

    closeSession(anchor.id);

    const ids = get(sessions).map((s) => s.id);
    expect(ids).not.toContain(anchor.id);
    expect(ids).not.toContain(second.id);
    expect(paneLayouts.layoutFor(String(anchor.id))).toBeUndefined();
  });

  it('closing the anchor tab falls back to the Dashboard when any of its panes was active', async () => {
    const { spawnSession, closeSession, activeEntity, paneLayouts } = await fresh();
    const anchor = spawnSession('sftp', 'anchor');
    const second = spawnSession('sftp', 'second'); // second becomes active
    paneLayouts.ensureSingle(String(anchor.id), anchor.id);
    paneLayouts.split(String(anchor.id), 'row', second.id, anchor.id);

    closeSession(anchor.id); // closes the whole group, including the active pane

    expect(get(activeEntity)).toEqual({ kind: 'dashboard' });
  });

  it('closePane removes only the targeted pane, leaving its siblings open', async () => {
    const { spawnSession, closePane, sessions, paneLayouts } = await fresh();
    const anchor = spawnSession('sftp', 'anchor');
    const second = spawnSession('sftp', 'second');
    paneLayouts.ensureSingle(String(anchor.id), anchor.id);
    paneLayouts.split(String(anchor.id), 'row', second.id, anchor.id);
    const layout = paneLayouts.layoutFor(String(anchor.id))!;
    const secondLeafId = layout.root.kind === 'split' ? layout.root.children[1].id : '';

    closePane(String(anchor.id), secondLeafId, second.id);

    const ids = get(sessions).map((s) => s.id);
    expect(ids).toContain(anchor.id);
    expect(ids).not.toContain(second.id);
    // Degenerated to a single pane: the group drops out of the store (doc §9).
    expect(paneLayouts.layoutFor(String(anchor.id))).toBeUndefined();
  });

  it("closePane rekeys the group when the closed pane was the anchor, so it's still reachable", async () => {
    const { spawnSession, closePane, sessions, paneLayouts } = await fresh();
    const anchor = spawnSession('sftp', 'anchor');
    const second = spawnSession('sftp', 'second');
    const third = spawnSession('sftp', 'third');
    paneLayouts.ensureSingle(String(anchor.id), anchor.id);
    paneLayouts.split(String(anchor.id), 'row', second.id, anchor.id);
    paneLayouts.split(String(anchor.id), 'column', third.id, second.id);
    const layout = paneLayouts.layoutFor(String(anchor.id))!;
    const anchorLeafId = layout.root.kind === 'split' ? layout.root.children[0].id : '';

    closePane(String(anchor.id), anchorLeafId, anchor.id);

    expect(get(sessions).map((s) => s.id)).not.toContain(anchor.id);
    // The group survives under a new key — its old anchor is gone, so lookups must
    // follow a surviving session's id instead (doc §9).
    expect(paneLayouts.layoutFor(String(anchor.id))).toBeUndefined();
    const rekeyed = [second.id, third.id].map(String).find((key) => paneLayouts.layoutFor(key) != null);
    expect(rekeyed).toBeDefined();
  });
});

// Regression coverage for a bug caught in the M1-M4 review: `splitSession` must
// resolve the group a pane actually belongs to, not assume `originId` is always
// the group's own anchor key — M4's per-pane toolbar can call it with any leaf's
// session id, anchor or not.
describe('splitSession resolves the real owning group', () => {
  it('splitting from a non-anchor pane inserts into the existing group, not a new one', async () => {
    const { spawnSession, splitSession, paneLayouts } = await fresh();
    const anchor = spawnSession('sftp', 'anchor');
    const second = spawnSession('sftp', 'second');
    // Anchor's group: [anchor | second].
    paneLayouts.ensureSingle(String(anchor.id), anchor.id);
    paneLayouts.split(String(anchor.id), 'row', second.id, anchor.id);

    // Split again, but *from second's own pane* (e.g. its toolbar), not the anchor's.
    const third = spawnSession('sftp', 'third');
    splitSession(second.id, 'column', { kind: 'existing', sessionId: third.id });

    // Must land inside the anchor's existing group — never spawn a second,
    // orphaned group keyed by second.id.
    expect(paneLayouts.layoutFor(String(second.id))).toBeUndefined();
    const layout = paneLayouts.layoutFor(String(anchor.id));
    expect(layout).not.toBeUndefined();
  });

  it('splitting from a plain (never-split) tab starts a brand-new group keyed by it', async () => {
    const { spawnSession, splitSession, paneLayouts } = await fresh();
    const plain = spawnSession('sftp', 'plain');
    const other = spawnSession('sftp', 'other');
    splitSession(plain.id, 'row', { kind: 'existing', sessionId: other.id });
    expect(paneLayouts.layoutFor(String(plain.id))).not.toBeUndefined();
  });
});

// Regression coverage for the bug reported as "关闭其他/关闭右侧/关闭左侧/重新连接
// 都没生效": closing a batch of OTHER tabs can, as a side effect, close whichever
// tab happened to be active at the time — which is the common case, since the
// user usually right-clicks a tab other than the one they're currently looking
// at. Without re-activating the kept tab afterward, activeEntity is stranded on
// the Dashboard even though the kept tab is still open in $sessions — and
// SessionBar hides its entire strip whenever activeEntity isn't a session, so
// this reads as "nothing happened" even though the tabs genuinely did close.
describe('batch tab closes keep the user on the tab they chose to keep', () => {
  it('closeOtherTabs re-activates the kept tab even if a different tab was active', async () => {
    const { spawnSession, closeOtherTabs, activeEntity, tabSessions } = await fresh();
    spawnSession('terminal', 't1');
    const t2 = spawnSession('terminal', 't2');
    spawnSession('terminal', 't3'); // t3 ends up active (last spawned)

    closeOtherTabs(t2.id); // right-clicked t2, which is NOT the active tab

    expect(tabSessions().map((s) => s.id)).toEqual([t2.id]);
    expect(get(activeEntity)).toEqual({ kind: 'session', id: t2.id });
  });

  it('closeTabsAfter re-activates the kept tab even if a closed tab was active', async () => {
    const { spawnSession, closeTabsAfter, activeEntity, tabSessions } = await fresh();
    const t1 = spawnSession('terminal', 't1');
    const t2 = spawnSession('terminal', 't2');
    spawnSession('terminal', 't3');
    spawnSession('terminal', 't4'); // t4 ends up active, and will be closed below

    closeTabsAfter(t2.id); // keeps t1, t2; closes t3, t4 (the active one)

    expect(tabSessions().map((s) => s.id)).toEqual([t1.id, t2.id]);
    expect(get(activeEntity)).toEqual({ kind: 'session', id: t2.id });
  });

  it('closeTabsBefore re-activates the kept tab even if a closed tab was active', async () => {
    const { spawnSession, closeTabsBefore, activeEntity, tabSessions } = await fresh();
    spawnSession('terminal', 't1'); // active initially, will be closed below
    const t2 = spawnSession('terminal', 't2');
    const t3 = spawnSession('terminal', 't3');
    activeEntity.activateSession(t3.id); // move focus elsewhere so t1 isn't active

    closeTabsBefore(t3.id); // keeps t3; closes the tabs to its left

    expect(tabSessions().map((s) => s.id)).toEqual([t3.id]);
    expect(get(activeEntity)).toEqual({ kind: 'session', id: t3.id });
  });
});

// Regression coverage: reconnecting a pane inside a split group, while the
// active entity is that pane's *paired SFTP* side (not the terminal itself),
// must still land the view on the freshly reconnected session — the same
// paired-SFTP oversight already fixed in teardownSession, missed here too.
describe('reconnectSession handles the paired-SFTP-is-active case', () => {
  it('activates the fresh session when the paired SFTP pane was active', async () => {
    const { spawnSession, splitSession, reconnectSession, sessions, activeEntity } = await fresh();
    const anchor = spawnSession('terminal', 'anchor'); // spawns anchor + its own paired sftp
    const anchorPaired = get(sessions).find((s) => s.kind === 'sftp' && s.pairedTo === anchor.id)!;
    const other = spawnSession('terminal', 'other');
    splitSession(anchor.id, 'row', { kind: 'existing', sessionId: other.id });

    activeEntity.activateSession(anchorPaired.id); // user is viewing anchor's file browser
    const freshSession = reconnectSession(anchor.id, 'terminal', 'anchor');

    expect(get(activeEntity)).toEqual({ kind: 'session', id: freshSession.id });
  });
});

// 多开识别 (2026-12-11): a second session to the same host reads `name #2`, the number
// never shifts while it is open, a reconnect keeps it, and ⌘[ / ⌘] walk a split.
describe('same-host numbering and pane cycling', () => {
  it('numbers same-host terminals, reuses the smallest free number and never renumbers', async () => {
    const { spawnSession, closeSession, sessions } = await fresh();
    const { sessionLabel } = await import('./sessions');
    const a = spawnSession('terminal', 'web-1');
    const b = spawnSession('terminal', 'web-1');
    const other = spawnSession('terminal', 'db-1');
    expect([a.ordinal, b.ordinal, other.ordinal]).toEqual([1, 2, 1]);
    expect(sessionLabel(b)).toBe('web-1 #2');
    expect(sessionLabel(a)).toBe('web-1');

    closeSession(a.id);
    expect(get(sessions).find((s) => s.id === b.id)?.ordinal).toBe(2);
    const c = spawnSession('terminal', 'web-1');
    expect(c.ordinal).toBe(1);
    const d = spawnSession('terminal', 'web-1');
    expect(d.ordinal).toBe(3);
  });

  it('a reconnect keeps the session number', async () => {
    const { spawnSession, reconnectSession } = await fresh();
    spawnSession('terminal', 'web-1');
    const second = spawnSession('terminal', 'web-1');
    const again = reconnectSession(second.id, 'terminal', 'web-1');
    expect(again.ordinal).toBe(2);
  });

  it('cycles focus through the panes of the active split, wrapping both ways', async () => {
    const { spawnSession, splitSession, focusAdjacentPane, canCyclePanes, activeEntity, paneLayouts } = await fresh();
    const left = spawnSession('terminal', 'a');
    expect(canCyclePanes()).toBe(false);
    expect(focusAdjacentPane(1)).toBe(false);

    const right = spawnSession('terminal', 'b');
    splitSession(left.id, 'row', { kind: 'existing', sessionId: right.id });
    activeEntity.activateSession(left.id);
    const layout = paneLayouts.layoutFor(String(left.id))!;
    const leftLeaf = layout.root.kind === 'split' ? layout.root.children[0].id : '';
    paneLayouts.setFocus(String(left.id), leftLeaf);
    expect(canCyclePanes()).toBe(true);

    expect(focusAdjacentPane(1)).toBe(true);
    expect(get(activeEntity)).toEqual({ kind: 'session', id: right.id });
    expect(focusAdjacentPane(1)).toBe(true);
    expect(get(activeEntity)).toEqual({ kind: 'session', id: left.id });
    expect(focusAdjacentPane(-1)).toBe(true);
    expect(get(activeEntity)).toEqual({ kind: 'session', id: right.id });
  });

  it('cycleIndex wraps at both ends', async () => {
    const { cycleIndex } = await fresh();
    expect(cycleIndex(0, 3, -1)).toBe(2);
    expect(cycleIndex(2, 3, 1)).toBe(0);
    expect(cycleIndex(1, 3, 1)).toBe(2);
    expect(cycleIndex(0, 0, 1)).toBe(0);
  });
});
