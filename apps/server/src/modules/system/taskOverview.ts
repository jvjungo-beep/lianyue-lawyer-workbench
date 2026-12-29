import type { TaskApprovalSummary, TaskOverview, TaskRunRecord } from '@litigation/shared';
import { listAgentApprovals } from '../../agentApprovals.js';
import { getDb } from '../../db.js';
import { getTaskRun } from '../../workflowService.js';

interface ContextRow {
  task_id: string;
  case_id: string;
  channel: 'assistant' | 'todos_logs';
  thread_id: string;
  origin_tab: string | null;
  user_message_id: string | null;
  assistant_message_id: string | null;
  phase: string;
  progress_at: string | null;
  revision: number;
}

function allContexts(scopeId: string): ContextRow[] {
  return getDb().prepare(`SELECT c.task_id,c.case_id,c.channel,c.thread_id,c.origin_tab,c.user_message_id,
    c.assistant_message_id,c.phase,c.progress_at,c.revision,t.created_at,t.updated_at,t.status
    FROM ux_task_context c JOIN task_runs t ON t.id=c.task_id
    WHERE c.scope_id IS NULL OR c.scope_id=?
    ORDER BY t.created_at DESC,t.id DESC`).all(scopeId) as unknown as ContextRow[];
}

function project(row: ContextRow): TaskRunRecord | null {
  const task = getTaskRun(row.task_id);
  if (!task) return null;
  const approvalIds = (getDb().prepare('SELECT approval_id FROM ux_task_approvals WHERE task_id=? ORDER BY approval_id').all(row.task_id) as Array<{ approval_id: string }>).map((item) => item.approval_id);
  return {
    ...task, taskId: task.id, channel: row.channel, threadId: row.thread_id || 'default',
    ...(row.origin_tab ? { originTab: row.origin_tab } : {}),
    ...(row.user_message_id ? { userMessageId: row.user_message_id } : {}),
    ...(row.assistant_message_id ? { assistantMessageId: row.assistant_message_id } : {}),
    ...(approvalIds.length ? { approvalId: approvalIds[0], approvalIds } : {}),
    revision: Number(row.revision || 1), phase: row.phase,
    ...(row.progress_at ? { progressUpdatedAt: row.progress_at } : {}), locationState: row.user_message_id ? 'exact' : 'legacy_readonly'
  };
}

export function getTaskOverview(input: {
  scopeId: string;
  bucket?: 'active' | 'pendingApprovals' | 'unseenDone' | 'failed' | 'all';
  cursor?: string;
  limit?: number;
}): TaskOverview {
  const rows = allContexts(input.scopeId);
  const db = getDb();
  const reads = new Map((db.prepare('SELECT task_id,seen_revision FROM ux_task_reads WHERE scope_id=?').all(input.scopeId) as Array<{ task_id: string; seen_revision: number }>).map((row) => [row.task_id, Number(row.seen_revision)]));
  // 以真实已授权待审审批为准，并按审批 ID 去重，避免与同一任务的运行态重复计数。
  const pendingApprovals = listAgentApprovals('pending');
  const pendingById = new Map<string, { id: string; tool: string; risk: string; created_at: string; session_key: string; args_json: string }>();
  for (const approval of pendingApprovals) {
    if (!pendingById.has(approval.id)) {
      pendingById.set(approval.id, {
        id: approval.id, tool: approval.tool, risk: approval.risk, created_at: approval.created_at,
        session_key: approval.session_key, args_json: approval.args_json
      });
    }
  }
  const approvalLinks = db.prepare('SELECT task_id,approval_id FROM ux_task_approvals').all() as Array<{ task_id: string; approval_id: string }>;
  const approvalToTask = new Map<string, string>();
  for (const link of approvalLinks) {
    if (pendingById.has(link.approval_id) && !approvalToTask.has(link.approval_id)) approvalToTask.set(link.approval_id, link.task_id);
  }
  const pendingTaskIds = new Set(approvalLinks.filter((link) => pendingById.has(link.approval_id)).map((link) => link.task_id));
  const activeRows = rows.filter((row) => ['running', 'queued'].includes(getTaskRun(row.task_id)?.status || ''));
  const failedRows = rows.filter((row) => getTaskRun(row.task_id)?.status === 'failed');
  const unseenRows = rows.filter((row) => {
    if (getTaskRun(row.task_id)?.status !== 'done' || !row.assistant_message_id || pendingTaskIds.has(row.task_id)) return false;
    return (reads.get(row.task_id) || 0) < Number(row.revision || 1);
  });
  const approvalSummaries: TaskApprovalSummary[] = Array.from(pendingById.values()).map((approval) => ({
    approvalId: approval.id, tool: approval.tool, risk: approval.risk,
    summary: safeApprovalSummary(approval.tool, approval.session_key),
    createdAt: approval.created_at,
    ...(approvalToTask.get(approval.id) ? { taskId: approvalToTask.get(approval.id) } : {})
  }));
  const bucket = input.bucket || 'active';
  const selected = bucket === 'active' ? activeRows : bucket === 'failed' ? failedRows : bucket === 'unseenDone' ? unseenRows
    : bucket === 'pendingApprovals' ? rows.filter((row) => pendingTaskIds.has(row.task_id)) : rows;
  let cursor: { createdAt: string; id: string } | null = null;
  if (input.cursor) {
    try { cursor = JSON.parse(Buffer.from(input.cursor, 'base64url').toString('utf8')) as { createdAt: string; id: string }; }
    catch { throw Object.assign(new Error('分页游标无效，请重新读取'), { statusCode: 400, code: 'INVALID_CURSOR' }); }
  }
  const filtered = cursor
    ? selected.filter((row) => {
      const task = getTaskRun(row.task_id)!;
      return task.createdAt < cursor!.createdAt || (task.createdAt === cursor!.createdAt && task.id < cursor!.id);
    })
    : selected;
  const limit = Math.max(1, Math.min(100, Math.floor(input.limit || 50)));
  const page = filtered.slice(0, limit);
  const items = page.map(project).filter((item): item is TaskRunRecord => Boolean(item));
  const last = page.length === limit ? getTaskRun(page[page.length - 1].task_id) : undefined;
  return {
    asOf: new Date().toISOString(),
    counts: {
      active: activeRows.length,
      pendingApprovals: pendingById.size,
      unseenDone: unseenRows.length,
      failed: failedRows.length
    },
    items,
    ...(bucket === 'pendingApprovals' || bucket === 'all' ? { approvals: approvalSummaries.slice(0, limit) } : {}),
    ...(last && filtered.length > limit ? { nextCursor: Buffer.from(JSON.stringify({ createdAt: last.createdAt, id: last.id })).toString('base64url') } : {})
  };
}

