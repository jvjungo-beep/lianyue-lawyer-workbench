import type { TaskApprovalSummary, TaskOverview } from '@litigation/shared';
import { listAgentApprovals } from '../../agentApprovals.js';
import { getDb, withDocumentTransaction } from '../../db.js';
import { getTaskRun } from '../../workflowService.js';
import { visibleCaseIds, visibleTaskRows } from './taskAccess.js';

type Bucket = 'active' | 'pendingApprovals' | 'unseenDone' | 'failed' | 'all';
interface Cursor { bucket: Bucket; createdAt: string; id: string }

function parseCursor(raw: string | undefined, bucket: Bucket): Cursor | undefined {
  if (raw === undefined) return;
  try {
    if (raw.length > 1024 || !/^[a-zA-Z0-9_-]+$/.test(raw)) throw new Error();
    const value = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
    if (value.bucket !== bucket || typeof value.id !== 'string' || !value.id ||
        typeof value.createdAt !== 'string' || !Number.isFinite(Date.parse(value.createdAt))) throw new Error();
    return value;
  } catch {
    throw Object.assign(new Error('分页游标无效，请重新读取'), { statusCode: 400, code: 'INVALID_CURSOR' });
  }
}

function page<T>(items: T[], key: (item: T) => [string, string], limit: number, bucket: Bucket, cursor?: Cursor) {
  const candidates = !cursor ? items : items.filter(item => {
    const [time, id] = key(item);
    return time < cursor.createdAt || (time === cursor.createdAt && id < cursor.id);
  });
  const records = candidates.slice(0, limit);
  if (candidates.length <= limit) return { records };
  const [createdAt, id] = key(records[records.length - 1]);
  return { records, nextCursor: Buffer.from(JSON.stringify({ bucket, createdAt, id })).toString('base64url') };
}

function pendingApprovals(scopeId: string, visibleTasks: Map<string, string>) {
  const db = getDb();
  const summaries: TaskApprovalSummary[] = [];
  const pendingTaskIds = new Set<string>();
  const cases = visibleCaseIds();
  const links = db.prepare(`SELECT task_id FROM ux_task_approvals WHERE approval_id=? ORDER BY task_id`);
  const target = db.prepare('SELECT scope_id FROM ux_approval_targets WHERE approval_id=?');
  const name = db.prepare('SELECT name FROM cases WHERE id=?');
  const labels: Record<string, string> = {
    delete_document: '删除文件', delete_deadline: '删除待办', delete_standalone_todo: '取消未立项待办',
    delete_case_log: '删除日志', delete_case_todos_logs: '批量删除待办或日志'
  };
  // 沿用审批中心的过期核对，按真实待审单计数，不要求每张审批都来自聊天。
  for (const approval of new Map(listAgentApprovals('pending').map(a => [a.id, a])).values()) {
    const owner = target.get(approval.id)?.scope_id;
    if (owner && owner !== scopeId) continue;
    const caseName = name.get(approval.session_key)?.name;
    if ((caseName || approval.session_key.startsWith('case_')) && !cases.has(approval.session_key)) continue;
    const linked = links.all(approval.id).map(row => String(row.task_id));
    const allowed = linked.filter(id => visibleTasks.get(id) === approval.session_key);
    if (linked.length && !allowed.length) continue;
    for (const id of allowed) pendingTaskIds.add(id);
    const action = labels[approval.tool] || '待确认操作';
    summaries.push({
      approvalId: approval.id, tool: approval.tool, risk: approval.risk,
      summary: caseName ? `${action} · ${caseName}` : action, createdAt: approval.created_at,
      ...(allowed.length === 1 ? { taskId: allowed[0] } : {})
    });
  }
  summaries.sort((a, b) => a.createdAt === b.createdAt
    ? a.approvalId < b.approvalId ? 1 : -1 : a.createdAt < b.createdAt ? 1 : -1);
  return { summaries, pendingTaskIds };
}

