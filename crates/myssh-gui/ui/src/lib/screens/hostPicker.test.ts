import { describe, expect, it } from 'vitest';
import type { HostDto, HostGroupDto } from '$lib/bindings';
import { groupClick, groupEntries, groupNameOf, groupState, pickedCount, visibleHosts } from './hostPicker';

const host = (name: string, groupId?: string): HostDto => ({
  name,
  hostname: `${name}.example.com`,
  user: 'root',
  port: 22,
  tags: [],
  ...(groupId ? { groupId } : {}),
  source: 'manual',
  hasKey: false,
  monitoring: 'ssh',
  localForwards: [],
  tunnelAutostart: false,
  forwardAgent: false
});

const GROUPS: HostGroupDto[] = [
  { id: 'gf', name: '高防', icon: 'shield', color: 'red' },
  { id: 'zg', name: '资管', icon: 'folder', color: 'blue' },
  { id: 'empty', name: '空组', icon: 'folder', color: 'slate' }
];
const HOSTS = [host('zg-1', 'zg'), host('gf-1', 'gf'), host('zg-2', 'zg'), host('jump'), host('lost', 'gone')];
const names = (list: HostDto[]) => list.map((h) => h.name);

describe('host picker group tabs', () => {
  it('lists only groups with hosts, in their saved order, and no ungrouped tab', () => {
    expect(groupEntries(HOSTS, GROUPS).map((e) => [e.id, e.members])).toEqual([
      ['gf', ['gf-1']],
      ['zg', ['zg-1', 'zg-2']]
    ]);
  });

  it('shows every host under all hosts, and only a group’s under its tab', () => {
    expect(names(visibleHosts(HOSTS, GROUPS, 'all', ''))).toEqual(['zg-1', 'gf-1', 'zg-2', 'jump', 'lost']);
    expect(names(visibleHosts(HOSTS, GROUPS, 'zg', ''))).toEqual(['zg-1', 'zg-2']);
  });

  it('searches within the current tab, group names included', () => {
    expect(names(visibleHosts(HOSTS, GROUPS, 'all', '资管'))).toEqual(['zg-1', 'zg-2']);
    expect(names(visibleHosts(HOSTS, GROUPS, 'zg', 'zg-2'))).toEqual(['zg-2']);
    expect(names(visibleHosts(HOSTS, GROUPS, 'gf', 'zg'))).toEqual([]);
    expect(names(visibleHosts(HOSTS, GROUPS, 'all', '未分组'))).toEqual([]);
  });

  it('reads a group as none, mixed or full', () => {
    const members = ['zg-1', 'zg-2'];
    expect(groupState(members, new Set())).toBe('none');
    expect(groupState(members, new Set(['zg-2', 'other']))).toBe('mixed');
    expect(groupState(members, new Set(members))).toBe('full');
    expect(pickedCount(members, new Set(['zg-2']))).toBe(1);
  });

  it('switching to a group fills it; the current full group clears on a click', () => {
    const members = ['zg-1', 'zg-2'];
    expect(groupClick(members, new Set(), false)).toEqual({ kind: 'add', names: members });
    expect(groupClick(members, new Set(['zg-1']), true)).toEqual({ kind: 'add', names: ['zg-2'] });
    expect(groupClick(members, new Set(members), true)).toEqual({ kind: 'remove', names: members });
    // A full group switched to from another tab stays selected.
    expect(groupClick(members, new Set(members), false)).toEqual({ kind: 'add', names: [] });
  });

  it('names a host’s group for the search', () => {
    expect(groupNameOf(HOSTS[0], GROUPS)).toBe('资管');
    expect(groupNameOf(HOSTS[3], GROUPS)).toBeUndefined();
    expect(groupNameOf(HOSTS[4], GROUPS)).toBeUndefined();
  });
});
