import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { CaseDocument, CaseProfile } from '@litigation/shared';
import { getCaseRow, getDb, getDocument } from '../../db.js';

export interface EvidenceOperationInput {
  title?: string;
  entries?: unknown[];
  documentIds?: string[];
  operationId?: string;
  sourceVersions?: Array<{ docId: string; sha256: string }>;
  retryConfirmed?: boolean;
}

export interface EvidenceOperationReceipt {
  caseId: string;
  documentId: string;
  relPath: string;
  sha256: string;
  sizeBytes: number;
  entryCount: number;
}

export interface ExecutorResult {
  document: CaseDocument;
  entries: unknown[];
}

export interface CommittedEvidenceResult extends ExecutorResult {
  operationId?: string;
  state: 'committed';
  receipt: EvidenceOperationReceipt;
  replayed?: boolean;
}

/** 业务摘要只包含用户意图与材料选择，不包含操作号与传输控制字段。 */
export function evidenceRequestHash(caseId: string, input: EvidenceOperationInput): string {
  return crypto.createHash('sha256').update(JSON.stringify({
    caseId,
    title: input.title ?? null,
    entries: input.entries ?? null,
    documentIds: input.documentIds ?? null,
    sourceVersions: input.sourceVersions ?? null
  })).digest('hex');
}

interface OperationRow {
  operation_id: string;
  case_id: string;
  request_hash: string;
  source_snapshot_json: string;
  state: string;
  attempt: number;
  document_id: string | null;
  rel_path: string | null;
  sha256: string | null;
  size_bytes: number | null;
  receipt_json: string | null;
  error_code: string | null;
}

function opRow(operationId: string): OperationRow | undefined {
  return getDb().prepare('SELECT * FROM ux_evidence_operations WHERE operation_id=?').get(operationId) as OperationRow | undefined;
}

function savedResult(row: OperationRow): CommittedEvidenceResult {
  const saved = JSON.parse(String(row.receipt_json)) as { result: ExecutorResult; receipt: EvidenceOperationReceipt };
  return { ...saved.result, operationId: row.operation_id, state: 'committed', receipt: saved.receipt, replayed: true };
}

export type EvidencePreflight =
  | { action: 'proceed'; retry: boolean }
  | { action: 'replay'; result: CommittedEvidenceResult }
  | { action: 'confirm_retry'; operationId: string }
  | { action: 'in_progress'; operationId: string }
  | { action: 'unknown'; operationId: string }
  | { action: 'conflict'; message: string };

/** 在重新解析案卷之前先按操作号核验原请求与原状态。 */
export function preflightEvidenceOperation(caseId: string, input: EvidenceOperationInput): EvidencePreflight {
  const operationId = input.operationId?.trim();
  if (!operationId) return { action: 'proceed', retry: false };
  const row = opRow(operationId);
  if (!row) return { action: 'proceed', retry: false };
  const hash = evidenceRequestHash(caseId, input);
  if (row.case_id !== caseId || row.request_hash !== hash) return { action: 'conflict', message: '同一操作号对应不同请求或案件' };
  if (row.state === 'committed' && row.receipt_json) return { action: 'replay', result: savedResult(row) };
  if (row.state === 'not_applied') {
    return input.retryConfirmed === true ? { action: 'proceed', retry: true } : { action: 'confirm_retry', operationId };
  }
  if (row.state === 'unknown') return { action: 'unknown', operationId };
  return { action: 'in_progress', operationId };
}

/** 短事务占用操作号；not_applied 仅在 retryConfirmed 时条件更新未执行状态并递增 attempt。 */
export function beginEvidenceOperation(caseId: string, input: EvidenceOperationInput, snapshot: unknown, scopeId?: string): string | undefined {
  const operationId = input.operationId?.trim();
  if (!operationId) return undefined;
  const hash = evidenceRequestHash(caseId, input);
  const db = getDb();
  db.exec('BEGIN IMMEDIATE');
  try {
    const existing = opRow(operationId);
    if (existing) {
      if (existing.case_id !== caseId || existing.request_hash !== hash) {
        throw Object.assign(new Error('同一操作号对应不同请求或案件'), { statusCode: 409, code: 'OPERATION_CONFLICT' });
      }
      if (existing.state === 'not_applied' && input.retryConfirmed === true) {
        const claimed = db.prepare(`UPDATE ux_evidence_operations SET state='preparing',attempt=attempt+1,error_code=NULL,updated_at=?
          WHERE operation_id=? AND state='not_applied'`).run(new Date().toISOString(), operationId);
        if (claimed.changes !== 1) throw Object.assign(new Error('原操作状态已变化，请按原号核实'), { statusCode: 409, code: 'OPERATION_IN_PROGRESS', operationId });
        db.exec('COMMIT');
        return operationId;
      }
      throw Object.assign(new Error('原操作已受理或结果待核实，请只读查询原号'), { statusCode: 409, code: 'OPERATION_IN_PROGRESS', operationId });
    }
    db.prepare(`INSERT INTO ux_evidence_operations(operation_id,scope_id,case_id,request_hash,source_snapshot_json,state,attempt,updated_at)
      VALUES (?,?,?,?,?,'preparing',1,?)`).run(operationId, scopeId || null, caseId, hash, JSON.stringify(snapshot), new Date().toISOString());
    db.exec('COMMIT');
    return operationId;
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    const raced = opRow(operationId);
    if (raced && raced.state === 'committed' && raced.receipt_json) {
      throw Object.assign(new Error('原操作已完成，请核对原回执'), { statusCode: 409, code: 'OPERATION_IN_PROGRESS', operationId });
    }
    throw error;
  }
}

