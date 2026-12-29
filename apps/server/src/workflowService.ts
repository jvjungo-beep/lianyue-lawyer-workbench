import crypto from 'node:crypto';
import type {
  DashboardData,
  DeadlineDeleteResult,
  DeadlineEditInput,
  DeadlineRecord,
  DeadlineStatus,
  TaskRunRecord,
  TaskRunStatus
} from '@litigation/shared';
import { getCaseRow, getDb, listCases } from './db.js';
import { visibleTaskRows, type TaskRow } from './modules/system/taskAccess.js';
import { listStandaloneTodos } from './standaloneTodoService.js';
import { isCaseUnderExcludedSyncRoot } from './excludedSyncRoots.js';

function nowIso(): string {
  return new Date().toISOString();
}

export function nextDeadlineVersion(previous: string): string {
  return new Date(Math.max(Date.now(), (Date.parse(previous) || 0) + 1)).toISOString();
}

let pendingLedgerRefresh: Promise<void> = Promise.resolve();

function refreshLedger(): void {
  pendingLedgerRefresh = pendingLedgerRefresh
    .then(() => import('./ledgerService.js'))
    .then(({ syncLedgerFiles }) => syncLedgerFiles())
    .catch((error) => {
      console.error(`[ledger] 台账刷新失败：${error instanceof Error ? error.message : String(error)}`);
    });
}

export function triggerLedgerRefresh(): void {
  refreshLedger();
}

export async function flushLedgerRefresh(): Promise<void> {
  // 等待过程中可能又有一笔刷新排在旧任务后。启动迁移必须等队列真正排空。
  let tail: Promise<void>;
  do {
    tail = pendingLedgerRefresh;
    await tail;
  } while (tail !== pendingLedgerRefresh);
}

function localDateString(date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(date);
  const pick = (type: string) => parts.find((part) => part.type === type)?.value || '';
  return `${pick('year')}-${pick('month')}-${pick('day')}`;
}

function parseJsonArraySafe(raw: unknown): number[] | undefined {
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(String(raw));
    return Array.isArray(parsed) ? parsed.filter((n): n is number => typeof n === 'number') : undefined;
  } catch {
    return undefined;
  }
}

function mapDeadline(row: Record<string, unknown>): DeadlineRecord {
  return {
    id: String(row.id),
    caseId: String(row.case_id),
    eventType: String(row.event_type),
    title: String(row.title),
    eventDate: String(row.event_date),
    eventTime: row.event_time ? String(row.event_time) : undefined,
    place: row.place ? String(row.place) : undefined,
    owner: row.owner ? String(row.owner) : undefined,
    notes: row.notes ? String(row.notes) : undefined,
    sourceDocId: row.source_doc_id ? String(row.source_doc_id) : undefined,
    status: String(row.status) as DeadlineStatus,
    result: row.result ? String(row.result) : undefined,
    operationId: row.operation_id ? String(row.operation_id) : undefined,
    remindBeforeDays: parseJsonArraySafe(row.remind_before_days),
    propertySummary: row.property_summary ? String(row.property_summary) : undefined,
    preservationCourt: row.preservation_court ? String(row.preservation_court) : undefined,
    relatedDeadlineId: row.related_deadline_id ? String(row.related_deadline_id) : undefined,
    locallyEdited: Boolean(row.locally_edited),
    sourceKind: row.operation_id ? 'imported' : 'local',
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    completedAt: row.completed_at ? String(row.completed_at) : undefined
  };
}

function mapTask(row: Record<string, unknown>): TaskRunRecord {
  return {
    id: String(row.id),
    caseId: String(row.case_id),
    title: String(row.title),
    skillId: row.skill_id ? String(row.skill_id) : undefined,
    status: String(row.status) as TaskRunStatus,
    inputSummary: row.input_summary ? String(row.input_summary) : undefined,
    outputSummary: row.output_summary ? String(row.output_summary) : undefined,
    errorMessage: row.error_message ? String(row.error_message) : undefined,
    modelLabel: row.model_label ? String(row.model_label) : undefined,
    ...(row.thread_id ? { threadId: String(row.thread_id) } : {}),
    ...(row.operation_id ? { operationId: String(row.operation_id) } : {}),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    completedAt: row.completed_at ? String(row.completed_at) : undefined
  };
}

export function listDeadlines(caseId?: string, includeClosed = true): DeadlineRecord[] {
  const where: string[] = ['deleted_at IS NULL'];
  const params: string[] = [];
  if (caseId) {
    where.push('case_id = ?');
    params.push(caseId);
  }
  if (!includeClosed) where.push("status = 'pending'");
  const sql = `SELECT * FROM deadlines ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY event_date ASC, COALESCE(event_time, '') ASC, created_at ASC`;
  return deduplicateDeadlines((getDb().prepare(sql).all(...params) as Array<Record<string, unknown>>).map(mapDeadline));
}

export function getDeadline(id: string, includeDeleted = false): DeadlineRecord | null {
  const row = getDb().prepare(`SELECT * FROM deadlines WHERE id = ?${includeDeleted ? '' : ' AND deleted_at IS NULL'}`).get(id) as Record<string, unknown> | undefined;
  return row ? mapDeadline(row) : null;
}

