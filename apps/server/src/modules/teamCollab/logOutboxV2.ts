import { createHash, createHmac, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  WORK_LOG_PROTOCOL_VERSION_V2, canonicalizeCollabJson, fingerprintWorkLogRequestV2,
  type WorkLogOutboxRecordV2, type WorkLogV2Receipt
} from '@litigation/shared';
import { RemoteCollabError } from './remoteClient.js';
import {
  WorkLogV2Error, enqueueOutboxV2, getOutboxInternalV2, getProfilePublicV2, getSyncStateV2,
  listOutboxInternalV2, listOutboxV2, markSyncDegradedV2, lockAndClearCursorV2,
  assertAndAdvanceClockV2, updateOutboxV2, recordAuthorityV2,
  type OutboxInternalRow
} from './logLocalStoreV2.js';
import { getProfileCredential } from './logProfiles.js';
import { workLogV2Request } from './logRemoteV2Client.js';

const RETRY_BACKOFF_MS = [2_000, 5_000, 15_000, 30_000, 60_000];

export function isCentralConfirmedReceiptV2(receipt: WorkLogV2Receipt | Record<string, unknown> | null | undefined): boolean {
  if (!receipt || typeof receipt !== 'object') return false;
  const value = receipt as Record<string, unknown>;
  return value.state === 'committed'
    && value.protectionLevel === 'protected'
    && value.nonProduction === false
    && Number.isSafeInteger(Number(value.lastSeq))
    && Number.isSafeInteger(Number(value.durableWatermark))
    && Number(value.lastSeq) <= Number(value.durableWatermark);
}

function requirePersonalProfile(db: DatabaseSync, profileId: string) {
  const profile = getProfilePublicV2(db, profileId);
  if (!profile) throw new WorkLogV2Error('未找到本机同步分区', 404, 'PROFILE_NOT_FOUND');
  if (profile.spaceKind !== 'personal' || profile.mode !== 'personal_sync') {
    throw new WorkLogV2Error('当前分区不是已启用的个人同步空间', 409, 'PROFILE_MODE_INVALID');
  }
  if (!profile.featureFlags.personalSync) {
    throw new WorkLogV2Error('该工作区个人日志同步开关未开启', 403, 'FEATURE_DISABLED');
  }
  return profile;
}

function requireSyncStateReady(db: DatabaseSync, profileId: string) {
  const state = getSyncStateV2(db, profileId);
  if (!state || state.epoch === null || state.authz_version === null) {
    throw new WorkLogV2Error('本机尚无已核验的授权快照，请先同步', 409, 'PROFILE_NOT_SYNCED');
  }
  if (state.locked === 1) {
    throw new WorkLogV2Error('本机同步分区已锁定，请重新验权并同步', 409, 'PROFILE_LOCKED', { message: state.message ?? '' });
  }
  return state;
}

function nowIso(now: Date): string {
  return now.toISOString();
}

