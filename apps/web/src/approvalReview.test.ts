import assert from 'node:assert/strict';
import test from 'node:test';
import { confirmationLabel, canConfirmApproval, type ApprovalReview } from './approvalReview';

function review(tool: string, kinds: string[]) {
  return { approval: { id: 'a', tool, status: 'pending' }, targets: kinds.map((kind, i) => ({
    id: String(i), kind, version: '1', caseId: 'c', caseName: '合成案', title: '目标', impact: '影响', relPath: '合成/目标'
  })), canApprove: true, targetDigest: 'digest', confirmationToken: 'test', expiresAt: new Date(2000).toISOString() } as ApprovalReview;
}

test('确认按钮说明实际动作、种类与展开后的数量', () => {
  assert.equal(confirmationLabel(review('delete_case_todos_logs', ['deadline','deadline','case_log'])), '确认删除 2 条待办和 1 条日志');
  assert.equal(confirmationLabel(review('delete_document', ['document'])), '确认将 1 个文件移至回收站');
  assert.equal(confirmationLabel(review('delete_standalone_todo', ['standalone_todo'])), '确认取消 1 条未立项待办');
});

test('不同审批、缺项、缺凭证、不可见或过期时整单禁止批准', () => {
  const r = review('delete_deadline', ['deadline','deadline']);
  assert.ok(canConfirmApproval(r, 'a', 1000));
  assert.equal(canConfirmApproval(r, 'b', 1000), false);
  assert.equal(canConfirmApproval(r, 'a', 2000), false);
  for (const patch of [{ canApprove: false }, { confirmationToken: '' }, { targets: [] }]) {
    assert.equal(canConfirmApproval({ ...r, ...patch }, 'a', 1000), false);
  }
  r.targets[1].caseName = '';
  assert.equal(canConfirmApproval(r, 'a', 1000), false);
});
