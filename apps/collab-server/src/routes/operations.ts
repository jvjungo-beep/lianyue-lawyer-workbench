import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireAuth } from '../auth.js';
import type { DbPool } from '../db.js';
import { AppError } from '../errors.js';
import { assertOperationRead } from '../permissions.js';
import { requireFeatureFlag } from '../features.js';
import { authorizeLog } from '../logPolicy.js';
import { parseWith } from '../validation.js';
import type { OperationReceipt } from '../writer.js';

const paramsSchema = z.object({ workspaceId: z.string(), operationId: z.string().min(1).max(160) }).strict();

async function assertV2OperationRead(
  pool: DbPool,
  auth: ReturnType<typeof requireAuth>,
  targetType: string,
  targetId: string | null
): Promise<void> {
  if (targetType !== 'work_log' || !targetId) return;
  const read = await authorizeLog({ client: pool, auth, action: 'read', resource: { logId: targetId } });
  if (read.allow) return;
  if (read.reasonCode === 'LOG_NOT_FOUND') {
    throw new AppError(403, 'OPERATION_NOT_VISIBLE', 'The operation is outside the current authorized scope.');
  }
  const deleted = await authorizeLog({ client: pool, auth, action: 'view_deleted', resource: { logId: targetId } });
  if (deleted.allow) return;
  throw new AppError(403, 'OPERATION_NOT_VISIBLE', 'The operation is outside the current authorized scope.');
}

