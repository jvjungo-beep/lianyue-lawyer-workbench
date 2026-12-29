import crypto from 'node:crypto';
import type { ChatMessageChannel, ChatMessageRecord, QwenReasoningEffort, TaskRunRecord } from '@litigation/shared';
import { canUseChatThread, getDb, getDocument, insertChatMessage, withDocumentTransaction } from '../../db.js';
import { runAgentTurn } from '../../dshBridge.js';
import { getAgentRun, getAgentRunControlError } from '../../agentRunRegistry.js';
import { createTaskRun, finishTaskRun, isTaskVisibleInScope } from '../../workflowService.js';
import { describeActualModel, resolveChatModel } from '../../modelProvider.js';
import { bindTaskReceipt } from './taskReceipts.js';
import { isCaseVisible } from './taskAccess.js';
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
  phase: string;
  lastHeartbeatAt?: string;
  revision: number;
}

const liveRuns = new Map<string, LiveRun>();
const MAX_PARTIAL = 24_000;

function send(current: LiveRun, taskId: string, event: string, data: Record<string, unknown>): void {
  const revision = current.revision;
  for (const subscriber of current.subscribers) {
    try { subscriber({ event, data: { ...data, taskId, revision }, revision }); } catch { /* 订阅者不影响执行 */ }
  }
}

function publish(taskId: string, event: string, data: Record<string, unknown>, persist = false): void {
  const current = liveRuns.get(taskId);
  if (!current || ['failed', 'cancelled', 'done'].includes(current.phase)) return;
  if (getAgentRun(taskId)?.status === 'cancelling') current.phase = 'cancelling';
  else if (event === 'status') current.phase = 'running';
  if (event === 'heartbeat') current.lastHeartbeatAt = String(data.timestamp);
  current.revision++;
  if (persist) {
    current.revision = updateTaskProgress(taskId, {
      phase: current.phase, progressText: typeof data.message === 'string' ? data.message.slice(0, 300) : undefined,
      revision: current.revision
    });
  }
  send(current, taskId, event, { ...data, phase: current.phase });
}

export function reportCancelling(taskId: string): void {
  publish(taskId, 'status', { message: '停止请求已发送，正在核实最终状态' }, true);
}

export function findBusyThreadTask(caseId: string, channel: ChatMessageChannel, threadId?: string): { id: string } | undefined {
  return getDb().prepare(`SELECT t.id FROM task_runs t JOIN ux_task_context c ON c.task_id=t.id
    WHERE t.case_id=? AND c.channel=? AND (?='' OR c.thread_id=?) AND t.status IN ('running','queued')
    ORDER BY t.created_at DESC LIMIT 1`).get(caseId, channel, threadId || '', threadId || '') as { id: string } | undefined;
}

export function getChatTaskProgress(taskId: string, scopeId?: string) {
  const persisted = getPersistedTaskProgress(taskId, scopeId);
  if (!persisted) return null;
  const current = liveRuns.get(taskId);
  const revision = Math.max(current?.revision || 0, persisted.revision);
  return {
    ...persisted, revision, task: { ...persisted.task, revision },
    ...(current?.lastHeartbeatAt ? { lastHeartbeatAt: current.lastHeartbeatAt } : {}),
    ...(current?.partialText && persisted.task.status === 'running'
      ? { partialText: current.partialText, truncated: current.truncated } : {}),
    ...(current?.tools.length ? { tools: current.tools } : {})
  };
}

