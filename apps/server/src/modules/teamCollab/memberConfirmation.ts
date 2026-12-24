import { createHash, createHmac } from 'node:crypto';
import { canonicalizeCollabJson } from '@litigation/shared';
import type { RemoteCollabConfig } from './remoteConfig.js';

export function memberLogConfirmationBody(
  config: RemoteCollabConfig,
  input: {
    requestOperationId: string;
    targetOperationId: string;
    action: 'delete_log' | 'restore_log';
    logId: string;
    expectedRevision: number;
    epoch: number;
    authzVersion: number;
    reason: string;
    sourceRevision?: number;
    sourceDigest?: string;
    confirmedAt?: string;
  }
): Record<string, unknown> {
  const confirmedAt = input.confirmedAt || new Date().toISOString();
  const approval = {
    kind: 'member_session_double_check',
    acknowledgement: 'CONFIRM',
    confirmedAt,
    proof: ''
  };
  const proofPayload = {
    confirmationProofVersion: 1,
    workspaceId: config.workspaceId,
    memberUuid: config.memberUuid,
    action: input.action,
    targetOperationId: input.targetOperationId,
    target: { type: 'work_log', id: input.logId },
    logId: input.logId,
    batchId: null,
    itemId: null,
    expectedRevision: input.expectedRevision,
    sourceRevision: input.sourceRevision ?? null,
    sourceDigest: input.sourceDigest ?? null,
    reason: input.reason,
    kind: approval.kind,
    acknowledgement: approval.acknowledgement,
    confirmedAt
  };
  const tokenHash = createHash('sha256').update(config.token, 'utf8').digest('hex');
  approval.proof = createHmac('sha256', tokenHash).update(canonicalizeCollabJson(proofPayload), 'utf8').digest('hex');
  return {
    operationId: input.requestOperationId,
    epoch: input.epoch,
    authzVersion: input.authzVersion,
    targetOperationId: input.targetOperationId,
    action: input.action,
    logId: input.logId,
    expectedRevision: input.expectedRevision,
    ...(input.sourceRevision !== undefined ? { sourceRevision: input.sourceRevision } : {}),
    ...(input.sourceDigest ? { sourceDigest: input.sourceDigest } : {}),
    reason: input.reason,
    approval
  };
}
