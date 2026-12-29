import test from 'node:test';
import assert from 'node:assert/strict';
import { beginIntakePendingRead, createIntakePendingState, failIntakePendingRead, nextIntakePendingRequestSeq, succeedIntakePendingRead } from './intakePendingState';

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
  const empty = succeedIntakePendingRead(beginIntakePendingRead(ready, 3), 3, [], 0, 't3', 'ready');
  assert.equal(empty.phase, 'ready');
});

test('待补办请求号严格递增，关窗代次失效，旧响应缺完整性字段不报空', () => {
  const ref = { current: 0 };
  const first = nextIntakePendingRequestSeq(ref);
  const second = nextIntakePendingRequestSeq(ref);
  assert.deepEqual([first, second], [1, 2]);
  const state = beginIntakePendingRead(createIntakePendingState(), second);
  const legacy = succeedIntakePendingRead(state, second, [], 0, 't2', undefined);
  assert.equal(legacy.phase, 'partial');
  assert.equal(legacy.completeness, 'unknown');
  assert.equal(succeedIntakePendingRead(state, first, [{ operationId: 'old' } as any], 0, 't1', 'ready').items.length, 0);
  const reopened = beginIntakePendingRead(state, nextIntakePendingRequestSeq(ref));
  assert.equal(succeedIntakePendingRead(reopened, second, [{ operationId: 'closed' } as any], 0, 't3', 'ready'), reopened);
});
