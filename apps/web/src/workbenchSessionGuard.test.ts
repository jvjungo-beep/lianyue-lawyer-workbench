import test from 'node:test';
import assert from 'node:assert/strict';
import { isV2WorkbenchUrl } from './api/client';

test('前端会话路径与服务端私有接口一致，普通读取不被误判', () => {
  for (const path of [
    '/api/agent-approvals', '/api/agent-approvals/approval-a',
    '/api/tasks/task-a/cancel', '/api/tasks/task-a/progress',
    '/api/cases/case-a/export/evidence-list/operations/op-a',
    '/api/deadlines/deadline-a/completions/op-a'
  ]) assert.equal(isV2WorkbenchUrl(path), true, path);
  assert.equal(isV2WorkbenchUrl('/api/deadlines/deadline-a', 'DELETE'), true);
  assert.equal(isV2WorkbenchUrl('/api/deadlines/deadline-a'), false);
  assert.equal(isV2WorkbenchUrl('/api/cases/case-a'), false);
});
