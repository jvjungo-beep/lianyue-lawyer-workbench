import crypto from 'node:crypto';
import type { DeadlineRecord } from '@litigation/shared';
import { getDeadline, listDeadlineDeleteTargets } from '../../workflowService.js';

export type DeadlineDeletePreviewTarget = Pick<DeadlineRecord, 'id' | 'caseId' | 'title' | 'eventDate' | 'eventTime' | 'status' | 'updatedAt' | 'sourceKind'> & {
  eventType?: string;
};

interface TokenRecord {
  deadlineId: string;
  scopeId: string;
  targetDigest: string;
  expiresAt: number;
}

const tokens = new Map<string, TokenRecord>();

function digest(deadlineId: string, scopeId: string, targets: DeadlineDeletePreviewTarget[], scope: 'local' | 'shared'): string {
  return crypto.createHash('sha256').update(JSON.stringify({
    deadlineId, scopeId, scope, targets: targets.map((item) => ({ id: item.id, version: item.updatedAt, date: item.eventDate, time: item.eventTime || '' }))
  })).digest('hex');
}

function localTargets(deadlineId: string): DeadlineDeletePreviewTarget[] {
  const deadline = getDeadline(deadlineId);
  if (!deadline) throw Object.assign(new Error('待办不存在'), { statusCode: 404, code: 'DEADLINE_NOT_FOUND' });
  return listDeadlineDeleteTargets(deadline);
}

function issue(deadlineId: string, expectedUpdatedAt: string, scopeId: string, targets: DeadlineDeletePreviewTarget[], kind: 'local' | 'shared') {
  const targetDigest = digest(deadlineId, scopeId, targets, kind);
  const confirmationToken = crypto.randomBytes(32).toString('base64url');
  const expiresAt = Date.now() + 2 * 60_000;
  tokens.set(confirmationToken, { deadlineId, scopeId, targetDigest, expiresAt });
  return { targets, targetDigest, confirmationToken, expiresAt: new Date(expiresAt).toISOString() };
}

export function createDeadlineDeletePreview(deadlineId: string, expectedUpdatedAt: string, scopeId: string): {
  targets: DeadlineDeletePreviewTarget[];
  targetDigest: string;
  confirmationToken: string;
  expiresAt: string;
} {
  const deadline = getDeadline(deadlineId);
  if (!deadline) throw Object.assign(new Error('待办不存在'), { statusCode: 404, code: 'DEADLINE_NOT_FOUND' });
  if (deadline.updatedAt !== expectedUpdatedAt) throw Object.assign(new Error('待办版本已变化，请刷新后重试'), { statusCode: 409 });
  return issue(deadlineId, expectedUpdatedAt, scopeId, listDeadlineDeleteTargets(deadline), 'local');
}

/** 共享节点只隐藏本机投影，不修改总控源；预览返回本机隐藏影响清单。 */
export function createSharedDeadlineDeletePreview(
  node: DeadlineRecord | undefined,
  expectedUpdatedAt: string,
  scopeId: string
): { targets: DeadlineDeletePreviewTarget[]; targetDigest: string; confirmationToken: string; expiresAt: string } {
  if (!node) throw Object.assign(new Error('共享待办不存在或已隐藏'), { statusCode: 404, code: 'DEADLINE_NOT_FOUND' });
  if (node.updatedAt !== expectedUpdatedAt) throw Object.assign(new Error('待办版本已变化，请刷新后重试'), { statusCode: 409 });
  return issue(node.id, expectedUpdatedAt, scopeId, [node], 'shared');
}

export function consumeDeadlineDeleteConfirmation(input: {
  deadlineId: string;
  expectedUpdatedAt: string;
  scopeId: string;
  targetDigest: string;
  confirmationToken: string;
  confirmed?: boolean;
  kind?: 'local' | 'shared';
  currentTargets?: DeadlineDeletePreviewTarget[];
}): void {
  if (input.confirmed !== true) throw Object.assign(new Error('请二次确认删除对象'), { statusCode: 409, code: 'CONFIRMATION_REQUIRED' });
  const token = tokens.get(input.confirmationToken);
  if (!token || token.deadlineId !== input.deadlineId || token.scopeId !== input.scopeId || token.targetDigest !== input.targetDigest || token.expiresAt <= Date.now()) {
    throw Object.assign(new Error('删除确认已失效，请重新核对'), { statusCode: 409, code: 'APPROVAL_EXPIRED' });
  }
  const kind = input.kind || 'local';
  const targets = kind === 'shared' ? input.currentTargets : localTargets(input.deadlineId);
  if (!targets) throw Object.assign(new Error('待办不存在'), { statusCode: 404, code: 'DEADLINE_NOT_FOUND' });
  const current = digest(input.deadlineId, input.scopeId, targets, kind);
  if (current !== input.targetDigest) throw Object.assign(new Error('删除影响范围已变化，请重新核对'), { statusCode: 409, code: 'TARGET_CHANGED' });
  tokens.delete(input.confirmationToken);
}
