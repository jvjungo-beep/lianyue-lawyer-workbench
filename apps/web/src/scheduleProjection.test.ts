import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { DeadlineRecord, TeamPerson, TeamTodoItem } from '@litigation/shared';
import {
  WORKBENCH_BUSINESS_TIME_ZONE,
  businessDateOf,
  businessTimeOf,
  getSameDayGroups,
  getTimeOverlapGroups,
  projectSchedule,
  splitCellEntries
} from './scheduleProjection';

function deadline(patch: Partial<DeadlineRecord>): DeadlineRecord {
  return {
    id: 'dl-1', caseId: 'case-a', eventType: '其他', title: '普通待办',
    eventDate: '2026-12-26', status: 'pending', createdAt: '2026-12-20T00:00:00Z',
    updatedAt: '2026-12-20T00:00:00Z', ...patch
  };
}

function todo(patch: Partial<TeamTodoItem>): TeamTodoItem {
  return {
    todoId: 'todo-1', content: '整理证据目录', recordedBy: 'person-a', assignee: 'person-a',
    status: 'pending', active: true, createdAt: '2026-12-20T00:00:00Z', events: [],
    source: 'workbench', operationId: 'op-1', ...patch
  };
}

const members: TeamPerson[] = [
  { personKey: 'person-a', memberUuid: 'uuid-a', name: '张律师', available: true, workLogFolder: 'x' },
  { personKey: 'person-b', memberUuid: 'uuid-b', name: '李律师', available: true, workLogFolder: 'x' },
  // 两个同名不同稳定身份的成员：不得串人。
  { personKey: 'person-c1', memberUuid: 'uuid-c1', name: '王律师', available: true, workLogFolder: 'x' },
  { personKey: 'person-c2', memberUuid: 'uuid-c2', name: '王律师', available: true, workLogFolder: 'x' }
];

const caseMap = new Map([['case-a', '甲案'], ['case-b', '乙案'], ['case-c', '丙案']]);

test('03-B 同日庭期、团队任务、无日期、无时刻与同名成员逐项按稳定 ID 保留', () => {
  const deadlines = [
    deadline({ id: 'h-a', caseId: 'case-a', eventType: '开庭', title: '甲案开庭', eventTime: '09:00' }),
    deadline({ id: 'h-b', caseId: 'case-b', eventType: '开庭', title: '乙案开庭', eventTime: '10:00' }),
    deadline({ id: 'h-c', caseId: 'case-c', eventType: '开庭', title: '丙案开庭', eventTime: '14:30' }),
    deadline({ id: 'h-untimed', caseId: 'case-a', eventType: '开庭', title: '时间未定开庭' }),
    deadline({ id: 'dl-dup-title', caseId: 'case-b', title: '甲案开庭', eventTime: '09:00', owner: '张律师' }),
    deadline({ id: 'dl-no-owner', caseId: 'case-c', title: '无承办人事项' }),
    deadline({ id: 'dl-same-name', caseId: 'case-a', title: '同名成员事项', owner: '王律师' }),
    deadline({ id: 'dl-unknown-owner', caseId: 'case-a', title: '未知承办人事项', owner: '赵律师' }),
    deadline({ id: 'dl-no-date', caseId: 'case-a', title: '日期待核实事项', eventDate: '' })
  ];
  const todos = [
    todo({ todoId: 'tt-a', content: '甲案团队任务', assignee: 'person-a', dueAt: '2026-12-26' }),
    todo({ todoId: 'tt-b', content: '乙案团队任务', assignee: 'person-b', dueAt: '2026-12-26' }),
    todo({ todoId: 'tt-c1', content: '王律师任务一', assignee: 'person-c1', dueAt: '2026-12-26' }),
    todo({ todoId: 'tt-c2', content: '王律师任务二', assignee: 'person-c2', dueAt: '2026-12-26' }),
    todo({ todoId: 'tt-none', content: '未分配任务', assignee: '' }),
    todo({ todoId: 'tt-unknown', content: '未知成员任务', assignee: 'person-zzz' })
  ];
  const projection = projectSchedule({ deadlines, teamTodos: todos, members, caseMap, today: '2026-12-26' });
  // 按来源+稳定 ID：同标题不合并，全部保留。
  const ids = projection.entries.map((entry) => entry.id).sort();
  assert.deepEqual(ids, [
    'deadline:dl-dup-title', 'deadline:dl-no-date', 'deadline:dl-no-owner', 'deadline:dl-same-name',
    'deadline:dl-unknown-owner', 'deadline:h-a', 'deadline:h-b', 'deadline:h-c', 'deadline:h-untimed',
    'team:tt-a', 'team:tt-b', 'team:tt-c1', 'team:tt-c2', 'team:tt-none', 'team:tt-unknown'
  ]);

  const day = projection.byDate.get('2026-12-26') || [];
  assert.equal(day.length, 12, '有日期的全部保留在同一天（无日期两项另列）');
  // 排序：日期、时刻（无时刻在最后）、类型、稳定 ID。
  assert.deepEqual(
    day.map((entry) => `${entry.time || '无'}:${entry.id}`),
    [
      '09:00:deadline:dl-dup-title',
      '09:00:deadline:h-a',
      '10:00:deadline:h-b',
      '14:30:deadline:h-c',
      '无:deadline:h-untimed',
      '无:deadline:dl-no-owner',
      '无:deadline:dl-same-name',
      '无:deadline:dl-unknown-owner',
      '无:team:tt-a',
      '无:team:tt-b',
      '无:team:tt-c1',
      '无:team:tt-c2'
    ]
  );
  // 无时刻归入「时间待定」，无日期归入「日期待核实」。
  assert.equal(day.filter((entry) => entry.time === null).length, 8);
  assert.deepEqual(projection.undated.map((entry) => entry.id), [
    'deadline:dl-no-date', 'team:tt-none', 'team:tt-unknown'
  ]);
  assert.equal(projection.undated[0].needsReview, true);

  // 成员匹配：稳定 ID 精确归人；同名歧义与未知都进待核对，不按包含关系串人。
  const byId = new Map(projection.entries.map((entry) => [entry.id, entry]));
  assert.equal(byId.get('deadline:dl-dup-title')?.ownerKey, 'member:uuid-a');
  assert.equal(byId.get('team:tt-c1')?.ownerKey, 'member:uuid-c1');
  assert.equal(byId.get('team:tt-c2')?.ownerKey, 'member:uuid-c2');
  assert.notEqual(byId.get('team:tt-c1')?.ownerKey, byId.get('team:tt-c2')?.ownerKey);
  assert.equal(byId.get('deadline:dl-same-name')?.ownerState, 'ambiguous');
  assert.equal(byId.get('deadline:dl-same-name')?.ownerKey, 'needs_review');
  assert.equal(byId.get('deadline:dl-unknown-owner')?.ownerState, 'unmatched');
  assert.equal(byId.get('deadline:dl-unknown-owner')?.ownerKey, 'needs_review');
  assert.equal(byId.get('deadline:dl-no-owner')?.ownerState, 'unassigned');
  assert.equal(byId.get('deadline:dl-no-owner')?.ownerKey, 'unassigned');
  assert.equal(byId.get('team:tt-none')?.ownerKey, 'unassigned');
  assert.equal(byId.get('team:tt-unknown')?.ownerKey, 'needs_review');

  // 隐藏数 = 总数 - 可见数。
  const { visible, remaining } = splitCellEntries(day, 2);
  assert.equal(visible.length, 2);
  assert.equal(remaining, day.length - visible.length);

  // 同日多场与已知时间相同分别提示。
  const sameDay = getSameDayGroups(projection);
  assert.equal(sameDay[0].date, '2026-12-26');
  const overlaps = getTimeOverlapGroups(projection);
  assert.deepEqual(overlaps.map((group) => `${group.date} ${group.time} ${group.entries.length}`), ['2026-12-26 09:00 2']);
});

