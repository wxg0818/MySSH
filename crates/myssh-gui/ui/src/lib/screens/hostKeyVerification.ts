// Pure host-key fingerprint validation, formatting, and localized error copy.
// Mirrors the backend rules in `crates/myssh-core/src/ssh/host_key_change.rs`
// so instant UI feedback and backend enforcement stay in sync.

import type {
  HostKeyChangeDto,
  HostKeyInvalidatedReasonDto,
  HostKeyReasonDto,
  HostKeyUpdateErrorCodeDto
} from '$lib/bindings';
import { displayHostname } from '$lib/stores/streamer';

export const MAX_VERIFICATION_TEXT_BYTES = 4096;

export type VerificationStatus =
  | { kind: 'empty' }
  | { kind: 'matched' }
  | { kind: 'mismatch' }
  | { kind: 'invalid' };

// Base64url / standard Base64 without padding for a 32-byte SHA-256 digest is
// 43 characters of [A-Za-z0-9+/] (optionally 1 trailing '=').
const SHA256_TOKEN_RE = /^SHA256:[A-Za-z0-9+/]{43}=?$/;

function trailingTypeMatches(pastedType: string, expectedKeyType: string): boolean {
  const pasted = pastedType.trim().toUpperCase();
  const expected = expectedKeyType.trim().toUpperCase();
  if (pasted === expected) return true;
  if (pasted === 'ECDSA' && expected.startsWith('ECDSA')) return true;
  return false;
}

/**
 * Validates pasted verification text (either a single `SHA256:...` token or one
 * line of `ssh-keygen -lf` output) against `expectedFingerprint` and
 * `expectedKeyType`.
 */
export function evaluateVerificationText(
  text: string,
  expectedFingerprint: string,
  expectedKeyType: string
): VerificationStatus {
  if (new TextEncoder().encode(text).length > MAX_VERIFICATION_TEXT_BYTES) {
    return { kind: 'invalid' };
  }
  const trimmed = text.trim();
  if (!trimmed) return { kind: 'empty' };
  if (trimmed.includes('\n') || trimmed.includes('\r')) {
    return { kind: 'invalid' };
  }

  const tokens = trimmed.split(/\s+/);
  let fpToken: string;

  if (tokens.length === 1) {
    fpToken = tokens[0];
  } else {
    // Full `ssh-keygen -lf` line: `<bits> SHA256:<digest> [comment...] [(TYPE)]`
    const bits = tokens[0];
    if (!/^\d+$/.test(bits) || Number(bits) <= 0) {
      return { kind: 'invalid' };
    }
    const extraFp = tokens.slice(2).some((t) => {
      const upper = t.toUpperCase();
      return upper.startsWith('SHA256:') || upper.startsWith('SHA512:') || upper.startsWith('MD5:');
    });
    if (extraFp) {
      return { kind: 'invalid' };
    }
    if (tokens.length >= 3) {
      const last = tokens[tokens.length - 1];
      if (last.startsWith('(') && last.endsWith(')')) {
        const inner = last.slice(1, -1);
        if (!trailingTypeMatches(inner, expectedKeyType)) {
          return { kind: 'mismatch' };
        }
      }
    }
    fpToken = tokens[1];
  }

  if (!SHA256_TOKEN_RE.test(fpToken)) {
    return { kind: 'invalid' };
  }

  // Strip optional trailing '=' before exact case-sensitive comparison.
  const normPasted = fpToken.replace(/=+$/, '');
  const normExpected = expectedFingerprint.replace(/=+$/, '');
  return normPasted === normExpected ? { kind: 'matched' } : { kind: 'mismatch' };
}

/** Whether the primary "Update key and reconnect" submit button may be enabled. */
export function canSubmitHostKeyUpdate(params: {
  action: HostKeyChangeDto['action'];
  changeId: string | null;
  expired: boolean;
  invalidated: boolean;
  streamerMode: boolean;
  busy: boolean;
  manualConfirmed: boolean;
  verificationText: string;
  expectedFingerprint: string;
  expectedKeyType: string;
}): boolean {
  if (
    params.action === 'reviewOnly' ||
    !params.changeId ||
    params.expired ||
    params.invalidated ||
    params.streamerMode ||
    params.busy
  ) {
    return false;
  }
  const status = evaluateVerificationText(
    params.verificationText,
    params.expectedFingerprint,
    params.expectedKeyType
  );
  if (status.kind === 'empty') {
    return params.manualConfirmed;
  }
  return status.kind === 'matched';
}

/** Formats `host:port`, wrapping IPv6 addresses in brackets and applying streamer masking. */
export function formatEndpointAddress(host: string, port: number, streamerOn: boolean): string {
  const shown = displayHostname(host, streamerOn);
  const needsBrackets = shown.includes(':') && !shown.startsWith('[');
  return needsBrackets ? `[${shown}]:${port}` : `${shown}:${port}`;
}

