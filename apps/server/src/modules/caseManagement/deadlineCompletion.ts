import crypto from 'node:crypto';
import type { DeadlineRecord } from '@litigation/shared';
import { getDb } from '../../db.js';
import { completeDeadlineWithNextInTx, getDeadline, triggerLedgerRefresh } from '../../workflowService.js';
import { isCaseVisible } from '../system/taskAccess.js';
import { normalizeNextDeadline } from './nextDeadline.js';

export interface DeadlineCompletionInput {
  expectedUpdatedAt: string;
  result?: string;
  next?: Parameters<typeof normalizeNextDeadline>[0];
  operationId?: string;
}

export interface DeadlineCompletionReceipt {
  completed?: DeadlineRecord;
  next?: DeadlineRecord;
  operationId?: string;
  state: 'committed' | 'partial' | 'unknown' | 'running';
  replayed?: boolean;
  deadlineId?: string;
  message?: string;
  nextPending?: boolean;
  nextReused?: boolean;
}

interface ReceiptRow {
  operation_id: string;
  scope_id: string | null;
  case_id: string;
  deadline_id: string;
  state: DeadlineCompletionReceipt['state'];
  request_hash: string;
  receipt_json: string | null;
}

function normalized(deadlineId: string, input: DeadlineCompletionInput, shared = false) {
  if (typeof input.expectedUpdatedAt !== 'string' || !input.expectedUpdatedAt.trim() ||
      (input.result !== undefined && typeof input.result !== 'string') ||
      (input.operationId !== undefined && (typeof input.operationId !== 'string' || !input.operationId.trim()))) {
    throw Object.assign(new Error('请核对节点版本、办理备注与操作号'), { statusCode: 400, code: 'INVALID_COMPLETION' });
  }
  const next = input.next === undefined ? undefined : normalizeNextDeadline(input.next, { currentDeadlineId: deadlineId, shared });
  const result = input.result?.trim() || '';
  const hash = crypto.createHash('sha256').update(JSON.stringify({
    deadlineId, expectedUpdatedAt: input.expectedUpdatedAt, result, next
  })).digest('hex');
  return { next, result, hash, operationId: input.operationId?.trim() };
}

function rowFor(operationId: string): ReceiptRow | undefined {
  return getDb().prepare('SELECT * FROM ux_deadline_completions WHERE operation_id=?').get(operationId) as unknown as ReceiptRow | undefined;
}

function readReceipt(row: ReceiptRow): DeadlineCompletionReceipt {
  const receipt = row.receipt_json ? JSON.parse(row.receipt_json) as DeadlineCompletionReceipt : undefined;
  if (receipt && (receipt.operationId !== row.operation_id || receipt.completed?.id !== row.deadline_id ||
      receipt.completed.caseId !== row.case_id || (receipt.next && receipt.next.caseId !== row.case_id))) {
    throw Object.assign(new Error('办结回执与节点不一致，请核对'), { statusCode: 409, code: 'COMPLETION_UNKNOWN' });
  }
  return receipt || { operationId: row.operation_id, deadlineId: row.deadline_id, state: row.state };
}

export function getDeadlineCompletionReceipt(deadlineId: string, operationId: string, scopeId?: string): DeadlineCompletionReceipt | null {
  const row = rowFor(operationId);
  if (!row || row.deadline_id !== deadlineId || (row.scope_id && row.scope_id !== scopeId) || !isCaseVisible(row.case_id)) return null;
  if (deadlineId.startsWith('shared-') && !getDb().prepare('SELECT 1 FROM ledger_bindings WHERE case_id=?').get(row.case_id)) return null;
  return readReceipt(row);
}

function replay(row: ReceiptRow, deadlineId: string, hash: string, scopeId?: string): DeadlineCompletionReceipt {
  if (row.deadline_id !== deadlineId || row.request_hash !== hash || (row.scope_id && row.scope_id !== scopeId) ||
      !isCaseVisible(row.case_id)) {
    throw Object.assign(new Error('同一办结操作号对应不同请求'), { statusCode: 409, code: 'OPERATION_CONFLICT' });
  }
  if (row.state === 'running' || row.state === 'unknown') throw locked(row, scopeId);
  return { ...readReceipt(row), replayed: true };
}

function locked(row: ReceiptRow, scopeId?: string) {
  return Object.assign(new Error('该节点已提交办结，请查询原操作，禁止重复提交'), {
    statusCode: 409, code: row.state === 'running' ? 'DEADLINE_COMPLETION_IN_PROGRESS' : 'DEADLINE_COMPLETION_LOCKED',
    ...(!row.scope_id || row.scope_id === scopeId ? { operationId: row.operation_id, state: row.state } : {})
  });
}

