import { describe, expect, it } from 'vitest';
import { get } from 'svelte/store';
import { connectedTerminalCount, nextOrdinal, sessions, sessionLabel, sessionTitle, sessionStatusDot, type Session } from './sessions';

// The sessions list backs the sidebar rows and the terminal layer (tech-gui.md §2,
// §3.1). Ids are monotonic (never reused) and each session carries the backend
// `termId` once `terminal_open` resolves; status drives the row dot.
describe('sessions store', () => {
  it('spawns with connecting status and a fresh monotonic id', () => {
    const a = sessions.spawn('terminal', 'web-1');
    const b = sessions.spawn('sftp', 'db-1');
    expect(b.id).toBeGreaterThan(a.id);
    expect(a.status).toBe('connecting');
    expect(a.termId).toBeUndefined();
    sessions.close(a.id);
    sessions.close(b.id);
  });

  it('records the backend termId and updates status without touching other rows', () => {
    const a = sessions.spawn('terminal', 'web-1');
    const b = sessions.spawn('terminal', 'db-1');

    sessions.setTermId(a.id, 99);
    sessions.setStatus(a.id, 'connected');

    const list = get(sessions);
    const rowA = list.find((s) => s.id === a.id);
    const rowB = list.find((s) => s.id === b.id);
    expect(rowA).toMatchObject({ termId: 99, status: 'connected' });
    // Sibling untouched — a per-id update must not bleed across rows.
    expect(rowB?.termId).toBeUndefined();
    expect(rowB?.status).toBe('connecting');

    sessions.close(a.id);
    sessions.close(b.id);
  });

  it('closing removes only the target', () => {
    const a = sessions.spawn('terminal', 'web-1');
    const b = sessions.spawn('terminal', 'db-1');
    sessions.close(a.id);
    const ids = get(sessions).map((s) => s.id);
    expect(ids).toContain(b.id);
    expect(ids).not.toContain(a.id);
    sessions.close(b.id);
  });

  it('shows the host name alone but keeps the type in the accessible title', () => {
    const s = sessions.spawn('terminal', 'web-1');
    // Visible label drops the type (the row icon carries it); the title retains it.
    expect(sessionLabel(s)).toBe('web-1');
    expect(sessionTitle(s)).toBe('web-1 · terminal');
    expect(sessionStatusDot.connected).toBe('ok');
    expect(sessionStatusDot.failed).toBe('crit');
    expect(sessionStatusDot.connecting).toBe('unknown');
    // An ended session reads like an offline host, not like a failure.
    expect(sessionStatusDot.closed).toBe('off');
    sessions.close(s.id);
  });

  it('holds a pending input until it is cleared, and an unchanged one keeps the row', () => {
    const a = sessions.spawn('terminal', 'web-1');
    sessions.setPendingInput(a.id, 'docker logs -f web');
    const row = get(sessions).find((s) => s.id === a.id);
    expect(row?.pendingInput).toBe('docker logs -f web');
    sessions.setPendingInput(a.id, 'docker logs -f web');
    expect(get(sessions).find((s) => s.id === a.id)).toBe(row);
    sessions.setPendingInput(a.id, undefined);
    expect(get(sessions).find((s) => s.id === a.id)?.pendingInput).toBeUndefined();
    sessions.close(a.id);
  });

  it('labels a second same-host session with its number, in the title too', () => {
    expect(sessionLabel({ hostName: 'web-1', ordinal: 1 })).toBe('web-1');
    expect(sessionLabel({ hostName: 'web-1', ordinal: 2 })).toBe('web-1 #2');
    const row = { id: 1, kind: 'terminal', hostName: 'web-1', status: 'connected', connectLogs: [], ordinal: 3 } as Session;
    expect(sessionTitle(row)).toBe('web-1 #3 · terminal');
  });

  it('numbers per kind and host, filling the smallest gap', () => {
    const row = (kind: Session['kind'], hostName: string, ordinal: number) =>
      ({ id: ordinal, kind, hostName, status: 'connected', connectLogs: [], ordinal }) as Session;
    expect(nextOrdinal([], 'terminal', 'web-1')).toBe(1);
    expect(nextOrdinal([row('terminal', 'web-1', 1), row('terminal', 'web-1', 3)], 'terminal', 'web-1')).toBe(2);
    expect(nextOrdinal([row('sftp', 'web-1', 1), row('terminal', 'db-1', 1)], 'terminal', 'web-1')).toBe(1);
  });

  it('counts only connected terminal sessions for the sidebar badge', () => {
    const row = (kind: Session['kind'], status: Session['status']) =>
      ({ id: Math.random(), kind, hostName: 'h', status, connectLogs: [], ordinal: 1 }) as Session;
    expect(
      connectedTerminalCount([
        row('terminal', 'connected'),
        row('terminal', 'connected'),
        row('terminal', 'connecting'),
        row('terminal', 'failed'),
        row('terminal', 'closed'),
        row('sftp', 'connected')
      ])
    ).toBe(2);
  });
});