async function confirmRequestV2(db: DatabaseSync, profileId: string, input: {
  targetOperationId: string;
  action: 'delete_log' | 'restore_log';
  logId: string;
  expectedRevision: number;
  sourceRevision?: number | null;
  sourceDigest?: string | null;
  reason: string;
  now?: Date;
}): Promise<{ confirmationId: string; expiresAt?: string }> {
  const profile = requirePersonalProfile(db, profileId);
  const state = requireSyncStateReady(db, profileId);
  const credential = getProfileCredential(profileId);
  const tokenHash = createHash('sha256').update(credential.token, 'utf8').digest('hex');
  const confirmedAt = nowIso(input.now ?? new Date());
  const requestOperationId = `confirm-${randomUUID()}`;
  const approval = {
    kind: 'member_session_double_check' as const,
    acknowledgement: 'CONFIRM' as const,
    confirmedAt,
    proof: ''
  };
  approval.proof = createHmac('sha256', tokenHash).update(canonicalizeCollabJson({
    confirmationProofVersion: 2,
    protocolVersion: 2,
    workspaceId: profile.workspaceId,
    memberUuid: profile.memberUuid,
    deviceId: profile.deviceId,
    action: input.action,
    targetOperationId: input.targetOperationId,
    logId: input.logId,
    expectedRevision: input.expectedRevision,
    sourceRevision: input.sourceRevision ?? null,
    sourceDigest: input.sourceDigest ?? null,
    reason: input.reason,
    kind: approval.kind,
    acknowledgement: approval.acknowledgement,
    confirmedAt
  }), 'utf8').digest('hex');
  const body = {
    protocolVersion: 2,
    operationId: requestOperationId,
    epoch: Number(state.epoch),
    authzVersion: Number(state.authz_version),
    targetOperationId: input.targetOperationId,
    action: input.action,
    logId: input.logId,
    expectedRevision: input.expectedRevision,
    ...(input.sourceRevision !== undefined ? { sourceRevision: input.sourceRevision } : {}),
    ...(input.sourceDigest !== undefined ? { sourceDigest: input.sourceDigest } : {}),
    reason: input.reason,
    approval
  };
  const response = await workLogV2Request<{ result?: { confirmationId?: string; expiresAt?: string } }>(profileId, {
    method: 'POST', path: `/v2/workspaces/${encodeURIComponent(profile.workspaceId)}/confirmations`,
    operationId: requestOperationId, body
  });
  const confirmationId = response?.result?.confirmationId;
  if (typeof confirmationId !== 'string' || !confirmationId) {
    throw new WorkLogV2Error('中央未返回一次性确认标识', 502, 'CONFIRMATION_MISSING');
  }
  return { confirmationId, ...(response.result?.expiresAt ? { expiresAt: response.result.expiresAt } : {}) };
}

export async function createWorkLogDeleteConfirmationV2(
  db: DatabaseSync, profileId: string, input: { targetOperationId: string; logId: string; expectedRevision: number; reason: string; now?: Date }
): Promise<{ confirmationId: string; expiresAt?: string }> {
  return confirmRequestV2(db, profileId, { ...input, action: 'delete_log' });
}

export async function createWorkLogRestoreConfirmationV2(
  db: DatabaseSync, profileId: string, input: {
    targetOperationId: string; logId: string; expectedRevision: number;
    sourceRevision: number; sourceDigest: string; reason: string; now?: Date;
  }
): Promise<{ confirmationId: string; expiresAt?: string }> {
  return confirmRequestV2(db, profileId, { ...input, action: 'restore_log' });
}

async function enqueueAndFlush(
  db: DatabaseSync,
  profileId: string,
  input: {
    action: string;
    method: 'POST' | 'PATCH' | 'DELETE';
    path: string;
    operationId?: string;
    targetId?: string | null;
    logId?: string | null;
    portableCaseId?: string | null;
    expectedRevision?: number | null;
    body: Record<string, unknown>;
    offline?: boolean;
    now?: Date;
  }
): Promise<WorkLogOutboxRecordV2> {
  const profile = requirePersonalProfile(db, profileId);
  const state = requireSyncStateReady(db, profileId);
  const now = input.now ?? new Date();
  if (!assertAndAdvanceClockV2(db, profileId, now.getTime())) {
    throw new WorkLogV2Error('检测到时钟回拨，旧数据与发送队列已锁定', 409, 'CLOCK_ROLLBACK');
  }
  const credential = getProfileCredential(profileId);
  const operationId = input.operationId ?? `op-${randomUUID()}`;
  const epoch = Number(state.epoch);
  const authzVersion = Number(state.authz_version);
  const body = {
    ...input.body,
    protocolVersion: WORK_LOG_PROTOCOL_VERSION_V2,
    operationId,
    epoch,
    authzVersion
  };
  const fingerprint = fingerprintWorkLogRequestV2({
    actorMemberUuid: profile.memberUuid,
    workspaceId: profile.workspaceId,
    epoch,
    method: input.method,
    path: input.path,
    operationId,
    body
  });
  const { record } = enqueueOutboxV2(db, credential.key, {
    profileId,
    operationId,
    action: input.action,
    method: input.method,
    path: input.path,
    targetId: input.targetId ?? input.logId ?? null,
    logId: input.logId ?? null,
    portableCaseId: input.portableCaseId ?? null,
    expectedRevision: input.expectedRevision ?? null,
    request: body,
    requestFingerprint: fingerprint,
    now: nowIso(now)
  });
  if (input.offline === true) return record;
  try {
    await flushWorkLogOutboxV2(db, profileId, { now, onlyOperationId: operationId });
  } catch (error) {
    if (error instanceof RemoteCollabError && error.statusCode === 503) {
      // 网络故障已落为 unknown 或保留 queued_local，由调用方展示待核实/待同步状态。
    } else if (error instanceof RemoteCollabError) {
      throw error;
    } else if (error instanceof WorkLogV2Error) {
      throw error;
    } else {
      throw error;
    }
  }
  const updated = getOutboxInternalV2(db, credential.key, profileId, operationId);
  if (!updated) throw new WorkLogV2Error('未决操作丢失', 500, 'OUTBOX_LOST');
  return toPublic(credential.key, updated);
}

