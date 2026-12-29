import test from 'node:test';
import assert from 'node:assert/strict';
import { beginIntakePendingRead, createIntakePendingState, failIntakePendingRead, succeedIntakePendingRead } from './intakePendingState';

test('待补办失败不报空，坏行部分可读，旧回包不刷新窗失败', () => {
  const initial = createIntakePendingState();
  assert.equal(initial.phase, 'idle');
  const loading = beginIntakePendingRead(initial, 1);
  const failed = failIntakePendingRead(loading, 1, new Error('503'));
  assert.equal(failed.phase, 'error');
  assert.match(failed.error || '', /暂不能判断/);
  const ready = succeedIntakePendingRead(beginIntakePendingRead(failed, 2), 2, [{ operationId: 'op1' } as any], 1, 't2');
  assert.equal(ready.phase, 'partial');
  assert.equal(ready.unreadableCount, 1);
  const lateEmpty = succeedIntakePendingRead(ready, 1, [], 0, 't1');
  assert.equal(lateEmpty.items.length, 1);
  const empty = succeedIntakePendingRead(beginIntakePendingRead(ready, 3), 3, [], 0, 't3');
  assert.equal(empty.phase, 'ready');
});
