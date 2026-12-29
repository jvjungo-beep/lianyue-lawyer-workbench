import crypto from 'node:crypto';
import type { ChatMessageChannel, ChatMessageRecord, QwenReasoningEffort, TaskRunRecord } from '@litigation/shared';
import { canUseChatThread, getCaseRow, getDb, getDocument, insertChatMessage, withDocumentTransaction } from '../../db.js';
import { runAgentTurn } from '../../dshBridge.js';
import { getAgentRunControlError } from '../../agentRunRegistry.js';
import { createTaskRun, findTaskRunByOperationId, finishTaskRun } from '../../workflowService.js';
import { describeActualModel, resolveChatModel } from '../../modelProvider.js';
import { getPersistedTaskProgress, updateTaskProgress } from './taskProgress.js';

interface StartChatRunInput {
  caseId: string;
  message: string;
  channel: ChatMessageChannel;
  threadId: string;
  originTab?: string;
  operationId: string;
  defaultAuthorId?: string | null;
  skillId?: string;
  referencedDocIds?: string[];
  externalReferences?: string[];
  reasoningEffort?: QwenReasoningEffort;
  draftId?: string;
  draftRevision?: number;
  apiBase?: string;
  scopeId?: string;
}

type RunEvent = { event: string; data: Record<string, unknown>; revision: number };
type Subscriber = (event: RunEvent) => void;
interface LiveRun {
  partialText: string;
  truncated: boolean;
  tools: Array<{ name: string; status: string; summary?: string }>;
  subscribers: Set<Subscriber>;
  started: boolean;
  revision: number;
}

const liveRuns = new Map<string, LiveRun>();
const MAX_PARTIAL = 24_000;

function live(taskId: string): LiveRun {
  let current = liveRuns.get(taskId);
  if (!current) {
    const row = getDb().prepare('SELECT revision FROM ux_task_context WHERE task_id=?').get(taskId) as { revision?: number } | undefined;
    current = { partialText: '', truncated: false, tools: [], subscribers: new Set(), started: false, revision: Number(row?.revision || 1) };
    liveRuns.set(taskId, current);
  }
  return current;
}

function publish(taskId: string, event: string, data: Record<string, unknown>, persist = false): void {
  const current = live(taskId);
  // 所有事件（含不落库的 delta/tool）共用同一单调递增修订号。
  const nextRevision = current.revision + 1;
  current.revision = nextRevision;
  const revision = persist ? updateTaskProgress(taskId, {
    phase: event === 'done' ? 'done' : event === 'cancelled' ? 'cancelled' : event === 'error' ? 'failed' : 'running',
    progressText: typeof data.message === 'string' ? data.message : typeof data.error === 'string' ? data.error : undefined,
    ...(event === 'done' || event === 'cancelled' || event === 'error' ? { terminalCode: event } : {}),
    revision: nextRevision
  }) : nextRevision;
  current.revision = Math.max(current.revision, revision);
  const payload = { ...data, taskId, revision };
  for (const subscriber of current.subscribers) {
    try { subscriber({ event, data: payload, revision }); } catch { /* isolated subscriber */ }
  }
}

export function findBusyThreadTask(caseId: string, channel: ChatMessageChannel, threadId?: string): TaskRunRecord | undefined {
  const rows = getDbRows(caseId, channel, threadId);
  return rows[0];
}

function getDbRows(caseId: string, channel: ChatMessageChannel, threadId?: string): TaskRunRecord[] {
  const { getDb } = requireDb();
  const rows = getDb().prepare(`SELECT t.* FROM task_runs t JOIN ux_task_context c ON c.task_id=t.id
    WHERE t.case_id=? AND c.channel=? AND (?='' OR c.thread_id=?) AND t.status IN ('running','queued')
    ORDER BY t.created_at DESC`).all(caseId, channel, threadId || '', threadId || '') as Array<Record<string, unknown>>;
  return rows.map((row) => ({
    id: String(row.id), caseId: String(row.case_id), title: String(row.title), status: String(row.status) as TaskRunRecord['status'],
    ...(row.skill_id ? { skillId: String(row.skill_id) } : {}), ...(row.thread_id ? { threadId: String(row.thread_id) } : {}),
    ...(row.operation_id ? { operationId: String(row.operation_id) } : {}), createdAt: String(row.created_at), updatedAt: String(row.updated_at)
  }));
}

function requireDb(): typeof import('../../db.js') {
  return dbModule;
}
import * as dbModule from '../../db.js';

export function getChatTaskProgress(taskId: string, scopeId?: string) {
  const persisted = getPersistedTaskProgress(taskId, scopeId);
  if (!persisted) return null;
  const current = liveRuns.get(taskId);
  return {
    ...persisted,
    ...(current?.partialText ? { partialText: current.partialText, truncated: current.truncated } : {}),
    ...(current?.tools.length ? { tools: current.tools.slice(-30) } : {})
  };
}