function toPublic(key: Buffer, row: OutboxInternalRow): WorkLogOutboxRecordV2 {
  return {
    profileId: row.profile_id,
    operationId: row.operation_id,
    action: row.action,
    ...(row.target_id ? { targetId: row.target_id } : {}),
    ...(row.log_id ? { logId: row.log_id } : {}),
    ...(row.portable_case_id ? { portableCaseId: row.portable_case_id } : {}),
    state: row.state,
    ...(row.error_code ? { errorCode: row.error_code } : {}),
    attemptCount: Number(row.attempt_count),
    ...(row.next_retry_at ? { nextRetryAt: row.next_retry_at } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.receipt ? { receipt: row.receipt as any } : {}),
    ...(row.conflictCurrent ? { conflictCurrent: row.conflictCurrent } : {})
  };
}

export async function enqueueWorkLogCreateV2(db: DatabaseSync, profileId: string, input: {
  portableCaseId: string; logDate: string; content: string; logId?: string; operationId?: string;
  clientVisible?: boolean; sourceReference?: string | null; offline?: boolean; now?: Date;
}): Promise<WorkLogOutboxRecordV2> {
  const profile = requirePersonalProfile(db, profileId);
  const logId = input.logId ?? `log-${randomUUID()}`;
  return enqueueAndFlush(db, profileId, {
    action: 'log.create', method: 'POST',
    path: `/v2/workspaces/${encodeURIComponent(profile.workspaceId)}/logs`,
    operationId: input.operationId, targetId: logId, logId, portableCaseId: input.portableCaseId,
    body: {
      logId, portableCaseId: input.portableCaseId, logDate: input.logDate, content: input.content,
      audience: 'personal', clientVisible: input.clientVisible === true,
      ...(input.sourceReference ? { sourceReference: input.sourceReference } : {})
    },
    offline: input.offline, now: input.now
  });
}

export async function enqueueWorkLogUpdateV2(db: DatabaseSync, profileId: string, input: {
  logId: string; expectedRevision: number; logDate?: string; content?: string;
  clientVisible?: boolean; reason?: string; operationId?: string; offline?: boolean; now?: Date;
}): Promise<WorkLogOutboxRecordV2> {
  const profile = requirePersonalProfile(db, profileId);
  return enqueueAndFlush(db, profileId, {
    action: 'log.update', method: 'PATCH',
    path: `/v2/workspaces/${encodeURIComponent(profile.workspaceId)}/logs/${encodeURIComponent(input.logId)}`,
    operationId: input.operationId, targetId: input.logId, logId: input.logId,
    expectedRevision: input.expectedRevision,
    body: {
      expectedRevision: input.expectedRevision,
      ...(input.logDate !== undefined ? { logDate: input.logDate } : {}),
      ...(input.content !== undefined ? { content: input.content } : {}),
      ...(input.clientVisible !== undefined ? { clientVisible: input.clientVisible } : {}),
      ...(input.reason ? { reason: input.reason } : {})
    },
    offline: input.offline, now: input.now
  });
}

