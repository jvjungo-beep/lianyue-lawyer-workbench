import test from 'node:test';
import assert from 'node:assert/strict';
import { canAssertScheduleEmpty, scheduleEmptyMessage } from './scheduleSources';

test('只有全部适用来源成功且集合为空才能报空，200 含警告仍算缺口', () => {
  assert.equal(canAssertScheduleEmpty({ local: { state: 'ready' }, shared: { state: 'ready' }, standalone: { state: 'ready' }, team: { state: 'ready' } }, []), true);
  assert.equal(canAssertScheduleEmpty({ local: { state: 'ready' }, shared: { state: 'error' }, standalone: { state: 'ready' }, team: { state: 'ready' } }, []), false);
  assert.equal(canAssertScheduleEmpty({ local: { state: 'ready' }, shared: { state: 'not_configured' }, standalone: { state: 'ready' }, team: { state: 'not_configured' } }, []), true);
  assert.match(scheduleEmptyMessage({ local: { state: 'ready' }, shared: { state: 'error' }, standalone: { state: 'ready' }, team: { state: 'ready' } }, []), /来源不全/);
  assert.match(scheduleEmptyMessage({ local: { state: 'ready' }, shared: { state: 'not_configured' }, standalone: { state: 'ready' }, team: { state: 'not_configured' } }, [], true), /当前筛选/);
});
