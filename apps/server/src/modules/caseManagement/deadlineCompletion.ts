import crypto from 'node:crypto';
import type { DeadlineRecord } from '@litigation/shared';
import { getDb } from '../../db.js';
import { completeDeadlineWithNext, completeDeadlineWithNextInTx, getDeadline, type DeadlineInput } from '../../workflowService.js';
import { syncLedgerFiles } from '../../ledgerService.js';
import { normalizeNextDeadline } from './nextDeadline.js';

export interface DeadlineCompletionInput {
  expectedUpdatedAt: string;
  result?: string;
  next?: Omit<DeadlineInput, 'caseId' | 'operationId'> & { operationId?: string };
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
}

function requestHash(deadlineId: string, input: DeadlineCompletionInput): string {
  return crypto.createHash('sha256').update(JSON.stringify({ deadlineId, ...input })).digest('hex');
}

function readRow(where: string, ...params: unknown[]): Record<string, unknown> | undefined {
  return getDb().prepare(`SELECT * FROM ux_deadline_completions WHERE ${where}`).get(...(params as Array<string | number | null>)) as Record<string, unknown> | undefined;
}

export function getDeadlineCompletionReceipt(deadlineId: string, operationId: string): DeadlineCompletionReceipt | null {
  const row = readRow('operation_id=? AND deadline_id=?', operationId, deadlineId);
  if (!row) return null;
  if (row.receipt_json) return JSON.parse(String(row.receipt_json)) as DeadlineCompletionReceipt;
  return { operationId, deadlineId, state: String(row.state) as DeadlineCompletionReceipt['state'] };
}