function collectArtifactIdsFromToolResults(toolResults: unknown, caseId: string): string[] {
  const ids = new Set<string>();
  const visit = (value: unknown, depth: number) => {
    if (depth > 5 || !value) return;
    if (Array.isArray(value)) { for (const item of value.slice(0, 100)) visit(item, depth + 1); return; }
    if (typeof value !== 'object') return;
    const record = value as Record<string, unknown>;
    for (const key of ['docId', 'documentId', 'artifactId', 'evidenceDocId']) {
      if (typeof record[key] === 'string' && record[key]) {
        const doc = getDocument(String(record[key]));
        if (doc && doc.caseId === caseId) ids.add(doc.id);
      }
    }
    for (const key of ['result', 'results', 'items', 'documents', 'document', 'toolResults']) visit(record[key], depth + 1);
  };
  visit(toolResults, 0);
  return Array.from(ids).slice(0, 50);
}

function collectApprovalIdsFromToolResults(toolResults: unknown, caseId: string): string[] {
  const ids = new Set<string>();
  const visit = (value: unknown, depth: number) => {
    if (depth > 5 || !value) return;
    if (Array.isArray(value)) { for (const item of value.slice(0, 100)) visit(item, depth + 1); return; }
    if (typeof value !== 'object') return;
    const record = value as Record<string, unknown>;
    if (typeof record.approvalId === 'string' && record.approvalId) {
      const row = getDb().prepare('SELECT session_key FROM agent_approvals WHERE id=?').get(record.approvalId) as { session_key?: string } | undefined;
      if (row && row.session_key === caseId) ids.add(record.approvalId);
    }
    for (const key of ['result', 'results', 'error', 'errors', 'toolResults']) visit(record[key], depth + 1);
  };
  visit(toolResults, 0);
  return Array.from(ids).slice(0, 50);
}

async function executeChatRun(taskRun: TaskRunRecord, input: StartChatRunInput, userMsg: ChatMessageRecord): Promise<void> {
  const current = live(taskRun.id);
  if (current.started) return;
  current.started = true;
  try {
    const result = await runAgentTurn({
      taskId: taskRun.id, caseId: input.caseId, channel: input.channel, threadId: input.threadId,
      defaultAuthorId: input.defaultAuthorId ?? null, requireDsh: true, apiBase: input.apiBase,
      userMessage: input.message, skillId: input.skillId, referencedDocIds: input.referencedDocIds,
      externalReferences: input.externalReferences, reasoningEffort: input.reasoningEffort,
      callbacks: {
        onStatus: (message) => publish(taskRun.id, 'status', { message }, true),
        onHeartbeat: (heartbeat) => publish(taskRun.id, 'heartbeat', heartbeat as unknown as Record<string, unknown>, true),
        onTool: (tool) => { current.tools.push(tool); publish(taskRun.id, 'tool', tool as unknown as Record<string, unknown>); },
        onDelta: (text) => {
          if (current.partialText.length < MAX_PARTIAL) current.partialText += text;
          else { current.partialText = current.partialText.slice(-MAX_PARTIAL) + text; current.truncated = true; }
          publish(taskRun.id, 'delta', { text });
        }
      }
    });
    const artifactIds = collectArtifactIdsFromToolResults(result.toolResults, input.caseId);
    const approvalIds = collectApprovalIdsFromToolResults(result.toolResults, input.caseId);
    const assistantMsg: ChatMessageRecord = {
      id: `msg_${crypto.randomUUID().slice(0, 8)}`, caseId: input.caseId, channel: input.channel,
      ...(input.threadId !== 'default' ? { threadId: input.threadId } : {}), role: 'assistant', skillId: input.skillId,
      content: result.finalText || '（已完成处理）', createdAt: new Date().toISOString(),
      metadata: {
        type: 'normal', toolTrace: result.toolTrace, engineUsed: result.engineUsed, modelLabel: result.modelLabel,
        clientContext: {
          ...(input.draftId ? { draftId: input.draftId } : {}), ...(input.draftRevision !== undefined ? { draftRevision: input.draftRevision } : {}),
          operationId: input.operationId, threadId: input.threadId,
          ...(input.referencedDocIds ? { referencedDocIds: input.referencedDocIds } : {})
        }
      }
    };
    withDocumentTransaction(() => {
      insertChatMessage(assistantMsg);
      finishTaskRun(taskRun.id, 'done', { outputSummary: assistantMsg.content.slice(0, 1000) });
      for (const approvalId of approvalIds) {
        getDb().prepare('INSERT OR IGNORE INTO ux_task_approvals(task_id,approval_id) VALUES (?,?)').run(taskRun.id, approvalId);
      }
      updateTaskProgress(taskRun.id, {
        phase: 'done', assistantMessageId: assistantMsg.id, progressText: '已完成',
        ...(artifactIds.length ? { artifactIds } : {})
      });
    });
    const { revision: _ignoredRevision, ...donePayload } = { message: assistantMsg, revision: undefined };
    publish(taskRun.id, 'done', donePayload as unknown as Record<string, unknown>, true);
  } catch (error) {
    const control = getAgentRunControlError(error);
    const message = error instanceof Error ? error.message : String(error);
    if (control?.terminalStatus === 'cancelled') {
      try { finishTaskRun(taskRun.id, 'cancelled', { errorMessage: message }); } catch { /* already terminal */ }
      publish(taskRun.id, 'cancelled', { message: message || '已停止本次处理' }, true);
    } else {
      try { finishTaskRun(taskRun.id, 'failed', { errorMessage: message }); } catch { /* already terminal */ }
      publish(taskRun.id, 'error', { error: message }, true);
    }
  }
}

