// Enhanced password / passphrase / OTP / PIN prompt detection for terminal sync
// protection (M1). Covers both English and Chinese interactive auth prompts.

const SENSITIVE_PROMPT_RE =
  /(?:^|[\r\n])[^\r\n]{0,160}(?:password|passphrase|pass\s*code|verification\s*code|auth(?:entication)?\s*code|otp|one[- ]time\s*(?:password|code)|enter\s+pin|pin\s*code|new\s+password|retype\s+(?:new\s+)?password|current\s+password|密码|口令|验证码)\s*[:：]\s*$/i;

/** Returns true when the cleaned terminal output tail ends with an interactive
 *  password / passphrase / OTP / PIN prompt. */
export function isSensitivePrompt(cleanOutputTail: string): boolean {
  if (!cleanOutputTail) return false;
  return SENSITIVE_PROMPT_RE.test(cleanOutputTail);
}

// Common interactive shell prompts (including basename-only CentOS/RHEL `[user@host dir]$ `,
// macOS zsh `user@host dir % `, `sh-5.1# `, Oh-My-Zsh/Starship `➜` / `❯`, etc.).
const SHELL_PROMPT_RE =
  /(?:^|\s)(?:(?:\[[^\s@]+@[^\s\]]+[^\]]*\]|[^\s@]+@[^\s:]+:[^\s#$%>❯]*|[a-z0-9._-]+-\d+(?:\.\d+)*)\s*[#$%>❯]|[➜❯λ]\s*)$/;

/** Returns true when the last cleaned output line looks like an interactive shell prompt
 *  (and not a password prompt). Used to clear sensitive-prompt protection on shells whose
 *  PS1 does not include an explicit absolute/`~` path. */
export function looksLikeShellPrompt(cleanLine: string): boolean {
  const line = cleanLine.trimEnd();
  if (!line || line.length > 240) return false;
  if (isSensitivePrompt(line)) return false;
  return SHELL_PROMPT_RE.test(line);
}
