import crypto from 'node:crypto';
import type { PrivateDraftRecord, PrivateDraftSummary } from '@litigation/shared';
import { getDb } from '../../db.js';
import { hasCommittedEvidenceReceipt } from '../caseAnalysis/evidenceOperations.js';

interface DraftRow {
  scope_id: string;
  draft_id: string;
  kind: string;
  subject_key: string;
  editor_id: string;
  version: number;
  base_version: string | null;
  payload_json: string;
  state: PrivateDraftRecord['state'];
  operation_id: string | null;
  updated_at: string;
  request_hash: string;
}

export interface PutPrivateDraftInput {
  scopeId: string;
  draftId: string;
  kind: string;
  subjectKey: string;
  editorId: string;
  expectedVersion: number;
  baseVersion?: string;
  payload: Record<string, unknown>;
  state: 'editing' | 'pending_verification';
  operationId?: string;
  conflictOf?: { draftId: string; version: number };
}

function fail(message: string, statusCode: number, code: string): never {
  throw Object.assign(new Error(message), { statusCode, code });
}

function normalize(input: PutPrivateDraftInput): { payloadJson: string; requestHash: string } {
  if (![input.scopeId, input.draftId, input.kind, input.subjectKey, input.editorId].every(v => typeof v === 'string' && v.trim())
    || input.kind === 'case-create-operation' || input.draftId.startsWith('create-op:')
    || !['editing', 'pending_verification'].includes(input.state) || !input.payload || typeof input.payload !== 'object'
    || Array.isArray(input.payload) || (input.operationId != null && (typeof input.operationId !== 'string' || !input.operationId.trim()))
    || (input.baseVersion != null && typeof input.baseVersion !== 'string')) fail('草稿身份不完整', 400, 'INVALID_DRAFT');
  if (!Number.isInteger(input.expectedVersion) || input.expectedVersion < 0) fail('草稿版本不合法', 400, 'INVALID_DRAFT_VERSION');
  let payloadJson = '';
  try { payloadJson = JSON.stringify(input.payload); } catch { fail('草稿内容无法序列化', 400, 'INVALID_DRAFT'); }
  if (!payloadJson || Buffer.byteLength(payloadJson) > 512_000) fail('草稿内容过大', 413, 'DRAFT_TOO_LARGE');
  const requestHash = crypto.createHash('sha256').update(JSON.stringify({
    draftId: input.draftId, kind: input.kind, subjectKey: input.subjectKey, editorId: input.editorId,
    expectedVersion: input.expectedVersion, baseVersion: input.baseVersion || null,
    payload: input.payload, state: input.state, operationId: input.operationId || null
  })).digest('hex');
  return { payloadJson, requestHash };
}

function mapDraft(row: DraftRow): PrivateDraftRecord {
  return {
    draftId: row.draft_id, kind: row.kind, subjectKey: row.subject_key, editorId: row.editor_id,
    version: Number(row.version), ...(row.base_version ? { baseVersion: row.base_version } : {}),
    payload: JSON.parse(row.payload_json) as Record<string, unknown>, state: row.state,
    ...(row.operation_id ? { operationId: row.operation_id } : {}), updatedAt: row.updated_at
  };
}

function rowFor(scopeId: string, draftId: string): DraftRow | undefined {
  return getDb().prepare('SELECT * FROM ux_private_drafts WHERE scope_id=? AND draft_id=?').get(scopeId, draftId) as DraftRow | undefined;
}

