import test from 'node:test';
import assert from 'node:assert/strict';
import { parseDeadlineByRules, routeCaseCommand } from '../commandRouter.js';

test('routes evidence-list work to artifacts', () => {
  const route = routeCaseCommand('生成本案证据目录');
  assert.equal(route.kind, 'artifact');
  assert.equal(route.skillId, 'evidence-list');
});

test('routes time and procedural work to deadlines', () => {
  assert.equal(routeCaseCommand('下周三上午九点开庭').kind, 'deadline');
  assert.equal(routeCaseCommand('12月30日前提交上诉状').kind, 'deadline');
});

test('routes ordinary case work to the assistant with a business capability', () => {
  const route = routeCaseCommand('这份材料有哪些形式瑕疵');
  assert.equal(route.kind, 'assistant');
  assert.equal(route.skillId, 'doc-deep-read');
  assert.equal(routeCaseCommand('本案已付金额是多少').skillId, 'case-qa');
});

test('parses absolute dates and afternoon time without model access', () => {
  const drafts = parseDeadlineByRules('2026年12月18日下午3点在第二法庭开庭', new Date('2026-11-28T08:00:00'));
  assert.equal(drafts.length, 1);
  assert.equal(drafts[0].eventDate, '2026-12-18');
  assert.equal(drafts[0].eventTime, '15:00');
  assert.equal(drafts[0].eventType, '开庭');
  assert.equal(drafts[0].place, '第二法庭');
});

test('parses next weekday from a fixed local date', () => {
  const drafts = parseDeadlineByRules('下周三上午9点开庭', new Date('2026-11-28T08:00:00'));
  assert.equal(drafts[0].eventDate, '2026-12-02');
  assert.equal(drafts[0].eventTime, '09:00');
});

test('missing dates never produce a persistable candidate', () => {
  assert.deepEqual(parseDeadlineByRules('记得提交代理词'), []);
});
