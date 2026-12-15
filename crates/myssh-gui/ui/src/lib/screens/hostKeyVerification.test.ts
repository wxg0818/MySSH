import { describe, expect, it } from 'vitest';
import {
  canSubmitHostKeyUpdate,
  evaluateVerificationText,
  formatEndpointAddress
} from './hostKeyVerification';

const FP_B = 'SHA256:47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU';
const FP_OTHER = 'SHA256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

describe('hostKeyVerification (G07, G08)', () => {
  it('accepts exact SHA256 fingerprint and single-line ssh-keygen -lf output', () => {
    expect(evaluateVerificationText(FP_B, FP_B, 'RSA')).toEqual({ kind: 'matched' });
    expect(
      evaluateVerificationText(`  3072 ${FP_B} root@vm-a (RSA)  `, FP_B, 'RSA')
    ).toEqual({ kind: 'matched' });
    // ECDSA curve matches `(ECDSA)` in ssh-keygen -lf output.
    expect(
      evaluateVerificationText(`256 ${FP_B} root@vm-a (ECDSA)`, FP_B, 'ECDSA P-256')
    ).toEqual({ kind: 'matched' });
  });

  it('rejects wrong type, mismatch, case change, multi-line, multi-fp, MD5, and bad base64', () => {
    expect(
      evaluateVerificationText(`3072 ${FP_B} root@vm-a (ED25519)`, FP_B, 'RSA')
    ).toEqual({ kind: 'mismatch' });
    expect(evaluateVerificationText(FP_OTHER, FP_B, 'RSA')).toEqual({ kind: 'mismatch' });
    // Case-sensitive base64: flipping case of one char breaks match.
    const flipped = FP_B.slice(0, 7) + FP_B.slice(7).toLowerCase();
    expect(evaluateVerificationText(flipped, FP_B, 'RSA')).toEqual({ kind: 'mismatch' });
    expect(evaluateVerificationText(`${FP_B}\n${FP_B}`, FP_B, 'RSA')).toEqual({
      kind: 'invalid'
    });
    expect(evaluateVerificationText(`3072 ${FP_B} ${FP_OTHER} (RSA)`, FP_B, 'RSA')).toEqual({
      kind: 'invalid'
    });
    expect(evaluateVerificationText('MD5:00:11:22:33:44', FP_B, 'RSA')).toEqual({
      kind: 'invalid'
    });
    expect(evaluateVerificationText('SHA256:not-valid-length', FP_B, 'RSA')).toEqual({
      kind: 'invalid'
    });
  });

  it('never allows manual checkbox to override wrong pasted input, streamer mode, or expiry', () => {
    const base = {
      action: 'replace' as const,
      changeId: '0123456789abcdef0123456789abcdef',
      expired: false,
      invalidated: false,
      streamerMode: false,
      busy: false,
      manualConfirmed: true,
      verificationText: '',
      expectedFingerprint: FP_B,
      expectedKeyType: 'RSA'
    };

    expect(canSubmitHostKeyUpdate(base)).toBe(true);
    expect(canSubmitHostKeyUpdate({ ...base, manualConfirmed: false })).toBe(false);
    // Wrong paste disables submit even when manualConfirmed is true!
    expect(canSubmitHostKeyUpdate({ ...base, verificationText: FP_OTHER })).toBe(false);
    // Matching paste enables submit even when manualConfirmed is false!
    expect(
      canSubmitHostKeyUpdate({ ...base, manualConfirmed: false, verificationText: FP_B })
    ).toBe(true);
    // Streamer mode, expired, invalidated, reviewOnly, or busy always disable submit.
    expect(canSubmitHostKeyUpdate({ ...base, streamerMode: true })).toBe(false);
    expect(canSubmitHostKeyUpdate({ ...base, expired: true })).toBe(false);
    expect(canSubmitHostKeyUpdate({ ...base, invalidated: true })).toBe(false);
    expect(canSubmitHostKeyUpdate({ ...base, action: 'reviewOnly' })).toBe(false);
    expect(canSubmitHostKeyUpdate({ ...base, busy: true })).toBe(false);
  });

  it('formats IPv6 endpoints with brackets and masks addresses in streamer mode', () => {
    expect(formatEndpointAddress('2001:db8::1', 2222, false)).toBe('[2001:db8::1]:2222');
    expect(formatEndpointAddress('192.0.2.10', 22, false)).toBe('192.0.2.10:22');
    const masked = formatEndpointAddress('192.0.2.10', 22, true);
    expect(masked).not.toContain('192.0.2.10');
  });
});