export async function enqueueWorkLogDeleteV2(db: DatabaseSync, profileId: string, input: {
  logId: string; expectedRevision: number; confirmationId: string; operationId: string; reason: string;
  offline?: boolean; now?: Date;
}): Promise<WorkLogOutboxRecordV2> {
  const profile = requirePersonalProfile(db, profileId);
  return enqueueAndFlush(db, profileId, {
    action: 'log.delete', method: 'POST',
    path: `/v2/workspaces/${encodeURIComponent(profile.workspaceId)}/logs/${encodeURIComponent(input.logId)}/delete`,
    operationId: input.operationId, targetId: input.logId, logId: input.logId,
    expectedRevision: input.expectedRevision,
    body: {
      expectedRevision: input.expectedRevision, confirmationId: input.confirmationId, reason: input.reason
    },
    offline: input.offline, now: input.now
  });
}

export async function enqueueWorkLogRestoreV2(db: DatabaseSync, profileId: string, input: {
  logId: string; expectedRevision: number; sourceRevision: number; sourceDigest: string; reason: string;
  operationId: string; confirmationId?: string; offline?: boolean; now?: Date;
}): Promise<WorkLogOutboxRecordV2> {
  const profile = requirePersonalProfile(db, profileId);
  return enqueueAndFlush(db, profileId, {
    action: 'log.restore', method: 'POST',
    path: `/v2/workspaces/${encodeURIComponent(profile.workspaceId)}/logs/${encodeURIComponent(input.logId)}/restore`,
    operationId: input.operationId, targetId: input.logId, logId: input.logId,
    expectedRevision: input.expectedRevision,
    body: {
      expectedRevision: input.expectedRevision, sourceRevision: input.sourceRevision,
      sourceDigest: input.sourceDigest, reason: input.reason,
      ...(input.confirmationId ? { confirmationId: input.confirmationId } : {})
    },
    offline: input.offline, now: input.now
  });
}

function validateReceiptV2(
  raw: unknown,
  profile: { workspaceId: string; memberUuid: string },
  row: OutboxInternalRow,
  request: Record<string, unknown>
): WorkLogV2Receipt {
  const receipt = (raw && typeof raw === 'object' && 'receipt' in (raw as Record<string, unknown>)
    ? (raw as Record<string, unknown>).receipt : raw) as Record<string, unknown> | undefined;
  if (!receipt || typeof receipt !== 'object') {
    throw new Error('RECEIPT_MISMATCH');
  }
  const valid = receipt.workspaceId === profile.workspaceId
    && receipt.memberUuid === profile.memberUuid
    && receipt.operationId === row.operation_id
    && receipt.requestFingerprint === row.request_fingerprint
    && receipt.state === 'committed'
    && Number(receipt.epoch) === Number(request.epoch)
    && Number(receipt.authzVersion) === Number(request.authzVersion)
    && Number.isSafeInteger(Number(receipt.lastSeq))
    && Number.isSafeInteger(Number(receipt.durableWatermark))
    && Number(receipt.lastSeq) <= Number(receipt.durableWatermark)
    && (receipt.protectionLevel === 'isolated' || receipt.protectionLevel === 'protected')
    && typeof receipt.nonProduction === 'boolean'
    && typeof receipt.objectType === 'string'
    && typeof receipt.objectId === 'string';
  if (!valid) throw new Error('RECEIPT_MISMATCH');
  return receipt as unknown as WorkLogV2Receipt;
}

function scheduleRetry(attemptCount: number, now: Date): string {
  const base = RETRY_BACKOFF_MS[Math.min(attemptCount - 1, RETRY_BACKOFF_MS.length - 1)] ?? 60_000;
  const jitter = Math.floor(Math.random() * 500);
  return new Date(now.getTime() + base + jitter).toISOString();
}

