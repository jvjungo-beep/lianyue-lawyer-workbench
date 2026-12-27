import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireAuth } from '../auth.js';
import type { CollabConfig } from '../config.js';
import { signToken, verifyToken } from '../cursor.js';
import type { DbPool } from '../db.js';
import { AppError } from '../errors.js';
import { requireFeatureFlag } from '../features.js';
import { authorizeLog } from '../logPolicy.js';
import { recordAccessAudit } from '../accessAudit.js';
import { parseWith } from '../validation.js';
import { policyDenialError, recordPolicyDeny } from './workLogV2Helpers.js';

const querySchema = z.object({
  from: z.string().datetime({ offset: true }).optional(),
  to: z.string().datetime({ offset: true }).optional(),
  action: z.string().min(1).max(120).optional(),
  objectType: z.string().min(1).max(80).optional(),
  objectId: z.string().min(1).max(160).optional(),
  result: z.enum(['allow', 'deny']).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  pageToken: z.string().optional()
}).strict();

interface AuditRow {
  audit_event_id: string;
  request_id: string;
  occurred_at: Date;
  actor_member_uuid: string | null;
  device_id: string | null;
  channel: string;
  action: string;
  result: 'allow' | 'deny';
  reason_code: string;
  purpose: string | null;
  object_type: string | null;
  object_id: string | null;
  object_version: string | null;
  visible_count: number | null;
  policy_version_before: string | null;
  policy_version_after: string | null;
  metadata: Record<string, unknown>;
}

function auditItem(row: AuditRow) {
  return {
    auditEventId: row.audit_event_id,
    requestId: row.request_id,
    occurredAt: row.occurred_at,
    actorMemberUuid: row.actor_member_uuid,
    deviceId: row.device_id,
    channel: row.channel,
    action: row.action,
    result: row.result,
    reasonCode: row.reason_code,
    purpose: row.purpose,
    objectType: row.object_type,
    objectId: row.object_id,
    objectVersion: row.object_version === null ? null : Number(row.object_version),
    visibleCount: row.visible_count,
    policyVersionBefore: row.policy_version_before === null ? null : Number(row.policy_version_before),
    policyVersionAfter: row.policy_version_after === null ? null : Number(row.policy_version_after),
    metadata: row.metadata
  };
}

export function registerLogAuditRoutes(app: FastifyInstance, pool: DbPool, config: CollabConfig): void {
  app.get('/v2/workspaces/:workspaceId/audit', async (request) => {
    const auth = requireAuth(request);
    parseWith(z.object({ workspaceId: z.string().min(1).max(120) }).strict(), request.params);
    const query = parseWith(querySchema, request.query);
    await requireFeatureFlag(pool, auth.workspaceId, 'personalSync');
    const access = await authorizeLog({
      client: pool, auth, action: 'audit_read', resource: {}, purpose: 'audit'
    });
    if (!access.allow) {
      await recordPolicyDeny({
        client: pool, request, workspaceId: auth.workspaceId, auth,
        action: 'audit.query', result: access, objectType: 'audit'
      });
      throw policyDenialError(access);
    }
    const limit = query.limit ?? 50;
    let offset = 0;
    if (query.pageToken) {
      const token = verifyToken<{
        kind: 'audit_page'; workspaceId: string; memberUuid: string; deviceId: string; offset: number; protocolVersion: number;
      }>(config.cursorSecret, query.pageToken, 'audit_page');
      if (token.workspaceId !== auth.workspaceId || token.memberUuid !== auth.memberUuid
        || token.deviceId !== auth.deviceId || token.protocolVersion !== 2) {
        throw new AppError(410, 'CURSOR_EXPIRED', 'The audit page token is no longer valid.');
      }
      offset = token.offset;
    }
    const values: unknown[] = [auth.workspaceId];
    const clauses = ['workspace_id = $1'];
    if (query.from) { values.push(new Date(query.from)); clauses.push(`occurred_at >= $${values.length}`); }
    if (query.to) { values.push(new Date(query.to)); clauses.push(`occurred_at <= $${values.length}`); }
    if (query.action) { values.push(query.action); clauses.push(`action = $${values.length}`); }
    if (query.objectType) { values.push(query.objectType); clauses.push(`object_type = $${values.length}`); }
    if (query.objectId) { values.push(query.objectId); clauses.push(`object_id = $${values.length}`); }
    if (query.result) { values.push(query.result); clauses.push(`result = $${values.length}`); }
    values.push(limit + 1, offset);
    const rows = await pool.query<AuditRow>(`
      SELECT audit_event_id, request_id, occurred_at, actor_member_uuid, device_id, channel,
        action, result, reason_code, purpose, object_type, object_id, object_version,
        visible_count, policy_version_before, policy_version_after, metadata
      FROM access_audit
      WHERE ${clauses.join(' AND ')}
      ORDER BY occurred_at DESC, audit_event_id DESC
      LIMIT $${values.length - 1} OFFSET $${values.length}
    `, values);
    const page = rows.rows.slice(0, limit);
    const nextOffset = offset + page.length;
    // 审计查询自身留痕（只记录元数据，不记录检索词）。
    await recordAccessAudit({
      client: pool, workspaceId: auth.workspaceId, requestId: request.id, actorMemberUuid: auth.memberUuid,
      deviceId: auth.deviceId, channel: 'http', action: 'audit.query', result: 'allow', reasonCode: 'OK',
      purpose: 'audit', objectType: 'audit', visibleCount: page.length,
      policyVersionBefore: access.policyVersion,
      metadata: { limit, page: Math.floor(offset / limit) + 1 }
    });
    return {
      workspaceId: auth.workspaceId,
      items: page.map(auditItem),
      nextPageToken: rows.rows.length > limit ? signToken(config.cursorSecret, {
        kind: 'audit_page', workspaceId: auth.workspaceId, memberUuid: auth.memberUuid,
        deviceId: auth.deviceId ?? '', offset: nextOffset, protocolVersion: 2
      }) : null,
      asOf: new Date().toISOString()
    };
  });
}