async function executeChatRun(taskRun: TaskRunRecord, input: StartChatRunInput, current: LiveRun): Promise<void> {
  let persisting = false;
  try {
    const result = await runAgentTurn({
      taskId: taskRun.id, caseId: input.caseId, scopeId: input.scopeId, channel: input.channel, threadId: input.threadId,
      defaultAuthorId: input.defaultAuthorId ?? null, requireDsh: true, apiBase: input.apiBase,
      userMessage: input.message, skillId: input.skillId, referencedDocIds: input.referencedDocIds,
      externalReferences: input.externalReferences, reasoningEffort: input.reasoningEffort,
      callbacks: {
        onStatus: (message) => publish(taskRun.id, 'status', { message }, true),
        onHeartbeat: (heartbeat) => publish(taskRun.id, 'heartbeat', heartbeat as unknown as Record<string, unknown>, true),
        onToolResult: receipt => bindTaskReceipt(taskRun.id, input.caseId, receipt),
        onTool: (tool) => {
          const safe = { name: /^[a-zA-Z0-9_.:-]{1,120}$/.test(tool.name) ? tool.name : 'tool',
            status: tool.status === 'done' ? 'done' : 'running', summary: tool.status === 'done' ? '工具已返回' : '正在执行工具' };
          current.tools.push(safe);
          if (current.tools.length > 30) current.tools.shift();
          publish(taskRun.id, 'tool', safe);
        },
        onDelta: (text) => {
          if (current.partialText.length + text.length > MAX_PARTIAL) current.truncated = true;
          current.partialText = (current.partialText + text).slice(-MAX_PARTIAL);
          publish(taskRun.id, 'delta', { text });
        }
      }
    });
    persisting = true;
    const assistantMsg: ChatMessageRecord = {
      id: `msg_${crypto.randomUUID().slice(0, 8)}`, caseId: input.caseId, channel: input.channel,
      ...(input.threadId !== 'default' ? { threadId: input.threadId } : {}), role: 'assistant', skillId: input.skillId,
      content: result.finalText || '（已完成处理）', createdAt: new Date().toISOString(),
      metadata: {
        type: 'normal', toolTrace: current.tools, engineUsed: result.engineUsed, modelLabel: result.modelLabel,
        clientContext: {
          ...(input.draftId ? { draftId: input.draftId } : {}), ...(input.draftRevision !== undefined ? { draftRevision: input.draftRevision } : {}),
          operationId: input.operationId, threadId: input.threadId,
          ...(input.referencedDocIds ? { referencedDocIds: input.referencedDocIds } : {})
        }
      }
    };
    current.revision = withDocumentTransaction(() => {
      insertChatMessage(assistantMsg);
      finishTaskRun(taskRun.id, 'done', { outputSummary: assistantMsg.content.slice(0, 1000) });
      return updateTaskProgress(taskRun.id, {
        phase: 'done', terminalCode: 'done', assistantMessageId: assistantMsg.id,
        progressText: '已完成', revision: current.revision + 1
      });
    });
    current.phase = 'done';
    send(current, taskRun.id, 'done', { message: assistantMsg });
  } catch (error) {
    const control = getAgentRunControlError(error);
    const status = control?.terminalStatus === 'cancelled' ? 'cancelled' : 'failed';
    const terminalCode = persisting ? 'PERSIST_FAILED' : control?.code || 'AGENT_RUN_FAILED';
    const message = persisting ? '答复保存失败，未重新执行，请核对原任务及工具回执' :
      (error instanceof Error ? error.message : '处理失败').slice(0, 500);
    try {
      current.revision = withDocumentTransaction(() => {
        finishTaskRun(taskRun.id, status, { errorMessage: message });
        return updateTaskProgress(taskRun.id, { phase: status, terminalCode, progressText: message, revision: current.revision + 1 });
      });
      current.phase = status;
      send(current, taskRun.id, status === 'cancelled' ? 'cancelled' : 'error',
        status === 'cancelled' ? { message, terminalCode } : { error: message, terminalCode });
    } catch {
      // 数据库整体不可写或已有终态时，只通知回查，不用失败覆盖已提交的结果。
      current.revision++;
      send(current, taskRun.id, 'error', { error: '结果记录待核实，请查询原任务', terminalCode: 'PERSIST_FAILED' });
    }
  } finally {
    current.subscribers.clear();
    current.partialText = '';
    setTimeout(() => { if (liveRuns.get(taskRun.id) === current) liveRuns.delete(taskRun.id); }, 30_000).unref();
  }
}