test('03-C 纯日期不移日，带时区时刻按业务时区归日；来源失败给出缺口提示', () => {
  // 跨午夜示例：UTC 2026-12-26T17:30:00Z = 北京时间 2026-12-27 01:30。
  assert.equal(businessDateOf('2026-12-26'), '2026-12-26');
  assert.equal(businessDateOf('2026-02-30'), null);
  assert.equal(businessDateOf('2026-12-26T17:30:00Z'), '2026-12-27');
  assert.equal(businessTimeOf('2026-12-26T17:30:00Z'), '01:30');
  assert.equal(businessTimeOf('2026-12-26'), null);
  assert.equal(businessDateOf('2026-12-26T23:30:00-05:00'), '2026-12-27');
  assert.equal(WORKBENCH_BUSINESS_TIME_ZONE, 'Asia/Shanghai');

  const projection = projectSchedule({
    deadlines: [
      deadline({ id: 'pure-date', eventType: '开庭', title: '纯日期开庭', eventDate: '2026-12-26' }),
      deadline({ id: 'instant', title: '带时区事项', eventDate: '2026-12-26T17:30:00Z' })
    ],
    teamTodos: [
      todo({ todoId: 'tt-cross', content: '跨午夜任务', dueAt: '2026-12-26T17:30:00Z' }),
      todo({ todoId: 'tt-pure', content: '纯日期任务', dueAt: '2026-12-26' })
    ],
    members,
    caseMap,
    today: '2026-12-26'
  });
  assert.deepEqual((projection.byDate.get('2026-12-26') || []).map((entry) => entry.id), [
    'deadline:pure-date', 'team:tt-pure'
  ]);
  assert.deepEqual((projection.byDate.get('2026-12-27') || []).map((entry) => `${entry.id}@${entry.time}`), [
    'deadline:instant@01:30', 'team:tt-cross@01:30'
  ]);

  const failed = projectSchedule({
    deadlines: [],
    teamTodos: [todo({ todoId: 'tt-1', dueAt: '2026-12-26' })],
    members,
    caseMap,
    today: '2026-12-26',
    deadlineStatus: { ok: false, error: '网络中断', updatedAt: '2026-12-25T10:00:00.000Z' },
    teamStatus: { ok: true }
  });
  assert.equal(failed.hasGap, true);
  assert.match(failed.gapNotices.join('；'), /缺少「开庭、待办」来源/);
  assert.match(failed.gapNotices.join('；'), /网络中断/);
  assert.match(failed.gapNotices.join('；'), /最后更新 2026-12-25T10:00:00.000Z/);
  // 团队来源仍可用：已有事项继续显示，不因另一来源失败而清空。
  assert.equal(failed.entries.length, 1);

  const recovered = projectSchedule({
    deadlines: [deadline({ id: 'pure-date' })],
    teamTodos: [todo({ todoId: 'tt-1', dueAt: '2026-12-26' })],
    members,
    caseMap,
    today: '2026-12-26',
    deadlineStatus: { ok: true },
    teamStatus: { ok: true }
  });
  assert.equal(recovered.hasGap, false);
  assert.equal(recovered.entries.length, 2, '恢复后无漏项、无重复');
});

