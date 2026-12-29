import test from 'node:test';
import assert from 'node:assert/strict';
import { chooseInitialThread, readLastThread, rememberLastThread } from './lastThread';

function storage() {
  const values = new Map<string, string>();
  return { getItem: (key: string) => values.get(key) || null, setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } };
}

test('明确任务优先于上次成功会话，读取失败不改偏好，不同主体与频道隔离', () => {
  const store = storage();
  rememberLastThread({ ownerKey: 'lawyer-a', caseId: 'case-a', channel: 'assistant', threadId: 'old-thread' }, store);
  rememberLastThread({ ownerKey: 'lawyer-a', caseId: 'case-a', channel: 'todos_logs', threadId: 'log-thread' }, store);
  assert.equal(readLastThread({ ownerKey: 'lawyer-a', caseId: 'case-a', channel: 'assistant' }, store)?.threadId, 'old-thread');
  assert.equal(readLastThread({ ownerKey: 'lawyer-b', caseId: 'case-a', channel: 'assistant' }, store), null);
  assert.equal(chooseInitialThread({ explicitThreadId: 'task-thread', rememberedThreadId: 'old-thread', availableThreadIds: ['new-thread', 'old-thread', 'task-thread'] }), 'task-thread');
  assert.equal(chooseInitialThread({ rememberedThreadId: 'old-thread', availableThreadIds: ['new-thread', 'old-thread'] }), 'old-thread');
  assert.equal(chooseInitialThread({ rememberedThreadId: 'deleted', availableThreadIds: ['new-thread'] }), 'new-thread');
  assert.equal(chooseInitialThread({ availableThreadIds: [] }), 'default');
});