export function localizedReason(
  reason: HostKeyReasonDto | HostKeyInvalidatedReasonDto | null | undefined,
  zh: boolean
): string {
  switch (reason) {
    case 'differentType':
      return zh
        ? '服务器提供了不同类型的主机密钥，请核实后手动处理，避免误删旧算法记录。'
        : 'The server offered a different host key type. Verify manually rather than removing the saved algorithm automatically.';
    case 'multipleKeys':
      return zh
        ? '有多条同类型记录，无法确定应替换哪一条，请手动检查 known_hosts。'
        : 'Multiple keys of the same type are saved for this host; cannot determine which one to replace.';
    case 'protected':
      return zh
        ? '命中的记录受保护（通配符、否定模式、符号链接或权限受限），无法自动改写。'
        : 'The matching known_hosts record or file is protected (wildcard, symlink, or permissions) and cannot be edited automatically.';
    case 'legacyMultiple':
      return zh
        ? 'Windows 旧版 known_hosts 中存在多条记录，请手动迁移到标准 ~/.ssh/known_hosts。'
        : 'Multiple keys exist in the legacy Windows known_hosts file. Migrate manually to ~/.ssh/known_hosts.';
    case 'conflict':
      return zh
        ? '同一服务器在短时间内返回了多把不同的新公钥，已禁用自动替换，请排查网络环境。'
        : 'Conflicting new host keys were observed for this endpoint. Automatic replacement is disabled.';
    case 'capacity':
      return zh
        ? '待核验的主机密钥数量已达上限，请关闭其他核验或稍后重新检测。'
        : 'Too many pending host key verifications are active. Close others or re-check shortly.';
    case 'routeChanged':
      return zh
        ? '主机配置或跳板机路由已变更，本次核验已失效，请重新检测。'
        : 'Host configuration or ProxyJump route changed. This verification is no longer valid; please re-check.';
    case 'expired':
      return zh
        ? '本次核验已超时失效，请点击「重新检测」重新获取服务器指纹。'
        : 'This verification request has expired. Click Re-check to fetch the server fingerprint again.';
    case 'stale':
      return zh
        ? '本地 known_hosts 记录已发生变化，请点击「重新检测」重新核对。'
        : 'The local known_hosts record changed externally. Click Re-check to verify again.';
    default:
      return zh
        ? '当前变更仅支持查看，无法自动更新。'
        : 'This host key change is view-only and cannot be updated automatically.';
  }
}

export function localizedUpdateError(
  code: HostKeyUpdateErrorCodeDto | 'transport',
  zh: boolean,
  backupPath?: string | null
): string {
  switch (code) {
    case 'expired':
      return localizedReason('expired', zh);
    case 'stale':
      return localizedReason('stale', zh);
    case 'conflict':
      return localizedReason('conflict', zh);
    case 'routeChanged':
      return localizedReason('routeChanged', zh);
    case 'protected':
      return localizedReason('protected', zh);
    case 'invalidConfirmation':
      return zh
        ? '请先勾选已通过可信渠道核对，或粘贴有效的 SHA256 指纹。'
        : 'Confirm manual verification or paste a valid SHA256 fingerprint.';
    case 'fingerprintMismatch':
      return zh
        ? '指纹不一致，请确认连接地址或联系管理员。'
        : 'Fingerprint mismatch. Verify the server address or contact your administrator.';
    case 'busy':
      return zh
        ? '另一个 known_hosts 更新正在进行，请稍后重试。'
        : 'Another known_hosts update is in progress. Please try again.';
    case 'readFailed':
      return zh
        ? '读取 known_hosts 文件失败，请检查文件权限后重试。'
        : 'Failed to read known_hosts. Check file permissions and try again.';
    case 'backupFailed':
      return zh
        ? '创建 known_hosts 备份失败，原文件未被修改。'
        : 'Failed to back up known_hosts. The original file was not modified.';
    case 'writeFailed':
      return zh
        ? '保存新的主机密钥失败，原文件未被修改，可稍后重试。'
        : 'Failed to save the new host key. The original file was not modified.';
    case 'commitUncertain':
      return zh
        ? backupPath
          ? `密钥写入结果待核对，已保留备份（${backupPath}）。请点击「重新检测」确认当前状态。`
          : '密钥写入结果待核对，请点击「重新检测」确认当前状态。'
        : backupPath
          ? `Commit outcome could not be verified. Backup kept at ${backupPath}. Click Re-check to confirm.`
          : 'Commit outcome could not be verified. Click Re-check to confirm.';
    case 'transport':
      return zh ? '未收到保存结果，请重新检测。' : 'No save result received; please re-check.';
  }
}