export function putPrivateDraft(input: PutPrivateDraftInput): PrivateDraftRecord {
  let { payloadJson, requestHash } = normalize(input);
  const db = getDb();
  db.exec('BEGIN IMMEDIATE');
  try {
    // 仅显式另存才生成独立业务键。冲突稿保留来源版本，同一请求重放不再生成副本。
    if (input.conflictOf !== undefined) {
      const from = input.conflictOf;
      if (!from || typeof from.draftId !== 'string' || !Number.isInteger(from.version) || from.version < 0
        || input.expectedVersion !== 0 || input.state !== 'editing' || input.operationId) {
        fail('冲突副本须注明原稿与所见版本', 400, 'INVALID_DRAFT');
      }
      const source = rowFor(input.scopeId, from.draftId);
      if (!source || source.kind !== input.kind || source.subject_key !== input.subjectKey
        || source.state !== 'editing' || from.version >= source.version) fail('原稿或版本无法核实', 409, 'DRAFT_CONFLICT');
      const id = 'copy-' + crypto.createHash('sha256').update(JSON.stringify([from.draftId, from.version, requestHash])).digest('hex');
      const subjectKey = JSON.stringify({ ...draftSubject(input.subjectKey), conflictOf: source.draft_id, sourceVersion: from.version, copyId: id });
      input = { ...input, draftId: id, subjectKey };
      ({ payloadJson, requestHash } = normalize(input));
    }
    const current = rowFor(input.scopeId, input.draftId);
    if (current) {
      if (current.request_hash === requestHash) {
        db.exec('COMMIT');
        return mapDraft(current);
      }
      if (current.state === 'pending_verification') {
        fail('请先核实原操作，未决草稿不能覆盖或清除', 409, 'PENDING_VERIFICATION_LOCKED');
      }
      if (current.subject_key !== input.subjectKey || current.kind !== input.kind) {
        fail('草稿标识已被其他业务对象使用', 409, 'DRAFT_CONFLICT');
      }
      if (Number(current.version) !== input.expectedVersion) fail('草稿已在另一窗口更新，请对比版本', 409, 'DRAFT_CONFLICT');
      if (!['editing', 'pending_verification'].includes(current.state)) fail('草稿已结清，不能覆盖', 409, 'DRAFT_CONFLICT');
      const now = new Date().toISOString();
      const changed = db.prepare(`UPDATE ux_private_drafts SET editor_id=?,version=version+1,base_version=?,payload_json=?,state=?,operation_id=?,updated_at=?,request_hash=?
        WHERE scope_id=? AND draft_id=? AND version=?`).run(input.editorId, input.baseVersion || null, payloadJson, input.state,
        input.operationId || null, now, requestHash, input.scopeId, input.draftId, input.expectedVersion);
      if (changed.changes !== 1) fail('草稿已在另一窗口更新，请对比版本', 409, 'DRAFT_CONFLICT');
    } else {
      if (input.expectedVersion !== 0) fail('草稿版本已变化，请重新读取', 409, 'DRAFT_CONFLICT');
      const now = new Date().toISOString();
      db.prepare(`INSERT INTO ux_private_drafts(scope_id,draft_id,kind,subject_key,editor_id,version,base_version,payload_json,state,operation_id,updated_at,request_hash)
        VALUES (?,?,?,?,?,1,?,?,?,?,?,?)`).run(input.scopeId, input.draftId, input.kind, input.subjectKey, input.editorId,
        input.baseVersion || null, payloadJson, input.state, input.operationId || null, now, requestHash);
    }
    const saved = mapDraft(rowFor(input.scopeId, input.draftId)!);
    db.exec('COMMIT');
    return saved;
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    if ((error as { errcode?: number }).errcode === 2067 || String((error as { code?: string }).code || '').includes('CONSTRAINT')) fail('同一业务对象已有活动草稿，请读取后合并', 409, 'DRAFT_CONFLICT');
    throw error;
  }
}

export function getPrivateDraft(scopeId: string, draftId: string): PrivateDraftRecord | null {
  const row = rowFor(scopeId, draftId);
  return row ? mapDraft(row) : null;
}

export function listPrivateDrafts(scopeId: string, filter: { kind?: string; subjectKey?: string } = {}): PrivateDraftRecord[] {
  const rows = getDb().prepare(`SELECT * FROM ux_private_drafts WHERE scope_id=?
    AND (?='' OR kind=?) AND (?='' OR subject_key=?) ORDER BY updated_at DESC,draft_id DESC`)
    .all(scopeId, filter.kind || '', filter.kind || '', filter.subjectKey || '', filter.subjectKey || '') as unknown as DraftRow[];
  return rows.map(mapDraft);
}

