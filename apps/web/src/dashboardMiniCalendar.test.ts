import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { CaseLogEntry, DashboardData, DeadlineRecord } from '@litigation/shared';
import { DashboardMiniCalendar } from './components/DashboardMiniCalendar';
import {
  buildScheduleMonthCells,
  getDashboardScheduleItems,
  groupCriticalScheduleItems,
  shiftScheduleMonth,
  toScheduleIsoDate
} from './scheduleCalendar';
import { isConfirmedHearingScheduleItem, isPreservationExpiryScheduleItem } from './dashboardReview';
import { projectSchedule } from './scheduleProjection';
import { api } from './api';

function deadline(patch: Partial<DeadlineRecord>): DeadlineRecord {
  return {
    id: 'deadline-1', caseId: 'case-1', eventType: '其他', title: '普通提醒',
    eventDate: '2026-12-22', status: 'pending', createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z', ...patch
  };
}

function log(patch: Partial<CaseLogEntry> = {}): CaseLogEntry {
  return {
    id: 'log-1', caseId: 'case-1', caseName: '某合同纠纷', date: '2026-12-22',
    content: '核对开庭材料并联系承办法官', source: 'manual', authorId: 'lawyer-1',
    authorName: '张律师', createdAt: '2026-12-22T08:00:00Z', ...patch
  };
}

function renderCalendar(options: {
  selectedDate?: string | null;
  items?: DeadlineRecord[];
  logs?: CaseLogEntry[];
  logsLoading?: boolean;
  logsError?: string;
  sourceNotice?: string;
  standaloneTodos?: any[];
  sources?: any;
} = {}) {
  const caseMap = new Map([['case-1', '某合同纠纷'], ['case-2', '乙案'], ['case-3', '丙案']]);
  const projection = projectSchedule({
    deadlines: options.items || [], standaloneTodos: options.standaloneTodos || [], teamTodos: [], members: [], caseMap, today: '2026-12-23'
  });
  return renderToStaticMarkup(React.createElement(DashboardMiniCalendar, {
    monthAnchor: new Date(2026, 11, 1), today: '2026-12-23',
    selectedDate: options.selectedDate ?? null,
    itemsByDate: projection.byDate, undatedItems: projection.undated,
    sourceNotice: options.sourceNotice || '',
    sources: options.sources,
    onOpenStandalone: () => {},
    caseMap,
    logs: options.logs || [], logsLoading: options.logsLoading || false,
    logsError: options.logsError || '', onMonthChange: () => {}, onSelectDate: () => {},
    onBack: () => {}, onEnterCase: () => {}
  }));
}

test('月格周一起始、补齐整周并支持跨年与闰年', () => {
  const december = buildScheduleMonthCells(new Date(2026, 11, 1));
  assert.equal(december.length, 35);
  assert.deepEqual(december[0], null);
  assert.deepEqual(december[1], { iso: '2026-12-01', dayNum: 1 });
  assert.deepEqual(december.filter(Boolean).at(-1), { iso: '2026-12-31', dayNum: 31 });
  assert.equal(december.filter(Boolean).length, 31);

  const february2027 = buildScheduleMonthCells(new Date(2027, 1, 1));
  assert.equal(february2027.length, 28, '2027-02-01 恰好周一开始，共四周');
  assert.equal(february2027.filter(Boolean).length, 28);
  const leapFebruary = buildScheduleMonthCells(new Date(2024, 1, 1));
  assert.equal(leapFebruary.filter(Boolean).length, 29);
  assert.equal(toScheduleIsoDate(shiftScheduleMonth(new Date(2026, 11, 1), 1)), '2027-01-01');
  assert.equal(toScheduleIsoDate(shiftScheduleMonth(new Date(2027, 0, 1), -1)), '2026-12-01');
});

