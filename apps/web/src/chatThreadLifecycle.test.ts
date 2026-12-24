import test from 'node:test';
import assert from 'node:assert/strict';
import type { ChatMessageRecord } from '@litigation/shared';
import { ThreadMessageCoordinator } from './chatThreadLifecycle';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function messages(threadId: string): ChatMessageRecord[] {
  return [{
    id: `msg_${threadId}`,
    caseId: 'case_A',
    channel: 'assistant',
    threadId,
    role: 'assistant',
    content: `来自 ${threadId}`,
    createdAt: '2026-12-21T00:00:00.000Z'
  }];
}

test('A→B 逆序回读只提交最后选择的 B，且不保留跨线程追加', async () => {
  const coordinator = new ThreadMessageCoordinator();
  const a = coordinator.select('case_A', 'thread_A');
  const pendingA = deferred<ChatMessageRecord[]>();
  let committed: string[] = [];
  const readingA = coordinator.read(a, () => pendingA.promise, () => true, (items) => {
    committed = items.map((item) => item.id);
  });

  const b = coordinator.select('case_A', 'thread_B');
  const readingB = coordinator.read(b, async () => messages('thread_B'), () => true, (items) => {
    committed = items.map((item) => item.id);
  });
  await readingB;
  pendingA.resolve(messages('thread_A'));
  assert.equal(await readingA, false);
  assert.deepEqual(committed, ['msg_thread_B']);
});

test('同一线程的两次读取也只提交最新结果', async () => {
  const coordinator = new ThreadMessageCoordinator();
  const token = coordinator.select('case_A', 'default');
  const first = deferred<ChatMessageRecord[]>();
  const second = deferred<ChatMessageRecord[]>();
  const committed: string[][] = [];
  const firstRead = coordinator.read(token, () => first.promise, () => true, (items) => committed.push(items.map((item) => item.id)));
  const secondRead = coordinator.read(token, () => second.promise, () => true, (items) => committed.push(items.map((item) => item.id)));

  second.resolve([{ ...messages('default')[0], id: 'newer' }]);
  assert.equal(await secondRead, true);
  first.resolve([{ ...messages('default')[0], id: 'older' }]);
  assert.equal(await firstRead, false);
  assert.deepEqual(committed, [['newer']]);
});

test('案件失效或线程 selection 被显式作废后，旧回读不得提交', async () => {
  const coordinator = new ThreadMessageCoordinator();
  const token = coordinator.select('case_A', 'default');
  const pending = deferred<ChatMessageRecord[]>();
  const committed: string[] = [];
  const reading = coordinator.read(token, () => pending.promise, () => false, (items) => committed.push(...items.map((item) => item.id)));
  pending.resolve(messages('default'));
  assert.equal(await reading, false);

  const second = coordinator.select('case_A', 'thread_B');
  const secondPending = deferred<ChatMessageRecord[]>();
  const secondRead = coordinator.read(second, () => secondPending.promise, () => true, (items) => committed.push(...items.map((item) => item.id)));
  coordinator.invalidate();
  secondPending.resolve(messages('thread_B'));
  assert.equal(await secondRead, false);
  assert.deepEqual(committed, []);
});
