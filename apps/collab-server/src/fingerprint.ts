import { createHash } from 'node:crypto';
import { fingerprintCollabRequest, fingerprintWorkLogRequestV2, WORK_LOG_PROTOCOL_VERSION_V2 } from '@litigation/shared';
import type { AuthContext } from './auth.js';

export const FINGERPRINT_VERSION = 1;

/** Canonical JSON: object keys are sorted, missing keys stay missing, and null stays null. */
export function canonicalJson(value: unknown): string {
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('Non-finite numbers cannot be fingerprinted.');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const entries = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`);
    return `{${entries.join(',')}}`;
  }
  throw new TypeError(`Unsupported fingerprint value: ${typeof value}`);
}

export function sha256Text(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

export interface FingerprintInput {
  auth: AuthContext;
  method: string;
  route: string;
  params: Record<string, string>;
  action: string;
  body: unknown;
}

export function requestFingerprint(input: FingerprintInput): string {
  const body = input.body as { operationId?: string; epoch?: number; protocolVersion?: number };
  if (!body?.operationId || body.epoch === undefined) throw new TypeError('Write fingerprint requires operationId and epoch.');
  if (body.protocolVersion === WORK_LOG_PROTOCOL_VERSION_V2) {
    return fingerprintWorkLogRequestV2({
      actorMemberUuid: input.auth.memberUuid,
      workspaceId: input.auth.workspaceId,
      epoch: body.epoch,
      method: input.method,
      path: input.route,
      operationId: body.operationId,
      body: input.body
    });
  }
  return fingerprintCollabRequest({
    actorMemberUuid: input.auth.memberUuid,
    workspaceId: input.auth.workspaceId,
    epoch: body.epoch,
    method: input.method,
    path: input.route,
    operationId: body.operationId,
    body: input.body
  });
}

export function logVersionDigest(logDate: string, content: string): string {
  return sha256Text(canonicalJson({ digestVersion: 1, logDate, content }));
}
