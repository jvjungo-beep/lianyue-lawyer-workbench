import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireAuth } from '../auth.js';
import type { DbPool } from '../db.js';
import type { CollabConfig } from '../config.js';
import { assertDurability } from '../durabilityFence.js';
import { recordAccessAudit } from '../accessAudit.js';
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

export function registerOperationRoutes(app: FastifyInstance, pool: DbPool, config?: CollabConfig): void {
  app.get('/v2/workspaces/:workspaceId/operations/:operationId', async (request) => {
    const auth = requireAuth(request);
    const params = parseWith(paramsSchema, request.params);
    await requireFeatureFlag(pool, auth.workspaceId, 'personalSync');
    if (config) await assertDurability(pool, config);
    const wsStateResult = await pool.query<{
      epoch: string; authz_version: string; head_seq: string; durable_seq: string;
    }>(`
      SELECT w.epoch, w.authz_version, h.head_seq, h.durable_seq
      FROM workspaces w JOIN workspace_heads h ON h.workspace_id = w.workspace_id
      WHERE w.workspace_id = $1
    `, [auth.workspaceId]);
    const wsState = wsStateResult.rows[0];
    if (!wsState) throw new AppError(404, 'NOT_FOUND', 'Workspace not found.');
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
    const auditQuery = async (status: string) => {
      await recordAccessAudit({
        client: pool, workspaceId: auth.workspaceId, requestId: request.id,
        actorMemberUuid: auth.memberUuid, deviceId: auth.deviceId, channel: 'http',
        action: 'worklog.operation.query', result: 'allow', reasonCode: status, purpose: 'reconcile',
        objectType: 'operation', objectId: params.operationId,
        policyVersionBefore: Number(wsState.authz_version),
        metadata: { reason: status }
      });
    };
    if (!row) {
      // P1-5：返回权威 not_found 前必须满足持久化保护与连续 H，并返回 epoch/serverInstanceId 供本机核对。
      if (Number(wsState.head_seq) !== Number(wsState.durable_seq)) {
        throw new AppError(503, 'DURABILITY_NOT_READY',
          'A committed sequence gap is not yet protected; operation not_found cannot be confirmed.', {
            headSeq: Number(wsState.head_seq), durableSeq: Number(wsState.durable_seq)
          });
      }
      await auditQuery('not_found');
      return {
        status: 'not_found', operationId: params.operationId, authoritative: true,
        ledger: 'complete', protocolVersion: 2, memberUuid: auth.memberUuid,
        epoch: Number(wsState.epoch), authzVersion: Number(wsState.authz_version),
        serverInstanceId: config?.serverInstanceId
      };
    }
    if (row.actor_member_uuid !== auth.memberUuid) {
      throw new AppError(403, 'OPERATION_NOT_VISIBLE', 'This operation belongs to another member.');
    }
    await assertV2OperationRead(pool, auth, row.target_type, row.target_id);
    let payload: Record<string, unknown>;
    if (row.original_epoch !== row.current_epoch) {
      payload = { status: 'unknown', operationId: params.operationId, reason: 'EPOCH_MISMATCH', protocolVersion: 2 };
    } else if (row.status === 'committed' && row.receipt) {
      if (Number(row.durable_seq) < Number(row.last_seq)) {
        payload = {
          status: 'unknown', operationId: params.operationId, reason: 'DURABILITY_PENDING',
          reconciliationRequired: true, protocolVersion: 2
        };
      } else {
        payload = {
          status: 'committed', operationId: params.operationId,
          receipt: { ...row.receipt, protocolVersion: 2 }
        };
      }
    } else if (row.status === 'rejected') {
      payload = { status: 'rejected', operationId: params.operationId, code: row.error_code, protocolVersion: 2 };
    } else if (row.status === 'unknown' || (row.status === 'processing' && row.event_count > 0)) {
      payload = {
        status: 'unknown', operationId: params.operationId,
        reason: row.error_code ?? 'RECONCILIATION_REQUIRED',
        attemptCount: row.attempt_count, reconciliationRequired: true, protocolVersion: 2
      };
    } else {
      payload = {
        status: 'processing', operationId: params.operationId, protocolVersion: 2,
        attemptCount: row.attempt_count, leaseExpiresAt: row.lease_expires_at,
        recoverable: row.event_count === 0 && (!row.lease_expires_at || row.lease_expires_at.getTime() <= Date.now())
      };
    }
    await auditQuery(String(payload.status || 'unknown'));
    return {
      ...payload,
      epoch: Number(row.current_epoch),
      serverInstanceId: config?.serverInstanceId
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
