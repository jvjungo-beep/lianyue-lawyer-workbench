import crypto from 'node:crypto';
import type {
  CaseBusinessCategory,
  CaseProfile,
  PartyInfo,
  PartyPosition,
  RetainerProfileSyncChange,
  RetainerProfileSyncField,
  RetainerProfileSyncRequest,
  RetainerProfileSyncResult,
  RetainerRemovedParty
} from '@litigation/shared';
import { RETAINER_PROFILE_SYNC_FIELDS } from '@litigation/shared';
import { getCaseRow } from './db.js';
import { getDb } from './db.js';
import { updateCaseProfileGuarded } from './caseManager.js';

const FIELD_LABELS: Record<RetainerProfileSyncField, string> = {
  ourParties: '我方当事人',
  opponentParties: '对方当事人',
  thirdParties: '第三人',
  attorney: '承办律师',
  stage: '代理阶段',
  court: '办案机关',
  causeOfAction: '案由',
  ourPosition: '我方诉讼地位',
  businessCategory: '业务类别'
};

const PARTY_FIELDS = ['ourParties', 'opponentParties', 'thirdParties'] as const;
const POSITION_VALUES: PartyPosition[] = ['plaintiff', 'defendant', 'third_party', 'appellant', 'appellee'];
const CATEGORY_VALUES: CaseBusinessCategory[] = ['civil', 'criminal', 'retainer', 'non_litigation', 'bankruptcy'];

export class RetainerProfileSyncError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number,
    public readonly code: string,
    public readonly details: Record<string, unknown> = {}
  ) {
    super(message);
    this.name = 'RetainerProfileSyncError';
  }
}

function normalizePartyList(value: unknown, field: string): PartyInfo[] {
  if (!Array.isArray(value)) throw new RetainerProfileSyncError(`${field} 必须是当事人数组`, 400, 'INVALID_PROFILE_SYNC_PATCH');
  if (value.length > 500) throw new RetainerProfileSyncError(`${field} 当事人数量超过限制`, 400, 'INVALID_PROFILE_SYNC_PATCH');
  const seen = new Set<string>();
  return value.map((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new RetainerProfileSyncError(`${field} 第 ${index + 1} 位当事人格式无效`, 400, 'INVALID_PROFILE_SYNC_PATCH');
    }
    const record = item as Record<string, unknown>;
    const name = typeof record.name === 'string' ? record.name.trim() : '';
    if (!name) throw new RetainerProfileSyncError(`${field} 第 ${index + 1} 位当事人姓名不能为空`, 400, 'INVALID_PROFILE_SYNC_PATCH');
    if (seen.has(name)) throw new RetainerProfileSyncError(`${field} 存在重复当事人：${name}`, 400, 'INVALID_PROFILE_SYNC_PATCH');
    seen.add(name);
    const aliases = Array.isArray(record.aliases)
      ? record.aliases.filter((alias): alias is string => typeof alias === 'string').map((alias) => alias.trim()).filter(Boolean)
      : [];
    const roleLabel = typeof record.roleLabel === 'string' && record.roleLabel.trim() ? record.roleLabel.trim() : undefined;
    return { name, aliases, ...(roleLabel ? { roleLabel } : {}) };
  });
}

function normalizePatchField(field: RetainerProfileSyncField, raw: unknown): unknown {
  if ((PARTY_FIELDS as readonly string[]).includes(field)) return normalizePartyList(raw, FIELD_LABELS[field]);
  if (field === 'ourPosition') {
    if (typeof raw !== 'string' || !POSITION_VALUES.includes(raw as PartyPosition)) {
      throw new RetainerProfileSyncError('我方诉讼地位取值无效', 400, 'INVALID_PROFILE_SYNC_PATCH');
    }
    return raw;
  }
  if (field === 'businessCategory') {
    if (typeof raw !== 'string' || !CATEGORY_VALUES.includes(raw as CaseBusinessCategory)) {
      throw new RetainerProfileSyncError('业务类别取值无效', 400, 'INVALID_PROFILE_SYNC_PATCH');
    }
    return raw;
  }
  if (typeof raw !== 'string') throw new RetainerProfileSyncError(`${FIELD_LABELS[field]} 必须是文本`, 400, 'INVALID_PROFILE_SYNC_PATCH');
  const trimmed = raw.trim();
  if (trimmed.length > 2000) throw new RetainerProfileSyncError(`${FIELD_LABELS[field]} 超过长度限制`, 400, 'INVALID_PROFILE_SYNC_PATCH');
  return trimmed;
}

export function collectRemovedParties(current: CaseProfile, patch: Partial<CaseProfile>): RetainerRemovedParty[] {
  const removed: RetainerRemovedParty[] = [];
  for (const field of PARTY_FIELDS) {
    const next = patch[field];
    if (!Array.isArray(next)) continue;
    const nextNames = new Set(next.map((party) => party.name.trim()).filter(Boolean));
    for (const party of current[field] || []) {
      if (!nextNames.has(party.name.trim())) removed.push({ field, name: party.name });
    }
  }
  return removed;
}

