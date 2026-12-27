import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { AuthContext } from './auth.js';
import { recheckAuthentication } from './auth.js';
import type { CollabConfig } from './config.js';
import type { DbPool } from './db.js';
import { AppError } from './errors.js';
import { requestFingerprint } from './fingerprint.js';
import { assertOperationRead } from './permissions.js';
import { authorizeLog } from './logPolicy.js';
import { assertDurability, assertContinuousDurability, durabilityEvidence } from './durabilityFence.js';

export { assertDurability } from './durabilityFence.js';

export interface OperationReceipt {
  workspaceId: string;
  memberUuid?: string;
  requestFingerprint?: string;
  operationId: string;
  status: 'committed';
  state: 'committed';
  epoch: number;
  authzVersion: number;
  objectType: string;
  objectId: string;
  revision?: number;
  objectVersions: Array<{ objectType: string; objectId: string; previousRevision: number | null; newRevision: number | null }>;
  lastSeq: number;
  durableWatermark: number;
  committedAt: string;
  protectionLevel: 'isolated' | 'protected';
  nonProduction: boolean;
  confirmationIds?: string[];
}

export interface EmittedEvent {
  eventId: string;
  seq: number;
}

export interface EventInput {
  objectType: string;
  objectId: string;
  previousRevision?: number | null;
  newRevision?: number | null;
  action: string;
  payload: Record<string, unknown>;
}

export class WriteContext {
  private emitted = 0;
  readonly transactionId = randomUUID();
  readonly objectVersions: OperationReceipt['objectVersions'] = [];
  readonly confirmationIds: string[] = [];

  constructor(
    readonly client: PoolClient,
    readonly auth: AuthContext,
    readonly operationId: string,
    readonly firstSeq: number,
    readonly eventCount: number,
    readonly epoch: number,
    readonly requestAuthzVersion: number
  ) {}

  async emit(input: EventInput): Promise<EmittedEvent> {
    this.emitted += 1;
    if (this.emitted > this.eventCount) throw new Error('Route emitted more events than declared.');
    const eventId = randomUUID();
    const seq = this.firstSeq + this.emitted;
    await this.client.query(`
      INSERT INTO collab_events(
        workspace_id, seq, event_id, transaction_id, transaction_index, transaction_count,
        operation_id, object_type, object_id, previous_revision, new_revision,
        action, actor_member_uuid, payload
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb)
    `, [
      this.auth.workspaceId, seq, eventId, this.transactionId, this.emitted, this.eventCount,
      this.operationId, input.objectType, input.objectId, input.previousRevision ?? null,
      input.newRevision ?? null, input.action, this.auth.memberUuid, JSON.stringify(input.payload)
    ]);
    this.objectVersions.push({
      objectType: input.objectType,
      objectId: input.objectId,
      previousRevision: input.previousRevision ?? null,
      newRevision: input.newRevision ?? null
    });
    return { eventId, seq };
  }
}

export type EventCount = number | ((client: PoolClient) => Promise<number>);

export interface WriteRequest {
  auth: AuthContext;
  method: string;
  route: string;
  params: Record<string, string>;
  action: string;
  operationType: string;
  targetType: string;
  targetId?: string | null;
  operationId: string;
  epoch: number;
  authzVersion: number;
  body: unknown;
  eventCount: EventCount;
  lock?: (client: PoolClient) => Promise<void>;
}

export interface WriteOutcome<T> {
  replayed: boolean;
  receipt: OperationReceipt;
  value?: T;
}

async function assertOperationReadV2(
  client: PoolClient,
  auth: AuthContext,
  targetType: string,
  targetId: string | null,
  receipt: { objectVersions: Array<{ objectType: string; objectId: string }> } | null
): Promise<void> {
  const objects = (receipt?.objectVersions ?? [])
    .filter((entry) => entry.objectType === 'work_log')
    .map((entry) => entry.objectId);
  if (targetType === 'work_log' && targetId && !objects.includes(targetId)) objects.push(targetId);
  for (const logId of objects) {
    const read = await authorizeLog({ client, auth, action: 'read', resource: { logId } });
    if (read.allow) continue;
    const deleted = await authorizeLog({ client, auth, action: 'view_deleted', resource: { logId } });
    if (deleted.allow) continue;
    throw new AppError(403, 'OPERATION_NOT_VISIBLE', 'The operation is outside the current authorized scope.');
  }
}