test('仅 pending 开庭和明确保全到期进入月历，历史与远未来均保留', () => {
  const items = [
    deadline({ id: 'hearing-today', eventType: '开庭', title: '开庭审理', eventDate: '2026-12-23' }),
    deadline({ id: 'hearing-past', eventType: '听证', title: '听证', eventDate: '2026-11-30' }),
    deadline({ id: 'preservation-future', eventType: '保全到期', title: '财产保全到期', eventDate: '2027-03-01' }),
    deadline({ id: 'preservation-title', title: '续封后的房产查封到期', eventDate: '2026-12-24' }),
    deadline({ id: 'ordinary', title: '提交保全申请' }),
    deadline({ id: 'prepare', eventType: '保全', title: '准备续封材料' }),
    deadline({ id: 'renewal-work', eventType: '查封续期', title: '办理续封' }),
    deadline({ id: 'hearing-prepare', eventType: '开庭', title: '准备开庭材料' }),
    deadline({ id: 'hearing-check', eventType: '其他', title: '联系书记员核对开庭时间' }),
    deadline({ id: 'court-doc', eventType: '法院文书', title: '处理法院文书：开庭传票' }),
    deadline({ id: 'done', eventType: '开庭', title: '已办结庭审', status: 'done' }),
    deadline({ id: 'cancelled', eventType: '保全到期', title: '已取消期限', status: 'cancelled' })
  ];
  const grouped = groupCriticalScheduleItems(items);
  assert.deepEqual([...grouped.keys()].sort(), ['2026-11-30', '2026-12-23', '2026-12-24', '2027-03-01']);
  assert.equal(grouped.get('2026-12-23')?.[0].id, 'hearing-today');
  assert.equal(isPreservationExpiryScheduleItem(deadline({ eventType: '查封续期', title: '办理续封' })), false);
  assert.equal(isPreservationExpiryScheduleItem(deadline({ eventType: '查封续期', title: '房产查封到期' })), true);
  assert.equal(isPreservationExpiryScheduleItem(deadline({ eventType: '保全', title: '提交保全申请' })), false);
  assert.equal(isConfirmedHearingScheduleItem(deadline({ eventType: '开庭', title: '开庭审理' })), true);
  assert.equal(isConfirmedHearingScheduleItem(deadline({ eventType: '开庭', title: '准备开庭材料' })), false);
  assert.equal(isConfirmedHearingScheduleItem(deadline({ title: '联系书记员核对开庭时间' })), false);
});

test('月历只合并 overdueItems 与 upcomingDeadlines，不重复拼接 hearingSchedule', () => {
  const past = deadline({ id: 'past', eventType: '开庭', eventDate: '2026-11-30' });
  const future = deadline({ id: 'future', eventType: '保全到期', title: '保全到期', eventDate: '2027-03-01' });
  const data = {
    overdueItems: [past], upcomingDeadlines: [future], hearingSchedule: [future]
  } as DashboardData;
  assert.deepEqual(getDashboardScheduleItems(data).map((item) => item.id), ['past', 'future']);
});

test('03-A 同日三场庭期月格显示两条并提示另有 1 项，点击后全数展开', () => {
  const items = [
    deadline({ id: 'hearing-1', caseId: 'case-1', eventType: '开庭', title: '甲案开庭', eventTime: '09:00' }),
    deadline({ id: 'hearing-2', caseId: 'case-2', eventType: '开庭', title: '乙案开庭', eventTime: '10:00' }),
    deadline({ id: 'hearing-3', caseId: 'case-3', eventType: '开庭', title: '丙案开庭', eventTime: '14:30' })
  ];
  const html = renderCalendar({ items });
  const day22 = html.match(/<button[^>]*data-schedule-date="2026-12-22"[\s\S]*?<\/button>/)?.[0] || '';
  assert.match(day22, /09:00 开庭 甲案开庭/);
  assert.match(day22, /10:00 开庭 乙案开庭/);
  assert.doesNotMatch(day22, /丙案开庭/, '第三条不挤进月格');
  assert.match(day22, /另有 1 项/);
  assert.match(day22, /3 项安排，另有 1 项/);
  assert.match(day22, /<button/, '日期格是原生按钮，键盘回车即可展开');

  const expanded = renderCalendar({ items, selectedDate: '2026-12-22' });
  assert.match(expanded, /甲案开庭/);
  assert.match(expanded, /乙案开庭/);
  assert.match(expanded, /丙案开庭/);
  assert.match(expanded, /3 项安排/);
  assert.match(html, /aria-label="上月"/);
  assert.match(html, /aria-label="下月"/);
});

