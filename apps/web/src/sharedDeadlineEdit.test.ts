import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDeadlineEditPayload } from './components/DeadlineEditorModal';

const base: any = { id: 'd1', caseId: 'case-a', eventType: '其他', title: '事项', eventDate: '2026-12-29', eventTime: '09:00', status: 'pending', updatedAt: 'v1', createdAt: 't' };
const form: any = { title: '新标题', eventType: '其他', eventDate: '2027-01-01', eventTime: '10:00', place: '', owner: '', notes: '', remindBeforeDays: '7、1', propertySummary: '', preservationCourt: '' };

test('共享编辑省略日期时间，本机编辑保留，提前天数校验不变', () => {
  const shared = buildDeadlineEditPayload({ ...base, sourceKind: 'shared' }, form);
  assert.equal('eventDate' in shared, false);
  assert.equal('eventTime' in shared, false);
  assert.deepEqual(shared.remindBeforeDays, [7, 1]);
  const local = buildDeadlineEditPayload(base, form);
  assert.equal(local.eventDate, '2027-01-01');
  assert.equal(local.eventTime, '10:00');
  assert.throws(() => buildDeadlineEditPayload(base, { ...form, remindBeforeDays: '0、7' }), /提前提醒天数/);
  assert.throws(() => buildDeadlineEditPayload(base, { ...form, remindBeforeDays: 'abc' }), /提前提醒天数/);
  assert.throws(() => buildDeadlineEditPayload(base, { ...form, remindBeforeDays: '366' }), /提前提醒天数/);
});
