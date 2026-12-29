import type { ChatMessageRecord, ChatThreadRecord, TaskRunRecord } from '@litigation/shared';
import { filterThreadMessages } from './chatThreadSelection';
import { beginRead, createReadState, failRead, succeedRead } from './readState';

export function createConversationReads(key: string) {
  return { threads: createReadState<ChatThreadRecord[]>(key), messages: createReadState<ChatMessageRecord[]>(key) };
}
export type ConversationReads = ReturnType<typeof createConversationReads>;

export function conversationIssue(state: ConversationReads) {
  if (state.threads.error) return { label: '会话列表读取失败', detail: state.threads.error, part: 'threads' };
  if (state.messages.error) return { label: '消息读取失败', detail: state.messages.error, part: 'messages' };
  if (state.threads.phase !== 'ready' || state.messages.phase !== 'ready') return { label: '正在读取会话', detail: '', part: 'loading' };
  return null;
}

export { beginRead, succeedRead, failRead };
export async function readConversation<T>(load: Promise<T>, ms = 15000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([load, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('读取超时')), ms);
    })]);
  } finally { clearTimeout(timer); }
}

export function exactTask(task: TaskRunRecord) {
  return Boolean(task.caseId && task.locationState !== 'legacy_readonly' && task.threadId &&
    (task.userMessageId || task.assistantMessageId) && (
      task.channel === 'assistant' && task.originTab === 'assistant' ||
      task.channel === 'todos_logs' && (task.originTab === 'logs' || task.originTab === 'todos' && task.threadId === 'default')
    ));
}

export function taskAnchor(task: TaskRunRecord, messages: ChatMessageRecord[]) {
  if (!exactTask(task)) return undefined;
  const list = filterThreadMessages(messages, task.caseId, task.channel!, task.threadId!);
  return list.find(m => m.id === task.assistantMessageId && m.role === 'assistant')?.id ||
    list.find(m => m.id === task.userMessageId && m.role === 'user')?.id;
}