/** 列表仅返回摘要（不含大 payload），且不列出已提交/已放弃的结清记录。 */
export function listActivePrivateDraftSummaries(scopeId: string, filter: { kind?: string; subjectKey?: string } = {}): PrivateDraftSummary[] {
  const rows = getDb().prepare(`SELECT draft_id,kind,subject_key,version,updated_at,state,editor_id FROM ux_private_drafts WHERE scope_id=?
    AND state IN ('editing','pending_verification')
    AND (?='' OR kind=?) AND (?='' OR subject_key=?) ORDER BY updated_at DESC,draft_id DESC`)
    .all(scopeId, filter.kind || '', filter.kind || '', filter.subjectKey || '', filter.subjectKey || '') as Array<Record<string, unknown>>;
  return rows.map((row) => ({
    draftId: String(row.draft_id), kind: String(row.kind), subjectKey: String(row.subject_key),
    version: Number(row.version), updatedAt: String(row.updated_at),
    state: String(row.state) as PrivateDraftRecord['state'], editorId: String(row.editor_id)
  }));
}

function draftSubject(subjectKey: string): Record<string, unknown> {
  try {
    const parts = JSON.parse(subjectKey);
    return Array.isArray(parts) ? Object.fromEntries(parts) : parts ?? {};
  } catch {
    return { caseId: subjectKey.split('|')[0] };
  }
}

/** 只承认冻结操作号、业务对象和当前分区都匹配的真实回执。 */
function verifyBusinessReceipt(draft: DraftRow, operationId: string): boolean {
  if (!operationId || draft.operation_id !== operationId) return false;
  const db = getDb();
  const { kind, scope_id: scope } = draft;
  try {
    if (kind === 'case-intake') {
      const assigned = getCreateOperationScopeRecord(scope, operationId);
      return !!assigned && !!db.prepare(`SELECT 1 FROM case_create_operations o JOIN cases c ON c.id=o.case_id
        WHERE o.operation_id=? AND o.case_id=?`).get(operationId, assigned.caseId);
    }
    const { caseId, deadlineId, channel, threadId, originTab } = draftSubject(draft.subject_key);
    if (typeof caseId !== 'string' || !caseId) return false;
    if (kind === 'evidence-list' || kind === 'evidence') {
      return hasCommittedEvidenceReceipt(caseId, operationId, scope);
    }
    if (kind === 'deadline-complete' || kind === 'deadline') {
      if (typeof deadlineId !== 'string' || !deadlineId) return false;
      const row = db.prepare(`SELECT receipt_json FROM ux_deadline_completions
        WHERE operation_id=? AND case_id=? AND deadline_id=? AND state='committed' AND receipt_json IS NOT NULL
        AND (scope_id IS NULL OR scope_id=?)`).get(operationId, caseId, deadlineId, scope);
      const receipt = row && JSON.parse(String(row.receipt_json));
      return !!receipt && receipt.state === 'committed' && receipt.operationId === operationId
        && receipt.completed?.id === deadlineId && receipt.completed?.caseId === caseId;
    }
    if (!['command','todos-ai','logs-ai'].includes(kind)) return false;
    const task = db.prepare(`SELECT c.scope_id,c.case_id,c.channel,c.thread_id,c.origin_tab
      FROM task_runs r LEFT JOIN ux_task_context c ON c.task_id=r.id WHERE r.operation_id=? AND r.case_id=?`)
      .get(operationId, caseId);
    return !!task && (!task.scope_id || task.scope_id === scope) && (!task.case_id || task.case_id === caseId)
      && (channel == null || task.channel === channel) && (threadId == null || task.thread_id === threadId)
      && (originTab == null || task.origin_tab === originTab);
  } catch { return false; }
}

