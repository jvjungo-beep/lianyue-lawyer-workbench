import { createHmac, timingSafeEqual } from 'node:crypto';
import { canonicalJson, sha256Text } from './fingerprint.js';
import { AppError } from './errors.js';

interface TokenPayload {
  kind: 'event_cursor' | 'snapshot_page' | 'version_page' | 'deleted_page' | 'work_log_page' | 'audit_page';
  [key: string]: unknown;
}

function signature(secret: string, encoded: string): string {
  return createHmac('sha256', secret).update(encoded, 'utf8').digest('base64url');
}

export function signToken(secret: string, payload: TokenPayload): string {
  const encoded = Buffer.from(canonicalJson(payload), 'utf8').toString('base64url');
  return `${encoded}.${signature(secret, encoded)}`;
}

export function verifyToken<T extends TokenPayload>(secret: string, token: string, kind: T['kind']): T {
  const code = kind === 'snapshot_page' ? 'SNAPSHOT_EXPIRED' : 'CURSOR_EXPIRED';
  const [encoded, supplied, extra] = token.split('.');
  if (!encoded || !supplied || extra !== undefined) throw new AppError(410, code, 'The cursor is invalid or expired.');
  const expected = signature(secret, encoded);
  const left = Buffer.from(supplied);
  const right = Buffer.from(expected);
  if (left.length !== right.length || !timingSafeEqual(left, right)) {
    throw new AppError(410, code, 'The cursor is invalid or expired.');
  }
  try {
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as T;
    if (payload.kind !== kind) throw new Error('wrong kind');
    return payload;
  } catch {
    throw new AppError(410, code, 'The cursor is invalid or expired.');
  }
}

export function manifestDigest(value: unknown): string {
  return sha256Text(canonicalJson(value));
}