function safeApprovalSummary(tool: string, sessionKey: string): string {
  const action = tool === 'delete_document' ? '删除文件'
    : tool === 'delete_deadline' ? '删除待办'
      : tool === 'delete_standalone_todo' ? '取消未立项待办'
        : tool === 'delete_case_log' ? '删除日志'
          : tool === 'delete_case_todos_logs' ? '批量删除待办/日志'
            : tool;
  const row = sessionKey ? getDb().prepare('SELECT case_name FROM cases WHERE id=?').get(sessionKey) as { case_name?: string } | undefined : undefined;
  return row?.case_name ? `${action} · ${row.case_name}` : action;
}

export function markTaskSeen(scopeId: string, taskId: string, revision: number, assistantMessageId?: string): { taskId: string; seenRevision: number; seenAt: string } {
  const context = getDb().prepare('SELECT revision,assistant_message_id,scope_id FROM ux_task_context WHERE task_id=?').get(taskId) as { revision?: number; assistant_message_id?: string; scope_id?: string | null } | undefined;
  const task = getTaskRun(taskId);
  if (!context || !task) throw Object.assign(new Error('任务不存在'), { statusCode: 404, code: 'TASK_NOT_FOUND' });
  if (context.scope_id && context.scope_id !== scopeId) {
    throw Object.assign(new Error('无权标记其他分区的任务'), { statusCode: 403, code: 'TASK_SCOPE_FORBIDDEN' });
  }
  if (task.status !== 'done' || !context.assistant_message_id || Number(context.revision) !== revision ||
      (assistantMessageId && assistantMessageId !== context.assistant_message_id)) {
    throw Object.assign(new Error('结果版本已变化，请重新读取'), { statusCode: 409, code: 'RESULT_CHANGED' });
  }
  const existing = getDb().prepare('SELECT seen_revision,seen_at FROM ux_task_reads WHERE scope_id=? AND task_id=?').get(scopeId, taskId) as { seen_revision?: number; seen_at?: string } | undefined;
  if (Number(existing?.seen_revision) === revision && existing?.seen_at) return { taskId, seenRevision: revision, seenAt: existing.seen_at };
  const seenAt = new Date().toISOString();
  getDb().prepare(`INSERT INTO ux_task_reads(scope_id,task_id,seen_revision,seen_at) VALUES (?,?,?,?)
    ON CONFLICT(scope_id,task_id) DO UPDATE SET seen_revision=excluded.seen_revision,seen_at=excluded.seen_at`)
    .run(scopeId, taskId, revision, seenAt);
  return { taskId, seenRevision: revision, seenAt };
}