export function startChatRun(input: StartChatRunInput): { taskRun: TaskRunRecord; userMessage: ChatMessageRecord } {
  const userText = input.message.trim();
  if (!userText) throw Object.assign(new Error('消息不能为空'), { statusCode: 400 });
  if (!getCaseRow(input.caseId)) throw Object.assign(new Error('案件不存在'), { statusCode: 404 });
  if (!canUseChatThread(input.caseId, input.channel, input.threadId)) {
    throw Object.assign(new Error('对话线程不存在、已删除或不属于当前案件/频道'), { statusCode: 400 });
  }
  if (Array.isArray(input.referencedDocIds)) {
    for (const docId of input.referencedDocIds) {
      if (typeof docId !== 'string' || !docId) continue;
      const doc = getDocument(docId);
      if (!doc || doc.caseId !== input.caseId) {
        throw Object.assign(new Error('引用的材料不属于当前案件，请重新选择'), { statusCode: 400, code: 'CROSS_CASE_REFERENCE', field: 'referencedDocIds' });
      }
    }
  }
  const { apiBase: _transport, ...semanticRequest } = input;
  const normalize = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(normalize);
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value as Record<string, unknown>).sort(([left], [right]) => left.localeCompare(right))
        .filter(([, item]) => item !== undefined).map(([key, item]) => [key, normalize(item)]));
    }
    return value;
  };
  const requestHash = crypto.createHash('sha256').update(JSON.stringify(normalize(semanticRequest))).digest('hex');
  const existing = findTaskRunByOperationId(input.operationId);
  if (existing) {
    const row = dbModule.getDb().prepare('SELECT request_hash FROM ux_task_context WHERE task_id=?').get(existing.id) as { request_hash?: string } | undefined;
    const code = row?.request_hash === requestHash ? 'OPERATION_ALREADY_STARTED' : 'OPERATION_CONFLICT';
    throw Object.assign(new Error(code === 'OPERATION_CONFLICT' ? '同一操作号对应不同请求' : '原任务已启动，请核对原任务'), {
      statusCode: 409, code, taskId: existing.id, status: existing.status
    });
  }
  const busy = findBusyThreadTask(input.caseId, input.channel, input.threadId);
  if (busy) throw Object.assign(new Error('当前会话已有在办任务'), { statusCode: 409, code: 'THREAD_BUSY', taskId: busy.id });
  let actualModelLabel = '未识别模型';
  try { actualModelLabel = describeActualModel(resolveChatModel(input.reasoningEffort)); }
  catch (error) { actualModelLabel = error instanceof Error && error.message.includes('隐私模式') ? '已被隐私模式拦截' : '模型配置待完善'; }
  const userMsg: ChatMessageRecord = {
    id: `msg_${crypto.randomUUID().slice(0, 8)}`, caseId: input.caseId, channel: input.channel,
    ...(input.threadId !== 'default' ? { threadId: input.threadId } : {}), role: 'user', skillId: input.skillId,
    content: userText, createdAt: new Date().toISOString(),
    metadata: { type: 'normal', clientContext: {
      ...(input.draftId ? { draftId: input.draftId } : {}), ...(input.draftRevision !== undefined ? { draftRevision: input.draftRevision } : {}),
      operationId: input.operationId, threadId: input.threadId,
      ...(input.referencedDocIds ? { referencedDocIds: input.referencedDocIds } : {})
    } }
  };
  let taskRun!: TaskRunRecord;
  withDocumentTransaction(() => {
    taskRun = createTaskRun({ caseId: input.caseId, title: userText.slice(0, 80), skillId: input.skillId,
      inputSummary: userText.slice(0, 500), modelLabel: actualModelLabel,
      ...(input.threadId !== 'default' ? { threadId: input.threadId } : {}), operationId: input.operationId });
    insertChatMessage(userMsg);
    dbModule.getDb().prepare(`INSERT INTO ux_task_context(task_id,scope_id,case_id,channel,thread_id,origin_tab,request_hash,user_message_id,phase,progress_at,revision)
      VALUES (?,?,?,?,?,?,?,?,'running',?,1)`).run(taskRun.id, input.scopeId || null, input.caseId, input.channel, input.threadId,
      input.originTab || null, requestHash, userMsg.id, new Date().toISOString());
  });
  const liveState = live(taskRun.id);
  liveState.revision = 1;
  setImmediate(() => { void executeChatRun(taskRun, { ...input, message: userText }, userMsg); });
  return { taskRun, userMessage: userMsg };
}

export function subscribeChatRun(taskId: string, subscriber: Subscriber): () => void {
  const current = live(taskId);
  current.subscribers.add(subscriber);
  return () => { current.subscribers.delete(subscriber); };
}