test('点击后的 SSR 当天视图同时显示关键事项和真实工作日志，并提供返回', () => {
  const html = renderCalendar({
    selectedDate: '2026-12-22',
    items: [deadline({ id: 'hearing', eventType: '开庭', title: '开庭审理', eventTime: '09:30', place: '第二法庭' })],
    logs: [log()]
  });
  assert.match(html, /返回月历/);
  assert.match(html, /12月22日/);
  assert.match(html, /开庭审理/);
  assert.match(html, /第二法庭/);
  assert.match(html, /核对开庭材料并联系承办法官/);
  assert.match(html, /张律师/);
  assert.match(html, /aria-label="打开事项：开庭 开庭审理"/);
  assert.match(html, /aria-label="打开日志所属案件：某合同纠纷"/);
  assert.doesNotMatch(html, /data-schedule-date=/, '当天视图不继续渲染月历格子');
});

test('当天空状态与日志读取错误均如实展示', () => {
  const empty = renderCalendar({ selectedDate: '2026-12-22' });
  assert.match(empty, /当天没有待办理的待办、庭期或团队任务/);
  assert.match(empty, /当天暂无已登记工作日志/);
  const gap = renderCalendar({ selectedDate: '2026-12-22', sourceNotice: '缺少「团队任务」来源' });
  assert.match(gap, /缺少「团队任务」来源/);
  assert.match(gap, /暂无法确认当天是否还有其他安排/);
  assert.doesNotMatch(gap, /当天没有待办理的待办、庭期或团队任务/);
  const failed = renderCalendar({ selectedDate: '2026-12-22', logsError: '当日日志读取失败：模拟错误' });
  assert.match(failed, /role="alert"/);
  assert.match(failed, /模拟错误/);
});

test('日志前端 API 无参保持今天，有日期时只追加编码后的 date 参数', async () => {
  const originalFetch = globalThis.fetch;
  const urls: string[] = [];
  globalThis.fetch = async (input) => {
    urls.push(String(input));
    return Response.json({ logs: [], pending: [] });
  };
  try {
    await api.getDailyCaseLogs();
    await api.getDailyCaseLogs('2026-12-22');
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.deepEqual(urls, ['/api/case-logs/daily', '/api/case-logs/daily?date=2026-12-22']);
});

test('迷你月历未立项按钮可打开操作详情，初读计数不误报为零', () => {
  const html = renderCalendar({
    selectedDate: '2026-12-29',
    standaloneTodos: [{ id: 'standalone-click', title: '独立未立项测试', eventDate: '2026-12-29', eventTime: '09:00', status: 'pending', source: 'manual', createdAt: 't', updatedAt: 'v1' }]
  });
  const button = (html.match(/<button[^>]*aria-label="打开事项：未立项 独立未立项测试"[\s\S]*?<\/button>/) || [])[0] || '';
  assert.ok(button);
  assert.doesNotMatch(button, /disabled=""/);
  assert.match(html, /未立项/);
  const loading = renderCalendar({ selectedDate: '2026-12-29', sources: {
    local: { state: 'loading' }, shared: { state: 'loading' }, standalone: { state: 'loading' }, team: { state: 'loading' }
  } });
  assert.match(loading, /— 项安排/);
  assert.match(loading, /正在读取日程/);
  assert.doesNotMatch(loading, /当天没有安排/);
});
