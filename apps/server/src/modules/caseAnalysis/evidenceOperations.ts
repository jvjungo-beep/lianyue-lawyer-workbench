import crypto from 'node:crypto';
import type { CaseDocument, CaseProfile } from '@litigation/shared';
import { inspectSafeCasePath, readSafeCaseFile } from '../../caseFiles.js';
import { getCaseRow, getDb, getDocument, listDocuments } from '../../db.js';
import {
  OUR_EVIDENCE_FOLDER, buildEvidenceListEntries, isEvidenceFolderOrChild, type EvidenceListEntryInput
} from '../../evidenceListRules.js';
import { EvidenceRegistrationError } from './evidenceRegistration.js';

export interface EvidenceOperationInput {
  title?: string;
  entries?: EvidenceListEntryInput[];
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
  entries: EvidenceListEntryInput[];
}

export interface CommittedEvidenceResult extends ExecutorResult {
  operationId?: string;
  state: 'committed';
  receipt: EvidenceOperationReceipt;
  replayed?: boolean;
}

interface OperationRow {
  operation_id: string;
  scope_id: string | null;
  case_id: string;
  request_hash: string;
  source_snapshot_json: string;
  state: 'preparing' | 'publishing' | 'committed' | 'not_applied' | 'unknown';
  attempt: number;
  document_id: string | null;
  rel_path: string | null;
  sha256: string | null;
  size_bytes: number | null;
  receipt_json: string | null;
  error_code: string | null;
}

interface Publication {
  operationId: string;
  result: ExecutorResult;
  receipt: EvidenceOperationReceipt;
  pageHash: string;
}

type Source = Pick<CaseDocument, 'id' | 'relPath' | 'sha256' | 'sizeBytes' | 'updatedAt' | 'pageCount'>;
interface SourceSnapshot {
  entries: EvidenceListEntryInput[];
  sources: Source[];
  caseVersion: string;
  publication?: Publication;
}
type CaseRow = { profile: CaseProfile; rootPath: string };
type ArtifactState = 'available' | 'changed' | 'missing' | 'unknown';

export class EvidenceOperationError extends Error {
  constructor(readonly statusCode: number, readonly code: string, message: string) { super(message); }
}

const hash = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const unknown = () => new EvidenceOperationError(409, 'OPERATION_RESULT_UNKNOWN', '可能已写入，请核对原位置，不要重复生成');
const mismatch = () => new EvidenceOperationError(409, 'SOURCE_VERSION_MISMATCH', '原件或登记版本已变化，请核实原材料后重新选择');
const inProgress = () => new EvidenceOperationError(409, 'OPERATION_IN_PROGRESS', '原操作正在处理，请按原号核实');
const conflict = () => new EvidenceOperationError(409, 'OPERATION_CONFLICT', '同一操作号对应不同请求或案件');

/** 仅排序对象字段，保留条目顺序、原始选择和手填内容。传输控制字段不参与摘要。 */
export function evidenceRequestHash(caseId: string, input: EvidenceOperationInput): string {
  const { title, entries, documentIds, sourceVersions } = input;
  // 顶层顺序沿用既有请求摘要，条目内部按键名排序。
  const fields = { caseId, title: title ?? null, entries: entries ?? null,
    documentIds: documentIds ?? null, sourceVersions: sourceVersions ?? null };
  return hash(JSON.stringify(fields, (_key, value) =>
    value !== fields && value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value));
}

function matchesRequest(row: OperationRow, caseId: string, input: EvidenceOperationInput) {
  if (row.case_id !== caseId) return false;
  if (row.request_hash === evidenceRequestHash(caseId, input)) return true;
  // 旧回执的条目内部保留原始键序。仅兼容精确回放，不据此启动新尝试。
  return row.state === 'committed' && row.request_hash === hash(JSON.stringify({
    caseId, title: input.title ?? null, entries: input.entries ?? null,
    documentIds: input.documentIds ?? null, sourceVersions: input.sourceVersions ?? null
  }));
}

