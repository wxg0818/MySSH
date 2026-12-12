import { writable } from 'svelte/store';
import type { HostGroupDto } from '$lib/bindings';

/** The dashboard host groups, in their saved order. Loaded and kept current by the
 *  main page (it owns create/edit/delete); the host picker reads it to offer a
 *  whole group at once. */
export const hostGroups = writable<HostGroupDto[]>([]);
