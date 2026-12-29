import { getDb } from '../../db.js';
import { getTaskRun } from '../../workflowService.js';

export interface TaskProgressSnapshot {
  task: NonNullable<ReturnType<typeof getTaskRun>>;
  revision: number;
  phase: string;
  startedAt: string;
  progressAt?: string;
  lastHeartbeatAt?: string;
  partialText?: string;
  truncated?: boolean;
  tools?: Array<{ name: string; status: string; summary?: string }>;
  userMessageId?: string;
  assistantMessageId?: string;
  terminalCode?: string;
}

export function updateTaskProgress(taskId: string, patch: {
  phase?: string;
  progressText?: string;
  terminalCode?: string;
  assistantMessageId?: string;
  artifactIds?: string[];
  revision?: number;
}): number {
  const current = getDb().prepare('SELECT revision FROM ux_task_context WHERE task_id=?').get(taskId) as { revision?: number } | undefined;
  if (!current) return 0;
  const dbRevision = Number(current.revision || 0);
  const revision = Number.isInteger(patch.revision) && patch.revision! > 0
    ? Math.max(Number(patch.revision), dbRevision + 1)
    : dbRevision + 1;
  const now = new Date().toISOString();
  getDb().prepare(`UPDATE ux_task_context SET phase=COALESCE(?,phase),progress_text=COALESCE(?,progress_text),
    progress_at=?,revision=?,terminal_code=COALESCE(?,terminal_code),assistant_message_id=COALESCE(?,assistant_message_id),
    artifact_ids_json=COALESCE(?,artifact_ids_json) WHERE task_id=?`).run(patch.phase || null, patch.progressText || null,
    now, revision, patch.terminalCode || null, patch.assistantMessageId || null,
    patch.artifactIds ? JSON.stringify(patch.artifactIds) : null, taskId);
  return revision;
}

export function getPersistedTaskProgress(taskId: string, scopeId?: string): TaskProgressSnapshot | null {
  const task = getTaskRun(taskId);
  if (!task) return null;
  const row = getDb().prepare('SELECT * FROM ux_task_context WHERE task_id=?').get(taskId) as Record<string, unknown> | undefined;
  if (row?.scope_id && row.scope_id !== scopeId) return null;
  return {
    task: {
      ...task,
      ...(row ? {
        channel: String(row.channel) as 'assistant' | 'todos_logs', threadId: String(row.thread_id || 'default'),
        ...(row.origin_tab ? { originTab: String(row.origin_tab) } : {}),
        ...(row.user_message_id ? { userMessageId: String(row.user_message_id) } : {}),
        ...(row.assistant_message_id ? { assistantMessageId: String(row.assistant_message_id) } : {}),
        revision: Number(row.revision || 1), phase: String(row.phase || task.status), locationState: 'exact' as const
      } : {})
    },
    revision: Number(row?.revision || 1), phase: String(row?.phase || task.status), startedAt: task.createdAt,
    ...(row?.progress_at ? { progressAt: String(row.progress_at), lastHeartbeatAt: String(row.progress_at) } : {}),
    ...(row?.user_message_id ? { userMessageId: String(row.user_message_id) } : {}),
    ...(row?.assistant_message_id ? { assistantMessageId: String(row.assistant_message_id) } : {}),
    ...(row?.terminal_code ? { terminalCode: String(row.terminal_code) } : {})
  };
}
