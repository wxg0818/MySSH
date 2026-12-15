import { beforeEach, describe, expect, it } from 'vitest';
import { get } from 'svelte/store';
import type { HostKeyChangeDto } from '$lib/bindings';
import { activeEntity } from './activeEntity';
import { paneLayouts, listLeaves } from './paneLayout';
import { sessions } from './sessions';
import {
  captureHostKeyReconnectSnapshot,
  executeHostKeyReconnects,
  planHostKeyReconnects,
  resetHostKeyReconnectTracking,
  spawnSession,
  splitSession
} from './navigation';

function makeHostKey(changeId: string, targetName = 'vm-a'): HostKeyChangeDto {
  return {
    changeId,
    targetName,
    host: '192.0.2.10',
    port: 22,
    isJump: false,
    hopIndex: 0,
    keyType: 'RSA',
    newFingerprint: 'SHA256:47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU',
    savedKeys: [
      { keyType: 'RSA', fingerprint: 'SHA256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' }
    ],
    oldFingerprint: 'SHA256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
    file: '/home/test/.ssh/known_hosts',
    writeFile: '/home/test/.ssh/known_hosts',
    legacy: false,
    verifyCommand: 'ssh-keygen -lf /etc/ssh/ssh_host_rsa_key.pub',
    action: 'replace',
    reason: null,
    remainingMs: 300_000
  };
}

describe('host key targeted reconnects (G02, G03, G04)', () => {
  beforeEach(() => {
    for (const s of [...get(sessions)]) sessions.close(s.id);
    for (const k of [...get(paneLayouts).keys()]) paneLayouts.removeGroup(k);
    activeEntity.selectDashboard();
    resetHostKeyReconnectTracking();
  });

  it('preserves a healthy paired SFTP when reconnecting a failed terminal', () => {
    const term = spawnSession('terminal', 'vm-a');
    const pairedSftpId = get(sessions).find((s) => s.id === term.id)!.pairedTo!;
    const hk = makeHostKey('11111111111111111111111111111111');

    sessions.setConnectProgress(term.id, 'failed', 'Host key changed', hk);
    sessions.setStatus(pairedSftpId, 'connected');

    const snapshot = captureHostKeyReconnectSnapshot(hk.changeId!, [
      { kind: 'terminal', sessionId: term.id, hostName: 'vm-a' }
    ]);
    const actions = executeHostKeyReconnects(snapshot, {
      changeId: hk.changeId!,
      outcome: 'applied',
      backupPath: null,
      retryTargets: ['vm-a']
    });

    expect(actions).toEqual([
      { kind: 'terminalPreservePair', sessionId: term.id, hostName: 'vm-a', pairedSftpId }
    ]);

    const live = get(sessions);
    // Healthy SFTP kept its exact id and was re-linked to the fresh terminal.
    const sftpSession = live.find((s) => s.id === pairedSftpId);
    expect(sftpSession?.status).toBe('connected');
    expect(sftpSession?.pairedTo).toBeDefined();
    expect(sftpSession?.pairedTo).not.toBe(term.id);
    // No duplicate SFTP was spawned.
    expect(live.filter((s) => s.kind === 'sftp')).toHaveLength(1);
    expect(live.filter((s) => s.kind === 'terminal')).toHaveLength(1);
  });

  it('retries standalone or paired SFTP in place via sftpRetryVersion without changing its id', () => {
    const standalone = sessions.spawn('sftp', 'vm-a');
    const hk = makeHostKey('22222222222222222222222222222222');
    sessions.setHostKey(standalone.id, hk);
    sessions.setStatus(standalone.id, 'failed');

    const snapshot = captureHostKeyReconnectSnapshot(hk.changeId!, [
      { kind: 'sftp', sessionId: standalone.id, hostName: 'vm-a' }
    ]);
    executeHostKeyReconnects(snapshot, {
      changeId: hk.changeId!,
      outcome: 'applied',
      backupPath: null,
      retryTargets: ['vm-a']
    });

    const updated = get(sessions).find((s) => s.id === standalone.id);
    expect(updated?.sftpRetryVersion).toBe(1);
    expect(updated?.status).toBe('connecting');
    expect(updated?.hostKey).toBeUndefined();
  });

  it('preserves split-pane layout, ordinal, and sibling panes when replacing a failed split leaf', () => {
    const left = spawnSession('terminal', 'vm-a');
    const leftPairedId = get(sessions).find((s) => s.id === left.id)!.pairedTo!;
    const rightId = splitSession(left.id, 'row', { kind: 'host', hostName: 'vm-b' })!;
    sessions.setStatus(rightId, 'connected');

    const hk = makeHostKey('33333333333333333333333333333333');
    sessions.setConnectProgress(left.id, 'failed', 'Host key changed', hk);
    // Pair SFTP also failed with same changeId -> recreated together once.
    sessions.setHostKey(leftPairedId, hk);
    sessions.setStatus(leftPairedId, 'failed');

    // User switched focus to rightId while waiting.
    activeEntity.activateSession(rightId);

    const snapshot = captureHostKeyReconnectSnapshot(hk.changeId!, [
      { kind: 'terminal', sessionId: left.id, hostName: 'vm-a' },
      { kind: 'sftp', sessionId: leftPairedId, hostName: 'vm-a' }
    ]);
    executeHostKeyReconnects(snapshot, {
      changeId: hk.changeId!,
      outcome: 'applied',
      backupPath: null,
      retryTargets: ['vm-a']
    });

    // Split group still has 2 leaves and rightId stays connected & focused!
    const layouts = [...get(paneLayouts).values()];
    expect(layouts).toHaveLength(1);
    const leaves = listLeaves(layouts[0].root);
    expect(leaves).toHaveLength(2);
    expect(leaves.some((l) => l.sessionId === rightId)).toBe(true);
    expect(get(activeEntity)).toEqual({ kind: 'session', id: rightId });

    // Re-running executeHostKeyReconnects for the same changeId is a no-op!
    const again = executeHostKeyReconnects(snapshot, {
      changeId: hk.changeId!,
      outcome: 'applied',
      backupPath: null,
      retryTargets: ['vm-a']
    });
    expect(again).toEqual([]);
  });

  it('skips sessions whose hostName is not in retryTargets or opened after submit', () => {
    const t1 = spawnSession('terminal', 'vm-a');
    const hk = makeHostKey('44444444444444444444444444444444');
    sessions.setConnectProgress(t1.id, 'failed', 'Host key changed', hk);
    const snap = captureHostKeyReconnectSnapshot(hk.changeId!, [
      { kind: 'terminal', sessionId: t1.id, hostName: 'vm-a' }
    ]);
    expect(planHostKeyReconnects(snap, [], get(sessions))).toEqual([]);
  });
});