test('首页、周视图与月视图共用同一统一投影，月格可展开且不再截断三场庭期', () => {
  const home = fs.readFileSync(new URL('./components/TodayDashboard.tsx', import.meta.url), 'utf8');
  const schedulePage = fs.readFileSync(new URL('./components/TeamSchedulePage.tsx', import.meta.url), 'utf8');
  assert.match(home, /projectSchedule\(/);
  assert.match(schedulePage, /projectSchedule\(/);
  assert.match(home, /itemsByDate=\{schedule\.byDate\}/);
  assert.match(schedulePage, /scheduleProjection\.byDate\.get\(iso\)/);
  assert.match(schedulePage, /另有 \{remaining\} 项/);
  assert.match(schedulePage, /splitCellEntries\(cell\.entries, 2\)/);
  assert.match(schedulePage, /日期待核实/);
  assert.match(schedulePage, /时间待定/);
  assert.doesNotMatch(schedulePage, /cell\.deadlines\.slice\(0, 2\)/);
  assert.doesNotMatch(schedulePage, /col\.name\.includes\(d\.owner\)/);
  // 首页摘要明确剩余数。
  assert.match(home, /摘要显示前/);
  assert.match(home, /另有/);
  // 存在来源缺口时不宣称“今天没有安排”。
  assert.match(home, /不能据此认定“今天没有安排”/);
});

test('P1-06 无时区 ISO 时间按业务时区（Asia/Shanghai）解析，不受宿主时区影响', () => {
  assert.equal(businessDateOf('2026-12-26T23:30:00'), '2026-12-26');
  assert.equal(businessTimeOf('2026-12-26T23:30:00'), '23:30');
  assert.equal(businessDateOf('2026-12-26T23:30:00+08:00'), '2026-12-26');
  assert.equal(businessTimeOf('2026-12-26T15:30:00Z'), '23:30');
});

test('06 未立项进入统一日历，跨源同日同刻分别计数且完成项消失', () => {
  const projection = projectSchedule({
    deadlines: [deadline({ id: 'local-9', eventDate: '2026-12-29', eventTime: '09:00' })],
    teamTodos: [todo({ todoId: 'team-cross', dueAt: '2026-12-28T16:30:00Z' })],
    standaloneTodos: [
      { id: 'standalone-9', title: '未立项 09:00', eventDate: '2026-12-29', eventTime: '09:00', status: 'pending', source: 'manual', createdAt: 't', updatedAt: 'v1' },
      { id: 'standalone-date', title: '未立项仅日期', eventDate: '2026-12-29', status: 'pending', source: 'manual', createdAt: 't', updatedAt: 'v1' },
      { id: 'standalone-done', title: '已办不显示', eventDate: '2026-12-29', status: 'done', source: 'manual', createdAt: 't', updatedAt: 'v1' }
    ],
    members: [], caseMap: new Map(), today: '2026-12-29'
  });
  assert.deepEqual((projection.byDate.get('2026-12-29') || []).map((entry) => entry.id), [
    'team:team-cross', 'deadline:local-9', 'standalone:standalone-9', 'standalone:standalone-date'
  ]);
  assert.equal(projection.entries.find((entry) => entry.id === 'standalone:standalone-9')?.kind, 'standalone_todo');
  assert.equal(getSameDayGroups(projection).length, 1);
  assert.equal(getTimeOverlapGroups(projection).length, 1);
});

test('同一来源同一稳定 ID 只投影一次，不同来源不去重', () => {
  const repeated = deadline({ id: 'same-local', eventDate: '2026-12-29', eventTime: '09:00' });
  const projection = projectSchedule({
    deadlines: [repeated, repeated],
    standaloneTodos: [{ id: 'same-local', title: '同 ID 未立项', eventDate: '2026-12-29', eventTime: '09:00', status: 'pending', source: 'manual', createdAt: 't', updatedAt: 'v1' }],
    teamTodos: [], members: [], caseMap: new Map(), today: '2026-12-29'
  });
  assert.deepEqual(projection.entries.map((entry) => entry.id), ['deadline:same-local', 'standalone:same-local']);
});
