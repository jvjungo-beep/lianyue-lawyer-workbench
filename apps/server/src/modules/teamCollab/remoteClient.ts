import type { DatabaseSync } from 'node:sqlite';
import type { CollabOperationRecord, CollabOperationReceipt } from '@litigation/shared';
import { fingerprintCollabRequest } from '@litigation/shared';
import {
  persistRemotePendingOperation,
  updateRemotePendingOperation
} from './localStore.js';
import { getCollabSyncStatus, readRemoteCollabConfig, type RemoteCollabConfig } from './remoteConfig.js';

export class RemoteCollabError extends Error {
  constructor(
    message: string,
    readonly statusCode: number,
    readonly code: string,
    readonly details: Record<string, unknown> = {}
  ) {
    super(message);
    this.name = 'RemoteCollabError';
  }
}

interface RemoteRequestInput {
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  path: string;
  body?: unknown;
  operationId?: string;
  epoch?: number;
  caseShareKey?: string;
  timeoutMs?: number;
}

function parseBody(text: string): unknown {
  if (!text) return {};
  try { return JSON.parse(text); } catch { throw new RemoteCollabError('中央返回了不可识别的响应', 503, 'INVALID_REMOTE_RESPONSE'); }
}

export async function remoteCollabRequest<T>(config: RemoteCollabConfig, input: RemoteRequestInput): Promise<T> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), input.timeoutMs || 12_000);
  try {
    const response = await fetch(`${config.baseUrl}${input.path}`, {
      method: input.method,
      headers: {
        Authorization: `Bearer ${config.token}`,
        Accept: 'application/json',
        ...(input.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(input.operationId ? { 'Idempotency-Key': input.operationId } : {}),
        ...(input.epoch !== undefined ? { 'X-Collab-Epoch': String(input.epoch) } : {}),
        ...(input.caseShareKey ? { 'X-Case-Share-Key': input.caseShareKey } : {})
      },
      ...(input.body !== undefined ? { body: JSON.stringify(input.body) } : {}),
      signal: controller.signal
    });
    const text = await response.text();
    const body = parseBody(text) as Record<string, unknown>;
    if (!response.ok) {
      const code = typeof body.code === 'string' ? body.code : `HTTP_${response.status}`;
      const message = typeof body.error === 'string' ? body.error : typeof body.message === 'string' ? body.message : `中央请求失败（${response.status}）`;
      throw new RemoteCollabError(message, response.status, code, body);
    }
    return body as T;
  } catch (error) {
    if (error instanceof RemoteCollabError) throw error;
    throw new RemoteCollabError('中央协作暂时不可达，原稿和操作号已保留', 503, 'REMOTE_UNAVAILABLE');
  } finally {
    clearTimeout(timeout);
  }
}

function assertReceipt(receipt: CollabOperationReceipt, config: RemoteCollabConfig, operationId: string): void {
  if (receipt.workspaceId !== config.workspaceId || receipt.operationId !== operationId || !Number.isSafeInteger(receipt.lastSeq)) {
    throw new RemoteCollabError('中央回执与原请求不匹配，结果待核实', 503, 'RECEIPT_MISMATCH');
  }
}

