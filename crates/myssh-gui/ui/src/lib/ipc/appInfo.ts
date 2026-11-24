import { getVersion } from '@tauri-apps/api/app';

// The version baked into the binary matches `myssh-tui --version`.
export const installedVersion = (): Promise<string> => getVersion();