export function completeDeadlineWithReceipt(deadlineId: string, input: DeadlineCompletionInput): DeadlineCompletionReceipt {
  const next = input.next ? normalizeNextDeadline(input.next) : undefined;
  if (!input.operationId) {
    const outcome = completeDeadlineWithNext(deadlineId, input.result || '', next, input.expectedUpdatedAt);
    return { ...outcome, state: 'committed' };
  }
  const hash = requestHash(deadlineId, { ...input, next });
  const existing = getDeadlineCompletionReceipt(deadlineId, input.operationId);
  if (existing) {
    const row = readRow('operation_id=?', input.operationId);
    if (row?.deadline_id !== deadlineId || row?.request_hash !== hash) {
      throw Object.assign(new Error('同一办结操作号对应不同请求'), { statusCode: 409, code: 'OPERATION_CONFLICT' });
    }
    return { ...existing, replayed: true };
  }
  const current = getDeadline(deadlineId);
  if (!current) throw Object.assign(new Error('节点不存在'), { statusCode: 404, code: 'DEADLINE_NOT_FOUND' });
  const db = getDb();
  db.exec('BEGIN IMMEDIATE');
  try {
    const replayRow = readRow('operation_id=?', input.operationId);
    if (replayRow) {
      if (replayRow.deadline_id !== deadlineId || replayRow.request_hash !== hash) {
        throw Object.assign(new Error('同一办结操作号对应不同请求'), { statusCode: 409, code: 'OPERATION_CONFLICT' });
      }
      const receipt = replayRow.receipt_json ? JSON.parse(String(replayRow.receipt_json)) as DeadlineCompletionReceipt
        : { operationId: input.operationId, deadlineId, state: String(replayRow.state) as DeadlineCompletionReceipt['state'] };
      db.exec('COMMIT');
      return { ...receipt, replayed: true };
    }
    const outcome = completeDeadlineWithNextInTx(deadlineId, input.result || '', next, input.expectedUpdatedAt);
    const receipt: DeadlineCompletionReceipt = { ...outcome, operationId: input.operationId, state: 'committed' };
    db.prepare(`INSERT INTO ux_deadline_completions(operation_id,deadline_id,case_id,expected_version,request_hash,state,next_id,receipt_json,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?)`).run(input.operationId, deadlineId, current.caseId, input.expectedUpdatedAt, hash, 'committed',
      outcome.next?.id || null, JSON.stringify(receipt), new Date().toISOString());
    db.exec('COMMIT');
    syncLedgerFiles();
    return receipt;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

/**
 * 共享节点办结：写前持久化 running 并按 (deadline_id, expected_version) 互斥，
 * 上游未返回可核实的下一节点时标 partial，结果不明标 unknown 禁止重发。
 */
export async function completeSharedDeadlineWithReceipt(input: {
  deadlineId: string;
  caseId: string;
  body: DeadlineCompletionInput;
  performWrite: (next: { eventDate: string; title: string } | undefined) => Promise<DeadlineRecord>;
}): Promise<DeadlineCompletionReceipt> {
  const next = input.body.next ? normalizeNextDeadline(input.body.next) : undefined;
  const operationId = input.body.operationId?.trim();
  if (!operationId) {
    const completed = await input.performWrite(next ? { eventDate: next.eventDate, title: next.title } : undefined);
    return { completed, state: next ? 'partial' : 'committed', ...(next ? { nextPending: true, message: '当前项已办结，下一节点待到总控核实' } : {}) };
  }
  const hash = requestHash(input.deadlineId, { ...input.body, next });
  const db = getDb();
  const existingRow = readRow('operation_id=?', operationId);
  if (existingRow) {
    if (existingRow.deadline_id !== input.deadlineId || existingRow.request_hash !== hash) {
      throw Object.assign(new Error('同一办结操作号对应不同请求'), { statusCode: 409, code: 'OPERATION_CONFLICT' });
    }
    if (existingRow.receipt_json) {
      return { ...(JSON.parse(String(existingRow.receipt_json)) as DeadlineCompletionReceipt), replayed: true };
    }
    if (existingRow.state === 'running') {
      throw Object.assign(new Error('原办结操作仍进行中，请按原号查询，不要重复提交'), { statusCode: 409, code: 'OPERATION_IN_PROGRESS', operationId });
    }
    throw Object.assign(new Error('原办结操作结果待核实，请按原号查询，禁止重复提交'), { statusCode: 409, code: 'APPROVAL_RESULT_UNKNOWN', operationId });
  }
  db.exec('BEGIN IMMEDIATE');
  try {
    const race = readRow('operation_id=?', operationId);
    if (race) {
      db.exec('ROLLBACK');
      return await completeSharedDeadlineWithReceipt(input);
    }
    const running = readRow("deadline_id=? AND expected_version=? AND state='running'", input.deadlineId, input.body.expectedUpdatedAt);
    if (running) {
      throw Object.assign(new Error('该共享节点正在办结，请稍后按原号核实'), {
        statusCode: 409, code: 'DEADLINE_COMPLETION_IN_PROGRESS', operationId: String(running.operation_id)
      });
    }
    db.prepare(`INSERT INTO ux_deadline_completions(operation_id,deadline_id,case_id,expected_version,request_hash,state,updated_at)
      VALUES (?,?,?,?,?,'running',?)`).run(operationId, input.deadlineId, input.caseId, input.body.expectedUpdatedAt, hash, new Date().toISOString());
    db.exec('COMMIT');
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
  try {
    const completed = await input.performWrite(next ? { eventDate: next.eventDate, title: next.title } : undefined);
    const state: 'committed' | 'partial' = next ? 'partial' : 'committed';
    const receipt: DeadlineCompletionReceipt = {
      completed, operationId, deadlineId: input.deadlineId, state,
      ...(state === 'partial' ? { nextPending: true, message: '当前项已办结，下一节点待到总控核实' } : {})
    };
    db.prepare('UPDATE ux_deadline_completions SET state=?,receipt_json=?,updated_at=? WHERE operation_id=?')
      .run(state, JSON.stringify(receipt), new Date().toISOString(), operationId);
    return receipt;
  } catch (error) {
    db.prepare("UPDATE ux_deadline_completions SET state='unknown',updated_at=? WHERE operation_id=?")
      .run(new Date().toISOString(), operationId);
    const typed = error as Error & { operationId?: string };
    if (!typed.operationId) typed.operationId = operationId;
    throw error;
  }
}
