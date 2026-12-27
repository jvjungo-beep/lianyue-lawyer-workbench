import { randomUUID } from 'node:crypto';
import type { DbClient, DbPool } from './db.js';
import { AppError } from './errors.js';

export interface AccessAuditInput {
  client: DbPool | DbClient;
  workspaceId: string;
  requestId: string;
  actorMemberUuid?: string | null;
  deviceId?: string | null;
  channel: 'http' | 'local' | 'sync' | 'mcp' | 'agent' | 'admin';
  action: string;
  result: 'allow' | 'deny';
  reasonCode: string;
  purpose?: string | null;
  objectType?: string | null;
  objectId?: string | null;
  objectVersion?: number | null;
  visibleCount?: number | null;
  grantId?: string | null;
  policyVersionBefore?: number | null;
  policyVersionAfter?: number | null;
  metadata?: Record<string, unknown>;
  occurredAt?: Date;
}

const ALLOWED_METADATA_KEYS = new Set([
  'flag', 'reason', 'counts', 'scopeDigest', 'fromSeq', 'toSeq', 'page',
  'limit', 'snapshotId', 'hasMore', 'serverInstanceId', 'protocolVersion',
  'excludedCount', 'includedCount', 'feature'
]);

/**
 * 审计元数据白名单：只保留低基数、无正文/令牌/路径/当事人的结构字段。
 * 任何未列明字段（包含正文、摘要片段、案号、路径、令牌）一律丢弃。
 */
export function sanitizeAuditMetadata(metadata: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!metadata) return {};
  const safe: Record<string, unknown> = {};
  for (const key of Object.keys(metadata).sort()) {
    if (!ALLOWED_METADATA_KEYS.has(key)) continue;
    const value = metadata[key];
    if (value === null || typeof value === 'boolean') safe[key] = value;
    else if (typeof value === 'number' && Number.isFinite(value)) safe[key] = value;
    else if (typeof value === 'string' && value.length <= 160 && !/[\r\n\0]/.test(value)) safe[key] = value;
    else if (typeof value === 'object' && !Array.isArray(value) && value !== null) {
      const nested: Record<string, number> = {};
      for (const [nestedKey, nestedValue] of Object.entries(value as Record<string, unknown>)) {
        if (typeof nestedValue === 'number' && Number.isFinite(nestedValue)
          && (ALLOWED_METADATA_KEYS.has(nestedKey) || nestedKey === 'visible' || nestedKey === 'total' || nestedKey === 'deleted')
          && Object.keys(nested).length < 16) nested[nestedKey] = nestedValue;
      }
      if (Object.keys(nested).length) safe[key] = nested;
    }
  }
  return safe;
}

/**
 * 写入访问决策与待投递审计出箱任务（同事务），任何失败都会拒绝敏感请求。
 * 审计正文与业务版本分离，只记录可查询元数据。
 */
export async function recordAccessAudit(input: AccessAuditInput): Promise<string> {
  const auditEventId = randomUUID();
  const outboxId = randomUUID();
  try {
    await input.client.query(`
      INSERT INTO access_audit(
        workspace_id, audit_event_id, request_id, occurred_at, actor_member_uuid, device_id,
        channel, action, result, reason_code, purpose, object_type, object_id, object_version,
        visible_count, grant_id, policy_version_before, policy_version_after, metadata
      ) VALUES (
        $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19::jsonb
      )
    `, [
      input.workspaceId, auditEventId, input.requestId, input.occurredAt ?? new Date(),
      input.actorMemberUuid ?? null, input.deviceId ?? null, input.channel, input.action,
      input.result, input.reasonCode, input.purpose ?? null, input.objectType ?? null,
      input.objectId ?? null, input.objectVersion ?? null, input.visibleCount ?? null,
      input.grantId ?? null, input.policyVersionBefore ?? null, input.policyVersionAfter ?? null,
      JSON.stringify(sanitizeAuditMetadata(input.metadata))
    ]);
    await input.client.query(`
      INSERT INTO security_outbox(workspace_id, outbox_id, audit_event_id, state, attempts, created_at)
      VALUES ($1,$2,$3,'pending',0,now())
    `, [input.workspaceId, outboxId, auditEventId]);
    return auditEventId;
  } catch {
    throw new AppError(503, 'AUDIT_UNAVAILABLE', '审计存储不可写，敏感请求已拒绝。');
  }
}

export function auditInputFromAuth(
  input: Omit<AccessAuditInput, 'channel'>
): AccessAuditInput {
  return { ...input, channel: 'http' };
}