export function markEvidenceOperationPublishing(operationId: string, target: { relPath: string; sha256: string; sizeBytes: number }): void {
  getDb().prepare(`UPDATE ux_evidence_operations SET state='publishing',rel_path=?,sha256=?,size_bytes=?,updated_at=?
    WHERE operation_id=? AND state IN ('preparing','publishing')`)
    .run(target.relPath, target.sha256, target.sizeBytes, new Date().toISOString(), operationId);
}

export function failEvidenceOperation(operationId: string, code: string, notApplied: boolean): void {
  getDb().prepare('UPDATE ux_evidence_operations SET state=?,error_code=?,updated_at=? WHERE operation_id=? AND state NOT IN (\'committed\')')
    .run(notApplied ? 'not_applied' : 'unknown', code, new Date().toISOString(), operationId);
}

export function recordEvidenceOperationCommittedInTx(operationId: string, result: ExecutorResult, receipt: EvidenceOperationReceipt): void {
  getDb().prepare(`UPDATE ux_evidence_operations SET state='committed',document_id=?,rel_path=?,sha256=?,size_bytes=?,receipt_json=?,updated_at=?,error_code=NULL
    WHERE operation_id=?`).run(result.document.id, receipt.relPath, receipt.sha256, receipt.sizeBytes,
    JSON.stringify({ result, receipt }), new Date().toISOString(), operationId);
}

export function toEvidenceReceipt(caseId: string, result: ExecutorResult): EvidenceOperationReceipt {
  return {
    caseId, documentId: result.document.id, relPath: result.document.relPath,
    sha256: result.document.sha256, sizeBytes: result.document.sizeBytes, entryCount: result.entries.length
  };
}

/** 兼容旧入口：无号直接执行；有号按原状态机执行。 */
export async function executeEvidenceOperation(input: {
  caseRow: { profile: CaseProfile; rootPath: string };
  input: EvidenceOperationInput;
  entries: unknown[];
  scopeId?: string;
}, executor: () => Promise<ExecutorResult>): Promise<CommittedEvidenceResult> {
  const caseId = input.caseRow.profile.caseId;
  const preflight = preflightEvidenceOperation(caseId, input.input);
  if (preflight.action === 'replay') return preflight.result;
  if (preflight.action === 'confirm_retry') throw Object.assign(new Error('原操作确证未执行，请按原请求显式重试'), { statusCode: 409, code: 'RETRY_REQUIRES_CONFIRMATION', operationId: preflight.operationId });
  if (preflight.action === 'in_progress') throw Object.assign(new Error('原操作已受理或进行中，请只读查询原号'), { statusCode: 409, code: 'OPERATION_IN_PROGRESS', operationId: preflight.operationId });
  if (preflight.action === 'unknown') throw Object.assign(new Error('原操作结果待核实，请只读查询原号'), { statusCode: 409, code: 'OPERATION_RESULT_UNKNOWN', operationId: preflight.operationId });
  if (preflight.action === 'conflict') throw Object.assign(new Error(preflight.message), { statusCode: 409, code: 'OPERATION_CONFLICT' });
  const operationId = beginEvidenceOperation(caseId, input.input, { input: { ...input.input, operationId: undefined, retryConfirmed: undefined }, entries: input.entries }, input.scopeId);
  try {
    const result = await executor();
    const receipt = toEvidenceReceipt(caseId, result);
    if (operationId) {
      getDb().prepare(`UPDATE ux_evidence_operations SET state='committed',document_id=?,rel_path=?,sha256=?,size_bytes=?,receipt_json=?,updated_at=?,error_code=NULL
        WHERE operation_id=?`).run(result.document.id, receipt.relPath, receipt.sha256, receipt.sizeBytes,
        JSON.stringify({ result, receipt }), new Date().toISOString(), operationId);
      return { ...result, operationId, state: 'committed', receipt };
    }
    return { ...result, state: 'committed', receipt };
  } catch (error) {
    if (operationId) failEvidenceOperation(operationId, 'PUBLISH_RESULT_UNKNOWN', false);
    throw error;
  }
}

export function getEvidenceOperation(caseId: string, operationId: string): {
  operationId: string;
  caseId: string;
  state: string;
  receipt?: EvidenceOperationReceipt;
  artifactState?: 'available' | 'changed' | 'missing' | 'unknown';
  errorCode?: string;
  canRetry: boolean;
} {
  const row = opRow(operationId);
  if (!row || row.case_id !== caseId) return { operationId, caseId, state: 'not_found', canRetry: false };
  let receipt: EvidenceOperationReceipt | undefined;
  if (row.receipt_json) receipt = (JSON.parse(String(row.receipt_json)) as { receipt: EvidenceOperationReceipt }).receipt;
  let artifactState: 'available' | 'changed' | 'missing' | 'unknown' | undefined;
  if (receipt) {
    const caseRow = getCaseRow(caseId);
    const document = getDocument(receipt.documentId);
    if (!caseRow) artifactState = 'unknown';
    else {
      const absolute = path.resolve(caseRow.rootPath, receipt.relPath);
      try {
        const stat = fs.statSync(absolute);
        if (document && document.sha256 === receipt.sha256 && stat.size === receipt.sizeBytes) {
          const actual = crypto.createHash('sha256').update(fs.readFileSync(absolute)).digest('hex');
          artifactState = actual === receipt.sha256 ? 'available' : 'changed';
        } else artifactState = 'changed';
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        artifactState = code === 'ENOENT' || code === 'ENOTDIR' ? 'missing' : 'unknown';
      }
    }
  }
  return {
    operationId, caseId, state: String(row.state), ...(receipt ? { receipt } : {}), ...(artifactState ? { artifactState } : {}),
    ...(row.error_code ? { errorCode: String(row.error_code) } : {}), canRetry: row.state === 'not_applied'
  };
}