export function settlePrivateDraft(input: {
  scopeId: string;
  draftId: string;
  expectedVersion: number;
  action: 'submitted' | 'discarded';
  operationId?: string;
  confirmed?: boolean;
  subjectKey: string;
}): { draftId: string; state: 'submitted' | 'discarded' | 'pending_verification'; version: number } {
  const db = getDb();
  db.exec('BEGIN IMMEDIATE');
  try {
    const current = rowFor(input.scopeId, input.draftId);
    if (!current) fail('草稿不存在', 404, 'DRAFT_NOT_FOUND');
    if (!['submitted','discarded'].includes(input.action)) fail('结清动作无效', 400, 'INVALID_DRAFT');
    if (!['editing','pending_verification'].includes(current.state)
      || current.subject_key !== input.subjectKey || Number(current.version) !== input.expectedVersion) {
      fail('草稿对象或版本已变化，请重新确认', 409, 'DRAFT_CONFLICT');
    }
    if (input.action === 'discarded') {
      if (current.state === 'pending_verification') {
        fail('该草稿存在未决回执，不能通过放弃草稿删除；请等待或核实原操作结果', 409, 'PENDING_VERIFICATION_LOCKED');
      }
      if (input.confirmed !== true) fail('请再次确认放弃这份草稿', 409, 'CONFIRMATION_REQUIRED');
    }
    let nextState: 'submitted' | 'discarded' | 'pending_verification' = input.action;
    if (input.action === 'submitted') {
      const matchesOperation = Boolean(input.operationId && input.operationId === current.operation_id);
      const verified = matchesOperation && verifyBusinessReceipt(current, input.operationId!);
      nextState = verified ? 'submitted' : 'pending_verification';
    }
    const version = Number(current.version) + 1;
    const changed = db.prepare("UPDATE ux_private_drafts SET state=?,version=?,updated_at=?,request_hash='' WHERE scope_id=? AND draft_id=? AND version=?")
      .run(nextState, version, new Date().toISOString(), input.scopeId, input.draftId, input.expectedVersion);
    if (changed.changes !== 1) fail('草稿已在另一窗口更新', 409, 'DRAFT_CONFLICT');
    db.exec('COMMIT');
    return { draftId: input.draftId, state: nextState, version };
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}

/** 建案操作号与本机私有分区绑定：跨署名/跨会话不可回查他人建案。 */
export function recordCreateOperationScope(scopeId: string, operationId: string, caseId: string): void {
  const db = getDb();
  const draftId = `create-op:${crypto.createHash('sha256').update(operationId).digest('hex').slice(0, 32)}`;
  const now = new Date().toISOString();
  const payload = JSON.stringify({ operationId, caseId });
  db.prepare(`INSERT INTO ux_private_drafts(scope_id,draft_id,kind,subject_key,editor_id,version,payload_json,state,operation_id,updated_at,request_hash)
    VALUES (?,?,'case-create-operation',?,'server',1,?,'submitted',?,?,?)
    ON CONFLICT(scope_id,draft_id) DO UPDATE SET payload_json=excluded.payload_json,updated_at=excluded.updated_at`)
    .run(scopeId, draftId, operationId, payload, operationId, now,
      crypto.createHash('sha256').update(`${scopeId}|${operationId}|${caseId}`).digest('hex'));
}

export function getCreateOperationScopeRecord(scopeId: string, operationId: string): { caseId: string } | null {
  const draftId = `create-op:${crypto.createHash('sha256').update(operationId).digest('hex').slice(0, 32)}`;
  const row = rowFor(scopeId, draftId);
  if (!row || row.kind !== 'case-create-operation' || row.subject_key !== operationId) return null;
  try {
    const parsed = JSON.parse(row.payload_json) as { caseId?: string };
    return parsed.caseId ? { caseId: parsed.caseId } : null;
  } catch { return null; }
}
