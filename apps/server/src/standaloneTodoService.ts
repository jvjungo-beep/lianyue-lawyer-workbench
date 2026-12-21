import crypto from 'node:crypto';
import type { StandaloneTodoInput, StandaloneTodoRecord, StandaloneTodoStatus } from '@litigation/shared';
import { getDb } from './db.js';

const VALID_STATUSES: readonly StandaloneTodoStatus[] = ['pending', 'done', 'cancelled'];

function validEventDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function nowIso(): string {
  return new Date().toISOString();
}

function nextVersion(previous: string): string {
  return new Date(Math.max(Date.now(), (Date.parse(previous) || 0) + 1)).toISOString();
}

function fail(message: string, statusCode: number): never {
  throw Object.assign(new Error(message), { statusCode });
}

function currentForMutation(id: string, expectedUpdatedAt: string): Record<string, unknown> {
  if (!expectedUpdatedAt) fail('缺少待办版本 expectedUpdatedAt，请刷新后重试', 400);
  const existing = getDb().prepare('SELECT * FROM standalone_todos WHERE id=?').get(id) as Record<string, unknown> | undefined;
  if (!existing) fail('待办不存在或已删除，请刷新后重试', 404);
  if (String(existing.updated_at) !== expectedUpdatedAt) fail('待办已在其他页面修改，请刷新后重试', 409);
  return existing;
}

function mapRow(row: Record<string, unknown>): StandaloneTodoRecord {
  return {
    id: String(row.id),
    title: String(row.title),
    eventDate: String(row.event_date),
    eventTime: row.event_time ? String(row.event_time) : undefined,
    place: row.place ? String(row.place) : undefined,
    notes: row.notes ? String(row.notes) : undefined,
    status: String(row.status) as StandaloneTodoStatus,
    source: (row.source === 'intake' ? 'intake' : 'manual'),
    sourceIntakeId: row.source_intake_id ? String(row.source_intake_id) : undefined,
    operationId: row.operation_id ? String(row.operation_id) : undefined,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    completedAt: row.completed_at ? String(row.completed_at) : undefined
  };
}

