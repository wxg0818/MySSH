import { get } from 'svelte/store';
import { activeEntity } from './activeEntity';
import { sessions, type Session, type SessionKind } from './sessions';

// Composed navigation actions that keep the sessions list and the active entity in
// step (tech-gui.md §2). A spawn appends a session and makes it active (both spawn
// paths do this); closing the active session falls back to the Dashboard so Content
// is never left pointing at a closed tab.
export function spawnSession(kind: SessionKind, hostName: string): Session {
  const session = sessions.spawn(kind, hostName);
  if (kind === 'terminal') {
    const sftp = sessions.spawn('sftp', hostName);
    sessions.link(session.id, sftp.id);
  }
  activeEntity.activateSession(session.id);
  return session;
}

export function closeSession(id: number): void {
  const active = get(activeEntity);
  const target = get(sessions).find((session) => session.id === id);
  if (active.kind === 'session' && active.id === id) {
    activeEntity.selectDashboard();
  }
  sessions.close(id);
  // Closing a terminal also closes its automatically paired SFTP connection. Closing
  // the SFTP row alone leaves the terminal usable and simply removes the side panel.
  if (target?.kind === 'terminal' && target.pairedTo != null) {
    sessions.close(target.pairedTo);
  }
}
