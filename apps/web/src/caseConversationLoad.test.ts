import test from 'node:test';
import assert from 'node:assert/strict';
import { beginRead, conversationIssue, createConversationReads, exactTask, failRead, succeedRead, taskAnchor } from './caseConversationLoad';

test('线程与消息读取故障分别持久化，成功前不能回到空白欢迎态', () => {
  const initial = createConversationReads('case-a');
  assert.equal(conversationIssue(initial)?.part, 'loading');
  const loadingThreads = { ...initial, threads: beginRead(initial.threads, 1) };
  const withThreads = { ...loadingThreads, threads: succeedRead(loadingThreads.threads, 1, [], 't1') };
  assert.equal(conversationIssue(withThreads)?.part, 'loading');
  const failedMessages = { ...withThreads, messages: failRead(beginRead(withThreads.messages, 2), 2, new Error('503')) };
  assert.equal(conversationIssue(failedMessages)?.label, '消息读取失败');
  assert.equal(conversationIssue(failedMessages)?.part, 'messages');
  const recovered = { ...failedMessages, messages: succeedRead(failedMessages.messages, 2, [], 't2') };
  assert.equal(conversationIssue(recovered), null);
  const failedThreads = { ...recovered, threads: failRead(beginRead(recovered.threads, 3), 3, new Error('503')) };
  assert.equal(conversationIssue(failedThreads)?.label, '会话列表读取失败');
});

test('任务只按本案本频道本线程的消息锚点定位，旧记录不猜默认线程', () => {
  const task: any = { id: 'task-a', caseId: 'case-a', channel: 'todos_logs', originTab: 'logs', threadId: 'thread-a', userMessageId: 'user-a', assistantMessageId: 'assistant-a' };
  const messages: any[] = [
    { id: 'user-a', caseId: 'case-a', channel: 'todos_logs', threadId: 'thread-a', role: 'user', content: '原指令' },
    { id: 'assistant-a', caseId: 'case-a', channel: 'todos_logs', threadId: 'thread-a', role: 'assistant', content: '原答复' },
    { id: 'assistant-b', caseId: 'case-a', channel: 'todos_logs', threadId: 'thread-b', role: 'assistant', content: '别会话' }
  ];
  assert.equal(exactTask(task), true);
  assert.equal(taskAnchor(task, messages), 'assistant-a');
  assert.equal(taskAnchor({ ...task, threadId: 'missing' }, messages), undefined);
  assert.equal(exactTask({ ...task, threadId: undefined }), false);
  assert.equal(exactTask({ ...task, channel: 'assistant' }), false);
});
