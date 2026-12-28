import { readLocalPreference } from '$lib/stores/localPreferences';
// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { get } from 'svelte/store';

// Same persistence shape as the sidebar collapse (./ui.test.ts): a fake Tauri store
// and a fresh module per test to reset the singleton.
const backend = { get: vi.fn(), set: vi.fn(), save: vi.fn() };
vi.mock('@tauri-apps/plugin-store', () => ({ load: vi.fn(async () => backend) }));

const LOCAL_KEY = 'myssh-dashboard-view';

async function fresh() {
  vi.resetModules();
  return (await import('./dashboardView')).dashboardView;
}

const DEFAULTS = {
  layout: 'card',
  iconSize: 45,
  groupByTag: false,
  collapsed: [],
  sort: 'custom',
  sortDir: 'asc',
  order: []
};

describe('dashboard view prefs', () => {
  beforeEach(() => {
    localStorage.clear();
    backend.get.mockReset();
    backend.set.mockReset().mockResolvedValue(undefined);
    backend.save.mockReset().mockResolvedValue(undefined);
  });

  it('starts ungrouped, unfolded, in the custom order', async () => {
    const view = await fresh();
    expect(get(view)).toEqual(DEFAULTS);
  });

  it('folds and unfolds sections', async () => {
    const view = await fresh();
    view.toggleCollapsed('prod');
    view.toggleCollapsed('');
    expect(get(view).collapsed).toEqual(['prod', '']);
    view.toggleCollapsed('prod');
    expect(get(view).collapsed).toEqual(['']);
  });

  it('a stored order switches the sort to custom', async () => {
    const view = await fresh();
    view.setSort('name');
    expect(get(view).sort).toBe('name');
    view.setOrder(['db', 'web']);
    expect(get(view)).toMatchObject({ sort: 'custom', order: ['db', 'web'] });
  });

  it('mirrors changes to localStorage and initialises from it', async () => {
    const view = await fresh();
    view.setLayout('icon');
    view.setIconSize(80);
    view.toggleGroupByTag();
    view.toggleCollapsed('db');
    view.setOrder(['web', 'db']);
    view.setSort('status');
    const saved = {
      layout: 'icon',
      iconSize: 80,
      groupByTag: true,
      collapsed: ['db'],
      sort: 'status',
      sortDir: 'asc',
      order: ['web', 'db']
    };
    expect(JSON.parse(readLocalPreference(LOCAL_KEY) ?? '{}')).toEqual(saved);
    const reloaded = await fresh();
    expect(get(reloaded)).toEqual(saved);
  });

  it('clamps icon size and toggles column sort direction', async () => {
    const view = await fresh();
    view.setIconSize(-10);
    expect(get(view).iconSize).toBe(0);
    view.setIconSize(150.6);
    expect(get(view).iconSize).toBe(100);
    view.toggleColumnSort('latency');
    expect(get(view)).toMatchObject({ sort: 'latency', sortDir: 'asc' });
    view.toggleColumnSort('latency');
    expect(get(view)).toMatchObject({ sort: 'latency', sortDir: 'desc' });
    view.toggleColumnSort('os');
    expect(get(view)).toMatchObject({ sort: 'os', sortDir: 'asc' });
  });

  it('survives a corrupt mirror', async () => {
    localStorage.setItem(LOCAL_KEY, '{not json');
    const view = await fresh();
    expect(get(view)).toEqual(DEFAULTS);
  });

  it('writes the canonical tauri-plugin-store on a user change', async () => {
    const view = await fresh();
    view.toggleGroupByTag();
    await vi.waitFor(() => {
      expect(backend.set).toHaveBeenCalledWith('dashboardView', { ...DEFAULTS, groupByTag: true });
      expect(backend.save).toHaveBeenCalled();
    });
  });

  it('hydrate applies the stored value and refreshes the mirror', async () => {
    const saved = {
      layout: 'list',
      iconSize: 60,
      groupByTag: true,
      collapsed: ['web'],
      sort: 'name',
      sortDir: 'desc',
      order: ['b', 'a']
    };
    backend.get.mockResolvedValue(saved);
    const view = await fresh();
    await view.hydrate();
    expect(get(view)).toEqual(saved);
    expect(JSON.parse(readLocalPreference(LOCAL_KEY) ?? '{}')).toEqual(saved);
  });

  it('hydrate keeps backward compatibility with legacy persisted values', async () => {
    backend.get.mockResolvedValue({ groupByTag: true, collapsed: ['web'], sort: 'name', order: ['b', 'a'] });
    const view = await fresh();
    await view.hydrate();
    expect(get(view)).toEqual({
      ...DEFAULTS,
      groupByTag: true,
      collapsed: ['web'],
      sort: 'name',
      order: ['b', 'a']
    });
  });

  it('hydrate does not clobber a fresh user change', async () => {
    backend.get.mockResolvedValue({ groupByTag: false, collapsed: ['web'], sort: 'name' });
    const view = await fresh();
    view.toggleGroupByTag(); // user acts before hydrate resolves
    await view.hydrate();
    expect(get(view)).toEqual({ ...DEFAULTS, groupByTag: true });
  });

  it('hydrate falls back per field for invalid values', async () => {
    backend.get.mockResolvedValue({
      layout: 'columns',
      iconSize: 'big',
      groupByTag: 'yes',
      collapsed: ['db', 1, 'db', null],
      sort: 'cpu',
      sortDir: 'sideways',
      order: 'web'
    });
    const view = await fresh();
    await view.hydrate();
    expect(get(view)).toEqual({ ...DEFAULTS, collapsed: ['db'] });
  });
});