function opRow(operationId: string): OperationRow | undefined {
  return getDb().prepare('SELECT * FROM ux_evidence_operations WHERE operation_id=?').get(operationId) as OperationRow | undefined;
}

function readSnapshot(row: OperationRow): SourceSnapshot | null {
  try {
    const saved = JSON.parse(row.source_snapshot_json) as SourceSnapshot;
    return Array.isArray(saved?.entries) && Array.isArray(saved.sources) && saved.caseVersion ? saved : null;
  } catch { return null; }
}

function caseVersion({ profile, rootPath }: CaseRow) {
  return hash(JSON.stringify([rootPath.normalize('NFC'), profile.caseNumber, profile.caseName,
    profile.court, profile.causeOfAction, profile.ourParties.map(p => p.name)]));
}

function sourceVersion(doc: CaseDocument): Source {
  const { id, relPath, sha256, sizeBytes, updatedAt, pageCount } = doc;
  return { id, relPath, sha256, sizeBytes, updatedAt, pageCount };
}

function checkVersion(caseRow: CaseRow, id: string, expected: string): CaseDocument {
  const doc = getDocument(id);
  if (!doc || doc.caseId !== caseRow.profile.caseId || doc.sha256 !== expected) throw mismatch();
  try {
    const actual = readSafeCaseFile(caseRow.rootPath, doc.relPath);
    if (actual.stat.size !== doc.sizeBytes || actual.sourceSha !== expected) throw mismatch();
  } catch { throw mismatch(); }
  return doc;
}

function freezeSelection(caseRow: CaseRow, input: EvidenceOperationInput): SourceSnapshot {
  const { caseId } = caseRow.profile;
  const docs = listDocuments(caseId);
  const byId = new Map(docs.map(doc => [doc.id, doc]));
  const selected = input.documentIds ? [...new Set(input.documentIds)].map(id => {
    const doc = byId.get(id);
    if (!doc) throw new EvidenceRegistrationError(400, '所选材料与当前案件不匹配');
    return doc;
  }) : docs.filter(doc => isEvidenceFolderOrChild(doc.folderPath, OUR_EVIDENCE_FOLDER));
  const entries: EvidenceListEntryInput[] = input.entries?.length ? input.entries : buildEvidenceListEntries(selected);
  if (!entries.length) throw new EvidenceRegistrationError(400,
    '本案尚无我方证据材料可列入清单。默认只收录我方证据目录中已登记的文件，请先登记或重新选择材料');
  const ids = new Set([...(input.documentIds ?? []), ...(input.sourceVersions ?? []).map(item => item.docId)]);
  for (const entry of entries) {
    const id = entry?.docId ?? entry?.documentId;
    if (id) ids.add(id);
  }
  const sources = [...ids].map(id => {
    const doc = byId.get(id);
    if (!doc) throw new EvidenceRegistrationError(400, '证据条目与本案登记路径不匹配，请重新选择材料');
    return sourceVersion(doc);
  });
  return { entries, sources, caseVersion: caseVersion(caseRow) };
}

function retrySelection(row: OperationRow): SourceSnapshot | null {
  if (row.state !== 'not_applied' || row.error_code === 'SOURCE_VERSION_MISMATCH' || row.error_code === 'REGISTRATION_CHANGED') return null;
  const frozen = readSnapshot(row);
  const owner = getCaseRow(row.case_id);
  if (!owner || !frozen?.entries.length || frozen.caseVersion !== caseVersion(owner)) return null;
  try {
    for (const source of frozen.sources) {
      const doc = checkVersion(owner, source.id, source.sha256);
      if (JSON.stringify(sourceVersion(doc)) !== JSON.stringify(source)) return null;
    }
    return { entries: frozen.entries, sources: frozen.sources, caseVersion: frozen.caseVersion };
  } catch { return null; }
}