export function getTaskOverview(input: { scopeId: string; bucket?: Bucket; cursor?: string; limit?: number }): TaskOverview {
  const bucket = input.bucket ?? 'active';
  if (!['active', 'pendingApprovals', 'unseenDone', 'failed', 'all'].includes(bucket) ||
      (input.limit !== undefined && (!Number.isInteger(input.limit) || input.limit < 1))) {
    throw Object.assign(new Error('任务筛选参数无效'), { statusCode: 400, code: 'INVALID_TASK_QUERY' });
  }
  const limit = Math.min(100, input.limit || 50);
  const cursor = parseCursor(input.cursor, bucket);
  const rows = visibleTaskRows(input.scopeId, { chatOnly: true, overview: true });
  let pending: ReturnType<typeof pendingApprovals> | undefined;
  try { pending = pendingApprovals(input.scopeId, new Map(rows.map(row => [row.id, row.case_id]))); }
  catch { /* 待审源不可用时，不能把关联中的完成项断言为未读。 */ }
  const active = rows.filter(row => row.status === 'running' || row.status === 'queued');
  const failed = rows.filter(row => row.status === 'failed');
  const unseen = rows.filter(row => pending && row.status === 'done' && row.assistant_id &&
    !pending.pendingTaskIds.has(row.id) && (row.seen_revision || 0) < (row.revision || 1));
  const counts = { active: active.length, pendingApprovals: pending?.summaries.length ?? null,
    unseenDone: pending ? unseen.length : null, failed: failed.length };
  const base = { asOf: new Date().toISOString(), counts, ...(!pending ? { missingSources: ['pendingApprovals'] } : {}) };
  if (bucket === 'pendingApprovals') {
    const result = page(pending?.summaries || [], a => [a.createdAt, a.approvalId], limit, bucket, cursor);
    const taskIds = new Set(result.records.map(a => a.taskId));
    return { ...base, approvals: result.records, nextCursor: result.nextCursor,
      items: rows.filter(row => taskIds.has(row.id)).map(row => getTaskRun(row.id, input.scopeId)!) };
  }
  const selected = { active, failed, unseenDone: unseen, all: rows }[bucket];
  const result = page(selected, row => [row.created_at, row.id], limit, bucket, cursor);
  const items = result.records.map(row => getTaskRun(row.id, input.scopeId)!).filter(Boolean);
  return { ...base, items, nextCursor: result.nextCursor,
    ...(bucket === 'all' && pending ? { approvals: pending.summaries.slice(0, limit) } : {}) };
}

export function markTaskSeen(scopeId: string, taskId: string, revision: number, assistantMessageId?: string) {
  return withDocumentTransaction(() => {
    const task = getTaskRun(taskId, scopeId);
    if (!task) throw Object.assign(new Error('任务不存在或不可用'), { statusCode: 404, code: 'TASK_NOT_FOUND' });
    if (!scopeId || task.status !== 'done' || !task.assistantMessageId || task.revision !== revision ||
        (assistantMessageId !== undefined && assistantMessageId !== task.assistantMessageId)) {
      throw Object.assign(new Error('结果版本已变化，请重新读取'), { statusCode: 409, code: 'RESULT_CHANGED' });
    }
    const db = getDb();
    db.prepare(`INSERT INTO ux_task_reads(scope_id,task_id,seen_revision,seen_at) VALUES (?,?,?,?)
      ON CONFLICT(scope_id,task_id) DO UPDATE SET seen_revision=excluded.seen_revision,seen_at=excluded.seen_at
      WHERE ux_task_reads.seen_revision<excluded.seen_revision`).run(scopeId, taskId, revision, new Date().toISOString());
    const seen = db.prepare('SELECT seen_at FROM ux_task_reads WHERE scope_id=? AND task_id=? AND seen_revision=?')
      .get(scopeId, taskId, revision);
    if (!seen) throw Object.assign(new Error('结果版本已变化，请重新读取'), { statusCode: 409, code: 'RESULT_CHANGED' });
    return { taskId, seenRevision: revision, seenAt: String(seen.seen_at) };
  });
}
