import type { TaskApprovalSummary, TaskOverview } from '@litigation/shared';
import { approvalVisible, publicApproval } from './approvalTargets.js';
import { listAgentApprovals } from '../../agentApprovals.js';
import { getDb, withDocumentTransaction } from '../../db.js';
import { getTaskRun } from '../../workflowService.js';
import { visibleTaskRows } from './taskAccess.js';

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

function pendingApprovals(scopeId: string, _visibleTasks: Map<string, string>) {
  const db = getDb();
  const summaries: TaskApprovalSummary[] = [];
  const pendingTaskIds = new Set<string>();
  const links = db.prepare(`SELECT task_id FROM ux_task_approvals WHERE approval_id=? ORDER BY task_id`);
  const approvalLinks = db.prepare('SELECT task_id,approval_id FROM ux_task_approvals').all() as Array<{ task_id: string; approval_id: string }>;
  // 以真实已授权待审审批为准，按审批 ID 去重；只返回安全摘要，不暴露原始参数或会话键。
  for (const approval of new Map(listAgentApprovals('pending').map(a => [a.id, a])).values()) {
    if (!approvalVisible(approval.id, scopeId)) continue;
    const linked = links.all(approval.id).map(row => String(row.task_id));
    for (const id of linked) pendingTaskIds.add(id);
    const safe = publicApproval(approval);
    summaries.push({
      approvalId: approval.id, tool: approval.tool, risk: approval.risk,
      summary: safe.summary || '待核对审批对象', createdAt: approval.created_at,
      ...(linked.length === 1 ? { taskId: linked[0] } : {})
    });
  }
  for (const link of approvalLinks) {
    if (!summaries.some(item => item.approvalId === link.approval_id)) continue;
    pendingTaskIds.add(link.task_id);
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
  // 计数、未读完成与专属筛选桶维持网页会话上下文（ux_task_context）严谨口径；
  // 仅 bucket='all' 额外纳入无 ux_task_context 的历史/微信旧任务（projectTask 标 legacy_readonly 只读）。
  // 两者共用 visibleTaskRows 的 (c.scope_id IS NULL OR c.scope_id=?) 与案件可见性约束。
  const rows = visibleTaskRows(input.scopeId, { chatOnly: true, overview: true });
  const allRows = bucket === 'all' ? visibleTaskRows(input.scopeId, { overview: true }) : rows;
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
      items: rows.filter(row => taskIds.has(row.id)).map(row => getTaskRun(row.id, input.scopeId)!).filter(Boolean) };
  }
  const selected = { active, failed, unseenDone: unseen, all: allRows }[bucket];
  const result = page(selected, row => [row.created_at, row.id], limit, bucket, cursor);
  const items = result.records.map(row => getTaskRun(row.id, input.scopeId)!).filter(Boolean);
  return { ...base, items, nextCursor: result.nextCursor,
    ...(bucket === 'all' && pending ? { approvals: pending.summaries.slice(0, limit) } : {}) };
}

export function markTaskSeen(scopeId: string, taskId: string, revision: number, assistantMessageId?: string) {
  return withDocumentTransaction(() => {
    const context = getDb().prepare('SELECT scope_id, revision, assistant_message_id FROM ux_task_context WHERE task_id=?')
      .get(taskId) as { scope_id?: string | null; revision?: number; assistant_message_id?: string | null } | undefined;
    if (context?.scope_id && context.scope_id !== scopeId) {
      throw Object.assign(new Error('无权标记其他分区的任务'), { statusCode: 403, code: 'TASK_SCOPE_FORBIDDEN' });
    }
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
