import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireAuth } from '../auth.js';
import type { DbPool } from '../db.js';
import { AppError } from '../errors.js';
import { assertOperationRead } from '../permissions.js';
import { parseWith } from '../validation.js';
import type { OperationReceipt } from '../writer.js';

const paramsSchema = z.object({ workspaceId: z.string(), operationId: z.string().min(1).max(160) }).strict();

export function registerOperationRoutes(app: FastifyInstance, pool: DbPool): void {
  app.get('/v1/workspaces/:workspaceId/operations/:operationId', async (request) => {
    const auth = requireAuth(request);
    const params = parseWith(paramsSchema, request.params);
    const result = await pool.query<{
      actor_member_uuid: string;
      original_epoch: string;
      current_epoch: string;
      target_type: string;
      target_id: string | null;
      status: 'processing' | 'committed' | 'rejected';
      receipt: OperationReceipt | null;
      error_code: string | null;
      last_seq: string | null;
      durable_seq: string;
    }>(`
      SELECT o.actor_member_uuid, o.original_epoch, w.epoch AS current_epoch,
        o.target_type, o.target_id, o.status, o.receipt, o.error_code, o.last_seq, h.durable_seq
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
    return { status: 'processing', operationId: params.operationId };
  });
}
