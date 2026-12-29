import { useEffect, useRef, useState } from 'react';
import type { ChatMessageRecord, TaskRunRecord } from '@litigation/shared';
import { api } from './api';
import { requestChatCancellation } from './chatCancellation';
import { commandDraftOwnerKey } from './commandDraft';
import { taskAnchor } from './caseConversationLoad';

export type TaskTarget = { caseId: string; threadId: string; originTab: 'assistant' | 'todos' | 'logs' };
type Payload = Parameters<typeof api.streamChat>[1];
type Snapshot = Awaited<ReturnType<typeof api.getTaskProgress>>;
const changed = 'litigation:task-change';
export const notifyTaskChange = () => window.dispatchEvent(new Event(changed));
const running = (task: TaskRunRecord) => task.status === 'running' || task.status === 'queued';
const onlineStreams = new Set<string>();
export function matchesTask(task: TaskRunRecord, target: TaskTarget) {
  return task.caseId === target.caseId && task.channel === (target.originTab === 'assistant' ? 'assistant' : 'todos_logs') &&
    task.originTab === target.originTab && task.threadId === target.threadId;
}
export function canMarkSeen(task: TaskRunRecord, visibility: string, intersecting: boolean) {
  return visibility === 'visible' && intersecting && task.status === 'done' && Boolean(task.assistantMessageId && task.revision);
}
export async function markSeen(task: TaskRunRecord) {
  if (!canMarkSeen(task, 'visible', true)) return;
  try { await api.markTaskSeen(task.id, task.revision!, task.assistantMessageId); }
  finally { notifyTaskChange(); }
}

/** 在线 SSE 是唯一进度源。轮询只读取指定任务快照，不具备重新提交或停止的能力。 */
export function observeProgress(id: string, load: (id: string) => Promise<Snapshot>,
  onProgress: (value: Snapshot) => void, onError: (unavailable: boolean) => void,
  visible = () => typeof document === 'undefined' || document.visibilityState === 'visible',
  isOnline = () => onlineStreams.has(id)) {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout>;
  let revision = -1;
  const poll = async () => {
    if (stopped) return;
    if (visible() && !isOnline()) {
      try {
        const snapshot = await load(id);
        if (stopped || isOnline()) return;
        if (snapshot.task.id !== id) { onError(true); return; }
        if (snapshot.revision >= revision) {
          revision = snapshot.revision;
          onProgress(snapshot);
          if (!running(snapshot.task)) return;
        }
      } catch (error) {
        if (stopped) return;
        const unavailable = [403, 404].includes((error as { status: number }).status);
        onError(unavailable);
        if (unavailable) return;
      }
    }
    if (!stopped) timer = setTimeout(poll, 2000);
  };
  void poll();
  return () => { stopped = true; clearTimeout(timer); };
}

