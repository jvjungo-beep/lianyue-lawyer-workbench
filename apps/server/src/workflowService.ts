import crypto from 'node:crypto';
import type {
  DashboardData,
  DeadlineRecord,
  DeadlineStatus,
  TaskRunRecord,
  TaskRunStatus
} from '@litigation/shared';
import { getCaseRow, getDb, listCases, listDocuments } from './db.js';

function nowIso(): string {
  return new Date().toISOString();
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

export async function flushLedgerRefresh(): Promise<void> {
  await pendingLedgerRefresh;
}

function localDateString(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function addLocalDays(dateString: string, days: number): string {
  const [year, month, day] = dateString.split('-').map(Number);
  return localDateString(new Date(year, month - 1, day + days));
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
    remindBeforeDays: row.remind_before_days ? JSON.parse(String(row.remind_before_days)) as number[] : undefined,
    propertySummary: row.property_summary ? String(row.property_summary) : undefined,
    preservationCourt: row.preservation_court ? String(row.preservation_court) : undefined,
    relatedDeadlineId: row.related_deadline_id ? String(row.related_deadline_id) : undefined,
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
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    completedAt: row.completed_at ? String(row.completed_at) : undefined
  };
}

export function listDeadlines(caseId?: string, includeClosed = true): DeadlineRecord[] {
  const where: string[] = [];
  const params: string[] = [];
  if (caseId) {
    where.push('case_id = ?');
    params.push(caseId);
  }
  if (!includeClosed) where.push("status = 'pending'");
  const sql = `SELECT * FROM deadlines ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY event_date ASC, COALESCE(event_time, '') ASC, created_at ASC`;
  return (getDb().prepare(sql).all(...params) as Array<Record<string, unknown>>).map(mapDeadline);
}

export function getDeadline(id: string): DeadlineRecord | null {
  const row = getDb().prepare('SELECT * FROM deadlines WHERE id = ?').get(id) as Record<string, unknown> | undefined;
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
  if (!(input.eventType === '等待回复' && input.eventDate === '') && !/^\d{4}-\d{2}-\d{2}$/.test(input.eventDate)) throw new Error('节点日期必须为 YYYY-MM-DD');
  if (input.eventTime && !/^\d{2}:\d{2}$/.test(input.eventTime)) throw new Error('节点时间必须为 HH:MM');
}

function reminderDays(input: DeadlineInput): number[] {
  if (input.remindBeforeDays) return Array.from(new Set(input.remindBeforeDays.filter((day) => Number.isInteger(day) && day > 0 && day <= 365))).sort((a, b) => b - a);
  if (/保全|续封/.test(input.eventType)) return [30, 15, 7, 1];
  if (/开庭/.test(input.eventType)) return [7, 1];
  return [];
}

export function createDeadline(input: DeadlineInput): DeadlineRecord {
  validateDeadlineInput(input);
  const db = getDb();
  if (input.operationId) {
    const existing = db.prepare('SELECT * FROM deadlines WHERE operation_id = ?').get(input.operationId) as Record<string, unknown> | undefined;
    if (existing) return mapDeadline(existing);
  }
  const id = `dl_${crypto.randomUUID().slice(0, 10)}`;
  const now = nowIso();
  db.prepare(`INSERT INTO deadlines (
    id, case_id, event_type, title, event_date, event_time, place, owner, notes,
    source_doc_id, status, operation_id, remind_before_days, property_summary, preservation_court, related_deadline_id, created_at, updated_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?)`)
    .run(
      id,
      input.caseId,
      input.eventType.trim(),
      input.title.trim(),
      input.eventDate,
      input.eventTime || null,
      input.place || null,
      input.owner || null,
      input.notes || null,
      input.sourceDocId || null,
      input.operationId || null,
      JSON.stringify(reminderDays(input)),
      input.propertySummary?.trim() || null,
      input.preservationCourt?.trim() || null,
      input.relatedDeadlineId || null,
      now,
      now
    );
  refreshLedger();
  return getDeadline(id)!;
}

export function rescheduleDeadline(id: string, date: string, time: string, expected: string) {
  const current = getDeadline(id);
  if (!current || current.status !== 'pending') throw new Error('该节点已变更，请刷新');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) ||
      new Date(date).toISOString().slice(0, 10) !== date || (time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time))) throw new Error('请核对新日期和时间');
  const history = [current.notes, `改期：${current.eventDate} ${current.eventTime || ''} → ${date} ${time}`].filter(Boolean).join('\n');
  const result = getDb().prepare("UPDATE deadlines SET event_date=?,event_time=?,notes=?,updated_at=? WHERE id=? AND updated_at=? AND status='pending'")
    .run(date,time || null,history,nowIso(),id,expected);
  if (!result.changes) throw new Error('该节点已经更新，请刷新后重新核对');
  refreshLedger();
  return getDeadline(id)!;
}

export function setDeadlineStatus(id: string, status: DeadlineStatus, result?: string): DeadlineRecord {
  const current = getDeadline(id);
  if (!current) throw new Error('节点不存在');
  if (status === 'done' && !(result || current.result)?.trim()) throw new Error('办结节点必须填写实际结果');
  const now = nowIso();
  getDb().prepare('UPDATE deadlines SET status = ?, result = ?, updated_at = ?, completed_at = ? WHERE id = ?')
    .run(status, result ?? current.result ?? null, now, status === 'pending' ? null : now, id);
  refreshLedger();
  return getDeadline(id)!;
}