export function assertPartyRemovalConfirmed(
  current: CaseProfile,
  patch: Partial<CaseProfile>,
  confirmed: unknown
): RetainerRemovedParty[] {
  const removed = collectRemovedParties(current, patch);
  if (!removed.length) return removed;
  const confirmedNames = Array.isArray(confirmed)
    ? confirmed.filter((name): name is string => typeof name === 'string').map((name) => name.trim()).filter(Boolean)
    : [];
  const removedNames = Array.from(new Set(removed.map((item) => item.name))).sort();
  const confirmedUnique = Array.from(new Set(confirmedNames)).sort();
  const same = removedNames.length === confirmedUnique.length && removedNames.every((name, index) => name === confirmedUnique[index]);
  if (!same) {
    throw new RetainerProfileSyncError(
      `移除当事人前必须列明姓名与影响并二次确认：${removed.map((item) => item.name).join('、')}`,
      409,
      'PARTY_REMOVAL_CONFIRMATION_REQUIRED',
      { removedParties: removed }
    );
  }
  return removed;
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function ensureOperationTable(): void {
  getDb().exec(`
    CREATE TABLE IF NOT EXISTS retainer_profile_sync_operations (
      operation_id TEXT PRIMARY KEY,
      case_id TEXT NOT NULL,
      request_hash TEXT NOT NULL,
      status TEXT NOT NULL,
      result_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `);
}

function buildChanges(profile: CaseProfile, normalizedPatch: Partial<CaseProfile>, fields: RetainerProfileSyncField[]): RetainerProfileSyncChange[] {
  return fields.map((field) => ({
    field,
    label: FIELD_LABELS[field],
    before: profile[field],
    after: normalizedPatch[field]
  }));
}

function sameProfileField(field: RetainerProfileSyncField, before: unknown, after: unknown): boolean {
  if ((PARTY_FIELDS as readonly string[]).includes(field)) {
    const beforeList = Array.isArray(before) ? before as PartyInfo[] : [];
    const afterList = Array.isArray(after) ? after as PartyInfo[] : [];
    const normalize = (list: PartyInfo[]) => list.map((party) => ({ name: party.name, aliases: party.aliases || [], roleLabel: party.roleLabel || '' }));
    return JSON.stringify(normalize(beforeList)) === JSON.stringify(normalize(afterList));
  }
  return (before ?? '') === (after ?? '');
}

export async function syncRetainerProfile(caseId: string, rawRequest: unknown): Promise<RetainerProfileSyncResult> {
  const request = (rawRequest || {}) as Partial<RetainerProfileSyncRequest>;
  const operationId = typeof request.operationId === 'string' ? request.operationId.trim() : '';
  if (!operationId || operationId.length > 200) {
    throw new RetainerProfileSyncError('缺少有效的档案同步操作号', 400, 'INVALID_PROFILE_SYNC_OPERATION');
  }
  if (request.authorized !== true) {
    throw new RetainerProfileSyncError('更新案件档案必须取得明确的同步授权', 403, 'PROFILE_SYNC_NOT_AUTHORIZED');
  }
  const expectedUpdatedAt = typeof request.expectedUpdatedAt === 'string' ? request.expectedUpdatedAt.trim() : '';
  if (!expectedUpdatedAt) {
    throw new RetainerProfileSyncError('缺少冻结的原档案版本', 400, 'PROFILE_SYNC_VERSION_REQUIRED');
  }
  if (!Array.isArray(request.fields) || request.fields.length === 0) {
    throw new RetainerProfileSyncError('请明确选择要同步的档案字段', 400, 'PROFILE_SYNC_FIELDS_REQUIRED');
  }
  const fields = request.fields.filter((field): field is RetainerProfileSyncField => typeof field === 'string');
  if (fields.length !== request.fields.length || new Set(fields).size !== fields.length) {
    throw new RetainerProfileSyncError('同步字段列表包含无效或重复字段', 400, 'INVALID_PROFILE_SYNC_FIELDS');
  }
  for (const field of fields) {
    if (!RETAINER_PROFILE_SYNC_FIELDS.includes(field)) {
      throw new RetainerProfileSyncError(`不允许同步档案字段：${String(field)}`, 400, 'INVALID_PROFILE_SYNC_FIELDS');
    }
  }
  if (!request.patch || typeof request.patch !== 'object' || Array.isArray(request.patch)) {
    throw new RetainerProfileSyncError('缺少要同步的字段内容', 400, 'INVALID_PROFILE_SYNC_PATCH');
  }
  const patchRecord = request.patch as Record<string, unknown>;
  const patchKeys = Object.keys(patchRecord).sort();
  const expectedKeys = [...fields].sort();
  if (patchKeys.length !== expectedKeys.length || !patchKeys.every((key, index) => key === expectedKeys[index])) {
    throw new RetainerProfileSyncError('同步内容与所选字段必须严格一致，禁止夹带未选字段', 400, 'PROFILE_SYNC_PATCH_MISMATCH');
  }
  const normalizedPatch: Partial<CaseProfile> = {};
  for (const field of fields) {
    Object.assign(normalizedPatch, { [field]: normalizePatchField(field, patchRecord[field]) });
  }
  const generatedRecordId = typeof request.generatedRecordId === 'string' && request.generatedRecordId.trim()
    ? request.generatedRecordId.trim().slice(0, 200)
    : undefined;
  const requestHash = crypto.createHash('sha256').update(stableJson({
    caseId,
    operationId,
    expectedUpdatedAt,
    fields,
    normalizedPatch,
    authorized: true,
    removedPartiesConfirmed: request.removedPartiesConfirmed || [],
    generatedRecordId: generatedRecordId || null
  })).digest('hex');

  ensureOperationTable();
  const db = getDb();
  db.exec('BEGIN IMMEDIATE');
  try {
    const existing = db.prepare(
      'SELECT case_id, request_hash, status, result_json FROM retainer_profile_sync_operations WHERE operation_id=?'
    ).get(operationId) as { case_id: string; request_hash: string; status: string; result_json: string } | undefined;
    if (existing) {
      if (existing.case_id !== caseId || existing.request_hash !== requestHash) {
        throw new RetainerProfileSyncError('该档案同步操作号已用于不同请求，请先核实原操作结果', 409, 'OPERATION_CONFLICT');
      }
      const stored = JSON.parse(existing.result_json) as RetainerProfileSyncResult;
      const row = getCaseRow(caseId);
      const result: RetainerProfileSyncResult = {
        ...stored,
        ok: true,
        status: 'replayed',
        profile: row?.profile,
        currentUpdatedAt: row?.profile.updatedAt,
        message: '已核实原档案同步操作已生效，未重复写入；文书不会重新生成'
      };
      db.exec('COMMIT');
      return result;
    }

    const row = getCaseRow(caseId);
    if (!row) throw new RetainerProfileSyncError('案件不存在', 404, 'CASE_NOT_FOUND');
    const removedParties = assertPartyRemovalConfirmed(row.profile, normalizedPatch, request.removedPartiesConfirmed);
    const changes = buildChanges(row.profile, normalizedPatch, fields);
    if (row.profile.updatedAt !== expectedUpdatedAt) {
      const currentChanges = changes.map((change) => ({
        ...change,
        before: row.profile[change.field]
      }));
      const result: RetainerProfileSyncResult = {
        ok: false,
        status: 'conflict',
        operationId,
        caseId,
        expectedUpdatedAt,
        currentUpdatedAt: row.profile.updatedAt,
        fields,
        changes: currentChanges,
        removedParties,
        profile: row.profile,
        generatedRecordId,
        message: '案件档案已被其他窗口更新，当前版本与预演时不一致；请核对字段差异后重新选择，已生成文书不会重做'
      };
      db.exec('COMMIT');
      return result;
    }
    const changedFields = fields.filter((field) => !sameProfileField(field, row.profile[field], normalizedPatch[field]));
    if (!changedFields.length) {
      const result: RetainerProfileSyncResult = {
        ok: true,
        status: 'replayed',
        operationId,
        caseId,
        expectedUpdatedAt,
        currentUpdatedAt: row.profile.updatedAt,
        fields,
        changes: [],
        removedParties: [],
        profile: row.profile,
        generatedRecordId,
        message: '所选字段与当前档案一致，无需更新'
      };
      db.exec('COMMIT');
      return result;
    }
    let updated;
    try {
      updated = updateCaseProfileGuarded(caseId, normalizedPatch, row.profile);
    } catch (error) {
      if (error instanceof RetainerProfileSyncError) throw error;
      const statusCode = (error as { statusCode?: number }).statusCode || 409;
      const code = (error as { code?: string }).code || 'CASE_DIRECTORY_CONFLICT';
      throw new RetainerProfileSyncError(error instanceof Error ? error.message : String(error), statusCode, code);
    }
    if (!updated) throw new RetainerProfileSyncError('案件不存在', 404, 'CASE_NOT_FOUND');
    const result: RetainerProfileSyncResult = {
      ok: true,
      status: 'applied',
      operationId,
      caseId,
      expectedUpdatedAt,
      currentUpdatedAt: updated.updatedAt,
      fields,
      changes,
      removedParties,
      profile: updated,
      generatedRecordId,
      message: '已按原档案版本与明确授权更新所选字段'
    };
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO retainer_profile_sync_operations(operation_id,case_id,request_hash,status,result_json,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?)`
    ).run(operationId, caseId, requestHash, 'applied', JSON.stringify(result), now, now);
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* ignore */ }
    throw error;
  }
}
