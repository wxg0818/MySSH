// Pure logic of the host picker's group tabs (2026-12-11). The picker opens on
// "all hosts"; each dashboard group that has hosts is a tab beside it. Switching
// to a group lists only its hosts and selects them all; clicking the current tab
// again when the whole group is selected clears it. Hosts stay removable one by
// one, which leaves the group's tab partly selected. Hosts in no group are listed
// under "all hosts" only — there is no "ungrouped" tab.

import type { HostDto, HostGroupDto } from '$lib/bindings';

export interface GroupEntry {
  id: string;
  group: HostGroupDto;
  /** Host names, in host-list order. */
  members: string[];
}

export type GroupState = 'none' | 'mixed' | 'full';

/** What the list shows: every host, or one group's. */
export type PickerView = 'all' | string;

/** The groups that have hosts among `choices`, in the groups' saved order. */
export function groupEntries(choices: readonly HostDto[], groups: readonly HostGroupDto[]): GroupEntry[] {
  return groups
    .map((group) => ({
      id: group.id,
      group,
      members: choices.filter((h) => h.groupId === group.id).map((h) => h.name)
    }))
    .filter((e) => e.members.length > 0);
}

export function groupState(members: readonly string[], selected: ReadonlySet<string>): GroupState {
  const picked = pickedCount(members, selected);
  if (picked === 0) return 'none';
  return picked === members.length ? 'full' : 'mixed';
}

export function pickedCount(members: readonly string[], selected: ReadonlySet<string>): number {
  return members.filter((m) => selected.has(m)).length;
}

/** What a click on a group's tab does to the selection: on the tab already shown
 *  with the whole group selected, clear it; otherwise add the group's hosts not
 *  yet selected (none, if it is already full). */
export function groupClick(
  members: readonly string[],
  selected: ReadonlySet<string>,
  current: boolean
): { kind: 'add' | 'remove'; names: string[] } {
  if (current && groupState(members, selected) === 'full') return { kind: 'remove', names: [...members] };
  return { kind: 'add', names: members.filter((m) => !selected.has(m)) };
}

/** The name of the group a host is in, if any, for the search to match on. */
export function groupNameOf(host: HostDto, groups: readonly HostGroupDto[]): string | undefined {
  return host.groupId ? groups.find((g) => g.id === host.groupId)?.name : undefined;
}

/** The hosts the list shows: those of `view` (every host under "all", whatever
 *  group they are in, or none), narrowed by a case-insensitive match on name,
 *  address, tag or group name. Order is preserved. */
export function visibleHosts(
  choices: readonly HostDto[],
  groups: readonly HostGroupDto[],
  view: PickerView,
  query: string
): HostDto[] {
  const q = query.trim().toLowerCase();
  return choices.filter(
    (h) =>
      (view === 'all' || h.groupId === view) &&
      (!q ||
        h.name.toLowerCase().includes(q) ||
        h.hostname.toLowerCase().includes(q) ||
        h.tags.some((t) => t.toLowerCase().includes(q)) ||
        (groupNameOf(h, groups)?.toLowerCase().includes(q) ?? false))
  );
}