export function registerOperationRoutes(app: FastifyInstance, pool: DbPool): void {
  app.get('/v2/workspaces/:workspaceId/operations/:operationId', async (request) => {
    const auth = requireAuth(request);
    const params = parseWith(paramsSchema, request.params);
    await requireFeatureFlag(pool, auth.workspaceId, 'personalSync');
    const result = await pool.query<{
      actor_member_uuid: string; original_epoch: string; current_epoch: string;
      current_authz_version: string; target_type: string; target_id: string | null;
      status: 'processing' | 'committed' | 'rejected' | 'unknown';
      receipt: OperationReceipt | null; error_code: string | null; last_seq: string | null;
      durable_seq: string; lease_expires_at: Date | null; attempt_count: number; event_count: number;
    }>(`
      SELECT o.actor_member_uuid, o.original_epoch, w.epoch AS current_epoch,
        w.authz_version AS current_authz_version, o.target_type, o.target_id, o.status, o.receipt,
        o.error_code, o.last_seq, h.durable_seq, o.lease_expires_at, o.attempt_count,
        (SELECT count(*)::int FROM collab_events e
          WHERE e.workspace_id = o.workspace_id AND e.operation_id = o.operation_id) AS event_count
      FROM collab_operations o
      JOIN workspace_heads h ON h.workspace_id = o.workspace_id
      JOIN workspaces w ON w.workspace_id = o.workspace_id
      WHERE o.workspace_id = $1 AND o.operation_id = $2
    `, [auth.workspaceId, params.operationId]);
    const row = result.rows[0];
    if (!row) {
      // 仅已核验会话可见的权威未执行证明；与普通 404 明确区分。
      return {
        status: 'not_found', operationId: params.operationId, authoritative: true,
        ledger: 'complete', protocolVersion: 2, memberUuid: auth.memberUuid
      };
    }
    if (row.actor_member_uuid !== auth.memberUuid) {
      throw new AppError(403, 'OPERATION_NOT_VISIBLE', 'This operation belongs to another member.');
    }
    await assertV2OperationRead(pool, auth, row.target_type, row.target_id);
    if (row.original_epoch !== row.current_epoch) {
      return { status: 'unknown', operationId: params.operationId, reason: 'EPOCH_MISMATCH', protocolVersion: 2 };
    }
    if (row.status === 'committed' && row.receipt) {
      if (Number(row.durable_seq) < Number(row.last_seq)) {
        return {
          status: 'unknown', operationId: params.operationId, reason: 'DURABILITY_PENDING',
          reconciliationRequired: true, protocolVersion: 2
        };
      }
      return {
        status: 'committed', operationId: params.operationId,
        receipt: { ...row.receipt, protocolVersion: 2 }
      };
    }
    if (row.status === 'rejected') {
      return { status: 'rejected', operationId: params.operationId, code: row.error_code, protocolVersion: 2 };
    }
    if (row.status === 'unknown' || (row.status === 'processing' && row.event_count > 0)) {
      return {
        status: 'unknown', operationId: params.operationId,
        reason: row.error_code ?? 'RECONCILIATION_REQUIRED',
        attemptCount: row.attempt_count, reconciliationRequired: true, protocolVersion: 2
      };
    }
    return {
      status: 'processing', operationId: params.operationId, protocolVersion: 2,
      attemptCount: row.attempt_count, leaseExpiresAt: row.lease_expires_at,
      recoverable: row.event_count === 0 && (!row.lease_expires_at || row.lease_expires_at.getTime() <= Date.now())
    };
  });

  app.get('/v1/workspaces/:workspaceId/operations/:operationId', async (request) => {
    const auth = requireAuth(request);
    const params = parseWith(paramsSchema, request.params);
    const result = await pool.query<{
      actor_member_uuid: string;
      original_epoch: string;
      current_epoch: string;
      target_type: string;
      target_id: string | null;
      status: 'processing' | 'committed' | 'rejected' | 'unknown';
      receipt: OperationReceipt | null;
      error_code: string | null;
      last_seq: string | null;
      durable_seq: string;
      lease_expires_at: Date | null;
      attempt_count: number;
      event_count: number;
    }>(`
      SELECT o.actor_member_uuid, o.original_epoch, w.epoch AS current_epoch,
        o.target_type, o.target_id, o.status, o.receipt, o.error_code, o.last_seq, h.durable_seq,
        o.lease_expires_at, o.attempt_count,
        (SELECT count(*)::int FROM collab_events e
          WHERE e.workspace_id = o.workspace_id AND e.operation_id = o.operation_id) AS event_count
      FROM collab_operations o
      JOIN workspace_heads h ON h.workspace_id = o.workspace_id
      JOIN workspaces w ON w.workspace_id = o.workspace_id
      WHERE o.workspace_id = $1 AND o.operation_id = $2
    `, [auth.workspaceId, params.operationId]);
    const row = result.rows[0];
    if (!row) return { status: 'not_found', operationId: params.operationId };
    if (row.actor_member_uuid !== auth.memberUuid) {
      throw new AppError(403, 'OPERATION_NOT_VISIBLE', 'This operation belongs to another member.');
    }
    await assertOperationRead(pool, auth, row.target_type, row.target_id, row.receipt);
    if (row.original_epoch !== row.current_epoch) {
      return { status: 'unknown', operationId: params.operationId, reason: 'EPOCH_MISMATCH' };
    }
    if (row.status === 'committed' && row.receipt && Number(row.durable_seq) >= Number(row.last_seq)) {
      return { status: 'committed', operationId: params.operationId, receipt: row.receipt };
    }
    if (row.status === 'rejected') {
      return { status: 'rejected', operationId: params.operationId, code: row.error_code };
    }
    if (row.status === 'unknown' || (row.status === 'processing' && row.event_count > 0)) {
      return {
        status: 'unknown', operationId: params.operationId,
        reason: row.error_code ?? 'RECONCILIATION_REQUIRED',
        attemptCount: row.attempt_count, reconciliationRequired: true
      };
    }
    return {
      status: 'processing', operationId: params.operationId,
      attemptCount: row.attempt_count,
      leaseExpiresAt: row.lease_expires_at,
      recoverable: row.event_count === 0
        && (!row.lease_expires_at || row.lease_expires_at.getTime() <= Date.now())
    };
  });
}
