import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDeadlineCompletion } from './deadlineCompletion';

const deadline: any = { id: 'd1', caseId: 'case-a', eventType: '其他', title: '当前', eventDate: '2026-12-29', status: 'pending', updatedAt: 'v1', createdAt: 't' };

test('两处办结共用冻结载荷，只有标题无日期先展开核对且零提交', () => {
  assert.deepEqual(buildDeadlineCompletion({ deadline, result: '', next: { title: '', eventDate: '' }, operationId: 'op1' }).payload, { expectedUpdatedAt: 'v1', operationId: 'op1' });
  const blocked = buildDeadlineCompletion({ deadline, result: '备注', next: { title: '联系书记员', eventDate: '' }, operationId: 'op1' });
  assert.equal(blocked.kind, 'review');
  assert.match(blocked.reason || '', /选择日期/);
  assert.equal('payload' in blocked, false);
  assert.throws(() => buildDeadlineCompletion({ deadline, result: '', next: { title: '', eventDate: '2026-02-30' }, operationId: 'op1' }), /有效日期/);
  const dateOnly = buildDeadlineCompletion({ deadline, result: '已交原件', next: { title: '', eventDate: '2028-02-29' }, operationId: 'op1' });
  assert.deepEqual(dateOnly.payload?.next, { eventType: '其他', title: '后续跟进', eventDate: '2028-02-29' });
  assert.equal(dateOnly.payload?.result, '已交原件');
  assert.equal(dateOnly.payload?.operationId, 'op1');
});