export interface DeadlineInput {
  caseId: string;
  eventType: string;
  title: string;
  eventDate: string;
  eventTime?: string;
  place?: string;
  owner?: string;
  notes?: string;
  sourceDocId?: string;
  operationId?: string;
  remindBeforeDays?: number[];
  propertySummary?: string;
  preservationCourt?: string;
  relatedDeadlineId?: string;
}

function validateDeadlineInput(input: DeadlineInput): void {
  if (!getCaseRow(input.caseId)) throw new Error('案件不存在');
  if (!input.title.trim()) throw new Error('节点标题不能为空');
  if (!input.eventType.trim()) throw new Error('节点类型不能为空');
  if (!validEventDate(input.eventDate)) throw new Error('节点日期必须为有效的 YYYY-MM-DD');
  if (input.eventTime && !/^([01]\d|2[0-3]):[0-5]\d$/.test(input.eventTime)) throw new Error('节点时间必须为 HH:MM');
}

function reminderDays(input: { eventType: string; remindBeforeDays?: number[]; title?: string | null; notes?: string | null }): number[] {
  if (input.remindBeforeDays) return Array.from(new Set(input.remindBeforeDays.filter((day) => Number.isInteger(day) && day > 0 && day <= 365))).sort((a, b) => b - a);
  if (/保全|续封/.test(input.eventType)) return [30, 15, 7, 1];
  if (/上诉/.test(input.eventType)) {
    if (input.title?.includes('待确认送达日')) return [];
    if (/刑事/.test(`${input.title || ''} ${input.notes || ''}`)) return [7, 3, 1];
    return [10, 5, 3, 1];
  }
  if (/开庭/.test(input.eventType)) return [7, 1];
  return [];
}

function fail(message: string, statusCode = 400): never {
  throw Object.assign(new Error(message), { statusCode });
}

export function validEventDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

type DeadlineSlot = Pick<DeadlineRecord, 'caseId' | 'eventType' | 'eventDate' | 'eventTime'>;

function normalizedEventType(value: string): string {
  return value.replace(/[\s·]/g, '');
}

export function validEventTime(value?: string | null): boolean {
  return !!value && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
}

function deadlineEventKey(input: DeadlineSlot): string {
  return [input.caseId, normalizedEventType(input.eventType), input.eventDate, input.eventTime || ''].map(encodeURIComponent).join('|');
}

function hearingEventKey(input: DeadlineSlot): string | undefined {
  if (normalizedEventType(input.eventType) === '开庭' && validEventDate(input.eventDate) && validEventTime(input.eventTime)) {
    return deadlineEventKey(input);
  }
}

export function isHearingRescheduled(sourceEventKey: string, next: DeadlineSlot): boolean {
  const [, type, date, time] = sourceEventKey.split('|').map(decodeURIComponent);
  return type === '开庭' && normalizedEventType(next.eventType) === '开庭' && validEventDate(next.eventDate) &&
    (date !== next.eventDate || (validEventTime(time) && validEventTime(next.eventTime) && time !== next.eventTime));
}

function eventSnapshot(input: DeadlineSlot): string {
  return JSON.stringify({ eventKey: deadlineEventKey(input) });
}

function originalEventKey(row: Record<string, unknown>, deadline: DeadlineRecord): string {
  if (typeof row.source_snapshot_json === 'string') {
    try {
      const snapshot = JSON.parse(row.source_snapshot_json) as { eventKey?: string } | null;
      if (typeof snapshot?.eventKey === 'string') return snapshot.eventKey;
    } catch { /* use the current fields if the snapshot is unreadable */ }
  }
  return deadlineEventKey(deadline);
}

export function findImportedDeadline(operationId: string, caseId: string) {
  const row = getDb().prepare(`SELECT d.*, a.event_key AS import_event_key FROM deadlines d
    LEFT JOIN deadline_import_aliases a ON a.deadline_id=d.id AND a.operation_id=?
    WHERE d.case_id=? AND (d.operation_id=? OR a.operation_id IS NOT NULL) LIMIT 1`)
    .get(operationId, caseId, operationId) as Record<string, unknown> | undefined;
  if (!row) return null;
  const deadline = mapDeadline(row);
  return { deadline, deleted: !!row.deleted_at,
    sourceEventKey: typeof row.import_event_key === 'string' ? row.import_event_key : originalEventKey(row, deadline) };
}

export function findMatchingHearing(input: DeadlineSlot) {
  const key = hearingEventKey(input);
  if (!key) return null;
  const rows = getDb().prepare(`WITH candidates AS (
    SELECT d.*, (locally_edited=1 AND (source_snapshot_json=? OR EXISTS (
      SELECT 1 FROM deadline_import_aliases a WHERE a.deadline_id=d.id AND a.event_key=?))) AS matches_source
    FROM deadlines d WHERE case_id=?
  ) SELECT * FROM candidates WHERE (event_date=? AND event_time=?) OR matches_source
    ORDER BY (deleted_at IS NOT NULL) DESC, locally_edited DESC, updated_at DESC, id`)
    .all(eventSnapshot(input), key, input.caseId, input.eventDate, input.eventTime!) as Array<Record<string, unknown>>;
  for (const row of rows) {
    const deadline = mapDeadline(row);
    if (hearingEventKey(deadline) === key || row.matches_source) {
      return { deadline, deleted: !!row.deleted_at };
    }
  }
  return null;
}

