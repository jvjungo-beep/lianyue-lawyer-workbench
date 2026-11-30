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

test('routes hearing preparation with dates to the assistant and leaves scheduling in the deadline workflow', () => {
  for (const command of [
    '帮我准备下周三上午九点开庭，列出争议焦点和补证清单',
    '明天下午开庭，帮我准备一下',
    '按这份答辩状拟一份发问提纲',
    '按庭前底稿补三个给委托人的问题'
  ]) {
    const route = routeCaseCommand(command);
    assert.equal(route.kind, 'assistant');
    assert.equal(route.skillId, 'hearing-preparation');
  }
  assert.equal(routeCaseCommand('登记明天上午九点开庭').kind, 'deadline');
  assert.equal(routeCaseCommand('庭期改到下周三，庭前准备后面再做').kind, 'deadline');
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

test('parses next weekday on Monday to the following week instead of current week', () => {
  const monday = new Date('2026-11-30T08:00:00');
  const nextWed = parseDeadlineByRules('下周三上午九点开庭', monday);
  assert.equal(nextWed.length, 1);
  assert.equal(nextWed[0].eventDate, '2026-12-09');
  assert.equal(nextWed[0].eventTime, '09:00');

  const thisWed = parseDeadlineByRules('本周三下午三点半开庭', monday);
  assert.equal(thisWed.length, 1);
  assert.equal(thisWed[0].eventDate, '2026-12-02');
  assert.equal(thisWed[0].eventTime, '15:30');
});

test('parses month-day without explicit year and rolls past dates to next year', () => {
  const base = new Date('2026-11-28T08:00:00');
  const dec = parseDeadlineByRules('12月18日前提交代理词', base);
  assert.equal(dec.length, 1);
  assert.equal(dec[0].eventDate, '2026-12-18');

  const jan = parseDeadlineByRules('1月5日上午10点开庭', base);
  assert.equal(jan.length, 1);
  assert.equal(jan[0].eventDate, '2027-01-05');
  assert.equal(jan[0].eventTime, '10:00');
});

test('does not hijack analytical questions about hearings, evidence burden, or opponent lists', () => {
  assert.deepEqual(
    { kind: routeCaseCommand('开庭笔录里对方承认了什么').kind, skillId: routeCaseCommand('开庭笔录里对方承认了什么').skillId },
    { kind: 'assistant', skillId: 'case-qa' }
  );
  assert.equal(routeCaseCommand('帮我分析本案的举证责任分配').kind, 'assistant');
  assert.equal(routeCaseCommand('审查对方提交的证据目录有哪些漏洞').kind, 'assistant');
  const readRoute = routeCaseCommand('这份开庭传票有哪些形式瑕疵');
  assert.equal(readRoute.kind, 'assistant');
  assert.equal(readRoute.skillId, 'doc-deep-read');
});

test('missing dates never produce a persistable candidate', () => {
  assert.deepEqual(parseDeadlineByRules('记得提交代理词'), []);
});
