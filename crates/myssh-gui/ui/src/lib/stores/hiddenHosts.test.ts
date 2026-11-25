import { afterEach, describe, expect, it } from 'vitest';
import { get } from 'svelte/store';
import type { HostDto } from '$lib/bindings';
import { hiddenHosts } from './hiddenHosts';

const host: HostDto = {
  name: 'orb',
  hostname: '127.0.0.1',
  user: 'default',
  port: 32222,
  tags: [],
  source: 'sshConfig',
  hasKey: true,
  monitoring: 'ssh',
  localForwards: [],
  tunnelAutostart: false,
  forwardAgent: false
};

describe('hidden hosts', () => {
  afterEach(() => {
    hiddenHosts.restore(host.name);
  });

  it('stores a failed host snapshot and restores it by alias', () => {
    hiddenHosts.hide(host, 'SSH connection failed: Connection refused');
    expect(hiddenHosts.isHidden('orb')).toBe(true);
    expect(get(hiddenHosts)[0]).toMatchObject({
      name: 'orb',
      hostname: '127.0.0.1',
      source: 'sshConfig',
      failure: 'SSH connection failed: Connection refused'
    });

    hiddenHosts.restore('orb');
    expect(hiddenHosts.isHidden('orb')).toBe(false);
  });

  it('updates the snapshot when the same alias is hidden again', () => {
    hiddenHosts.hide(host, 'first failure');
    hiddenHosts.hide({ ...host, hostname: '127.0.0.2' }, 'second failure');
    expect(get(hiddenHosts)).toHaveLength(1);
    expect(get(hiddenHosts)[0]).toMatchObject({ hostname: '127.0.0.2', failure: 'second failure' });
  });
});