function safeSequence(value: string | number): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) throw new Error('Workspace sequence exceeds safe API range.');
  return parsed;
}

type OperationStatus = 'processing' | 'committed' | 'rejected' | 'unknown';

interface OperationEvidence {
  eventCount: number;
  projectionCount: number;
  projectionsConsistent: boolean;
}

/**
 * Reads only committed evidence while the caller holds the workspace head lock.
 * An active writer owns that lock, so its uncommitted events cannot be mistaken
 * for a crashed execution. Projection evidence is diagnostic: without a
 * committed receipt it never proves that replay is safe.
 */
async function inspectOperationEvidence(
  client: PoolClient,
  workspaceId: string,
  operationId: string
): Promise<OperationEvidence> {
  const events = await client.query<{
    seq: string; event_id: string; object_type: string; object_id: string; new_revision: string | null;
  }>(`
    SELECT seq, event_id, object_type, object_id, new_revision
    FROM collab_events
    WHERE workspace_id = $1 AND operation_id = $2
    ORDER BY seq
  `, [workspaceId, operationId]);
  let projectionCount = 0;
  let projectionsConsistent = true;
  for (const event of events.rows) {
    let result;
    if (event.object_type === 'work_log') {
      result = await client.query<{ current_revision: string; last_seq: string }>(
        'SELECT current_revision, last_seq FROM work_logs WHERE workspace_id = $1 AND log_id = $2',
        [workspaceId, event.object_id]
      );
    } else if (event.object_type === 'team_todo') {
      result = await client.query<{ last_seq: string }>(
        'SELECT last_seq FROM team_todos WHERE workspace_id = $1 AND todo_id = $2',
        [workspaceId, event.object_id]
      );
    } else if (event.object_type === 'daily_batch') {
      result = await client.query<{ revision: string; last_seq: string }>(
        'SELECT revision, last_seq FROM daily_log_batches WHERE workspace_id = $1 AND batch_id = $2',
        [workspaceId, event.object_id]
      );
    } else if (event.object_type === 'daily_item') {
      result = await client.query<{ revision: string; last_seq: string }>(
        'SELECT revision, last_seq FROM daily_log_items WHERE workspace_id = $1 AND item_id = $2',
        [workspaceId, event.object_id]
      );
    } else if (event.object_type === 'confirmation' || event.object_type === 'daily_confirmation') {
      result = await client.query<{ confirmation_id: string }>(
        'SELECT confirmation_id FROM action_confirmations WHERE workspace_id = $1 AND confirmation_id = $2',
        [workspaceId, event.object_id]
      );
      if (result.rowCount === 0) {
        // P2-4：V2 一次性确认写入 log_change_confirmations，同一事件类型回查需覆盖两张表。
        result = await client.query<{ confirmation_id: string }>(
          'SELECT confirmation_id FROM log_change_confirmations WHERE workspace_id = $1 AND confirmation_id = $2',
          [workspaceId, event.object_id]
        );
      }
    } else {
      projectionsConsistent = false;
      continue;
    }
    const projection = result.rows[0] as Record<string, unknown> | undefined;
    if (!projection) {
      projectionsConsistent = false;
      continue;
    }
    projectionCount += 1;
    if (projection.last_seq !== undefined && Number(projection.last_seq) !== Number(event.seq)) {
      projectionsConsistent = false;
    }
    const revision = projection.current_revision ?? projection.revision;
    if (revision !== undefined && event.new_revision !== null && Number(revision) !== Number(event.new_revision)) {
      projectionsConsistent = false;
    }
  }
  return { eventCount: events.rowCount ?? events.rows.length, projectionCount, projectionsConsistent };
}

function unknownOperation(details: OperationEvidence): AppError {
  return new AppError(409, 'OPERATION_UNKNOWN',
    'Committed events exist without a trustworthy receipt; manual reconciliation is required and replay is forbidden.', {
      reason: 'RECONCILIATION_REQUIRED', ...details
    });
}

