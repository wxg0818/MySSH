/** Read a MySSH preference, falling back to the key written by earlier builds. */
export function readLocalPreference(key: string): string | null {
  return localStorage.getItem(key) ?? localStorage.getItem(key.replace(/^myssh-/, 'omnyssh-'));
}
