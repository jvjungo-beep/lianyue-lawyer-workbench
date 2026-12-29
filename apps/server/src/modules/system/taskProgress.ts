import { getDb } from '../../db.js';
import { getTaskRun } from '../../workflowService.js';

export interface TaskProgressSnapshot {
  task: NonNullable<ReturnType<typeof getTaskRun>>;
  revision: number;
  phase: string;
  startedAt: string;
  progressAt: string;
  progressText?: string;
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
  const task = getTaskRun(taskId, scopeId);
  if (!task) return null;
  const row = getDb().prepare('SELECT terminal_code,progress_text FROM ux_task_context WHERE task_id=?').get(taskId);
  return {
    task, revision: task.revision || 1, phase: task.phase || task.status, startedAt: task.createdAt,
    progressAt: task.progressUpdatedAt || task.updatedAt,
    ...(row?.progress_text ? { progressText: String(row.progress_text) } : {}),
    ...(task.userMessageId ? { userMessageId: task.userMessageId } : {}),
    ...(task.assistantMessageId ? { assistantMessageId: task.assistantMessageId } : {}),
    ...(row?.terminal_code ? { terminalCode: String(row.terminal_code) } : {})
  };
}
