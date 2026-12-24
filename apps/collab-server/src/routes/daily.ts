import type { FastifyInstance } from 'fastify';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { requireAuth } from '../auth.js';
import type { CollabConfig } from '../config.js';
import type { DbPool } from '../db.js';
import { AppError } from '../errors.js';
import { createLog, lockLogs } from '../logDomain.js';
import { requireResourceAction } from '../permissions.js';
import { createTodo, lockTodos } from '../todoDomain.js';
import { dateSchema, parseWith, preservedText, stableIdSchema, writeRequestFields } from '../validation.js';
import { consumeConfirmation } from './confirmations.js';
import { executeWrite } from './helpers.js';

const reserveSchema = z.object({
  ...writeRequestFields,
  batchId: stableIdSchema,
  batchDate: dateSchema,
  portableCaseId: stableIdSchema.nullable(),
  leaseOwner: z.string().min(1).max(200).nullable(),
  leaseDurationSeconds: z.number().int().min(1).max(3600),
  items: z.array(z.object({
    itemId: stableIdSchema,
    sourceKey: stableIdSchema,
    portableCaseId: stableIdSchema.nullable(),
    content: preservedText(20_000)
  }).strict()).min(1).max(100)
}).strict();
const completeSchema = z.object({
  ...writeRequestFields,
  expectedRevision: z.number().int().positive(),
  attempt: z.number().int().positive(),
  items: z.array(z.object({
    itemId: stableIdSchema,
    expectedRevision: z.number().int().positive(),
    logId: stableIdSchema,
    logDate: dateSchema,
    todoId: stableIdSchema.nullable(),
    assigneeMemberUuid: z.string().uuid().nullable(),
    reason: z.string().min(1).max(2000).nullable().optional()
  }).strict()).min(1).max(100)
}).strict();
const assignSchema = z.object({
  ...writeRequestFields,
  expectedRevision: z.number().int().positive(),
  assigneeMemberUuid: z.string().uuid(),
  leaseOwner: z.string().min(1).max(200).nullable(),
  leaseDurationSeconds: z.number().int().min(1).max(3600),
  reason: z.string().min(1).max(2000).nullable().optional()
}).strict();
const cancelSchema = z.object({
  ...writeRequestFields,
  expectedRevision: z.number().int().positive(),
  confirmationId: z.string().uuid(),
  reason: z.string().min(1).max(2000)
}).strict();
const batchParamsSchema = z.object({ workspaceId: z.string(), batchId: stableIdSchema }).strict();
const itemParamsSchema = batchParamsSchema.extend({ itemId: stableIdSchema }).strict();

async function lockBatch(client: PoolClient, workspaceId: string, batchId: string): Promise<void> {
  await client.query('SELECT batch_id FROM daily_log_batches WHERE workspace_id = $1 AND batch_id = $2 FOR UPDATE', [workspaceId, batchId]);
}
async function lockItems(client: PoolClient, workspaceId: string, batchId: string, itemIds: string[]): Promise<void> {
  const sorted = [...new Set(itemIds)].sort();
  await client.query(`
    SELECT item_id FROM daily_log_items
    WHERE workspace_id = $1 AND batch_id = $2 AND item_id = ANY($3::text[])
    ORDER BY item_id FOR UPDATE
  `, [workspaceId, batchId, sorted]);
}

interface BatchRow {
  batch_id: string; batch_date: string; portable_case_id: string | null;
  creator_member_uuid: string; assignee_member_uuid: string | null;
  status: 'reserved' | 'assigned' | 'completed'; revision: string; attempt: number;
  lease_owner: string | null; lease_expires_at: Date | null; last_seq: string;
  created_at: Date; updated_at: Date;
}
interface ItemRow {
  batch_id: string; item_id: string; source_key: string; portable_case_id: string | null;
  content: string; status: 'reserved' | 'completed' | 'cancelled'; revision: string;
  assignee_member_uuid: string | null; result_log_id: string | null; result_todo_id: string | null;
  cancellation_reason: string | null; last_seq: string; created_at: Date; updated_at: Date;
}