async function registerAttempt(
  pool: DbPool,
  config: CollabConfig,
  request: WriteRequest,
  fingerprint: string
): Promise<string | null> {
  const client = await pool.connect();
  let committedUncertainEvidence = false;
  try {
    await client.query('BEGIN');
    await recheckAuthentication(client, request.auth);
    const workspace = await client.query<{ epoch: string; authz_version: string; head_seq: string; durable_seq: string }>(`
      SELECT w.epoch, w.authz_version, h.head_seq, h.durable_seq FROM workspaces w
      JOIN workspace_heads h ON h.workspace_id = w.workspace_id
      WHERE w.workspace_id = $1 FOR UPDATE OF h
    `, [request.auth.workspaceId]);
    if (!workspace.rows[0]) throw new AppError(404, 'NOT_FOUND', 'Workspace not found.');
    const find = () => client.query<{
      actor_member_uuid: string; request_fingerprint: string; status: OperationStatus;
      receipt: OperationReceipt | null; lease_expires_at: Date | null;
    }>(`
      SELECT actor_member_uuid, request_fingerprint, status, receipt, lease_expires_at
      FROM collab_operations
      WHERE workspace_id = $1 AND operation_id = $2 FOR UPDATE
    `, [request.auth.workspaceId, request.operationId]);
    let existing = (await find()).rows[0];
    if (!existing) {
      assertContinuousDurability(config, Number(workspace.rows[0].head_seq), Number(workspace.rows[0].durable_seq));
      if (Number(workspace.rows[0].epoch) !== request.epoch) {
        throw new AppError(409, 'EPOCH_MISMATCH', 'The workspace epoch has changed.');
      }
      if (Number(workspace.rows[0].authz_version) !== request.authzVersion) {
        throw new AppError(409, 'AUTHZ_VERSION_MISMATCH', 'The authorization version has changed.');
      }
      const executionId = randomUUID();
      const inserted = await client.query(`
        INSERT INTO collab_operations(
          workspace_id, operation_id, actor_member_uuid, operation_type, target_type, target_id,
          original_epoch, request_authz_version, request_fingerprint, execution_id, status,
          lease_expires_at, attempt_count, last_attempt_at
        ) VALUES (
          $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'processing',
          now() + ($11::text || ' milliseconds')::interval,1,now()
        )
        ON CONFLICT (workspace_id, operation_id) DO NOTHING
        RETURNING execution_id
      `, [request.auth.workspaceId, request.operationId, request.auth.memberUuid, request.operationType,
        request.targetType, request.targetId ?? null, request.epoch, request.authzVersion, fingerprint, executionId,
        String(config.operationLeaseMs)]);
      if (inserted.rowCount === 1) {
        await client.query('COMMIT');
        return executionId;
      }
      existing = (await find()).rows[0];
    }
    if (!existing) throw new Error('Operation registration did not become visible.');
    if (existing.actor_member_uuid !== request.auth.memberUuid) {
      throw new AppError(403, 'OPERATION_NOT_VISIBLE', 'This operation belongs to another member.');
    }
    if (existing.request_fingerprint !== fingerprint) {
      throw new AppError(409, 'IDEMPOTENCY_MISMATCH', 'The operation key was already used for a different request.');
    }
    if (existing.status === 'processing') {
      const evidence = await inspectOperationEvidence(client, request.auth.workspaceId, request.operationId);
      if (evidence.eventCount > 0 || existing.receipt !== null) {
        await client.query(`
          UPDATE collab_operations
          SET status = 'unknown', error_code = 'RECONCILIATION_REQUIRED',
            reconciliation_reason = 'COMMITTED_EVENTS_WITHOUT_RECEIPT',
            lease_expires_at = NULL, completed_at = now()
          WHERE workspace_id = $1 AND operation_id = $2 AND status = 'processing'
        `, [request.auth.workspaceId, request.operationId]);
        await client.query('COMMIT');
        committedUncertainEvidence = true;
        throw unknownOperation(evidence);
      }
      if (existing.lease_expires_at && existing.lease_expires_at.getTime() > Date.now()) {
        throw new AppError(409, 'OPERATION_IN_PROGRESS', 'The original operation is already processing.');
      }
      // No committed event and no receipt can belong to the expired attempt.
      // A new execution id makes the recovery attempt explicit and auditable.
      const executionId = randomUUID();
      const recovered = await client.query(`
        UPDATE collab_operations
        SET execution_id = $3, lease_expires_at = now() + ($4::text || ' milliseconds')::interval,
          attempt_count = attempt_count + 1, last_attempt_at = now(),
          completed_at = NULL, error_code = NULL, reconciliation_reason = NULL
        WHERE workspace_id = $1 AND operation_id = $2 AND status = 'processing'
        RETURNING execution_id
      `, [request.auth.workspaceId, request.operationId, executionId, String(config.operationLeaseMs)]);
      if (recovered.rowCount !== 1) throw new Error('Expired operation lease could not be recovered.');
      await client.query('COMMIT');
      return executionId;
    }
    if (existing.status === 'unknown') {
      throw new AppError(409, 'OPERATION_UNKNOWN',
        'The operation requires manual reconciliation and cannot be replayed.', {
          reason: 'RECONCILIATION_REQUIRED'
        });
    }
    if (existing.status === 'rejected') {
      throw new AppError(409, 'OPERATION_REJECTED', 'The original operation was rejected; preserve the draft and reconcile it.');
    }
    await client.query('COMMIT');
    return null;
  } catch (error) {
    if (!committedUncertainEvidence) await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function writeOperation<T>(
  pool: DbPool,
  config: CollabConfig,
  request: WriteRequest,
  handler: (context: WriteContext) => Promise<T>
): Promise<WriteOutcome<T>> {
  await assertDurability(pool, config);
  const fingerprint = requestFingerprint(request);
  const executionId = await registerAttempt(pool, config, request, fingerprint);
  const client = await pool.connect();
  let operationRegistered = false;
  let savepointCreated = false;
  try {
    await client.query('BEGIN');
    const headResult = await client.query<{
      epoch: string; authz_version: string; head_seq: string; durable_seq: string;
    }>(`
      SELECT w.epoch, w.authz_version, h.head_seq, h.durable_seq
      FROM workspace_heads h JOIN workspaces w ON w.workspace_id = h.workspace_id
      WHERE h.workspace_id = $1
      FOR UPDATE OF h
    `, [request.auth.workspaceId]);
    const head = headResult.rows[0];
    if (!head) throw new AppError(404, 'NOT_FOUND', 'Workspace not found.');
    await recheckAuthentication(client, request.auth);
    const existing = await client.query<{
      actor_member_uuid: string; request_fingerprint: string; execution_id: string; status: OperationStatus;
      receipt: OperationReceipt | null; error_code: string | null;
    }>(`
      SELECT actor_member_uuid, request_fingerprint, execution_id, status, receipt, error_code
      FROM collab_operations WHERE workspace_id = $1 AND operation_id = $2
    `, [request.auth.workspaceId, request.operationId]);
    const previous = existing.rows[0];
    if (previous) {
      if (previous.actor_member_uuid !== request.auth.memberUuid) {
        throw new AppError(403, 'OPERATION_NOT_VISIBLE', 'This operation belongs to another member.');
      }
      if (previous.request_fingerprint !== fingerprint) {
        throw new AppError(409, 'IDEMPOTENCY_MISMATCH', 'The operation key was already used for a different request.');
      }
      if (previous.status === 'committed' && previous.receipt) {
        if (request.auth.policyMode === 'strict_v2') {
          await assertOperationReadV2(client, request.auth, request.targetType, request.targetId ?? null, previous.receipt);
        } else {
          await assertOperationRead(
            client, request.auth, request.targetType, request.targetId ?? null, previous.receipt
          );
        }
        await client.query('COMMIT');
        return { replayed: true, receipt: previous.receipt };
      }
      if (previous.status === 'processing' && previous.execution_id !== executionId) {
        throw new AppError(409, 'OPERATION_IN_PROGRESS', 'The original operation is still being processed.');
      }
      if (previous.status === 'unknown') {
        throw new AppError(409, 'OPERATION_UNKNOWN',
          'The operation requires manual reconciliation and cannot be replayed.', {
            reason: previous.error_code ?? 'RECONCILIATION_REQUIRED'
          });
      }
      if (previous.status === 'rejected') {
        throw new AppError(409, 'OPERATION_REJECTED', 'The original operation was rejected; preserve the draft and reconcile it.', {
          reason: previous.error_code
        });
      }
    }
    if (!previous) throw new Error('Registered operation disappeared before execution.');
    operationRegistered = executionId !== null;
    if (Number(head.epoch) !== request.epoch) {
      throw new AppError(409, 'EPOCH_MISMATCH', 'The workspace epoch has changed.', { currentEpoch: Number(head.epoch) });
    }
    if (Number(head.authz_version) !== request.authzVersion) {
      throw new AppError(409, 'AUTHZ_VERSION_MISMATCH', 'The authorization version has changed.', {
        currentAuthzVersion: Number(head.authz_version)
      });
    }
    assertContinuousDurability(config, safeSequence(head.head_seq), safeSequence(head.durable_seq));
    if (request.lock) await request.lock(client);
    const eventCount = typeof request.eventCount === 'function'
      ? await request.eventCount(client)
      : request.eventCount;
    if (!Number.isSafeInteger(eventCount) || eventCount < 0) throw new Error('Invalid event count.');
    await client.query('SAVEPOINT operation_attempt');
    savepointCreated = true;

    await assertDurability(client, config);
    const oldHead = safeSequence(head.head_seq);
    const newHead = oldHead + eventCount;
    if (eventCount > 0) {
      await client.query(`
        UPDATE workspace_heads SET head_seq = $2, durable_seq = $2, updated_at = now()
        WHERE workspace_id = $1
      `, [request.auth.workspaceId, newHead]);
    }
    const context = new WriteContext(
      client, request.auth, request.operationId, oldHead, eventCount,
      request.epoch, request.authzVersion
    );
    const value = await handler(context);
    if (context.objectVersions.length !== eventCount) {
      throw new Error(`Route declared ${eventCount} events but emitted ${context.objectVersions.length}.`);
    }
    const evidence = durabilityEvidence(config);
    const receipt: OperationReceipt = {
      workspaceId: request.auth.workspaceId,
      memberUuid: request.auth.memberUuid,
      requestFingerprint: fingerprint,
      operationId: request.operationId,
      status: 'committed',
      state: 'committed',
      epoch: request.epoch,
      authzVersion: request.authzVersion,
      objectType: context.objectVersions[0]?.objectType ?? request.targetType,
      objectId: context.objectVersions[0]?.objectId ?? request.targetId ?? '',
      ...(context.objectVersions[0]?.newRevision ? { revision: context.objectVersions[0].newRevision } : {}),
      objectVersions: context.objectVersions,
      lastSeq: newHead,
      durableWatermark: newHead,
      committedAt: new Date().toISOString(),
      protectionLevel: evidence.protectionLevel,
      nonProduction: evidence.nonProduction,
      ...(context.confirmationIds.length ? { confirmationIds: [...context.confirmationIds] } : {})
    };
    const committed = await client.query(`
      UPDATE collab_operations
      SET status = 'committed', receipt = $3::jsonb, last_seq = $4, completed_at = now(),
        lease_expires_at = NULL
      WHERE workspace_id = $1 AND operation_id = $2 AND status = 'processing' AND execution_id = $5
    `, [request.auth.workspaceId, request.operationId, JSON.stringify(receipt), newHead, executionId]);
    if (committed.rowCount !== 1) throw new Error('The executing lease no longer owns this operation.');
    await client.query('COMMIT');
    return { replayed: false, receipt, value };
  } catch (error) {
    if (operationRegistered && error instanceof AppError && error.statusCode >= 400 && error.statusCode < 500) {
      try {
        if (savepointCreated) {
          await client.query('ROLLBACK TO SAVEPOINT operation_attempt');
          await client.query('RELEASE SAVEPOINT operation_attempt');
        }
        await client.query(`
          UPDATE collab_operations
          SET status = 'rejected', error_code = $3, completed_at = now(), lease_expires_at = NULL
          WHERE workspace_id = $1 AND operation_id = $2 AND status = 'processing' AND execution_id = $4
        `, [request.auth.workspaceId, request.operationId, error.code, executionId]);
        await client.query('COMMIT');
      } catch (rejectionError) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw rejectionError;
      }
    } else {
      await client.query('ROLLBACK').catch(() => undefined);
    }
    throw error;
  } finally {
    client.release();
  }
}
