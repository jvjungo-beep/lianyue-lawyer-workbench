import test from 'node:test';
import assert from 'node:assert/strict';
import { beginRead, createReadState, failRead, succeedRead } from './readState';

test('读取失败保留同分区旧数据并标旧，403 立即遮蔽，迟到回包不覆盖新成功', () => {
  const initial = createReadState<string[]>('scope-a');
  const loading = beginRead(initial, 1);
  const ready = succeedRead(loading, 1, ['a'], '2026-12-29T00:00:00.000Z');
  const stale = failRead(beginRead(ready, 2), 2, new Error('503'));
  assert.equal(stale.phase, 'stale');
  assert.deepEqual(stale.data, ['a']);
  const late = failRead(stale, 1, new Error('late'));
  assert.equal(late.requestSeq, 2);
  const forbidden = failRead(beginRead(stale, 3), 3, Object.assign(new Error('no'), { status: 403 }));
  assert.equal(forbidden.phase, 'forbidden');
  assert.equal(forbidden.data, undefined);
});
