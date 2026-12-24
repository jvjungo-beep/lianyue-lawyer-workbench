import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { AuthContext } from './auth.js';
import { recheckAuthentication } from './auth.js';
import type { CollabConfig } from './config.js';
import type { DbPool } from './db.js';
import { AppError } from './errors.js';
import { requestFingerprint } from './fingerprint.js';
import { assertOperationRead } from './permissions.js';

export interface OperationReceipt {
  workspaceId: string;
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

export async function assertDurability(client: PoolClient | DbPool, config: CollabConfig): Promise<void> {
  if (config.productionProtectionError) {
    throw new AppError(503, 'DURABILITY_NOT_READY', config.productionProtectionError);
  }
  if (config.durabilityMode === 'isolated') {
    if (config.env === 'production') throw new AppError(503, 'DURABILITY_NOT_READY', 'Isolated durability is forbidden in production.');
    return;
  }
  if (config.durabilityMode !== 'postgres-sync' || !config.durabilityStandbyName) {
    throw new AppError(503, 'DURABILITY_NOT_READY', 'No protected durability mode is configured.');
  }
  const settings = await client.query<{ synchronous_commit: string }>('SHOW synchronous_commit');
  if (!['on', 'remote_apply'].includes(settings.rows[0]?.synchronous_commit ?? '')) {
    throw new AppError(503, 'DURABILITY_NOT_READY', 'synchronous_commit must be on or remote_apply.');
  }
  const replica = await client.query(`
    SELECT 1 FROM pg_stat_replica
    WHERE application_name = $1 AND state = 'streaming' AND sync_state = 'sync'
    LIMIT 1
  `, [config.durabilityStandbyName]);
  if (replica.rowCount !== 1) {
    throw new AppError(503, 'DURABILITY_NOT_READY', 'The configured synchronous replica is not currently persistent and streaming.');
  }
}

function safeSequence(value: string | number): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) throw new Error('Workspace sequence exceeds safe API range.');
  return parsed;
}

async function registerAttempt(pool: DbPool, request: WriteRequest, fingerprint: string): Promise<string | null> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await recheckAuthentication(client, request.auth);
    const workspace = await client.query<{ epoch: string; authz_version: string }>(`
      SELECT w.epoch, w.authz_version FROM workspaces w
      JOIN workspace_heads h ON h.workspace_id = w.workspace_id
      WHERE w.workspace_id = $1 FOR UPDATE OF h
    `, [request.auth.workspaceId]);
    if (!workspace.rows[0]) throw new AppError(404, 'NOT_FOUND', 'Workspace not found.');
    const find = () => client.query<{
      actor_member_uuid: string; request_fingerprint: string;
      status: 'processing' | 'committed' | 'rejected';
    }>(`
      SELECT actor_member_uuid, request_fingerprint, status FROM collab_operations
      WHERE workspace_id = $1 AND operation_id = $2 FOR UPDATE
    `, [request.auth.workspaceId, request.operationId]);
    let existing = (await find()).rows[0];
    if (!existing) {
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
          original_epoch, request_authz_version, request_fingerprint, execution_id, status
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'processing')
        ON CONFLICT (workspace_id, operation_id) DO NOTHING
        RETURNING execution_id
      `, [request.auth.workspaceId, request.operationId, request.auth.memberUuid, request.operationType,
        request.targetType, request.targetId ?? null, request.epoch, request.authzVersion, fingerprint, executionId]);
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
      throw new AppError(409, 'OPERATION_IN_PROGRESS', 'The original operation is already processing or requires reconciliation.');
    }
    if (existing.status === 'rejected') {
      throw new AppError(409, 'OPERATION_REJECTED', 'The original operation was rejected; preserve the draft and reconcile it.');
    }
    await client.query('COMMIT');
    return null;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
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
  const executionId = await registerAttempt(pool, request, fingerprint);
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
      actor_member_uuid: string; request_fingerprint: string; execution_id: string; status: 'processing' | 'committed' | 'rejected';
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
        await assertOperationRead(
          client, request.auth, request.targetType, request.targetId ?? null, previous.receipt
        );
        await client.query('COMMIT');
        return { replayed: true, receipt: previous.receipt };
      }
      if (previous.status === 'processing' && previous.execution_id !== executionId) {
        throw new AppError(409, 'OPERATION_IN_PROGRESS', 'The original operation is still being processed.');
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
    const receipt: OperationReceipt = {
      workspaceId: request.auth.workspaceId,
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
      protectionLevel: config.durabilityMode === 'postgres-sync' ? 'protected' : 'isolated',
      nonProduction: config.env !== 'production',
      ...(context.confirmationIds.length ? { confirmationIds: [...context.confirmationIds] } : {})
    };
    await client.query(`
      UPDATE collab_operations
      SET status = 'committed', receipt = $3::jsonb, last_seq = $4, completed_at = now()
      WHERE workspace_id = $1 AND operation_id = $2 AND status = 'processing'
    `, [request.auth.workspaceId, request.operationId, JSON.stringify(receipt), newHead]);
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
          UPDATE collab_operations SET status = 'rejected', error_code = $3, completed_at = now()
          WHERE workspace_id = $1 AND operation_id = $2 AND status = 'processing'
        `, [request.auth.workspaceId, request.operationId, error.code]);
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
