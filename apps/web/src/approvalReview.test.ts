import test from 'node:test';
import assert from 'node:assert/strict';
import { approvalFocusFromEvent } from './approvalReview';

test('审批中心只接受明确的审批 ID 聚焦事件，其他事件不猜测目标', () => {
  assert.equal(approvalFocusFromEvent({ detail: { focusApprovalId: 'approval-a' } } as any), 'approval-a');
  assert.equal(approvalFocusFromEvent({ detail: { focusApprovalId: '' } } as any), undefined);
  assert.equal(approvalFocusFromEvent({ detail: {} } as any), undefined);
});
