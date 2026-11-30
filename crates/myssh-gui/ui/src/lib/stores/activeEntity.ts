import { writable } from 'svelte/store';

// The one entity Content shows (tech-gui.md §2, §3.5): a selector screen, terminal
// home, or one session, never both. This store is the sole writer of "what's active", so the
// exactly-one-active invariant holds by construction — a new active value replaces
// the previous one whatever its kind. Switching selectors deactivates any session;
// activating a session deactivates the selectors.
export type ActiveEntity =
  | { kind: 'dashboard' }
  | { kind: 'terminalHome' }
  | { kind: 'snippets' }
  | { kind: 'hidden' }
  | { kind: 'settings' }
  | { kind: 'session'; id: number };

function createActiveEntity() {
  const { subscribe, set } = writable<ActiveEntity>({ kind: 'dashboard' });
  return {
    subscribe,
    selectDashboard: () => set({ kind: 'dashboard' }),
    selectTerminalHome: () => set({ kind: 'terminalHome' }),
    selectSnippets: () => set({ kind: 'snippets' }),
    selectHidden: () => set({ kind: 'hidden' }),
    selectSettings: () => set({ kind: 'settings' }),
    activateSession: (id: number) => set({ kind: 'session', id })
  };
}

export const activeEntity = createActiveEntity();
