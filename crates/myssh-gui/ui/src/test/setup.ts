const memory = new Map<string, string>();
let hasStorage = false;
try { hasStorage = typeof globalThis.localStorage !== 'undefined'; } catch {}
if (hasStorage === false) {
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => memory.get(key) ?? null,
      setItem: (key: string, value: string) => memory.set(key, String(value)),
      removeItem: (key: string) => memory.delete(key),
      clear: () => memory.clear(),
      key: (index: number) => Array.from(memory.keys())[index] ?? null,
      get length() { return memory.size; },
    },
  });
}