function batchPayload(row: BatchRow): Record<string, unknown> {
  return {
    batchId: row.batch_id, batchDate: row.batch_date, portableCaseId: row.portable_case_id,
    creatorMemberUuid: row.creator_member_uuid, assigneeMemberUuid: row.assignee_member_uuid,
    status: row.status, revision: Number(row.revision), attempt: row.attempt,
    leaseOwner: row.lease_owner, leaseExpiresAt: row.lease_expires_at, lastSeq: Number(row.last_seq)
  };
}
function itemPayload(row: ItemRow): Record<string, unknown> {
  return {
    batchId: row.batch_id, itemId: row.item_id, sourceKey: row.source_key,
    portableCaseId: row.portable_case_id, content: row.content, status: row.status,
    revision: Number(row.revision), assigneeMemberUuid: row.assignee_member_uuid,
    resultLogId: row.result_log_id, resultTodoId: row.result_todo_id,
    cancellationReason: row.cancellation_reason, lastSeq: Number(row.last_seq)
  };
}

export function registerDailyRoutes(app: FastifyInstance, pool: DbPool, config: CollabConfig): void {
  app.post('/v1/workspaces/:workspaceId/daily-batches', async (request) => {
    const body = parseWith(reserveSchema, request.body);
    const ids = body.items.map((item) => item.itemId);
    const sources = body.items.map((item) => item.sourceKey);
    if (new Set(ids).size !== ids.length || new Set(sources).size !== sources.length) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Daily item IDs and source keys must be unique within a batch.');
    }
    return executeWrite({
      pool, config, request, rawBody: request.body, body,
      action: 'reserve_daily_batch', operationType: 'daily_batch', targetType: 'daily_batch', targetId: body.batchId,
      eventCount: body.items.length + 1,
      lock: (client) => lockBatch(client, requireAuth(request).workspaceId, body.batchId),
      handler: async (context) => {
        await requireResourceAction(context.client, context.auth, 'append', { portableCaseId: body.portableCaseId });
        const duplicate = await context.client.query(`
          SELECT batch_id FROM daily_log_batches WHERE workspace_id = $1 AND batch_id = $2
        `, [context.auth.workspaceId, body.batchId]);
        if (duplicate.rowCount) throw new AppError(409, 'ALREADY_EXISTS', 'The batchId already exists.');
        const used = await context.client.query(`
          SELECT source_key FROM daily_log_items WHERE workspace_id = $1 AND source_key = ANY($2::text[]) LIMIT 1
        `, [context.auth.workspaceId, sources]);
        if (used.rowCount) throw new AppError(409, 'SOURCE_ALREADY_USED', 'A daily source key is already bound, including cancelled items.');
        const batch: BatchRow = {
          batch_id: body.batchId, batch_date: body.batchDate, portable_case_id: body.portableCaseId,
          creator_member_uuid: context.auth.memberUuid, assignee_member_uuid: context.auth.memberUuid,
          status: 'reserved', revision: '1', attempt: 1, lease_owner: body.leaseOwner,
          lease_expires_at: new Date(Date.now() + body.leaseDurationSeconds * 1000), last_seq: '0',
          created_at: new Date(), updated_at: new Date()
        };
        const batchEvent = await context.emit({
          objectType: 'daily_batch', objectId: body.batchId,
          previousRevision: null, newRevision: 1, action: 'reserved', payload: batchPayload(batch)
        });
        batch.last_seq = String(batchEvent.seq);
        await context.client.query(`
          INSERT INTO daily_log_batches(
            workspace_id, batch_id, batch_date, portable_case_id, creator_member_uuid,
            assignee_member_uuid, status, revision, attempt, lease_owner, lease_expires_at, last_seq
          ) VALUES ($1,$2,$3,$4,$5,$5,'reserved',1,1,$6,$7,$8)
        `, [context.auth.workspaceId, body.batchId, body.batchDate, body.portableCaseId,
          context.auth.memberUuid, body.leaseOwner, batch.lease_expires_at, batchEvent.seq]);
        const items = [];
        for (const input of body.items) {
          await requireResourceAction(context.client, context.auth, 'append', { portableCaseId: input.portableCaseId });
          const item: ItemRow = {
            batch_id: body.batchId, item_id: input.itemId, source_key: input.sourceKey,
            portable_case_id: input.portableCaseId, content: input.content, status: 'reserved', revision: '1',
            assignee_member_uuid: context.auth.memberUuid, result_log_id: null, result_todo_id: null,
            cancellation_reason: null, last_seq: '0', created_at: new Date(), updated_at: new Date()
          };
          const event = await context.emit({
            objectType: 'daily_item', objectId: input.itemId,
            previousRevision: null, newRevision: 1, action: 'reserved', payload: itemPayload(item)
          });
          item.last_seq = String(event.seq);
          await context.client.query(`
            INSERT INTO daily_log_items(
              workspace_id, batch_id, item_id, source_key, portable_case_id, content,
              status, revision, assignee_member_uuid, last_seq
            ) VALUES ($1,$2,$3,$4,$5,$6,'reserved',1,$7,$8)
          `, [context.auth.workspaceId, body.batchId, input.itemId, input.sourceKey,
            input.portableCaseId, input.content, context.auth.memberUuid, event.seq]);
          items.push(itemPayload(item));
        }
        return { batch: { ...batchPayload(batch), lastSeq: batchEvent.seq }, items };
      }
    });
  });

  app.post('/v1/workspaces/:workspaceId/daily-batches/:batchId/complete', async (request) => {
    const body = parseWith(completeSchema, request.body);
    const params = parseWith(batchParamsSchema, request.params);
    const itemIds = body.items.map((item) => item.itemId);
    const logIds = body.items.map((item) => item.logId);
    const todoIds = body.items.flatMap((item) => item.todoId ? [item.todoId] : []);
    if (new Set(itemIds).size !== itemIds.length || new Set(logIds).size !== logIds.length || new Set(todoIds).size !== todoIds.length) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Completion item, log, and todo IDs must be unique.');
    }
    return executeWrite({
      pool, config, request, rawBody: request.body, body,
      action: 'complete_daily_batch', operationType: 'daily_batch', targetType: 'daily_batch', targetId: params.batchId,
      lock: async (client) => {
        const workspaceId = requireAuth(request).workspaceId;
        await lockBatch(client, workspaceId, params.batchId);
        await lockItems(client, workspaceId, params.batchId, itemIds);
        await lockLogs(client, workspaceId, logIds);
        await lockTodos(client, workspaceId, todoIds);
      },
      eventCount: async (client) => {
        const rows = await client.query<{ portable_case_id: string | null }>(`
          SELECT portable_case_id FROM daily_log_items
          WHERE workspace_id = $1 AND batch_id = $2 AND item_id = ANY($3::text[])
        `, [requireAuth(request).workspaceId, params.batchId, itemIds]);
        return 1 + body.items.length * 2 + rows.rows.filter((row) => row.portable_case_id === null).length;
      },
      handler: async (context) => {
        const batchResult = await context.client.query<BatchRow>(
          'SELECT * FROM daily_log_batches WHERE workspace_id = $1 AND batch_id = $2',
          [context.auth.workspaceId, params.batchId]
        );
        const batch = batchResult.rows[0];
        if (!batch) throw new AppError(404, 'NOT_FOUND', 'Daily batch not found.');
        await requireResourceAction(context.client, context.auth, 'append', { portableCaseId: batch.portable_case_id });
        if (batch.status === 'completed' || Number(batch.revision) !== body.expectedRevision || batch.attempt !== body.attempt) {
          throw new AppError(409, 'REVISION_CONFLICT', 'The daily batch revision or attempt changed.', { current: batchPayload(batch) });
        }
        if (batch.assignee_member_uuid !== context.auth.memberUuid) {
          throw new AppError(409, 'STATUS_CONFLICT', 'The batch is assigned to another member; use assign for an explicit takeover.');
        }
        const allActive = await context.client.query<{ item_id: string }>(`
          SELECT item_id FROM daily_log_items
          WHERE workspace_id = $1 AND batch_id = $2 AND status = 'reserved'
        `, [context.auth.workspaceId, params.batchId]);
        if (allActive.rowCount !== itemIds.length || allActive.rows.some((row) => !itemIds.includes(row.item_id))) {
          throw new AppError(400, 'VALIDATION_ERROR', 'Completion must explicitly include every currently reserved item.');
        }
        const completed = [];
        for (const input of body.items) {
          const itemResult = await context.client.query<ItemRow>(`
            SELECT * FROM daily_log_items WHERE workspace_id = $1 AND batch_id = $2 AND item_id = $3
          `, [context.auth.workspaceId, params.batchId, input.itemId]);
          const item = itemResult.rows[0];
          if (!item) throw new AppError(404, 'NOT_FOUND', 'Daily item not found.');
          if (item.status !== 'reserved' || Number(item.revision) !== input.expectedRevision) {
            throw new AppError(409, 'REVISION_CONFLICT', 'A daily item changed or was already completed.', { itemId: input.itemId });
          }
          if ((item.portable_case_id === null) !== (input.todoId !== null)) {
            throw new AppError(400, 'VALIDATION_ERROR', 'Unassigned items require a todoId; case items require todoId=null.');
          }
          const log = await createLog(context, {
            logId: input.logId, portableCaseId: item.portable_case_id, logDate: input.logDate,
            content: item.content, sourceDailyItemId: item.item_id, reason: input.reason ?? null
          });
          let todo: Record<string, unknown> | null = null;
          if (item.portable_case_id === null) {
            todo = await createTodo(context, {
              todoId: input.todoId!, portableCaseId: null, title: '未委托日志跟进',
              content: item.content, assigneeMemberUuid: input.assigneeMemberUuid,
              sourceDailyItemId: item.item_id
            });
          }
          const nextRevision = Number(item.revision) + 1;
          const nextItemPayload = {
            ...itemPayload(item), status: 'completed', revision: nextRevision,
            resultLogId: input.logId, resultTodoId: input.todoId
          };
          const itemEvent = await context.emit({
            objectType: 'daily_item', objectId: item.item_id,
            previousRevision: Number(item.revision), newRevision: nextRevision,
            action: 'completed', payload: nextItemPayload
          });
          await context.client.query(`
            UPDATE daily_log_items SET status = 'completed', revision = $4,
              result_log_id = $5, result_todo_id = $6, last_seq = $7, updated_at = now()
            WHERE workspace_id = $1 AND batch_id = $2 AND item_id = $3 AND revision = $8
          `, [context.auth.workspaceId, params.batchId, item.item_id, nextRevision,
            input.logId, input.todoId, itemEvent.seq, Number(item.revision)]);
          completed.push({ itemId: item.item_id, log, todo, revision: nextRevision });
        }
        const nextBatchRevision = Number(batch.revision) + 1;
        const batchEvent = await context.emit({
          objectType: 'daily_batch', objectId: params.batchId,
          previousRevision: Number(batch.revision), newRevision: nextBatchRevision,
          action: 'completed', payload: { ...batchPayload(batch), status: 'completed', revision: nextBatchRevision }
        });
        await context.client.query(`
          UPDATE daily_log_batches SET status = 'completed', revision = $3, last_seq = $4, updated_at = now()
          WHERE workspace_id = $1 AND batch_id = $2 AND revision = $5
        `, [context.auth.workspaceId, params.batchId, nextBatchRevision, batchEvent.seq, Number(batch.revision)]);
        return { items: completed, batchRevision: nextBatchRevision };
      }
    });
  });

  app.post('/v1/workspaces/:workspaceId/daily-batches/:batchId/assign', async (request) => {
    const body = parseWith(assignSchema, request.body);
    const params = parseWith(batchParamsSchema, request.params);
    return executeWrite({
      pool, config, request, rawBody: request.body, body,
      action: 'assign_daily_batch', operationType: 'daily_batch', targetType: 'daily_batch', targetId: params.batchId,
      eventCount: 1,
      lock: (client) => lockBatch(client, requireAuth(request).workspaceId, params.batchId),
      handler: async (context) => {
        const result = await context.client.query<BatchRow>(
          'SELECT * FROM daily_log_batches WHERE workspace_id = $1 AND batch_id = $2',
          [context.auth.workspaceId, params.batchId]
        );
        const batch = result.rows[0];
        if (!batch) throw new AppError(404, 'NOT_FOUND', 'Daily batch not found.');
        await requireResourceAction(context.client, context.auth, 'assign', { portableCaseId: batch.portable_case_id });
        if (batch.status === 'completed' || Number(batch.revision) !== body.expectedRevision) {
          throw new AppError(409, 'REVISION_CONFLICT', 'The batch changed before assignment.');
        }
        const assignee = await context.client.query(`
          SELECT 1 FROM members WHERE workspace_id = $1 AND member_uuid = $2 AND status = 'active'
        `, [context.auth.workspaceId, body.assigneeMemberUuid]);
        if (assignee.rowCount !== 1) throw new AppError(400, 'VALIDATION_ERROR', 'Assignee is not an active member.');
        const revision = Number(batch.revision) + 1;
        const attempt = batch.attempt + 1;
        const leaseExpiresAt = new Date(Date.now() + body.leaseDurationSeconds * 1000);
        const event = await context.emit({
          objectType: 'daily_batch', objectId: params.batchId,
          previousRevision: Number(batch.revision), newRevision: revision, action: 'assigned',
          payload: { ...batchPayload(batch), status: 'assigned', revision, attempt,
            assigneeMemberUuid: body.assigneeMemberUuid, leaseOwner: body.leaseOwner, leaseExpiresAt }
        });
        await context.client.query(`
          UPDATE daily_log_batches SET status = 'assigned', revision = $3, attempt = $4,
            assignee_member_uuid = $5, lease_owner = $6, lease_expires_at = $7, last_seq = $8, updated_at = now()
          WHERE workspace_id = $1 AND batch_id = $2 AND revision = $9
        `, [context.auth.workspaceId, params.batchId, revision, attempt, body.assigneeMemberUuid,
          body.leaseOwner, leaseExpiresAt, event.seq, Number(batch.revision)]);
        return { batchId: params.batchId, revision, attempt, assigneeMemberUuid: body.assigneeMemberUuid, leaseExpiresAt };
      }
    });
  });

  app.post('/v1/workspaces/:workspaceId/daily-batches/:batchId/items/:itemId/cancel', async (request) => {
    const body = parseWith(cancelSchema, request.body);
    const params = parseWith(itemParamsSchema, request.params);
    return executeWrite({
      pool, config, request, rawBody: request.body, body,
      action: 'cancel_daily_item', operationType: 'daily_item', targetType: 'daily_item',
      targetId: params.itemId, eventCount: 1,
      lock: async (client) => {
        const workspaceId = requireAuth(request).workspaceId;
        await lockBatch(client, workspaceId, params.batchId);
        await lockItems(client, workspaceId, params.batchId, [params.itemId]);
      },
      handler: async (context) => {
        const result = await context.client.query<ItemRow>(`
          SELECT * FROM daily_log_items WHERE workspace_id = $1 AND batch_id = $2 AND item_id = $3
        `, [context.auth.workspaceId, params.batchId, params.itemId]);
        const item = result.rows[0];
        if (!item) throw new AppError(404, 'NOT_FOUND', 'Daily item not found.');
        await requireResourceAction(context.client, context.auth, 'append', { portableCaseId: item.portable_case_id });
        if (item.status !== 'reserved' || Number(item.revision) !== body.expectedRevision) {
          throw new AppError(409, 'REVISION_CONFLICT', 'The item changed or was already completed/cancelled.');
        }
        await consumeConfirmation({
          context, confirmationId: body.confirmationId, action: 'cancel_daily_item', targetType: 'daily_item',
          targetId: `${params.batchId}:${params.itemId}`, targetOperationId: body.operationId,
          expectedRevision: body.expectedRevision, currentRevision: Number(item.revision)
        });
        const revision = Number(item.revision) + 1;
        const event = await context.emit({
          objectType: 'daily_item', objectId: params.itemId,
          previousRevision: Number(item.revision), newRevision: revision, action: 'cancelled',
          payload: { ...itemPayload(item), status: 'cancelled', revision, cancellationReason: body.reason }
        });
        await context.client.query(`
          UPDATE daily_log_items SET status = 'cancelled', revision = $4, cancellation_reason = $5,
            last_seq = $6, updated_at = now()
          WHERE workspace_id = $1 AND batch_id = $2 AND item_id = $3 AND revision = $7
        `, [context.auth.workspaceId, params.batchId, params.itemId, revision, body.reason, event.seq, Number(item.revision)]);
        return { itemId: params.itemId, revision, status: 'cancelled' };
      }
    });
  });
}