export function startChatRun(input: StartChatRunInput): { taskRun: TaskRunRecord; userMessage: ChatMessageRecord } {
  const userText = typeof input.message === 'string' ? input.message.trim() : '';
  if (!['assistant', 'todos_logs'].includes(input.channel) || !input.operationId?.trim() ||
      (input.referencedDocIds !== undefined && !Array.isArray(input.referencedDocIds))) {
    throw Object.assign(new Error('会话或引用参数不合法'), { statusCode: 400 });
  }
  if (!userText) throw Object.assign(new Error('消息不能为空'), { statusCode: 400 });
  if (!isCaseVisible(input.caseId)) throw Object.assign(new Error('案件不存在'), { statusCode: 404 });
  if (!canUseChatThread(input.caseId, input.channel, input.threadId)) {
    throw Object.assign(new Error('对话线程不存在、已删除或不属于当前案件/频道'), { statusCode: 400 });
  }
  if (Array.isArray(input.referencedDocIds)) {
    for (const docId of input.referencedDocIds) {
      const doc = typeof docId === 'string' && docId ? getDocument(docId) : null;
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
  const requestHash = crypto.createHash('sha256').update(JSON.stringify(normalize({ ...semanticRequest, message: userText }))).digest('hex');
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
  const db = getDb();
  db.exec('BEGIN IMMEDIATE');
  try {
    const existing = db.prepare(`SELECT t.id,t.case_id,t.status,c.request_hash,c.scope_id FROM task_runs t
      LEFT JOIN ux_task_context c ON c.task_id=t.id WHERE t.operation_id=?`).get(input.operationId);
    if (existing) {
      const allowed = existing.case_id === input.caseId && (!existing.scope_id || existing.scope_id === input.scopeId);
      const replay = allowed && existing.request_hash === requestHash;
      throw Object.assign(new Error(replay ? '原任务已启动，请核对原任务' : '同一操作号对应不同请求'), {
        statusCode: 409, code: replay ? 'OPERATION_ALREADY_STARTED' : 'OPERATION_CONFLICT',
        ...(allowed ? { taskId: existing.id, status: existing.status } : {})
      });
    }
    const busy = findBusyThreadTask(input.caseId, input.channel, input.threadId);
    if (busy) throw Object.assign(new Error('当前会话已有在办任务'), { statusCode: 409, code: 'THREAD_BUSY',
      ...(isTaskVisibleInScope(busy.id, input.scopeId) ? { taskId: busy.id } : {}) });
    taskRun = createTaskRun({ caseId: input.caseId, title: userText.slice(0, 80), skillId: input.skillId,
      inputSummary: userText.slice(0, 500), modelLabel: actualModelLabel,
      ...(input.threadId !== 'default' ? { threadId: input.threadId } : {}), operationId: input.operationId });
    insertChatMessage(userMsg);
    db.prepare(`INSERT INTO ux_task_context(task_id,scope_id,case_id,channel,thread_id,origin_tab,request_hash,user_message_id,phase,progress_at,revision)
      VALUES (?,?,?,?,?,?,?,?,'queued',?,1)`).run(taskRun.id, input.scopeId || null, input.caseId, input.channel, input.threadId,
      input.originTab || null, requestHash, userMsg.id, new Date().toISOString());
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  const current: LiveRun = { partialText: '', truncated: false, tools: [], subscribers: new Set(), phase: 'queued', revision: 1 };
  liveRuns.set(taskRun.id, current);
  // runAgentTurn 同步注册，随后 await 引擎锁。首包后立即停止也能找到目标。
  void executeChatRun(taskRun, { ...input, message: userText }, current);
  return { taskRun, userMessage: userMsg };
}

export function subscribeChatRun(taskId: string, subscriber: Subscriber): () => void {
  const current = liveRuns.get(taskId);
  if (!current) return () => {};
  current.subscribers.add(subscriber);
  return () => { current.subscribers.delete(subscriber); };
}