export async function submitRemoteOperation(
  db: DatabaseSync,
  input: {
    action: string;
    targetId?: string;
    method: 'POST' | 'PATCH' | 'DELETE';
    path: string;
    operationId: string;
    epoch: number;
    caseShareKey?: string;
    body: unknown;
  }
): Promise<CollabOperationReceipt> {
  const config = readRemoteCollabConfig();
  if (!config) throw new RemoteCollabError('尚未配置中央协作身份', 503, 'REMOTE_NOT_CONFIGURED');
  const status = getCollabSyncStatus(db);
  if (status.degraded) throw new RemoteCollabError('离线或降级状态禁止团队写入及排队，私稿仍保留本机', 503, 'COLLAB_DEGRADED');
  const requestFingerprint = fingerprintCollabRequest({
    actorMemberUuid: config.memberUuid,
    workspaceId: config.workspaceId,
    epoch: input.epoch,
    method: input.method,
    path: input.path,
    operationId: input.operationId,
    body: input.body
  });
  persistRemotePendingOperation(db, {
    operationId: input.operationId,
    ownerKey: config.memberUuid,
    workspaceId: config.workspaceId,
    epoch: input.epoch,
    action: input.action,
    ...(input.targetId ? { targetId: input.targetId } : {}),
    requestJson: JSON.stringify(input.body),
    requestFingerprint
  });
  try {
    updateRemotePendingOperation(db, input.operationId, config.memberUuid, 'sent');
    const response = await remoteCollabRequest<CollabOperationReceipt | { receipt: CollabOperationReceipt }>(config, input);
    const receipt = 'receipt' in response ? response.receipt : response;
    assertReceipt(receipt, config, input.operationId);
    if (receipt.state !== 'committed') {
      updateRemotePendingOperation(db, input.operationId, config.memberUuid, 'rejected', {
        receiptJson: JSON.stringify(receipt), errorCode: 'REMOTE_REJECTED'
      });
      throw new RemoteCollabError('中央明确拒绝该操作，原稿已保留', 409, 'REMOTE_REJECTED');
    }
    updateRemotePendingOperation(db, input.operationId, config.memberUuid, 'committed', { receiptJson: JSON.stringify(receipt) });
    return receipt;
  } catch (error) {
    if (error instanceof RemoteCollabError) {
      if (error.code === 'IDEMPOTENCY_MISMATCH' || error.code === 'REMOTE_REJECTED') {
        updateRemotePendingOperation(db, input.operationId, config.memberUuid, 'rejected', { errorCode: error.code });
      } else if (error.statusCode === 409 || error.statusCode === 410) {
        updateRemotePendingOperation(db, input.operationId, config.memberUuid, 'conflict', { errorCode: error.code });
      } else if (error.statusCode === 400 || error.statusCode === 401 || error.statusCode === 403 || error.statusCode === 413) {
        updateRemotePendingOperation(db, input.operationId, config.memberUuid, 'rejected', { errorCode: error.code });
      } else {
        updateRemotePendingOperation(db, input.operationId, config.memberUuid, 'unknown', { errorCode: error.code });
      }
    }
    throw error;
  }
}

export async function queryRemoteOperation(db: DatabaseSync, operationId: string): Promise<CollabOperationRecord> {
  const config = readRemoteCollabConfig();
  if (!config) throw new RemoteCollabError('尚未配置中央协作身份', 503, 'REMOTE_NOT_CONFIGURED');
  const local = db.prepare('SELECT owner_key,workspace_id FROM remote_pending_operations WHERE operation_id=?')
    .get(operationId) as { owner_key: string; workspace_id: string } | undefined;
  if (!local || local.owner_key !== config.memberUuid || local.workspace_id !== config.workspaceId) {
    throw new RemoteCollabError('本机没有属于当前成员的该操作', 403, 'OPERATION_NOT_VISIBLE');
  }
  try {
    const raw = await remoteCollabRequest<Record<string, unknown>>(config, {
      method: 'GET',
      path: `/v1/workspaces/${encodeURIComponent(config.workspaceId)}/operations/${encodeURIComponent(operationId)}`
    });
    const state = (raw.state || raw.status || 'unknown') as CollabOperationRecord['state'];
    const result: CollabOperationRecord = {
      operationId: String(raw.operationId || operationId),
      state,
      ...(raw.receipt ? { receipt: raw.receipt as CollabOperationReceipt } : {}),
      ...(raw.errorCode || raw.code ? { errorCode: String(raw.errorCode || raw.code) } : {}),
      ...(raw.message ? { message: String(raw.message) } : {})
    };
    if (result.operationId !== operationId) throw new RemoteCollabError('操作回查响应不匹配', 503, 'INVALID_REMOTE_RESPONSE');
    if (result.state === 'committed' && result.receipt) {
      assertReceipt(result.receipt, config, operationId);
      updateRemotePendingOperation(db, operationId, config.memberUuid, 'committed', { receiptJson: JSON.stringify(result.receipt) });
    } else if (result.state === 'rejected') {
      updateRemotePendingOperation(db, operationId, config.memberUuid, 'rejected', { errorCode: result.errorCode });
    } else if (result.state === 'not_found') {
      // 只有权威写服务明确 not_found 才允许调用方以原键原内容重发。
      updateRemotePendingOperation(db, operationId, config.memberUuid, 'pending', { errorCode: 'AUTHORITATIVE_NOT_FOUND' });
    }
    return result;
  } catch (error) {
    // 普通 404、超时和无权限都不是中央未执行证明。
    if (error instanceof RemoteCollabError && error.statusCode === 404) {
      return { operationId, state: 'unknown', errorCode: 'UNCONFIRMED_HTTP_404' };
    }
    throw error;
  }
}