/** 未立项待办：不挂案件，独立进入“未来事项”。operationId 保证短信/文书重复处理幂等。 */
export function createStandaloneTodo(input: StandaloneTodoInput): StandaloneTodoRecord {
  const title = String(input.title || '').trim();
  const eventDate = String(input.eventDate || '').trim();
  if (!title) throw new Error('待办标题不能为空');
  if (!validEventDate(eventDate)) throw new Error('待办日期必须为有效的 YYYY-MM-DD');
  const eventTime = input.eventTime?.trim() || undefined;
  if (eventTime && !/^([01]\d|2[0-3]):[0-5]\d$/.test(eventTime)) throw new Error('待办时间必须为 HH:MM');
  const source = input.source === 'intake' ? 'intake' : 'manual';
  const operationId = input.operationId?.trim() || undefined;
  const db = getDb();

  if (operationId) {
    const existing = db.prepare('SELECT * FROM standalone_todos WHERE operation_id=?').get(operationId) as
      | Record<string, unknown>
      | undefined;
    if (existing) return mapRow(existing);
  }

  const now = nowIso();
  const record: StandaloneTodoRecord = {
    id: `todo_${crypto.randomUUID().slice(0, 8)}`,
    title,
    eventDate,
    eventTime,
    place: input.place?.trim() || undefined,
    notes: input.notes?.trim() || undefined,
    status: 'pending',
    source,
    sourceIntakeId: input.sourceIntakeId?.trim() || undefined,
    operationId,
    createdAt: now,
    updatedAt: now
  };
  db.prepare(`INSERT INTO standalone_todos (
    id, title, event_date, event_time, place, notes, status, source,
    source_intake_id, operation_id, created_at, updated_at
  ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    record.id,
    record.title,
    record.eventDate,
    record.eventTime || null,
    record.place || null,
    record.notes || null,
    record.status,
    record.source,
    record.sourceIntakeId || null,
    record.operationId || null,
    record.createdAt,
    record.updatedAt
  );
  return record;
}

export function listStandaloneTodos(status: StandaloneTodoStatus | 'all' = 'pending'): StandaloneTodoRecord[] {
  const rows = status === 'all'
    ? getDb().prepare('SELECT * FROM standalone_todos ORDER BY event_date ASC, event_time ASC, created_at ASC').all()
    : getDb().prepare('SELECT * FROM standalone_todos WHERE status=? ORDER BY event_date ASC, event_time ASC, created_at ASC').all(status);
  return (rows as Array<Record<string, unknown>>).map(mapRow);
}

export function getStandaloneTodo(id: string): StandaloneTodoRecord | undefined {
  const row = getDb().prepare('SELECT * FROM standalone_todos WHERE id=?').get(id);
  return row ? mapRow(row) : undefined;
}

export function completeStandaloneTodo(id: string, expectedUpdatedAt: string): StandaloneTodoRecord {
  const existing = currentForMutation(id, expectedUpdatedAt);
  if (String(existing.status) === 'done') return mapRow(existing);
  if (String(existing.status) !== 'pending') fail('待办已取消，拒绝迟到的完成请求', 409);
  const now = nextVersion(String(existing.updated_at));
  const changed = getDb().prepare(
    "UPDATE standalone_todos SET status='done', completed_at=?, updated_at=? WHERE id=? AND updated_at=? AND status='pending'"
  ).run(now, now, id, expectedUpdatedAt);
  if (!changed.changes) fail('待办已在其他页面修改，请刷新后重试', 409);
  return getStandaloneTodo(id)!;
}

export function rescheduleStandaloneTodo(id: string, eventDate: string, expectedUpdatedAt: string): StandaloneTodoRecord {
  if (!validEventDate(eventDate)) fail('待办日期必须为有效的 YYYY-MM-DD', 400);
  const existing = currentForMutation(id, expectedUpdatedAt);
  if (String(existing.status) !== 'pending') fail('只有待处理事项可以延期，请刷新后重试', 409);
  const previousDate = String(existing.event_date);
  const notes = [existing.notes ? String(existing.notes) : '', `改期：${previousDate} → ${eventDate}`].filter(Boolean).join('\n');
  const now = nextVersion(String(existing.updated_at));
  const changed = getDb().prepare(
    "UPDATE standalone_todos SET event_date=?, notes=?, updated_at=? WHERE id=? AND updated_at=? AND status='pending'"
  ).run(eventDate, notes, now, id, expectedUpdatedAt);
  if (!changed.changes) fail('待办已在其他页面修改，请刷新后重试', 409);
  return getStandaloneTodo(id)!;
}

/** 界面删除仅取消提醒；保留墓碑和 operationId，防止同一来源重复导入后复活。 */
export function cancelStandaloneTodo(id: string, expectedUpdatedAt: string): StandaloneTodoRecord {
  const existing = currentForMutation(id, expectedUpdatedAt);
  if (String(existing.status) === 'cancelled') return mapRow(existing);
  if (String(existing.status) !== 'pending') fail('已办结事项不能删除，请刷新后核对', 409);
  const now = nextVersion(String(existing.updated_at));
  const changed = getDb().prepare(
    "UPDATE standalone_todos SET status='cancelled', completed_at=NULL, updated_at=? WHERE id=? AND updated_at=? AND status='pending'"
  ).run(now, id, expectedUpdatedAt);
  if (!changed.changes) fail('待办已在其他页面修改，请刷新后重试', 409);
  return getStandaloneTodo(id)!;
}

/** 对应的案件节点已写入后，结束这条收件提醒。 */
export function completeStandaloneTodoByOperationId(operationId: string): void {
  const now = nowIso();
  getDb().prepare(
    "UPDATE standalone_todos SET status='done', completed_at=?, updated_at=? WHERE operation_id=? AND source='intake' AND status='pending'"
  ).run(now, now, operationId);
}

/** 材料正式归档后，结束同一收件项产生的未立项待办，避免重复提醒。 */
export function completeStandaloneTodosBySourceIntakeId(intakeId: string): number {
  if (!intakeId) return 0;
  const now = nowIso();
  const result = getDb()
    .prepare("UPDATE standalone_todos SET status='done', completed_at=?, updated_at=? WHERE source_intake_id=? AND status='pending'")
    .run(now, now, intakeId);
  return Number(result.changes || 0);
}

export function isValidStandaloneTodoStatus(value: string): value is StandaloneTodoStatus {
  return VALID_STATUSES.includes(value as StandaloneTodoStatus);
}
