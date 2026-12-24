import type { FastifyRequest } from 'fastify';
import type { PoolClient } from 'pg';
import type { CollabConfig } from '../config.js';
import type { DbPool } from '../db.js';
import { requireAuth } from '../auth.js';
import { requiredIdempotencyKey } from '../validation.js';
import { writeOperation, type EventCount, type OperationReceipt, type WriteContext } from '../writer.js';

export interface WriteBaseBody {
  operationId: string;
  epoch: number;
  authzVersion: number;
}

export interface WriteResult<T> {
  receipt: OperationReceipt;
  replayed: boolean;
  result?: T;
}

export async function executeWrite<T, B extends WriteBaseBody>(options: {
  pool: DbPool;
  config: CollabConfig;
  request: FastifyRequest;
  rawBody: unknown;
  body: B;
  action: string;
  operationType: string;
  targetType: string;
  targetId?: string | null;
  eventCount: EventCount;
  lock?: (client: PoolClient) => Promise<void>;
  handler: (context: WriteContext) => Promise<T>;
}): Promise<WriteResult<T>> {
  const auth = requireAuth(options.request);
  requiredIdempotencyKey(options.request.headers['idempotency-key'], options.body.operationId);
  const outcome = await writeOperation(options.pool, options.config, {
    auth,
    method: options.request.method,
    route: options.request.url.split('?', 1)[0]!,
    params: options.request.params as Record<string, string>,
    action: options.action,
    operationType: options.operationType,
    targetType: options.targetType,
    targetId: options.targetId,
    operationId: options.body.operationId,
    epoch: options.body.epoch,
    authzVersion: options.body.authzVersion,
    body: options.rawBody,
    eventCount: options.eventCount,
    lock: options.lock
  }, options.handler);
  return { receipt: outcome.receipt, replayed: outcome.replayed, ...(outcome.value === undefined ? {} : { result: outcome.value }) };
}

export function workspaceParams(request: FastifyRequest): { workspaceId: string } {
  return request.params as { workspaceId: string };
}
