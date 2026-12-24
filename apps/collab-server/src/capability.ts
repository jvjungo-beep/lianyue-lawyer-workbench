import { createHash, timingSafeEqual } from 'node:crypto';
import type { DbClient, DbPool } from './db.js';

export const CASE_SHARE_KEY_RE = /^[A-Za-z0-9_-]{32,128}$/;

export function hashCaseShareKey(shareKey: string): string {
  return createHash('sha256').update(shareKey, 'utf8').digest('hex');
}

export function constantTimeHexEquals(left: string, right: string): boolean {
  if (left.length !== 64 || right.length !== 64) return false;
  const a = Buffer.from(left, 'hex');
  const b = Buffer.from(right, 'hex');
  if (a.length !== 32 || b.length !== 32) return false;
  return timingSafeEqual(a, b);
}

export function extractShareKeyHeader(header: string | string[] | undefined): string | undefined {
  if (typeof header !== 'string') return undefined;
  const trimmed = header.trim();
  if (!CASE_SHARE_KEY_RE.test(trimmed)) return undefined;
  return trimmed;
}

export type CaseShareKeyVerification =
  | { ok: true; accessMode: 'folder_capability'; keyVersion: number; caseName: string; caseNumber: string | null }
  | { ok: false; reason: 'NOT_FOUND' | 'GRANT_LIST_MODE' | 'INVALID_KEY_FORMAT' | 'KEY_MISMATCH' | 'CASE_INACTIVE' };

export async function verifyCaseShareKey(
  client: DbPool | DbClient,
  workspaceId: string,
  portableCaseId: string,
  rawShareKey: string | undefined
): Promise<CaseShareKeyVerification> {
  if (!rawShareKey || !CASE_SHARE_KEY_RE.test(rawShareKey)) {
    return { ok: false, reason: 'INVALID_KEY_FORMAT' };
  }
  const result = await client.query<{
    access_mode: 'grant_list' | 'folder_capability';
    share_key_hash: string | null;
    key_version: number;
    case_name: string;
    case_number: string | null;
    status: 'active' | 'removed';
  }>(`
    SELECT access_mode, share_key_hash, key_version, case_name, case_number, status
    FROM case_bindings
    WHERE workspace_id = $1 AND portable_case_id = $2
  `, [workspaceId, portableCaseId]);
  const row = result.rows[0];
  if (!row) return { ok: false, reason: 'NOT_FOUND' };
  if (row.status !== 'active') return { ok: false, reason: 'CASE_INACTIVE' };
  if (row.access_mode !== 'folder_capability' || !row.share_key_hash) {
    return { ok: false, reason: 'GRANT_LIST_MODE' };
  }
  if (!constantTimeHexEquals(hashCaseShareKey(rawShareKey), row.share_key_hash)) {
    return { ok: false, reason: 'KEY_MISMATCH' };
  }
  return {
    ok: true,
    accessMode: 'folder_capability',
    keyVersion: Number(row.key_version),
    caseName: row.case_name,
    caseNumber: row.case_number
  };
}