const empty = {
  id: '', online: false, submitting: false, startedAt: null as number | null,
  text: '', status: '', tools: [] as NonNullable<Snapshot['tools']>, error: '', stopping: false
};
export function useTaskRun(input: TaskTarget & {
  visible: boolean; messagesVisible?: boolean; messages: ChatMessageRecord[];
  focusTaskId?: string; onTerminal: () => void | Promise<unknown>;
}) {
  const { caseId, threadId, originTab, visible, focusTaskId, messages, messagesVisible = true } = input;
  const owner = commandDraftOwnerKey();
  const key = JSON.stringify([owner, caseId, threadId, originTab, visible]);
  const [run, setRun] = useState(empty);
  const [tasks, setTasks] = useState<TaskRunRecord[]>([]);
  const [epoch, setEpoch] = useState(0);
  const current = useRef(input);
  current.current = input;
  const generation = useRef(0);
  const stream = useRef<AbortController | null>(null);
  const latest = useRef(run);
  latest.current = run;
  const finishing = useRef('');
  const finish = (task: TaskRunRecord) => {
    if (finishing.current === task.id) return;
    finishing.current = task.id;
    setRun({ ...empty, error: task.status === 'failed' ? task.errorMessage || '任务失败' :
      task.status === 'cancelled' ? '已停止本次处理' : '' });
    void Promise.resolve(current.current.onTerminal()).catch(() => {
      setRun(r => r.id ? r : { ...r, error: '任务已结束，消息读取失败，请重新读取' });
    });
  };

  useEffect(() => {
    generation.current++;
    setRun(empty);
    setTasks([]);
    finishing.current = '';
    return () => {
      generation.current++;
      // AbortController 只解绑当前订阅，不发送 cancel。
      stream.current?.abort();
      stream.current = null;
    };
  }, [key]);

  useEffect(() => {
    if (!visible || !caseId) return;
    let seq = 0;
    let alive = true;
    const refresh = async () => {
      if (document.visibilityState !== 'visible') return;
      const request = ++seq;
      const valid = () => alive && seq === request && commandDraftOwnerKey() === owner;
      try {
        const list = await api.listTasks(caseId);
        if (!valid()) return;
        let records = list.tasks.filter(task => matchesTask(task, input));
        if (focusTaskId && !records.some(t => t.id === focusTaskId) && !onlineStreams.has(focusTaskId)) {
          const detail = await api.getTaskProgress(focusTaskId);
          if (!valid()) return;
          if (matchesTask(detail.task, input)) records = [detail.task, ...records];
        }
        setTasks(records);
        if (stream.current || latest.current.online || latest.current.submitting) return;
        const active = records.find(running);
        if (active && active.id !== finishing.current && !onlineStreams.has(active.id)) {
          setRun(r => r.id === active.id || r.submitting || r.online ? r : { ...empty, id: active.id,
            status: '正在恢复原任务进度', startedAt: Date.parse(active.createdAt) || Date.now() });
        } else if (latest.current.id) {
          const final = records.find(t => t.id === latest.current.id && !running(t));
          if (final) finish(final);
        }
      } catch (err) {
        if (!valid()) return;
        if ([403, 404].includes((err as {status: number}).status)) {
          setTasks([]);
          setRun({ ...empty, error: '任务不可用或无权访问' });
        } else setRun(r => ({ ...r, error: '任务状态暂未更新，可从任务记录核实' }));
      }
    };
    const resume = () => { if (document.visibilityState === 'visible') { setEpoch(e => e + 1); void refresh(); } };
    void refresh();
    document.addEventListener('visibilitychange', resume);
    window.addEventListener(changed, refresh);
    window.addEventListener('online', resume);
    return () => {
      alive = false;
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener(changed, refresh);
      window.removeEventListener('online', resume);
    };
  }, [key, focusTaskId]);

  useEffect(() => {
    if (!visible || !run.id || run.online || run.submitting) return;
    const id = run.id;
    const unavailable = () => setRun(r => r.id !== id ? r : { ...empty, error: '任务不可用或无权访问' });
    return observeProgress(id, api.getTaskProgress, snapshot => {
      if (!matchesTask(snapshot.task, input)) { unavailable(); return; }
      if (!running(snapshot.task)) {
        finish(snapshot.task);
        notifyTaskChange();
        return;
      }
      setRun(r => r.id !== id ? r : { ...r, error: '', status: snapshot.phase, text: snapshot.partialText ?? r.text,
        startedAt: Date.parse(snapshot.startedAt) || r.startedAt, tools: snapshot.tools || r.tools });
    }, denied => {
      if (denied) unavailable();
      else setRun(r => r.id !== id ? r : { ...r, status: '进度连接已断，正在核实' });
    });
  }, [key, run.id, run.online, run.submitting, epoch]);

  const seen = useRef(new Set<string>());
  const lastFocus = useRef('');
  useEffect(() => {
    if (!visible || !messagesVisible || !messages.length) return;
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        const task = tasks.find(t => t.assistantMessageId === (entry.target as HTMLElement).dataset.messageId);
        if (!task || !canMarkSeen(task, document.visibilityState, entry.isIntersecting) ||
            owner !== commandDraftOwnerKey() || !matchesTask(task, input) || !entry.target.isConnected) continue;
        const token = owner + ':' + task.id + ':' + task.revision;
        if (seen.current.has(token)) continue;
        seen.current.add(token);
        void markSeen(task).catch(() => {
          seen.current.delete(token);
          setRun(r => ({ ...r, error: '已查看状态未更新，可到任务记录重试' }));
        });
      }
    });
    const frame = requestAnimationFrame(() => {
      for (const task of tasks) {
        if (!matchesTask(task, input)) continue;
        const id = taskAnchor(task, messages);
        if (!id) continue;
        const node = document.querySelector<HTMLElement>('[data-origin="' + originTab + '"][data-message-id="' + CSS.escape(id) + '"]');
        if (!node) continue;
        if (focusTaskId === task.id && lastFocus.current !== task.id) {
          lastFocus.current = task.id;
          node.scrollIntoView({ block: 'center' });
          node.animate([{ background: '#fef3c7' }, { background: 'transparent' }], { duration: 2600 });
        }
        if (id === task.assistantMessageId) observer.observe(node);
      }
    });
    return () => { cancelAnimationFrame(frame); observer.disconnect(); };
  }, [key, tasks, messages, messagesVisible, focusTaskId, epoch]);

  const send = async (payload: Payload, onAccepted: (taskId: string) => void) => {
    if (stream.current || latest.current.id || !payload.operationId || owner !== commandDraftOwnerKey()) throw new Error('该会话已有任务或署名已变，尚未提交');
    const seq = ++generation.current;
    const controller = new AbortController();
    stream.current = controller;
    const valid = () => generation.current === seq && commandDraftOwnerKey() === owner;
    let id = '';
    const accepted = (next: string) => {
      if (id) return;
      id = next;
      onAccepted(next);
    };
    setRun({ ...empty, submitting: true });
    try {
      const outcome = await api.streamChat(caseId, { ...payload, threadId, originTab, channel: originTab === 'assistant' ? 'assistant' : 'todos_logs' }, {
        onStart: next => {
          onlineStreams.add(next);
          accepted(next);
          if (valid()) setRun({ ...empty, id, online: true, status: '正在办理', startedAt: Date.now() });
          notifyTaskChange();
        },
        onStatus: status => { if (valid() && id) setRun(r => ({ ...r, status })); },
        onTool: tool => { if (valid() && id) setRun(r => ({ ...r, tools: [...r.tools.filter(t => t.name !== tool.name || t.status !== 'running'), tool] })); },
        onDelta: delta => { if (valid() && id) setRun(r => ({ ...r, text: r.text + delta })); }
      }, controller.signal);
      if (!id && owner === commandDraftOwnerKey()) {
        const task = await api.getTaskByOperation(payload.operationId).then(res => res.task).catch(() => null);
        if (task && task.operationId === payload.operationId && matchesTask(task, input)) accepted(task.id);
      }
      if (!id) throw Object.assign(new Error(outcome.error || '正在核实是否已接单'), {
        unsubmitted: !!outcome.status && outcome.status >= 400 && outcome.status < 500 && outcome.code !== 'OPERATION_ALREADY_STARTED'
      });
      if (valid()) {
        if (outcome.outcome === 'done' || outcome.outcome === 'cancelled') {
          finish({ id, status: outcome.outcome } as TaskRunRecord);
        } else {
          setRun(r => ({ ...r, id, online: false, submitting: false, status: '进度连接已断，正在核实' }));
        }
      }
      return { taskId: id, outcome: outcome.outcome };
    } catch (error) {
      if (valid()) setRun({ ...empty, error: error instanceof Error ? error.message : '结果待核实' });
      throw error;
    } finally {
      onlineStreams.delete(id);
      if (stream.current === controller) stream.current = null;
      notifyTaskChange();
    }
  };
  const stop = async () => {
    if (!run.id || run.stopping || latest.current.id !== run.id) return;
    setRun(r => ({ ...r, stopping: true }));
    try { await requestChatCancellation(run.id, api.cancelTask); }
    catch (err) {
      setRun(r => r.id === run.id ? { ...r, stopping: false } : r);
      throw err;
    }
  };
  return { send, stop, tasks, isStreaming: Boolean(run.id), activeTaskId: run.id, stopRequested: run.stopping, submitting: run.submitting,
    streamingStartedAt: run.startedAt, streamingStatus: run.stopping ? '停止请求已发送，正在核实最终状态' : run.status,
    streamingText: run.text, streamingTools: run.tools, streamingError: run.error || null };
}
