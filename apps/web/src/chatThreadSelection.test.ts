import test from 'node:test';
import assert from 'node:assert/strict';
import type { ChatMessageRecord } from '@litigation/shared';
import {
  filterThreadMessages,
  MessageReadEpoch,
  resolveThreadRename,
  ThreadSelectionEpoch
} from './chatThreadSelection';

function message(id: string, caseId: string, threadId: string | undefined, channel?: 'assistant' | 'todos_logs'): ChatMessageRecord {
  return {
    id,
    caseId,
    ...(threadId ? { threadId } : {}),
    ...(channel ? { channel } : {}),
    role: 'assistant',
    content: id,
    createdAt: '2026-12-21T00:00:00.000Z'
  };
}

test('线程选择必须按最后意图提交，A→B→A 的首次旧 A 响应仍失效', () => {
  const epoch = new ThreadSelectionEpoch();
  const firstA = epoch.select('case_A', 'thread_A');
  const b = epoch.select('case_A', 'thread_B');
  const secondA = epoch.select('case_A', 'thread_A');

  assert.equal(epoch.isCurrent(firstA), false);
  assert.equal(epoch.isCurrent(b), false);
  assert.equal(epoch.isCurrent(secondA), true);
});

test('切案或失效后，旧线程 token 不得再提交', () => {
  const epoch = new ThreadSelectionEpoch();
  const token = epoch.select('case_A', 'default');
  assert.equal(epoch.isCurrent(token), true);
  epoch.invalidate();
  assert.equal(epoch.isCurrent(token), false);
});

test('current 不得把旧线程盖上新选择 epoch，旧归档回调必须失效', () => {
  const epoch = new ThreadSelectionEpoch();
  epoch.select('case_A', 'thread_A');
  const oldRequest = epoch.current('case_A', 'thread_A');
  assert.equal(epoch.isCurrent(oldRequest), true);
  epoch.select('case_A', 'thread_B');
  const staleRequest = epoch.current('case_A', 'thread_A');
  assert.equal(epoch.isCurrent(staleRequest), false);
});

test('消息只保留当前 case/channel/thread，存量空 channel/threadId 仅归 default', () => {
  const items = [
    message('legacy', 'case_A', undefined),
    message('explicit-default', 'case_A', 'default'),
    message('other-thread', 'case_A', 'thread_B'),
    message('other-case', 'case_B', 'default'),
    message('other-channel', 'case_A', 'default', 'todos_logs')
  ];
  assert.deepEqual(filterThreadMessages(items, 'case_A', 'assistant', 'default').map((item) => item.id), [
    'legacy',
    'explicit-default'
  ]);
  assert.deepEqual(filterThreadMessages(items, 'case_A', 'assistant', 'thread_B').map((item) => item.id), [
    'other-thread'
  ]);
});

test('同一线程的权威读取也只接受最新序号，失效读取不得覆盖新结果', () => {
  const reads = new MessageReadEpoch();
  const oldRead = reads.begin();
  const newRead = reads.begin();
  assert.equal(reads.isCurrent(oldRead), false);
  assert.equal(reads.isCurrent(newRead), true);
  reads.invalidate();
  assert.equal(reads.isCurrent(newRead), false);
});

test('重命名提交只能使用开始编辑时冻结的目标，空标题不得提交', () => {
  assert.deepEqual(resolveThreadRename('thread_A', '  新标题  '), {
    threadId: 'thread_A',
    title: '新标题'
  });
  assert.throws(() => resolveThreadRename('thread_A', '   '), /标题不能为空/);
});
