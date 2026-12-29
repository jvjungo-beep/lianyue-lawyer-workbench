import crypto from 'node:crypto';
import type { DeadlineRecord } from '@litigation/shared';
import { getDeadline, listDeadlineDeleteTargets } from '../../workflowService.js';

export type DeadlineDeletePreviewTarget = Pick<DeadlineRecord,
  'id' | 'caseId' | 'title' | 'eventType' | 'eventDate' | 'eventTime' | 'status' | 'updatedAt' | 'sourceKind'> & { impact: string };

interface Confirmation {
  deadlineId: string;
  expectedUpdatedAt: string;
  targetDigest?: string;
  confirmationToken?: string;
  scopeId: string;
  confirmed?: boolean;
}
const tokens = new Map<string, { deadlineId: string; scopeId: string; targetDigest: string; expiresAt: number }>();

function conflict(code: string, message: string): never {
  throw Object.assign(new Error(message), { statusCode: 409, code });
}

function project(node: DeadlineRecord): DeadlineDeletePreviewTarget {
  const { id, caseId, title, eventType, eventDate, eventTime, status, updatedAt, sourceKind } = node;
  return { id, caseId, title, eventType, eventDate, eventTime, status, updatedAt, sourceKind,
    impact: sourceKind === 'shared' ? '从工作台隐藏共享节点，业务总控源文件不变' : '删除本案待办，案卷文件不变' };
}

function digest(deadlineId: string, scopeId: string, targets: DeadlineDeletePreviewTarget[]) {
  return crypto.createHash('sha256').update(JSON.stringify({ deadlineId, scopeId, targets })).digest('hex');
}

function issue(node: DeadlineRecord | undefined | null, expected: string, scopeId: string) {
  if (!node) throw Object.assign(new Error('待办不存在或已隐藏'), { statusCode: 404, code: 'DEADLINE_NOT_FOUND' });
  if (node.updatedAt !== expected) conflict('TARGET_CHANGED', '待办版本已变化，请刷新后重试');
  const targets = (node.sourceKind === 'shared' ? [node] : listDeadlineDeleteTargets(node)).map(project);
  const targetDigest = digest(node.id, scopeId, targets);
  const confirmationToken = crypto.randomBytes(32).toString('base64url');
  const expiresAt = Date.now() + 2 * 60_000;
  for (const [key, record] of tokens) if (record.expiresAt <= Date.now()) tokens.delete(key);
  tokens.set(confirmationToken, { deadlineId: node.id, scopeId, targetDigest, expiresAt });
  return { targets, targetDigest, confirmationToken, expiresAt: new Date(expiresAt).toISOString() };
}

export function createDeadlineDeletePreview(deadlineId: string, expected: string, scopeId: string) {
  return issue(getDeadline(deadlineId), expected, scopeId);
}

export function createSharedDeadlineDeletePreview(node: DeadlineRecord | undefined, expected: string, scopeId: string) {
  return issue(node, expected, scopeId);
}

/** 已隐藏的对象也需能辨别过期或重放的确认。最终写入前再次校验并核销。 */
export function checkDeadlineDeleteConfirmation(input: Confirmation) {
  if (input.confirmed !== true || !input.confirmationToken || !input.targetDigest || !input.expectedUpdatedAt) {
    conflict('CONFIRMATION_REQUIRED', '请逐项核对后再次确认删除');
  }
  const token = tokens.get(input.confirmationToken);
  if (!token || token.deadlineId !== input.deadlineId || token.scopeId !== input.scopeId
    || token.targetDigest !== input.targetDigest || token.expiresAt <= Date.now()) {
    conflict('APPROVAL_EXPIRED', '删除确认已失效，请重新核对');
  }
}

export function consumeDeadlineDeleteConfirmation(input: Confirmation, targets: DeadlineRecord[]): void {
  checkDeadlineDeleteConfirmation(input);
  if (targets[0]?.id !== input.deadlineId || targets[0]?.updatedAt !== input.expectedUpdatedAt
    || digest(input.deadlineId, input.scopeId, targets.map(project)) !== input.targetDigest) {
    conflict('TARGET_CHANGED', '删除影响范围已变化，请重新核对');
  }
  tokens.delete(input.confirmationToken!);
}