export async function flushWorkLogOutboxV2(
  db: DatabaseSync,
  profileId: string,
  options: { now?: Date; onlyOperationId?: string; maxSeconds?: number } = {}
): Promise<{ sent: number; records: WorkLogOutboxRecordV2[]; errors: Array<{ operationId: string; code: string }> }> {
  const profile = requirePersonalProfile(db, profileId);
  const credential = getProfileCredential(profileId);
  const state = requireSyncStateReady(db, profileId);
  const now = options.now ?? new Date();
  if (!assertAndAdvanceClockV2(db, profileId, now.getTime())) {
    throw new WorkLogV2Error('检测到时钟回拨，发送队列已锁定', 409, 'CLOCK_ROLLBACK');
  }
  const rows = listOutboxInternalV2(db, credential.key, profileId)
    .filter((row) => !options.onlyOperationId || row.operation_id === options.onlyOperationId);
  let sent = 0;
  const errors: Array<{ operationId: string; code: string }> = [];
  for (const row of rows) {
    if (row.state === 'sending') {
      if (row.lease_until && Date.parse(row.lease_until) <= now.getTime()) {
        updateOutboxV2(db, credential.key, profileId, row.operation_id, {
          state: 'unknown', errorCode: 'SENDING_LEASE_EXPIRED', leaseUntil: null, senderToken: null, now: nowIso(now)
        });
        errors.push({ operationId: row.operation_id, code: 'SENDING_LEASE_EXPIRED' });
      }
      continue;
    }
    if (row.state !== 'queued_local') continue;
    const request = row.request as Record<string, unknown>;
    // 冻结代次/授权版本必须与当前分区一致；任何变化都先核对，禁止自动再发。
    if (Number(request.epoch) !== Number(state.epoch)) {
      updateOutboxV2(db, credential.key, profileId, row.operation_id, {
        state: 'unknown', errorCode: 'EPOCH_MISMATCH_NO_AUTO_RESEND', now: nowIso(now)
      });
      errors.push({ operationId: row.operation_id, code: 'EPOCH_MISMATCH_NO_AUTO_RESEND' });
      continue;
    }
    if (Number(request.authzVersion) !== Number(state.authz_version)) {
      updateOutboxV2(db, credential.key, profileId, row.operation_id, {
        state: 'unknown', errorCode: 'AUTHZ_VERSION_MISMATCH_NO_AUTO_RESEND', now: nowIso(now)
      });
      errors.push({ operationId: row.operation_id, code: 'AUTHZ_VERSION_MISMATCH_NO_AUTO_RESEND' });
      continue;
    }
    const senderToken = randomUUID();
    const attemptCount = Number(row.attempt_count) + 1;
    updateOutboxV2(db, credential.key, profileId, row.operation_id, {
      state: 'sending', attemptCount, leaseUntil: new Date(now.getTime() + 30_000).toISOString(),
      senderToken, nextRetryAt: null, now: nowIso(now)
    });
    try {
      const response = await workLogV2Request<unknown>(profileId, {
        method: row.method as 'POST' | 'PATCH' | 'DELETE',
        path: row.path,
        operationId: row.operation_id,
        body: request
      });
      let receipt: WorkLogV2Receipt;
      try {
        receipt = validateReceiptV2(response, profile, row, request);
      } catch {
        updateOutboxV2(db, credential.key, profileId, row.operation_id, {
          state: 'unknown', errorCode: 'RECEIPT_MISMATCH', leaseUntil: null, senderToken: null, now: nowIso(now)
        });
        errors.push({ operationId: row.operation_id, code: 'RECEIPT_MISMATCH' });
        continue;
      }
      updateOutboxV2(db, credential.key, profileId, row.operation_id, {
        state: 'committed', receipt: receipt as unknown as Record<string, unknown>, errorCode: null,
        leaseUntil: null, senderToken: null, nextRetryAt: null, now: nowIso(now)
      });
      const portableCaseId = typeof request.portableCaseId === 'string' ? request.portableCaseId : row.portable_case_id;
      if (row.log_id) {
        recordAuthorityV2(db, {
          profileId, logId: row.log_id, portableCaseId: portableCaseId ?? null, authority: 'personal_sync'
        });
      }
      sent += 1;
    } catch (error) {
      if (!(error instanceof RemoteCollabError)) throw error;
      const code = error.code;
      if (code === 'FEATURE_DISABLED') {
        // 开关关闭只阻止新写，保留队列、原稿与历史，不标为永久拒绝。
        updateOutboxV2(db, credential.key, profileId, row.operation_id, {
          state: 'queued_local', errorCode: 'FEATURE_DISABLED', leaseUntil: null, senderToken: null, now: nowIso(now)
        });
        errors.push({ operationId: row.operation_id, code });
        continue;
      }
      if (error.statusCode === 401 || error.statusCode === 403) {
        updateOutboxV2(db, credential.key, profileId, row.operation_id, {
          state: 'rejected', errorCode: code, leaseUntil: null, senderToken: null, now: nowIso(now)
        });
        lockAndClearCursorV2(db, profileId, `AUTH_INVALIDATED:${code}`);
        errors.push({ operationId: row.operation_id, code });
        continue;
      }
      if (error.statusCode === 409 || error.statusCode === 410) {
        const conflictCodes = new Set([
          'REVISION_CONFLICT', 'DELETED', 'EPOCH_MISMATCH', 'AUTHZ_VERSION_MISMATCH',
          'OPERATION_UNKNOWN', 'OPERATION_REJECTED', 'OPERATION_IN_PROGRESS'
        ]);
        const detailsCurrent = error.details && typeof error.details === 'object'
          ? (error.details as Record<string, unknown>).current
          : undefined;
        const conflictCurrent = code === 'REVISION_CONFLICT' && detailsCurrent && typeof detailsCurrent === 'object'
          ? detailsCurrent as Record<string, unknown>
          : null;
        updateOutboxV2(db, credential.key, profileId, row.operation_id, {
          state: conflictCodes.has(code) ? 'conflict' : 'rejected',
          errorCode: code, leaseUntil: null, senderToken: null, now: nowIso(now),
          ...(conflictCurrent ? { conflictCurrent } : {})
        });
        errors.push({ operationId: row.operation_id, code });
        continue;
      }
      if (error.statusCode === 400 || error.statusCode === 413 || error.statusCode === 426) {
        updateOutboxV2(db, credential.key, profileId, row.operation_id, {
          state: 'rejected', errorCode: code, leaseUntil: null, senderToken: null, now: nowIso(now)
        });
        errors.push({ operationId: row.operation_id, code });
        continue;
      }
      // 超时、断网、5xx、429：结果不明，只标记待核实，绝不换号重发。
      updateOutboxV2(db, credential.key, profileId, row.operation_id, {
        state: 'unknown', errorCode: code || 'REMOTE_UNAVAILABLE', leaseUntil: null, senderToken: null,
        nextRetryAt: scheduleRetry(attemptCount, now), now: nowIso(now)
      });
      if (error.statusCode === 503 && code !== 'REMOTE_UNAVAILABLE') {
        // 服务端明确 503（例如持久化未就绪）也属于未执行/待核实，保留原稿。
      }
      markSyncDegradedV2(db, profileId, error.message, false);
      errors.push({ operationId: row.operation_id, code });
    }
  }
  return {
    sent,
    records: listOutboxV2(db, credential.key, profileId)
      .filter((record) => !options.onlyOperationId || record.operationId === options.onlyOperationId),
    errors
  };
}