export function completeDeadlineWithNext(
  id: string,
  result: string,
  next?: Omit<DeadlineInput, 'caseId' | 'operationId'> & { operationId?: string }
): { completed: DeadlineRecord; next?: DeadlineRecord } {
  if (!result.trim()) throw new Error('请填写实际结果，不能只修改节点状态');
  const current = getDeadline(id);
  if (!current) throw new Error('节点不存在');
  const db = getDb();
  db.exec('BEGIN IMMEDIATE');
  try {
    const completed = setDeadlineStatus(id, 'done', result.trim());
    let createdNext: DeadlineRecord | undefined;
    if (next) {
      const isPreservation = /保全|续封/.test(current.eventType) || /保全|续封/.test(next.eventType);
      createdNext = createDeadline({
        ...next,
        ...(isPreservation ? {
          propertySummary: next.propertySummary ?? current.propertySummary,
          preservationCourt: next.preservationCourt ?? current.preservationCourt,
          relatedDeadlineId: next.relatedDeadlineId || current.id,
          remindBeforeDays: next.remindBeforeDays ?? current.remindBeforeDays ?? [30, 15, 7, 1]
        } : {}),
        caseId: current.caseId,
        operationId: next.operationId || `derived:${id}:${next.eventDate}:${next.eventType}`
      });
    }
    db.exec('COMMIT');
    return { completed, next: createdNext };
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function listTasks(caseId?: string, limit = 100): TaskRunRecord[] {
  const safeLimit = Math.max(1, Math.min(500, Math.floor(limit)));
  const rows = caseId
    ? getDb().prepare('SELECT * FROM task_runs WHERE case_id = ? ORDER BY created_at DESC LIMIT ?').all(caseId, safeLimit)
    : getDb().prepare('SELECT * FROM task_runs ORDER BY created_at DESC LIMIT ?').all(safeLimit);
  return (rows as Array<Record<string, unknown>>).map(mapTask);
}

export function createTaskRun(input: {
  caseId: string;
  title: string;
  skillId?: string;
  inputSummary?: string;
  modelLabel?: string;
}): TaskRunRecord {
  if (!getCaseRow(input.caseId)) throw new Error('案件不存在');
  const id = `task_${crypto.randomUUID().slice(0, 10)}`;
  const now = nowIso();
  getDb().prepare(`INSERT INTO task_runs (
    id, case_id, title, skill_id, status, input_summary, model_label, created_at, updated_at
  ) VALUES (?, ?, ?, ?, 'running', ?, ?, ?, ?)`)
    .run(id, input.caseId, input.title.trim() || '办案任务', input.skillId || null, input.inputSummary || null, input.modelLabel || null, now, now);
  const row = getDb().prepare('SELECT * FROM task_runs WHERE id = ?').get(id) as Record<string, unknown>;
  return mapTask(row);
}

export function finishTaskRun(
  id: string,
  status: Extract<TaskRunStatus, 'done' | 'failed' | 'cancelled' | 'waiting_approval'>,
  details: { outputSummary?: string; errorMessage?: string } = {}
): void {
  const now = nowIso();
  getDb().prepare(`UPDATE task_runs SET status = ?, output_summary = ?, error_message = ?, updated_at = ?, completed_at = ? WHERE id = ?`)
    .run(
      status,
      details.outputSummary || null,
      details.errorMessage || null,
      now,
      ['done', 'failed', 'cancelled'].includes(status) ? now : null,
      id
    );
}

export function getDashboardData(shared:DeadlineRecord[] = []): DashboardData {
  const today = localDateString();
  const allDeadlines = [...listDeadlines(undefined, false), ...shared.filter(d=>d.status==='pending')].sort((a,b)=>a.eventDate.localeCompare(b.eventDate) || (a.eventTime || '').localeCompare(b.eventTime || ''));
  const overdueItems = allDeadlines.filter((d) => d.eventDate && d.eventDate < today);
  const unscheduledItems = allDeadlines.filter((d) => !d.eventDate);
  const next30Days = addLocalDays(today, 30);
  const upcomingDeadlines = allDeadlines.filter((d) => d.eventDate >= today && d.eventDate <= next30Days);
  const hearingDays = new Map<string, number>();
  for (const d of allDeadlines.filter((item) => item.eventType.includes('开庭') || item.title.includes('开庭'))) {
    hearingDays.set(d.eventDate, (hearingDays.get(d.eventDate) || 0) + 1);
  }
  const pendingDocuments = listCases().reduce((sum, c) => sum + c.inboxCount, 0);
  return {
    today,
    totalCases: listCases().length,
    pendingDocuments,
    overdueDeadlines: overdueItems.length,
    conflictDays: Array.from(hearingDays.values()).filter((count) => count > 1).length,
    upcomingDeadlines,
    overdueItems,
    unscheduledItems,
    hearingSchedule: allDeadlines.filter(d=>d.eventDate >= today && (d.eventType.includes('开庭') || d.title.includes('开庭'))),
    recentTasks: listTasks(undefined, 12)
  };
}
