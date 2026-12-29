import test from 'node:test';
import assert from 'node:assert/strict';
import { createCaseCommandController } from './caseCommandController';

test('指令识别与接单分阶段，旧回包不能清理或接管新操作', () => {
  const controller = createCaseCommandController();
  const first = controller.begin({ scopeKey: 'session-a', caseId: 'case-a', threadId: 'default', operationId: 'op-1', text: '第一段' });
  assert.equal(first.phase, 'routing');
  controller.mark(first.operationId, 'submitting');
  assert.equal(controller.get(first.operationId)?.phase, 'submitting');
  const second = controller.begin({ scopeKey: 'session-a', caseId: 'case-a', threadId: 'default', operationId: 'op-2', text: '第二段' });
  assert.equal(controller.complete(first.operationId, 'accepted', 'task-1'), false);
  assert.equal(controller.get(second.operationId)?.phase, 'routing');
  assert.equal(controller.complete(second.operationId, 'accepted', 'task-2'), true);
  assert.equal(controller.get(second.operationId)?.taskId, 'task-2');
  controller.invalidateScope('session-b');
  assert.equal(controller.get(second.operationId), undefined);
});