function publicationFor(row: OperationRow): Publication | null {
  try {
    if (row.state === 'committed' && !row.receipt_json) return null;
    const pub: Publication = row.state === 'committed' && row.receipt_json
      ? JSON.parse(row.receipt_json) : readSnapshot(row)?.publication;
    const { receipt, result } = pub;
    const doc = result.document;
    if ((pub.operationId !== row.operation_id && (row.state !== 'committed' || pub.operationId != null))
      || !row.document_id || !row.rel_path || !row.sha256 || !row.size_bytes
      || receipt.caseId !== row.case_id || receipt.documentId !== row.document_id
      || receipt.relPath !== row.rel_path || receipt.sha256 !== row.sha256 || receipt.sizeBytes !== row.size_bytes
      || doc.caseId !== row.case_id || doc.id !== row.document_id || doc.sha256 !== row.sha256
      || doc.relPath !== row.rel_path || doc.sizeBytes !== row.size_bytes
      || !Array.isArray(result.entries) || receipt.entryCount !== result.entries.length) return null;
    return pub;
  } catch { return null; }
}

function registration(row: OperationRow, pub: Publication | null): ArtifactState {
  if (!pub || !row.document_id) return 'unknown';
  const doc = getDocument(row.document_id);
  if (!doc) return 'unknown';
  if (doc.caseId !== row.case_id || doc.relPath !== row.rel_path || doc.sizeBytes !== row.size_bytes
    || doc.sha256 !== row.sha256 || doc.pageCount !== pub.result.document.pageCount) return 'changed';
  if (row.state !== 'committed') {
    const pages = getDb().prepare('SELECT case_id,page_number,text FROM document_pages WHERE doc_id=?').all(row.document_id);
    if (pages.length !== 1 || pages[0].case_id !== row.case_id || pages[0].page_number !== 1
      || hash(String(pages[0].text)) !== pub.pageHash || doc.docType !== '证据清单') return 'unknown';
  }
  return 'available';
}

/** 核实只读。仅有同名文件、登记或页文本都不能证明是本次操作的完整结果。 */
function artifact(row: OperationRow, pub: Publication | null): ArtifactState {
  try {
    const owner = getCaseRow(row.case_id);
    if (!owner || !row.rel_path || !row.sha256 || !row.size_bytes) return 'unknown';
    const current = inspectSafeCasePath(owner.rootPath, row.rel_path, 'file', 'allow');
    if (!current) return 'missing';
    if (current.stat.size !== row.size_bytes || readSafeCaseFile(owner.rootPath, row.rel_path).sourceSha !== row.sha256) return 'changed';
    return registration(row, pub);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'unknown';
  }
}

export function hasCommittedEvidenceReceipt(caseId: string, operationId: string, scopeId: string) {
  const row = opRow(operationId);
  return !!row && row.case_id === caseId && (!row.scope_id || row.scope_id === scopeId)
    && row.state === 'committed' && !!publicationFor(row);
}

function savedResult(row: OperationRow): CommittedEvidenceResult {
  const pub = publicationFor(row);
  if (!pub || (row.state !== 'committed' && artifact(row, pub) !== 'available')) throw unknown();
  return { ...pub.result, operationId: row.operation_id, state: 'committed', receipt: pub.receipt, replayed: true };
}

type Preflight = { action: 'proceed'; retry?: SourceSnapshot } | { action: 'replay'; result: CommittedEvidenceResult };

export function preflightEvidenceOperation(caseId: string, input: EvidenceOperationInput, scopeId?: string): Preflight {
  const id = input.operationId?.trim();
  const row = id && opRow(id);
  if (!row) {
    if (input.retryConfirmed) throw new EvidenceOperationError(404, 'OPERATION_NOT_FOUND', '未找到可重试的原生成操作');
    return { action: 'proceed' };
  }
  if (row.scope_id && row.scope_id !== scopeId) throw new EvidenceOperationError(404, 'OPERATION_NOT_FOUND', '未找到原生成操作');
  if (!matchesRequest(row, caseId, input)) throw conflict();
  if (row.state === 'preparing') throw inProgress();
  if (row.state === 'not_applied') {
    const retry = retrySelection(row);
    if (!retry) throw mismatch();
    if (input.retryConfirmed !== true) throw new EvidenceOperationError(409, 'RETRY_REQUIRES_CONFIRMATION', '原操作未执行，请明确确认按原请求重试');
    return { action: 'proceed', retry };
  }
  return { action: 'replay', result: savedResult(row) };
}

