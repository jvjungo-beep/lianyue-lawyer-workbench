import assert from 'node:assert/strict';
import type { FastifyInstance } from 'fastify';
import { confirmationProof } from '../../src/routes/confirmations.js';

export const TEST_CONFIRMATION_SECRET = 'synthetic-shared-test-confirmation-secret-0123456789';

export interface WriteBody { operationId: string; epoch: number; authzVersion: number; [key: string]: unknown }

export function operation(operationId: string, authzVersion = 1): WriteBody {
  return { operationId, epoch: 1, authzVersion };
}

export async function injectWrite(
  app: FastifyInstance,
  method: 'POST' | 'PATCH',
  url: string,
  token: string,
  body: WriteBody
) {
  return app.inject({
    method, url,
    headers: {
      authorization: `Bearer ${token}`,
      'idempotency-key': body.operationId,
      'content-type': 'application/json'
    },
    payload: JSON.stringify(body)
  });
}

export async function injectRead(app: FastifyInstance, url: string, token: string) {
  return app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${token}` } });
}

export function json<T = any>(response: { body: string }): T {
  return JSON.parse(response.body) as T;
}

export function assertSuccess(response: { statusCode: number; body: string }): void {
  assert.ok(response.statusCode >= 200 && response.statusCode < 300, `${response.statusCode}: ${response.body}`);
}

export async function createLog(
  app: FastifyInstance,
  workspaceId: string,
  token: string,
  input: {
    operationId: string; logId: string; portableCaseId: string | null;
    content: string; logDate?: string; authzVersion?: number;
  }
) {
  const response = await injectWrite(app, 'POST', `/v1/workspaces/${workspaceId}/logs`, token, {
    ...operation(input.operationId, input.authzVersion),
    logId: input.logId,
    portableCaseId: input.portableCaseId,
    logDate: input.logDate ?? '2026-12-24',
    content: input.content
  });
  assertSuccess(response);
  return json(response);
}

export async function confirm(
  app: FastifyInstance,
  workspaceId: string,
  token: string,
  input: {
    memberUuid: string;
    operationId: string; targetOperationId: string;
    action: 'delete_log' | 'restore_log' | 'cancel_daily_item';
    expectedRevision: number; logId?: string; batchId?: string; itemId?: string;
    sourceRevision?: number; sourceDigest?: string;
  }
) {
  const body: any = {
    ...operation(input.operationId),
    targetOperationId: input.targetOperationId,
    action: input.action,
    expectedRevision: input.expectedRevision,
    ...(input.logId ? { logId: input.logId } : {}),
    ...(input.batchId ? { batchId: input.batchId, itemId: input.itemId } : {}),
    ...(input.sourceRevision ? { sourceRevision: input.sourceRevision, sourceDigest: input.sourceDigest } : {}),
    reason: 'Synthetic double-check',
    approval: {
      kind: 'user_double_check', acknowledgement: 'CONFIRM', confirmedAt: new Date().toISOString(),
      proof: '0'.repeat(64)
    }
  };
  body.approval.proof = confirmationProof(
    TEST_CONFIRMATION_SECRET, { workspaceId, memberUuid: input.memberUuid }, body
  );
  const response = await injectWrite(app, 'POST', `/v1/workspaces/${workspaceId}/confirmations`, token, body);
  assertSuccess(response);
  return json(response).result.confirmationId as string;
}
