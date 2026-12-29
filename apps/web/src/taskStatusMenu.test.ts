import test from 'node:test';
import assert from 'node:assert/strict';
import { compactTaskStatus } from './taskStatusMenuModel';

test('1366 折叠摘要保留工作中数量与其他非零状态类数', () => {
  assert.deepEqual(compactTaskStatus({ active: 2, pendingApprovals: 1, unseenDone: 0, failed: 3 }), {
    active: 2, otherBuckets: 2, label: 'AI 工作中 2 · 另有 2 类状态'
  });
  assert.deepEqual(compactTaskStatus({ active: 0, pendingApprovals: 0, unseenDone: 0, failed: 0 }), {
    active: 0, otherBuckets: 0, label: 'AI 工作中 0 · 另有 0 类状态'
  });
  assert.equal(compactTaskStatus({ active: null, pendingApprovals: 1, unseenDone: 0, failed: 0 }).label,
    'AI 工作中 — · 另有 1 类状态');
});