/** 只在短事务中占用操作号，文件校验和渲染不持有写锁。 */
function beginEvidenceOperation(caseId: string, input: EvidenceOperationInput, scopeId: string | undefined, retry?: SourceSnapshot) {
  const id = input.operationId?.trim();
  if (!id) return;
  const requestHash = evidenceRequestHash(caseId, input);
  const db = getDb();
  db.exec('BEGIN IMMEDIATE');
  try {
    const now = new Date().toISOString();
    const changed = retry
      ? db.prepare(`UPDATE ux_evidence_operations SET state='preparing',attempt=attempt+1,error_code=NULL,updated_at=?,
          document_id=NULL,rel_path=NULL,sha256=NULL,size_bytes=NULL,receipt_json=NULL,source_snapshot_json=?
          WHERE operation_id=? AND state='not_applied' AND case_id=? AND request_hash=? AND (scope_id IS NULL OR scope_id=?)`)
        .run(now, JSON.stringify(retry), id, caseId, requestHash, scopeId ?? null)
      : db.prepare(`INSERT INTO ux_evidence_operations(operation_id,scope_id,case_id,request_hash,source_snapshot_json,state,attempt,updated_at)
          VALUES (?,?,?,?,'{}','preparing',1,?) ON CONFLICT(operation_id) DO NOTHING`).run(id, scopeId ?? null, caseId, requestHash, now);
    if (changed.changes !== 1) {
      const existing = opRow(id);
      if (existing?.case_id !== caseId || existing.request_hash !== requestHash) throw conflict();
      throw inProgress();
    }
    db.exec('COMMIT');
    return id;
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}

export function toEvidenceReceipt(caseId: string, result: ExecutorResult): EvidenceOperationReceipt {
  return {
    caseId, documentId: result.document.id, relPath: result.document.relPath,
    sha256: result.document.sha256, sizeBytes: result.document.sizeBytes, entryCount: result.entries.length
  };
}

export function markEvidenceOperationPublishing(operationId: string, result: ExecutorResult, pageText: string) {
  const receipt = toEvidenceReceipt(result.document.caseId, result);
  const pub: Publication = { operationId, receipt, result, pageHash: hash(pageText) };
  const row = opRow(operationId);
  const snapshot = row && readSnapshot(row);
  if (!snapshot || !row || row.case_id !== receipt.caseId || row.state !== 'preparing') throw unknown();
  const changed = getDb().prepare(`UPDATE ux_evidence_operations SET state='publishing',document_id=?,rel_path=?,sha256=?,size_bytes=?,
    source_snapshot_json=?,updated_at=? WHERE operation_id=? AND state='preparing'`)
    .run(receipt.documentId, receipt.relPath, receipt.sha256, receipt.sizeBytes,
      JSON.stringify({ ...snapshot, publication: pub }), new Date().toISOString(), operationId);
  if (changed.changes !== 1) throw unknown();
}

export function recordEvidenceOperationCommittedInTx(operationId: string) {
  const db = getDb();
  const row = opRow(operationId);
  const pub = row && publicationFor(row);
  if (!db.isTransaction || !row || !pub || row.state !== 'publishing'
    || registration(row, pub) !== 'available') throw unknown();
  const saved = db.prepare(`UPDATE ux_evidence_operations SET state='committed',receipt_json=?,updated_at=?,error_code=NULL
    WHERE operation_id=? AND state='publishing' AND document_id=?`)
    .run(JSON.stringify(pub), new Date().toISOString(), operationId, pub.receipt.documentId);
  if (saved.changes !== 1) throw unknown();
}

function failEvidenceOperation(id: string, error: unknown) {
  const row = opRow(id);
  if (!row || row.state === 'committed') return;
  const safeFailure = error instanceof EvidenceOperationError && ['PUBLISH_NAME_CONFLICT','EXCLUSIVE_PUBLISH_UNSUPPORTED'].includes(error.code);
  const notApplied = row.state === 'preparing' || (row.state === 'publishing' && safeFailure);
  const code = error instanceof EvidenceOperationError ? error.code
    : error instanceof EvidenceRegistrationError ? 'REGISTRATION_CHANGED' : notApplied ? 'RENDER_FAILED' : 'PUBLISH_RESULT_UNKNOWN';
  getDb().prepare(`UPDATE ux_evidence_operations SET state=?,error_code=?,updated_at=? WHERE operation_id=? AND state IN ('preparing','publishing')`)
    .run(notApplied ? 'not_applied' : 'unknown', code, new Date().toISOString(), id);
  if (!notApplied) throw unknown();
}

export async function executeEvidenceOperation(params: {
  caseRow: CaseRow; input: EvidenceOperationInput; scopeId?: string;
}, executor: (entries: EvidenceListEntryInput[], operationId: string | undefined, verify: () => void) => Promise<ExecutorResult>): Promise<CommittedEvidenceResult> {
  const { caseRow, input, scopeId } = params;
  const { caseId } = caseRow.profile;
  const preflight = preflightEvidenceOperation(caseId, input, scopeId);
  if (preflight.action === 'replay') return preflight.result;
  const id = beginEvidenceOperation(caseId, input, scopeId, preflight.retry);
  try {
    const checkSources = () => {
      for (const item of input.sourceVersions ?? []) checkVersion(caseRow, item.docId, item.sha256);
    };
    checkSources();
    const frozen = preflight.retry ?? freezeSelection(caseRow, input);
    if (id) {
      const saved = getDb().prepare(`UPDATE ux_evidence_operations SET source_snapshot_json=? WHERE operation_id=? AND state='preparing'`)
        .run(JSON.stringify(frozen), id);
      if (saved.changes !== 1) throw inProgress();
    }
    const result = await executor(frozen.entries, id, () => {
      const owner = getCaseRow(caseId);
      if (!owner || caseVersion(owner) !== frozen.caseVersion) throw mismatch();
      checkSources();
    });
    const receipt = toEvidenceReceipt(caseId, result);
    if (id && opRow(id)?.state !== 'committed') throw unknown();
    return { ...result, ...(id ? { operationId: id } : {}), state: 'committed', receipt };
  } catch (error) {
    if (id) failEvidenceOperation(id, error);
    throw error;
  }
}

export function getEvidenceOperation(caseId: string, operationId: string, scopeId?: string) {
  const row = opRow(operationId);
  if (!row || row.case_id !== caseId || (row.scope_id && row.scope_id !== scopeId)) {
    return { operationId, caseId, state: 'not_found' as const, canRetry: false };
  }
  const pub = publicationFor(row);
  const artifactState = row.rel_path ? artifact(row, pub) : undefined;
  const recovery = row.state === 'publishing' || row.state === 'unknown';
  const committed = !!pub && (row.state === 'committed' || (recovery && artifactState === 'available'));
  const uncertain = !committed && (recovery || row.state === 'committed');
  return {
    operationId, caseId, attempt: row.attempt, state: committed ? 'committed' : uncertain ? 'unknown' : row.state,
    ...(committed ? { receipt: pub.receipt } : {}), ...(artifactState ? { artifactState } : {}),
    ...(uncertain ? { message: unknown().message, relPath: row.rel_path ?? undefined } : {}),
    ...(!committed && row.error_code ? { errorCode: row.error_code } : {}),
    canRetry: !!retrySelection(row)
  };
}
