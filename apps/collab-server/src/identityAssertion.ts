import { createHmac, timingSafeEqual } from 'node:crypto';
import type { WorkLogIdentityAssertionInput } from '@litigation/shared';
import { WORK_LOG_IDENTITY_AUDIENCE } from '@litigation/shared';
import type { CollabConfig } from './config.js';
import { canonicalJson } from './fingerprint.js';

export interface LoginAssertionEnvelope extends WorkLogIdentityAssertionInput {
  assertion: string;
}

/** 受信身份服务签发的登录结果断言（隔离与测试用 HMAC 形式；生产应替换为受信 IdP 验签器）。 */
export function signLoginAssertion(secret: string, input: WorkLogIdentityAssertionInput): string {
  return createHmac('sha256', secret).update(canonicalJson({
    assertionVersion: 1,
    issuer: input.issuer,
    subject: input.subject,
    displayName: input.displayName ?? null,
    audience: input.audience,
    nonce: input.nonce,
    issuedAt: input.issuedAt,
    expiresAt: input.expiresAt,
    space: input.space,
    device: input.device
  }), 'utf8').digest('hex');
}

export function verifyLoginAssertion(
  config: CollabConfig,
  envelope: LoginAssertionEnvelope,
  now = new Date()
): { ok: true } | { ok: false; reason: string } {
  if (envelope.issuer !== config.identityIssuer) return { ok: false, reason: 'ISSUER_NOT_TRUSTED' };
  if (envelope.audience !== WORK_LOG_IDENTITY_AUDIENCE) return { ok: false, reason: 'AUDIENCE_MISMATCH' };
  const issued = Date.parse(envelope.issuedAt);
  const expires = Date.parse(envelope.expiresAt);
  if (!Number.isFinite(issued) || !Number.isFinite(expires)) return { ok: false, reason: 'INVALID_TIMESTAMP' };
  if (expires <= now.getTime()) return { ok: false, reason: 'ASSERTION_EXPIRED' };
  if (issued > now.getTime() + 60_000) return { ok: false, reason: 'ISSUED_IN_FUTURE' };
  if (expires - issued > 10 * 60_000) return { ok: false, reason: 'ASSERTION_TOO_LONG' };
  if (typeof envelope.subject !== 'string' || envelope.subject.length < 1 || envelope.subject.length > 240) {
    return { ok: false, reason: 'INVALID_SUBJECT' };
  }
  if (!/^[A-Za-z0-9._:-]{1,160}$/.test(envelope.device?.deviceId ?? '')) {
    return { ok: false, reason: 'INVALID_DEVICE' };
  }
  if (typeof envelope.nonce !== 'string' || envelope.nonce.length < 16 || envelope.nonce.length > 200) {
    return { ok: false, reason: 'INVALID_NONCE' };
  }
  const expected = signLoginAssertion(config.identitySecret, envelope);
  const supplied = Buffer.from(envelope.assertion ?? '', 'utf8');
  const expectedBytes = Buffer.from(expected, 'utf8');
  if (supplied.length !== expectedBytes.length || !timingSafeEqual(supplied, expectedBytes)) {
    return { ok: false, reason: 'ASSERTION_INVALID' };
  }
  return { ok: true };
}

export function accountRefFor(issuer: string, subject: string): string {
  const digest = createHmac('sha256', 'lianyue-worklog-account-ref-v1').update(`${issuer}\0${subject}`, 'utf8').digest('hex');
  return `acct_${digest.slice(0, 32)}`;
}