function transaction<T>(work: () => T): T {
  const db = getDb();
  db.exec('BEGIN IMMEDIATE');
  try {
    const value = work();
    db.exec('COMMIT');
    return value;
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}

export function completeDeadlineWithReceipt(deadlineId: string, input: DeadlineCompletionInput, scopeId?: string): DeadlineCompletionReceipt {
  const { next, result, hash, operationId } = normalized(deadlineId, input);
  const receipt = transaction(() => {
    const existing = operationId ? rowFor(operationId) : undefined;
    if (existing) return replay(existing, deadlineId, hash, scopeId);
    const current = getDeadline(deadlineId);
    if (!current || !isCaseVisible(current.caseId)) {
      throw Object.assign(new Error('节点不存在'), { statusCode: 404, code: 'DEADLINE_NOT_FOUND' });
    }
    const outcome = completeDeadlineWithNextInTx(deadlineId, result, next, input.expectedUpdatedAt);
    const committed: DeadlineCompletionReceipt = { ...outcome, operationId, state: 'committed' };
    if (operationId) {
      getDb().prepare(`INSERT INTO ux_deadline_completions
        (operation_id,scope_id,deadline_id,case_id,expected_version,request_hash,state,next_id,receipt_json,updated_at)
        VALUES (?,?,?,?,?,?,'committed',?,?,?)`).run(operationId, scopeId || null, deadlineId, current.caseId, input.expectedUpdatedAt,
        hash, outcome.next?.id || null, JSON.stringify(committed), new Date().toISOString());
    }
    return committed;
  });
  if (!receipt.replayed) triggerLedgerRefresh();
  return receipt;
}

/** 短事务只做占用和回执。跨窗口、旧客户端及上游失联时均不自动再次 PUT。 */
export async function completeSharedDeadlineWithReceipt(input: {
  deadlineId: string;
  caseId: string;
  scopeId?: string;
  current?: DeadlineRecord;
  body: DeadlineCompletionInput;
  performWrite: (next: { eventDate: string; title: string } | undefined) =>
    Promise<DeadlineRecord | { completed: DeadlineRecord; next?: DeadlineRecord }>;
}): Promise<DeadlineCompletionReceipt> {
  const { deadlineId, caseId, scopeId, current, body } = input;
  const { next, result, hash, operationId = 'completion:' + crypto.randomUUID() } = normalized(deadlineId, body, true);
  const db = getDb();
  const existing = transaction(() => {
    const prior = rowFor(operationId);
    if (prior) {
      if (prior.case_id !== caseId) throw Object.assign(new Error('操作号冲突'), { statusCode: 409, code: 'OPERATION_CONFLICT' });
      return replay(prior, deadlineId, hash, scopeId);
    }
    const lock = db.prepare(`SELECT * FROM ux_deadline_completions WHERE deadline_id=?
      AND (expected_version=? OR state IN ('running','unknown')) LIMIT 1`)
      .get(deadlineId, body.expectedUpdatedAt) as unknown as ReceiptRow | undefined;
    if (lock) throw locked(lock, scopeId);
    if (current && (current.id !== deadlineId || current.caseId !== caseId || current.status !== 'pending' ||
        current.updatedAt !== body.expectedUpdatedAt)) {
      throw Object.assign(new Error('共享节点版本或状态已变化，请刷新后核对'), { statusCode: 409, code: 'DEADLINE_CHANGED' });
    }
    db.prepare(`INSERT INTO ux_deadline_completions
      (operation_id,scope_id,deadline_id,case_id,expected_version,request_hash,state,updated_at)
      VALUES (?,?,?,?,?,?,'running',?)`).run(operationId, scopeId || null, deadlineId, caseId, body.expectedUpdatedAt, hash, new Date().toISOString());
    return null;
  });
  if (existing) return existing;

  try {
    const written = await input.performWrite(next && { eventDate: next.eventDate, title: next.title });
    const completed = 'completed' in written ? written.completed : written;
    if (completed.id !== deadlineId || completed.caseId !== caseId || completed.status !== 'done' ||
        (completed.result?.trim() || '') !== result) {
      throw new Error('上游回读未能确认办结或办理备注');
    }
    const child = 'completed' in written ? written.next : undefined;
    const verified = next && child && child.caseId === caseId && child.id !== completed.id &&
      child.eventDate === next.eventDate && child.title === next.title ? child : undefined;
    const state = next && !verified ? 'partial' : 'committed';
    const receipt: DeadlineCompletionReceipt = {
      completed, operationId, deadlineId, state, ...(verified ? { next: verified } : {}),
      ...(state === 'partial' ? { nextPending: true, message: '当前项已办结，下一节点待到总控核实' } : {})
    };
    db.prepare(`UPDATE ux_deadline_completions SET state=?,next_id=?,receipt_json=?,updated_at=?
      WHERE operation_id=? AND state='running'`).run(state, verified?.id || null, JSON.stringify(receipt), new Date().toISOString(), operationId);
    return receipt;
  } catch (error) {
    db.prepare("UPDATE ux_deadline_completions SET state='unknown',updated_at=? WHERE operation_id=? AND state='running'")
      .run(new Date().toISOString(), operationId);
    const status = (error as { statusCode?: number })?.statusCode;
    if (status === 401 || status === 403) throw Object.assign(new Error('共享总控未授权，请核实原操作'), {
      statusCode: status, code: 'SHARED_AUTH_REQUIRED', operationId, state: 'unknown'
    });
    return { state: 'unknown', operationId, deadlineId, message: '办结结果待核实，请到总控核对，禁止重复提交' };
  }
}