export function linkDeadlineImport(operationId: string, deadlineId: string, source: DeadlineSlot): void {
  getDb().prepare('INSERT OR IGNORE INTO deadline_import_aliases(operation_id,deadline_id,event_key) VALUES (?,?,?)')
    .run(operationId, deadlineId, deadlineEventKey(source));
}

export function createDeadlineInTx(input: DeadlineInput): DeadlineRecord {
  validateDeadlineInput(input);
  const db = getDb();
  if (input.operationId) {
    const imported = findImportedDeadline(input.operationId, input.caseId);
    if (imported) {
      if (imported.deleted) fail('这条待办已由律师删除，后续同步不会重新加入', 409);
      linkDeadlineImport(input.operationId, imported.deadline.id, input);
      return imported.deadline;
    }
    if (db.prepare(`SELECT 1 FROM deadlines WHERE operation_id=? UNION ALL
      SELECT 1 FROM deadline_import_aliases WHERE operation_id=?`).get(input.operationId, input.operationId)) {
      fail('该来源已关联其他案件，请核对目标案件', 409);
    }
  }
  const equivalent = findMatchingHearing(input);
  if (equivalent) {
    if (equivalent.deleted) fail('这条待办已由律师删除，后续同步不会重新加入', 409);
    if (input.operationId) linkDeadlineImport(input.operationId, equivalent.deadline.id, input);
    return equivalent.deadline;
  }
  const id = `dl_${crypto.randomUUID().slice(0, 10)}`;
  const now = nowIso();
  db.prepare(`INSERT INTO deadlines (
    id, case_id, event_type, title, event_date, event_time, place, owner, notes,
    source_doc_id, status, operation_id, remind_before_days, property_summary, preservation_court, related_deadline_id, created_at, updated_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, input.caseId, input.eventType.trim(), input.title.trim(), input.eventDate, input.eventTime || null,
      input.place || null, input.owner || null, input.notes || null, input.sourceDocId || null, input.operationId || null,
      JSON.stringify(reminderDays(input)), input.propertySummary?.trim() || null, input.preservationCourt?.trim() || null,
      input.relatedDeadlineId || null, now, now);
  if (input.operationId) linkDeadlineImport(input.operationId, id, input);
  return getDeadline(id)!;
}

export function createDeadline(input: DeadlineInput): DeadlineRecord {
  const created = createDeadlineInTx(input);
  refreshLedger();
  return created;
}

export function advanceDeadlineImport(operationId: string, deadline: DeadlineRecord, source: DeadlineSlot): void {
  getDb().prepare(`INSERT INTO deadline_import_aliases(operation_id,deadline_id,event_key) VALUES (?,?,?)
    ON CONFLICT(operation_id) DO UPDATE SET event_key=excluded.event_key WHERE deadline_id=excluded.deadline_id`)
    .run(operationId, deadline.id, deadlineEventKey(source));
}

export function editDeadlineInTx(id: string, patch: DeadlineEditInput): DeadlineRecord {
  const current = getDeadline(id);
  if (!current) fail('该待办不存在或已删除，请刷新后重试', 404);
  if (!patch.expectedUpdatedAt || patch.expectedUpdatedAt !== current.updatedAt) {
    fail('该待办已在其他页面修改，请刷新后重新核对', 409);
  }
  const allowed = new Set(['title', 'eventType', 'eventDate', 'eventTime', 'place', 'owner', 'notes', 'remindBeforeDays', 'propertySummary', 'preservationCourt', 'expectedUpdatedAt']);
  for (const key of Object.keys(patch)) {
    if (!allowed.has(key)) fail(`不允许修改字段：${key}`);
  }
  const next = {
    title: patch.title ?? current.title,
    eventType: patch.eventType ?? current.eventType,
    eventDate: patch.eventDate ?? current.eventDate,
    eventTime: patch.eventTime !== undefined ? patch.eventTime : current.eventTime,
    place: patch.place !== undefined ? patch.place : current.place,
    owner: patch.owner !== undefined ? patch.owner : current.owner,
    notes: patch.notes !== undefined ? patch.notes : current.notes,
    remindBeforeDays: patch.remindBeforeDays ?? current.remindBeforeDays,
    propertySummary: patch.propertySummary !== undefined ? patch.propertySummary : current.propertySummary,
    preservationCourt: patch.preservationCourt !== undefined ? patch.preservationCourt : current.preservationCourt
  };
  if (!next.title.trim() || !next.eventType.trim()) fail('待办名称和类型不能为空');
  if (!validEventDate(next.eventDate)) fail('日期必须为有效的 YYYY-MM-DD');
  if (next.eventTime && !/^([01]\d|2[0-3]):[0-5]\d$/.test(next.eventTime)) fail('时间必须为 HH:MM');
  const reminders = reminderDays({ ...current, ...next });
  const changed = getDb().prepare(`UPDATE deadlines SET title=?, event_type=?, event_date=?, event_time=?, place=?, owner=?, notes=?,
    remind_before_days=?, property_summary=?, preservation_court=?, locally_edited=1, updated_at=?,
    source_snapshot_json=COALESCE(source_snapshot_json,?) WHERE id=? AND updated_at=? AND deleted_at IS NULL`)
    .run(next.title.trim(), next.eventType.trim(), next.eventDate, next.eventTime || null, next.place?.trim() || null,
      next.owner?.trim() || null, next.notes?.trim() || null, JSON.stringify(reminders), next.propertySummary?.trim() || null,
      next.preservationCourt?.trim() || null, nextDeadlineVersion(current.updatedAt), eventSnapshot(current), id, current.updatedAt);
  if (!changed.changes) fail('该待办已被修改，请刷新后重试', 409);
  return getDeadline(id)!;
}

export function editDeadline(id: string, patch: DeadlineEditInput): DeadlineRecord {
  const updated = editDeadlineInTx(id, patch);
  refreshLedger();
  return updated;
}

/** 删除同一开庭事件时会一并处理的所有本地节点（供删除预览、审批与批量删除共用）。 */
export function listDeadlineDeleteTargets(deadline: DeadlineRecord): DeadlineRecord[] {
  const key = hearingEventKey(deadline);
  if (!key) return [deadline];
  const rows = getDb().prepare(`SELECT * FROM deadlines WHERE case_id=? AND event_date=? AND event_time=? AND deleted_at IS NULL ORDER BY id`)
    .all(deadline.caseId, deadline.eventDate, deadline.eventTime || '') as Array<Record<string, unknown>>;
  const result: DeadlineRecord[] = [deadline];
  const seen = new Set([deadline.id]);
  for (const row of rows) {
    const candidate = mapDeadline(row);
    if (candidate.id === deadline.id || seen.has(candidate.id)) continue;
    if (hearingEventKey(candidate) !== key) continue;
    seen.add(candidate.id);
    result.push(candidate);
  }
  return result;
}

export function deleteDeadlineInTx(id: string, expectedUpdatedAt: string): DeadlineDeleteResult {
  const current = getDeadline(id);
  if (!current) fail('该待办不存在或已删除，请刷新后重试', 404);
  if (expectedUpdatedAt !== current.updatedAt) fail('该待办已在其他页面修改，请刷新后重试', 409);
  const db = getDb();
  const targets = listDeadlineDeleteTargets(current);
  const deletedIds: string[] = [];
  const remove = db.prepare(`UPDATE deadlines SET deleted_at=?, locally_edited=1, updated_at=?,
    source_snapshot_json=COALESCE(source_snapshot_json,?) WHERE id=? AND updated_at=? AND deleted_at IS NULL`);
  const now = nextDeadlineVersion(current.updatedAt);
  for (const target of targets) {
    const version = target.id === current.id ? now : nextDeadlineVersion(target.updatedAt);
    if (!remove.run(now, version, eventSnapshot(target), target.id, target.updatedAt).changes) {
      fail('待办或同庭期关联记录已变化，请刷新后重试', 409);
    }
    deletedIds.push(target.id);
  }
  return { id, caseId: current.caseId, deleted: true, deletedIds };
}

export function deleteDeadline(id: string, expectedUpdatedAt: string, verify?: (targets: DeadlineRecord[]) => void): DeadlineDeleteResult {
  const db = getDb();
  let result: DeadlineDeleteResult;
  db.exec('BEGIN IMMEDIATE');
  try {
    const current = getDeadline(id);
    if (!current) fail('该待办不存在或已删除，请刷新后重试', 404);
    const targets = listDeadlineDeleteTargets(current);
    verify?.(targets);
    result = deleteDeadlineInTx(id, expectedUpdatedAt);
    if (result.deletedIds?.length !== targets.length || targets.some(item => !result.deletedIds!.includes(item.id) || getDeadline(item.id))) {
      fail('待办删除范围不一致，已撤回本次操作', 409);
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  refreshLedger();
  return result;
}

export function rescheduleDeadlineInTx(id: string, date: string, time: string, expected: string): DeadlineRecord {
  const current = getDeadline(id);
  if (!current || current.status !== 'pending') throw new Error('该节点已变更，请刷新');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) ||
      new Date(date).toISOString().slice(0, 10) !== date || (time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time))) throw new Error('请核对新日期和时间');
  const history = [current.notes, `改期：${current.eventDate} ${current.eventTime || ''} → ${date} ${time}`].filter(Boolean).join('\n');
  const result = getDb().prepare(`UPDATE deadlines SET event_date=?,event_time=?,notes=?,locally_edited=1,updated_at=?,
    source_snapshot_json=COALESCE(source_snapshot_json,?) WHERE id=? AND updated_at=? AND status='pending' AND deleted_at IS NULL`)
    .run(date, time || null, history, nextDeadlineVersion(current.updatedAt), eventSnapshot(current), id, expected);
  if (!result.changes) throw new Error('该节点已经更新，请刷新后重新核对');
  return getDeadline(id)!;
}

export function rescheduleDeadline(id: string, date: string, time: string, expected: string) {
  const updated = rescheduleDeadlineInTx(id, date, time, expected);
  refreshLedger();
  return updated;
}

export function setDeadlineStatusInTx(id: string, status: DeadlineStatus, result: string | undefined, expectedUpdatedAt: string): DeadlineRecord {
  if (!['pending', 'done', 'cancelled'].includes(status)) fail('不支持的节点状态', 400);
  const current = getDeadline(id);
  if (!current) throw Object.assign(new Error('节点不存在'), { statusCode: 404 });
  if (!expectedUpdatedAt || expectedUpdatedAt !== current.updatedAt) fail('节点版本已变更，请刷新后重试', 409);
  if (current.status !== 'pending' && status !== 'pending' && current.status !== status) {
    fail(`节点已${current.status === 'cancelled' ? '取消' : '办结'}，拒绝迟到的状态覆盖；如需继续请先恢复待办`, 409);
  }
  const now = nextDeadlineVersion(current.updatedAt);
  const nextResult = status !== 'pending' && result !== undefined ? (result.trim() || null) : (current.result ?? null);
  const changed = getDb().prepare(`UPDATE deadlines SET status = ?, result = ?, updated_at = ?, completed_at = ?
    WHERE id = ? AND updated_at = ? AND deleted_at IS NULL`)
    .run(status, nextResult, now, status === 'pending' ? null : now, id, expectedUpdatedAt);
  if (!changed.changes) fail('节点版本已变更，请刷新后重试', 409);
  return getDeadline(id)!;
}

export function setDeadlineStatus(id: string, status: DeadlineStatus, result: string | undefined, expectedUpdatedAt: string): DeadlineRecord {
  const updated = setDeadlineStatusInTx(id, status, result, expectedUpdatedAt);
  refreshLedger();
  return updated;
}

import { normalizeNextDeadline } from './modules/caseManagement/nextDeadline.js';

export function completeDeadlineWithNextInTx(
  id: string,
  result = '',
  next?: Omit<DeadlineInput, 'caseId' | 'operationId'> & { operationId?: string },
  expectedUpdatedAt?: string
): { completed: DeadlineRecord; next?: DeadlineRecord; nextReused?: boolean } {
  const current = getDeadline(id);
  if (!current) throw new Error('节点不存在');
  if (next !== undefined) next = normalizeNextDeadline(next, { caseId: current.caseId, currentDeadlineId: current.id });
  const expected = expectedUpdatedAt || current.updatedAt;
  if (expected !== current.updatedAt) fail('节点版本已变更，请刷新后重试', 409);
  const completed = setDeadlineStatusInTx(id, 'done', result.trim(), expected);
  let createdNext: DeadlineRecord | undefined;
  if (next) {
    const isPreservation = /保全|续封/.test(current.eventType) || /保全|续封/.test(next.eventType);
    const input = {
      ...next,
      ...(isPreservation ? {
        propertySummary: next.propertySummary ?? current.propertySummary,
        preservationCourt: next.preservationCourt ?? current.preservationCourt,
        relatedDeadlineId: next.relatedDeadlineId || current.id,
        remindBeforeDays: next.remindBeforeDays ?? current.remindBeforeDays ?? [30, 15, 7, 1]
      } : {}),
      caseId: current.caseId,
      operationId: `derived:${id}:${next.eventDate}:${next.eventType}`
    };
    const reused = findImportedDeadline(input.operationId, current.caseId) || findMatchingHearing(input);
    createdNext = createDeadlineInTx(input);
    if (reused) {
      const changed = (['title','eventType','eventDate','eventTime','place','owner','notes','propertySummary',
        'preservationCourt','relatedDeadlineId'] as const).some(field => (input[field] || '') !== (createdNext![field] || ''));
      if (changed || createdNext.id === id || JSON.stringify(reminderDays(input)) !== JSON.stringify(createdNext.remindBeforeDays || [])) {
        throw Object.assign(new Error('已有关联节点与本次提交内容不一致，请核对'), { statusCode: 409, code: 'NEXT_DEADLINE_CONFLICT' });
      }
      return { completed, next: createdNext, nextReused: true };
    }
  }
  return { completed, next: createdNext };
}

export function completeDeadlineWithNext(
  id: string,
  result = '',
  next?: Omit<DeadlineInput, 'caseId' | 'operationId'> & { operationId?: string },
  expectedUpdatedAt?: string
): { completed: DeadlineRecord; next?: DeadlineRecord; nextReused?: boolean } {
  const current = getDeadline(id);
  if (!current) throw new Error('节点不存在');
  if (next !== undefined) next = normalizeNextDeadline(next, { caseId: current.caseId, currentDeadlineId: current.id });
  const expected = expectedUpdatedAt || current.updatedAt;
  if (expected !== current.updatedAt) fail('节点版本已变更，请刷新后重试', 409);
  const db = getDb();
  let outcome: { completed: DeadlineRecord; next?: DeadlineRecord; nextReused?: boolean };
  db.exec('BEGIN IMMEDIATE');
  try {
    outcome = completeDeadlineWithNextInTx(id, result, next, expected);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  refreshLedger();
  return outcome;
}

function taskLimit(limit: number): number {
  return Math.max(1, Math.min(500, Math.floor(Number.isFinite(limit) ? limit : 100)));
}

export function listTasks(caseId?: string, limit = 100, scopeId?: string | null): TaskRunRecord[] {
  return visibleTaskRows(scopeId, { caseId }).slice(0, taskLimit(limit)).map(mapTask);
}

/** 旧客户端保留数值游标。每次可见状态变化分配严格递增的序号，避免同毫秒和时钟回拨漏项。
 *  进程重启后首次读取重新投影，客户端按任务 ID 合并。新客户端按 createdAt + id 翻页。 */
const taskSequences = new WeakMap<ReturnType<typeof getDb>, {
  last: number; byId: Map<string, { signature: string; sequence: number }>;
}>();

function taskEventSeq(row: TaskRow): number {
  const db = getDb();
  let state = taskSequences.get(db);
  if (!state) {
    state = { last: Date.now() - 1, byId: new Map() };
    taskSequences.set(db, state);
  }
  const signature = JSON.stringify([row.updated_at, row.revision, row.status, row.user_id, row.assistant_id]);
  const previous = state.byId.get(row.id);
  if (previous?.signature === signature) return previous.sequence;
  state.last = Math.max(Date.now(), state.last + 1);
  state.byId.set(row.id, { signature, sequence: state.last });
  return state.last;
}

export function isTaskVisibleInScope(taskId: string, scopeId?: string | null): boolean {
  return visibleTaskRows(scopeId, { taskId }).length > 0;
}

export function projectTask(row: TaskRow, scopeId?: string | null): TaskRunRecord {
  const task = mapTask(row);
  const db = getDb();
  const approvalIds = db.prepare(`SELECT a.id FROM ux_task_approvals l
    JOIN agent_approvals a ON a.id=l.approval_id AND a.session_key=?
    LEFT JOIN ux_approval_targets target ON target.approval_id=a.id
    WHERE l.task_id=? AND (target.scope_id IS NULL OR target.scope_id=?)
    ORDER BY (a.status='pending') DESC,a.id`).all(task.caseId, task.id, scopeId || null).map(item => String(item.id));
  const artifactIds = db.prepare(`SELECT DISTINCT d.id FROM json_each(CASE WHEN json_valid(?) THEN ? ELSE '[]' END) item
    JOIN documents d ON d.id=item.value AND d.case_id=? WHERE item.type='text' ORDER BY item.key LIMIT 50`)
    .all(String(row.artifact_ids_json || '[]'), String(row.artifact_ids_json || '[]'), task.caseId).map(item => String(item.id));
  const exact = Boolean(row.user_id && row.channel && row.context_thread &&
    (task.status !== 'done' || row.assistant_id));
  const allowedActions: NonNullable<TaskRunRecord['allowedActions']> = !exact
    ? ['view_only']
    : task.status === 'running' || task.status === 'queued'
      ? ['cancel', 'view_origin']
      : task.status === 'waiting_approval' && approvalIds.length
        ? ['approve', 'reject', 'view_origin']
        : ['view_origin'];
  return {
    ...task, taskId: task.id, eventSeq: taskEventSeq(row), artifactIds, allowedActions,
    locationState: exact ? 'exact' : 'legacy_readonly', progressUpdatedAt: row.progress_at || task.updatedAt,
    ...(row.channel && row.context_thread ? {
      channel: row.channel, threadId: row.context_thread,
      ...(row.origin_tab ? { originTab: String(row.origin_tab) } : {}),
      ...(row.user_id ? { userMessageId: row.user_id } : {}),
      ...(row.assistant_id ? { assistantMessageId: row.assistant_id } : {}),
      revision: row.revision || 1, phase: row.phase || task.status
    } : {}),
    ...(approvalIds.length ? { approvalId: approvalIds[0], approvalIds } : {})
  };
}

export function listTaskCenterRecords(caseId?: string, limit = 100, sinceSeq?: number, scopeId?: string | null): TaskRunRecord[] {
  const rows = visibleTaskRows(scopeId, { caseId });
  // 先登记全体候选版本，增量按旧到新截取，serverSeq 只前进到已返回的记录。
  for (let i = rows.length - 1; i >= 0; --i) taskEventSeq(rows[i]);
  const selected = sinceSeq === undefined ? rows : rows.filter(row => taskEventSeq(row) > sinceSeq)
    .sort((a, b) => taskEventSeq(a) - taskEventSeq(b));
  return selected.slice(0, taskLimit(limit)).map(row => projectTask(row, scopeId));
}

export function getTaskRun(id: string, scopeId?: string | null): TaskRunRecord | undefined {
  const row = visibleTaskRows(scopeId, { taskId: id })[0];
  return row ? projectTask(row, scopeId) : undefined;
}

export function createTaskRun(input: {
  caseId: string;
  title: string;
  skillId?: string;
  inputSummary?: string;
  modelLabel?: string;
  threadId?: string;
  operationId?: string;
}): TaskRunRecord {
  if (!getCaseRow(input.caseId)) throw new Error('案件不存在');
  const id = `task_${crypto.randomUUID().slice(0, 10)}`;
  const now = nowIso();
  getDb().prepare(`INSERT INTO task_runs (
    id, case_id, title, skill_id, status, input_summary, model_label, thread_id, operation_id, created_at, updated_at
  ) VALUES (?, ?, ?, ?, 'running', ?, ?, ?, ?, ?, ?)`)
    .run(id, input.caseId, input.title.trim() || '办案任务', input.skillId || null, input.inputSummary || null,
      input.modelLabel || null, input.threadId || null, input.operationId || null, now, now);
  const row = getDb().prepare('SELECT * FROM task_runs WHERE id = ?').get(id) as Record<string, unknown>;
  return mapTask(row);
}

/** 重试前先找原任务：同一操作号已有任务时不得重复执行。 */
export function findTaskRunByOperationId(operationId: string, scopeId?: string | null, caseId?: string, chatOnly = false): TaskRunRecord | undefined {
  if (!operationId) return undefined;
  const row = visibleTaskRows(scopeId, { operationId, caseId, chatOnly })[0];
  return row ? projectTask(row, scopeId) : undefined;
}

export function finishTaskRun(
  id: string,
  status: Extract<TaskRunStatus, 'done' | 'failed' | 'cancelled' | 'waiting_approval'>,
  details: { outputSummary?: string; errorMessage?: string; expectedUpdatedAt?: string } = {}
): void {
  if (!['done', 'failed', 'cancelled', 'waiting_approval'].includes(status)) fail('不支持的任务运行时状态', 400);
  const taskRow = getDb().prepare('SELECT * FROM task_runs WHERE id=?').get(id) as Record<string, unknown> | undefined;
  const current = taskRow ? mapTask(taskRow) : null;
  if (!current) fail('任务不存在', 404);
  if (details.expectedUpdatedAt !== undefined && details.expectedUpdatedAt !== current.updatedAt) {
    fail('任务版本已变化，拒绝迟到的完成写入', 409);
  }
  if (['done', 'failed', 'cancelled'].includes(current.status)) {
    if (current.status === status) return;
    fail(`任务已处于 ${current.status} 终态，拒绝迟到状态 ${status}`, 409);
  }
  const now = nowIso();
  const changed = getDb().prepare(`UPDATE task_runs SET status = ?, output_summary = ?, error_message = ?, updated_at = ?, completed_at = ?
    WHERE id = ? AND status NOT IN ('done','failed','cancelled')${details.expectedUpdatedAt !== undefined ? ' AND updated_at = ?' : ''}`)
    .run(
      status,
      details.outputSummary || null,
      details.errorMessage || null,
      now,
      ['done', 'failed', 'cancelled'].includes(status) ? now : null,
      id,
      ...(details.expectedUpdatedAt !== undefined ? [details.expectedUpdatedAt] : [])
    );
  if (!changed.changes) fail('任务已取消或结束，拒绝迟到状态覆盖', 409);
}

/**
 * Reconcile persisted running rows with the in-memory registry after restart or
 * stream loss. Only stale running rows are changed; active and terminal tasks
 * are never overwritten. The returned records carry the exact persisted reason.
 */
export function reconcileInterruptedTaskRuns(
  activeTaskIds: Iterable<string> = [],
  options: { status?: 'failed' | 'cancelled'; reason?: string } = {}
): TaskRunRecord[] {
  const active = new Set(activeTaskIds);
  const status = options.status || 'failed';
  const reason = options.reason?.trim() || (
    status === 'cancelled'
      ? '服务重启或连接中断，任务已取消；请核对处理记录后重新发起。'
      : '服务重启或连接中断，任务已中断；请核对处理记录后重新发起。'
  );
  const reconcileDb = getDb();
  const staleRows = (reconcileDb.prepare(`SELECT * FROM task_runs WHERE status IN ('running','queued') ORDER BY created_at ASC`)
    .all() as Array<Record<string, unknown>>).filter((row) => !active.has(String(row.id)));
  const reconciled: TaskRunRecord[] = [];
  if (!staleRows.length) return reconciled;
  reconcileDb.exec('BEGIN IMMEDIATE');
  try {
    for (const row of staleRows) {
      const now = nowIso();
      const changed = reconcileDb.prepare(`UPDATE task_runs SET status = ?, error_message = ?, updated_at = ?, completed_at = ?
        WHERE id = ? AND status IN ('running','queued')`).run(status, reason, now, now, String(row.id));
      if (!changed.changes) continue;
      // 同事务同步侧表阶段与修订号，避免重启后界面永久停留在思考态。
      reconcileDb.prepare(`UPDATE ux_task_context SET phase=?,terminal_code=?,progress_text=COALESCE(?,progress_text),
        progress_at=?,revision=revision+1 WHERE task_id=?`).run(status, 'INTERRUPTED', reason, now, String(row.id));
      const updated = reconcileDb.prepare('SELECT * FROM task_runs WHERE id = ?').get(String(row.id)) as Record<string, unknown>;
      reconciled.push(mapTask(updated));
    }
    reconcileDb.exec('COMMIT');
  } catch (error) {
    reconcileDb.exec('ROLLBACK');
    throw error;
  }
  return reconciled;
}

export function deduplicateDeadlines(items: DeadlineRecord[]): DeadlineRecord[] {
  const unique = new Map<string, DeadlineRecord>();
  for (const item of items) {
    const key = hearingEventKey(item) ?? `id:${item.id}`;
    const previous = unique.get(key);
    if (!previous || (item.locallyEdited && !previous.locallyEdited) ||
      (Boolean(item.locallyEdited) === Boolean(previous.locallyEdited) && previous.updatedAt < item.updatedAt)) {
      unique.set(key, item);
    }
  }
  return Array.from(unique.values());
}

export function isHearingScheduleItem(item: Pick<DeadlineRecord, 'eventType' | 'title'>): boolean {
  const type = normalizedEventType(item.eventType || '');
  const title = (item.title || '').trim();
  // 「处理法院文书：开庭传票」属于收件办理待办（eventType=法院文书），并非真实庭审排期
  if (type === '法院文书' || title.startsWith('处理法院文书')) return false;
  if (/开庭|法庭调查|庭前会议|听证|庭询/.test(type)) return true;
  return title.includes('开庭');
}

/** 同案同一开庭时间的多份记录（例如同案多名当事人各收一张传票）视为同一场庭审，不计为冲突。 */
function hearingConflictSlotKey(item: Pick<DeadlineRecord, 'id' | 'caseId' | 'eventTime'>): string {
  const time = (item.eventTime || '').trim();
  if (validEventTime(time)) return `case:${item.caseId}|time:${time}`;
  return `id:${item.id}`;
}

export function getDashboardData(shared:DeadlineRecord[] = [], options: {
  sharedWarning?: string;
  sharedState?: 'ready' | 'not_configured' | 'forbidden' | 'error';
  sharedCode?: string;
  scopeId?: string | null;
} = {}): DashboardData {
  const today = localDateString();
  const asOf = new Date().toISOString();
  const allCases = listCases();
  const hiddenCaseIds = new Set(
    allCases.filter((item) => item.excluded || isCaseUnderExcludedSyncRoot(item.rootPath)).map((item) => item.id)
  );
  const visibleCases = allCases.filter((item) => !hiddenCaseIds.has(item.id));
  const boundCaseIds = new Set((getDb().prepare('SELECT case_id FROM ledger_bindings').all() as Array<{ case_id: string }>).map(item => item.case_id));
  const localPending = listDeadlines(undefined, false).filter(item => !boundCaseIds.has(item.caseId));
  const allDeadlines = deduplicateDeadlines([...localPending, ...shared.filter(d=>d.status==='pending')])
    .filter((item) => !hiddenCaseIds.has(item.caseId))
    .sort((a,b)=>a.eventDate.localeCompare(b.eventDate) || (a.eventTime || '').localeCompare(b.eventTime || ''));
  const overdueItems = allDeadlines.filter((d) => validEventDate(d.eventDate) && d.eventDate < today);
  const unscheduledItems = allDeadlines.filter(d => !validEventDate(d.eventDate));
  const upcomingDeadlines = allDeadlines.filter((d) => validEventDate(d.eventDate) && d.eventDate >= today);
  const hearingSchedule = allDeadlines.filter((d) => validEventDate(d.eventDate) && d.eventDate >= today && isHearingScheduleItem(d));
  const hearingDays = new Map<string, Set<string>>();
  for (const d of allDeadlines.filter(d => validEventDate(d.eventDate) && isHearingScheduleItem(d))) {
    const slots = hearingDays.get(d.eventDate) || new Set<string>();
    slots.add(hearingConflictSlotKey(d));
    hearingDays.set(d.eventDate, slots);
  }
  const pendingDocuments = visibleCases.reduce((sum, c) => sum + c.inboxCount, 0);
  const sharedState = options.sharedState || (options.sharedWarning ? 'error' : shared.length || boundCaseIds.size ? 'ready' : 'not_configured');
  return {
    ...(options.sharedWarning ? { sharedWarning: options.sharedWarning } : {}),
    sourceStatus: {
      local: { state: 'ready', asOf },
      standalone: { state: 'ready', asOf },
      shared: sharedState === 'ready'
        ? { state: 'ready', asOf }
        : { state: sharedState, ...(options.sharedCode ? { code: options.sharedCode } : {}) }
    },
    today,
    totalCases: visibleCases.length,
    pendingDocuments,
    overdueDeadlines: overdueItems.length,
    conflictDays: Array.from(hearingDays.values()).filter((slots) => slots.size > 1).length,
    upcomingDeadlines,
    overdueItems,
    unscheduledItems,
    standaloneTodos: listStandaloneTodos('pending'),
    hearingSchedule,
    recentTasks: listTasks(undefined, 12, options.scopeId).filter(task => !hiddenCaseIds.has(task.caseId))
  };
}