export async function reconcileWorkLogOperationV2(
  db: DatabaseSync,
  profileId: string,
  operationId: string,
  options: { resend?: boolean; now?: Date } = {}
): Promise<WorkLogOutboxRecordV2> {
  const profile = requirePersonalProfile(db, profileId);
  const credential = getProfileCredential(profileId);
  const row = getOutboxInternalV2(db, credential.key, profileId, operationId);
  if (!row) throw new WorkLogV2Error('本机未找到该 V2 操作', 404, 'OUTBOX_NOT_FOUND');
  if (['committed', 'rejected', 'conflict'].includes(row.state)) return toPublic(credential.key, row);
  const now = options.now ?? new Date();
  let response: Record<string, unknown>;
  try {
    response = await workLogV2Request<Record<string, unknown>>(profileId, {
      method: 'GET',
      path: `/v2/workspaces/${encodeURIComponent(profile.workspaceId)}/operations/${encodeURIComponent(operationId)}`
    });
  } catch (error) {
    if (error instanceof RemoteCollabError && error.statusCode === 404) {
      updateOutboxV2(db, credential.key, profileId, operationId, {
        state: 'unknown', errorCode: 'UNCONFIRMED_HTTP_404', now: nowIso(now)
      });
      return toPublic(credential.key, getOutboxInternalV2(db, credential.key, profileId, operationId)!);
    }
    if (error instanceof RemoteCollabError && error.statusCode === 503) {
      markSyncDegradedV2(db, profileId, error.message, false);
    }
    throw error;
  }
  const status = response.status;
  if (status === 'committed' && response.receipt) {
    try {
      const receipt = validateReceiptV2(response, profile, row, row.request);
      updateOutboxV2(db, credential.key, profileId, operationId, {
        state: 'committed', receipt: receipt as unknown as Record<string, unknown>, errorCode: null, now: nowIso(now)
      });
      if (row.log_id) {
        const portable = typeof row.request.portableCaseId === 'string' ? row.request.portableCaseId : row.portable_case_id;
        recordAuthorityV2(db, { profileId, logId: row.log_id, portableCaseId: portable ?? null, authority: 'personal_sync' });
      }
    } catch {
      updateOutboxV2(db, credential.key, profileId, operationId, {
        state: 'unknown', errorCode: 'RECEIPT_MISMATCH', now: nowIso(now)
      });
    }
    return toPublic(credential.key, getOutboxInternalV2(db, credential.key, profileId, operationId)!);
  }
  if (status === 'rejected') {
    updateOutboxV2(db, credential.key, profileId, operationId, {
      state: 'rejected', errorCode: typeof response.code === 'string' ? response.code : 'OPERATION_REJECTED', now: nowIso(now)
    });
    return toPublic(credential.key, getOutboxInternalV2(db, credential.key, profileId, operationId)!);
  }
  if (status === 'not_found') {
    const expectedEpoch = Number(row.request.epoch);
    const epochMatches = response.epoch !== undefined && Number(response.epoch) === expectedEpoch;
    const instanceMatches = response.serverInstanceId === undefined
      || response.serverInstanceId === profile.serverInstanceId;
    const authoritative = response.authoritative === true && response.ledger === 'complete'
      && (response.memberUuid === undefined || response.memberUuid === profile.memberUuid)
      && epochMatches && instanceMatches;
    if (!authoritative) {
      updateOutboxV2(db, credential.key, profileId, operationId, {
        state: 'unknown',
        errorCode: !epochMatches ? 'EPOCH_MISMATCH_NO_AUTO_RESEND'
          : !instanceMatches ? 'SERVER_INSTANCE_MISMATCH' : 'UNCONFIRMED_NOT_FOUND',
        now: nowIso(now)
      });
      return toPublic(credential.key, getOutboxInternalV2(db, credential.key, profileId, operationId)!);
    }
    updateOutboxV2(db, credential.key, profileId, operationId, {
      state: 'not_found', errorCode: 'AUTHORITATIVE_NOT_FOUND', now: nowIso(now)
    });
    if (options.resend === true) {
      // 仅原写主、原代次、完整台账明确 not_found 且授权仍有效时，才允许同号同内容重发。
      updateOutboxV2(db, credential.key, profileId, operationId, {
        state: 'queued_local', errorCode: null, now: nowIso(now)
      });
      await flushWorkLogOutboxV2(db, profileId, { now, onlyOperationId: operationId });
    }
    return toPublic(credential.key, getOutboxInternalV2(db, credential.key, profileId, operationId)!);
  }
  // processing / unknown：保留原稿与操作号，只能继续回查。
  updateOutboxV2(db, credential.key, profileId, operationId, {
    state: 'unknown',
    errorCode: status === 'processing' ? 'OPERATION_IN_PROGRESS' : (typeof response.reason === 'string' ? response.reason : 'RECONCILIATION_REQUIRED'),
    now: nowIso(now)
  });
  return toPublic(credential.key, getOutboxInternalV2(db, credential.key, profileId, operationId)!);
}

export function listWorkLogOutboxV2(db: DatabaseSync, profileId: string): WorkLogOutboxRecordV2[] {
  const credential = getProfileCredential(profileId);
  return listOutboxV2(db, credential.key, profileId);
}
