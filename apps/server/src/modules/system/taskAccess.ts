import type { ChatMessageChannel, ChatThreadRecord } from '@litigation/shared';
import { getDb, listChatMessages, listChatThreads } from '../../db.js';
import { isCaseUnderExcludedSyncRoot } from '../../excludedSyncRoots.js';

/** 任务列表、概览、进度、回查与已读使用同一授权集合。先授权，再分页。 */
export function visibleCaseIds(): Set<string> {
  const rows = getDb().prepare(`SELECT id,root_path FROM cases
    WHERE json_valid(profile_json) AND COALESCE(json_extract(profile_json,'$.excluded'),0)=0`).all();
  return new Set(rows.filter(row => !isCaseUnderExcludedSyncRoot(String(row.root_path))).map(row => String(row.id)));
}

export function isCaseVisible(caseId: string): boolean {
  const row = getDb().prepare(`SELECT root_path FROM cases WHERE id=? AND json_valid(profile_json)
    AND COALESCE(json_extract(profile_json,'$.excluded'),0)=0`).get(caseId);
  return Boolean(row && !isCaseUnderExcludedSyncRoot(String(row.root_path)));
}

export interface TaskRow extends Record<string, unknown> {
  id: string;
  case_id: string;
  created_at: string;
  updated_at: string;
  status: string;
  progress_at: string | null;
  revision: number | null;
  phase: string | null;
  user_id: string | null;
  assistant_id: string | null;
  channel: ChatMessageChannel | null;
  context_thread: string | null;
  seen_revision: number | null;
}

export function visibleTaskRows(scopeId?: string | null, filter: {
  caseId?: string; taskId?: string; operationId?: string; chatOnly?: boolean; overview?: boolean;
} = {}): TaskRow[] {
  const clauses = ['(c.scope_id IS NULL OR c.scope_id=?)', '(c.task_id IS NULL OR c.case_id=t.case_id)'];
  const params = [scopeId || null, scopeId || null];
  if (filter.chatOnly) clauses.push('c.task_id IS NOT NULL');
  if (filter.caseId !== undefined) { clauses.push('t.case_id=?'); params.push(filter.caseId); }
  if (filter.taskId !== undefined) { clauses.push('t.id=?'); params.push(filter.taskId); }
  if (filter.operationId !== undefined) { clauses.push('t.operation_id=?'); params.push(filter.operationId); }
  // 历史定位只认真实绑定。消息被清空或指向其他频道时保留任务，但不开放原会话跳转。
  const messageJoin = (role: 'user' | 'assistant', alias: string) => `
    LEFT JOIN chat_messages ${alias} ON ${alias}.id=c.${role}_message_id AND ${alias}.case_id=t.case_id
      AND ${alias}.role='${role}' AND COALESCE(${alias}.channel,'assistant')=c.channel
      AND COALESCE(NULLIF(${alias}.thread_id,''),'default')=c.thread_id
      AND (CASE WHEN json_valid(${alias}.metadata_json) THEN json_extract(${alias}.metadata_json,'$.clientContext.operationId') END
        IS NULL OR json_extract(${alias}.metadata_json,'$.clientContext.operationId')=t.operation_id)`;
  const rows = getDb().prepare(`SELECT ${filter.overview ? 't.id,t.case_id,t.created_at,t.updated_at,t.status' : 't.*'},
    c.channel,c.thread_id AS context_thread,c.origin_tab,c.phase,c.revision,c.progress_at,c.progress_text,c.terminal_code,
    c.artifact_ids_json,u.id AS user_id,a.id AS assistant_id,r.seen_revision
    FROM task_runs t LEFT JOIN ux_task_context c ON c.task_id=t.id
    LEFT JOIN ux_task_reads r ON r.task_id=t.id AND r.scope_id=?
    ${messageJoin('user', 'u')} ${messageJoin('assistant', 'a')}
    WHERE ${clauses.join(' AND ')} ORDER BY t.created_at DESC,t.id DESC`).all(...params) as TaskRow[];
  if (!rows.length) return [];
  if (filter.caseId || filter.taskId || filter.operationId) return isCaseVisible(rows[0].case_id) ? rows : [];
  const visible = visibleCaseIds();
  return rows.filter(row => visible.has(row.case_id));
}

/** 隔离历史消息和从第一条指令自动生成的线程标题，保留无分区的旧消息。 */
function privateMessageIds(caseId: string, channel: ChatMessageChannel, scopeId?: string): Set<string> {
  const rows = getDb().prepare(`SELECT user_message_id,assistant_message_id FROM ux_task_context
    WHERE case_id=? AND channel=? AND scope_id IS NOT NULL AND scope_id IS NOT ?`).all(caseId, channel, scopeId || null);
  return new Set(rows.flatMap(row => [row.user_message_id, row.assistant_message_id]).filter((id): id is string => typeof id === 'string'));
}

export function visibleMessages(caseId: string, channel: ChatMessageChannel, threadId: string, scopeId?: string) {
  const hidden = privateMessageIds(caseId, channel, scopeId);
  return listChatMessages(caseId, channel, threadId).filter(message => !hidden.has(message.id));
}

export function visibleThreads(caseId: string, channel: ChatMessageChannel, scopeId?: string): ChatThreadRecord[] {
  const threads = listChatThreads(caseId, channel);
  const hidden = privateMessageIds(caseId, channel, scopeId);
  if (!hidden.size) return threads;
  const messages = listChatMessages(caseId, channel);
  return threads.flatMap(thread => {
    const items = messages.filter(message => (message.threadId || 'default') === thread.id);
    const visible = items.filter(message => !hidden.has(message.id));
    if (visible.length === items.length) return [thread];
    if (!visible.length) return [];
    const lastMessageAt = visible.at(-1)!.createdAt;
    return [{ ...thread, title: '历史对话', messageCount: visible.length, lastMessageAt, updatedAt: lastMessageAt }];
  });
}
