import test from 'node:test';
import assert from 'node:assert/strict';
import { compactTaskStatus } from './taskStatusMenuModel';

test('compactTaskStatus 保留非零类数并扩展 idle / attentionTotal', () => {
  assert.deepEqual(compactTaskStatus({ active: 2, pendingApprovals: 1, unseenDone: 0, failed: 3 }), {
    active: 2, otherBuckets: 2, attentionTotal: 4, idle: false, label: 'AI 工作中 2 · 另有 2 类状态'
  });
  assert.deepEqual(compactTaskStatus({ active: 0, pendingApprovals: 0, unseenDone: 0, failed: 0 }), {
    active: 0, otherBuckets: 0, attentionTotal: 0, idle: true, label: 'AI 工作中 0 · 另有 0 类状态'
  });
  const mixed = compactTaskStatus({ active: null, pendingApprovals: 1, unseenDone: 0, failed: 0 });
  assert.equal(mixed.label, 'AI 工作中 — · 另有 1 类状态');
  assert.equal(mixed.idle, false, 'active 未知（null）不能误判为已确认空闲');
  assert.equal(mixed.attentionTotal, 1);

  const onlyApprovals = compactTaskStatus({ active: 0, pendingApprovals: 2, unseenDone: 0, failed: 0 });
  assert.equal(onlyApprovals.idle, false);
  assert.equal(onlyApprovals.otherBuckets, 1);
  assert.equal(onlyApprovals.attentionTotal, 2);
});
