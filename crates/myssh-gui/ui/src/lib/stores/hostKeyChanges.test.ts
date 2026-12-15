import { beforeEach, describe, expect, it } from 'vitest';
import { get } from 'svelte/store';
import type { HostKeyChangeDto } from '$lib/bindings';
import {
  activeHostKeyDialog,
  dismissCurrentHostKeyDialog,
  invalidateHostKeyChange,
  markHostKeySettled,
  monitorHostKeyChanges,
  observeHostKeyChange,
  openHostKeyDialog,
  pruneHostKeyChangesForHosts,
  removeHostKeySource,
  resetHostKeyChanges
} from './hostKeyChanges';

function makeChange(overrides: Partial<HostKeyChangeDto> = {}): HostKeyChangeDto {
  return {
    changeId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    targetName: 'vm-a',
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
    remainingMs: 300_000,
    ...overrides
  };
}

describe('hostKeyChanges store (G03, G05, G08, G09)', () => {
  beforeEach(() => {
    resetHostKeyChanges();
  });

  it('deduplicates same changeId across terminal, sftp, and monitor without resetting entry', () => {
    const dto = makeChange();
    observeHostKeyChange(dto, { kind: 'terminal', sessionId: 1, hostName: 'vm-a' }, { autoOpen: true });
    observeHostKeyChange(dto, { kind: 'sftp', sessionId: 2, hostName: 'vm-a' }, { autoOpen: false });
    observeHostKeyChange(dto, { kind: 'monitor', hostName: 'vm-a' }, { autoOpen: false });

    const cur = get(activeHostKeyDialog);
    expect(cur?.change.changeId).toBe(dto.changeId);
    expect(cur?.sources).toHaveLength(3);
  });

  it('does not auto-reopen a dismissed changeId on background events, but reopens on explicit user click', () => {
    const dto = makeChange();
    observeHostKeyChange(dto, { kind: 'terminal', sessionId: 1, hostName: 'vm-a' }, { autoOpen: true });
    dismissCurrentHostKeyDialog();
    expect(get(activeHostKeyDialog)).toBeNull();

    // Background re-observation must NOT steal focus.
    observeHostKeyChange(dto, { kind: 'terminal', sessionId: 1, hostName: 'vm-a' }, { autoOpen: true });
    expect(get(activeHostKeyDialog)).toBeNull();

    // User clicks "Verify host key" -> opens!
    openHostKeyDialog(dto, { kind: 'terminal', sessionId: 1, hostName: 'vm-a' });
    expect(get(activeHostKeyDialog)?.change.changeId).toBe(dto.changeId);
  });

  it('closes empty dialog when last source closes and cleans up on invalidate/settle/prune', () => {
    const dto = makeChange();
    observeHostKeyChange(dto, { kind: 'terminal', sessionId: 10, hostName: 'vm-a' }, { autoOpen: true });
    removeHostKeySource({ kind: 'terminal', sessionId: 10 });
    expect(get(activeHostKeyDialog)).toBeNull();

    // Invalidation marks active dialog invalidated and clears monitor alert.
    monitorHostKeyChanges.set(new Map([['vm-a', dto]]));
    openHostKeyDialog(dto, { kind: 'monitor', hostName: 'vm-a' });
    invalidateHostKeyChange(dto.changeId!, 'conflict');
    expect(get(activeHostKeyDialog)?.invalidatedReason).toBe('conflict');
    expect(get(monitorHostKeyChanges).size).toBe(0);

    // Settlement clears dialog and prevents re-opening settled id.
    markHostKeySettled(dto.changeId!);
    expect(get(activeHostKeyDialog)).toBeNull();

    // Prune drops deleted hosts.
    const dto2 = makeChange({ changeId: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', targetName: 'gone' });
    monitorHostKeyChanges.set(new Map([['gone', dto2]]));
    pruneHostKeyChangesForHosts(new Set(['vm-a']));
    expect(get(monitorHostKeyChanges).size).toBe(0);
  });
});
