import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type {
  AddTeamTodoEventInput,
  TeamTodoItem,
  TeamTodoOverview
} from '@litigation/shared';
import { TeamSchedulePage } from './components/TeamSchedulePage';
import * as teamTodoHelpers from './teamTodo';

interface OverviewGuard {
  beginRead(): number;
  invalidateReads(): void;
  isCurrent(token: number): boolean;
}

interface ScheduleErrorChannels {
  readError: string;
  operationError: string;
}

interface ScheduleFailedEvent {
  todo: TeamTodoItem;
  actionKey: string;
  draft: Pick<AddTeamTodoEventInput, 'type'> & Partial<Pick<AddTeamTodoEventInput, 'content' | 'assigneePersonKey'>>;
}

const scheduleHelpers = teamTodoHelpers as typeof teamTodoHelpers & {
  beginTeamScheduleBackgroundRead?: <T extends ScheduleErrorChannels>(state: T) => T;
  buildTeamTodoEventRequest?: (
    todo: TeamTodoItem,
    input: Pick<AddTeamTodoEventInput, 'type'> & Partial<Pick<AddTeamTodoEventInput, 'content' | 'assigneePersonKey'>>,
    operatorPersonKey: string,
    operationId: string
  ) => AddTeamTodoEventInput;
  getAvailableTeamTodoOperator?: (overview: TeamTodoOverview | null) => string;
  ACTING_COMPLETE_CONFIRM_MESSAGE?: string;
  isActingForOtherAssignee?: (todo: TeamTodoItem, operatorPersonKey: string) => boolean;
  getTeamTodoCompleteActionLabel?: (todo: TeamTodoItem, operatorPersonKey: string) => string;
  createTeamTodoOverviewGuard?: () => OverviewGuard;
};

const members = [
  { personKey: 'p1', name: '张律师', workLogFolder: '/virtual/zhang', available: true },
  { personKey: 'p2', name: '李律师', workLogFolder: '/virtual/li', available: false }
];

function makeTodo(patch: Partial<TeamTodoItem> = {}): TeamTodoItem {
  return {
    todoId: 'todo-1',
    content: '核对证据',
    recordedBy: 'p1',
    assignee: 'p1',
    status: 'pending',
    active: true,
    createdAt: '2026-12-21T08:00:00.000Z',
    events: [],
    source: 'workbench',
    operationId: 'create-todo-1',
    ...patch
  };
}

function makeOverview(patch: Partial<TeamTodoOverview> = {}): TeamTodoOverview {
  return {
    configured: true,
    members,
    activeItems: [makeTodo()],
    historyItems: [],
    issues: [],
    todoRoot: '/virtual/todos',
    workLogRoot: '/virtual/logs',
    currentOperator: members[0],
    ...patch
  };
}

function renderSchedule(
  initialTeamOverview: TeamTodoOverview,
  options: {
    initialErrorChannels?: ScheduleErrorChannels;
    initialFailedEvents?: Record<string, ScheduleFailedEvent>;
    sources?: any;
  } = {}
): string {
  return renderToStaticMarkup(React.createElement(TeamSchedulePage, {
    cases: [],
    dashboardData: null,
    loadingDashboard: false,
    initialTeamOverview,
    initialErrorChannels: options.initialErrorChannels,
    initialFailedEvents: options.initialFailedEvents,
    sources: options.sources,
    onBack: () => {},
    onEnterCase: () => {},
    onOpenTodoDocument: () => {},
    onOpenSyncModal: () => {},
    onOpenTeamTodosModal: () => {},
    onRefreshDashboard: async () => {}
  } as never));
}

function findButton(html: string, text: string): string {
  return (html.match(/<button[^>]*>[\s\S]*?<\/button>/g) || []).find((button) => button.includes(text)) || '';
}

test('排期非 comment 请求强制当前 base，初始状态显式 null，comment 不带状态基线', () => {
  const build = scheduleHelpers.buildTeamTodoEventRequest;
  assert.equal(typeof build, 'function', '应提供排期与待办面板共用的事件请求构建 helper');
  const initial = build!(makeTodo(), { type: 'completed' }, 'p1', 'operation-1');
  assert.deepEqual(initial, {
    type: 'completed',
    operatorPersonKey: 'p1',
    operationId: 'operation-1',
    content: undefined,
    assigneePersonKey: undefined,
    requireCurrentBase: true,
    baseStatusEventId: null,
    expectedStatusVersion: 0
  });
  const withBase = build!(makeTodo({
    events: [{ eventId: 'event-1', type: 'reassigned', operator: 'p1', operationId: 'event-op', createdAt: '2026-12-21T09:00:00.000Z' }]
  }), { type: 'reassigned', assigneePersonKey: 'p2' }, 'p1', 'operation-2');
  assert.equal(withBase.requireCurrentBase, true);
  assert.equal(withBase.baseStatusEventId, 'event-1');
  assert.equal(withBase.expectedStatusVersion, 1);
  const comment = build!(makeTodo(), { type: 'comment', content: '补充说明' }, 'p1', 'operation-3');
  assert.equal('requireCurrentBase' in comment, false);
  assert.equal('baseStatusEventId' in comment, false);
});

test('排期操作人只接受目录中明确可用的 currentOperator，不使用 members[0] 兜底', () => {
  const getOperator = scheduleHelpers.getAvailableTeamTodoOperator;
  assert.equal(typeof getOperator, 'function');
  assert.equal(getOperator!(makeOverview()), 'p1');
  assert.equal(getOperator!(makeOverview({ currentOperator: members[1] })), '');
  assert.equal(getOperator!(makeOverview({ currentOperator: undefined })), '');
  const html = renderSchedule(makeOverview({ currentOperator: members[1] }));
  const createButton = findButton(html, '新增任务');
  assert.match(createButton, /disabled=""/, 'currentOperator 不可用时不得回退到首位成员开放创建');
  assert.doesNotMatch(html, /draggable="true"/);
});

test('目录 degraded 时排期创建、办结与拖拽全部锁写并明确提示', () => {
  const html = renderSchedule(makeOverview({
    issues: [{ code: 'todo_root_unavailable', message: '模拟团队目录离线' }]
  }));
  const createButton = findButton(html, '新增任务');
  assert.match(createButton, /disabled=""/);
  const completeButton = findButton(html, '办结');
  assert.match(completeButton, /disabled=""/);
  assert.doesNotMatch(html, /draggable="true"/);
  assert.match(html, /团队目录不可用|离线快照/);
});

test('存在服务端或本地 conflict 时排期创建也整体锁写，不只隐藏冲突卡片', () => {
  const conflictTodo = makeTodo({ status: 'conflict', active: false });
  const html = renderSchedule(makeOverview({ activeItems: [], historyItems: [conflictTodo] }));
  const createButton = findButton(html, '新增任务');
  assert.match(createButton, /disabled=""/);
  assert.match(html, /状态待核对|冲突/);
});

test('后台轮询只清读取错误，绝不清掉操作错误或 failedEvents', () => {
  const beginRead = scheduleHelpers.beginTeamScheduleBackgroundRead;
  assert.equal(typeof beginRead, 'function');
  const failedEvents = {
    'todo-1': { todo: makeTodo(), actionKey: 'todo-1:completed', draft: { type: 'completed' } as const }
  };
  const before = {
    readError: '上一轮读取失败',
    operationError: '办结失败：网络中断',
    failedEvents
  };
  const after = beginRead!(before);
  assert.equal(after.readError, '');
  assert.equal(after.operationError, '办结失败：网络中断');
  assert.strictEqual(after.failedEvents, failedEvents);
});

test('轮询清空读取错误后，仅凭 failedEvents 仍显示可点击的原操作重试', () => {
  const failedEvents = {
    'todo-1': { todo: makeTodo(), actionKey: 'todo-1:completed', draft: { type: 'completed' } as const }
  };
  const html = renderSchedule(makeOverview(), {
    initialErrorChannels: { readError: '', operationError: '' },
    initialFailedEvents: failedEvents
  });
  const retry = html.match(/<button[^>]*>重试原操作：核对证据<\/button>/)?.[0] || '';
  assert.ok(retry, 'failedEvents 不能依赖 teamError 或 operationError 非空才显示');
  assert.doesNotMatch(retry, /disabled=""/);
});

test('mutation 使旧轮询失效，新读取仍保留独立代际', () => {
  const createGuard = scheduleHelpers.createTeamTodoOverviewGuard;
  assert.equal(typeof createGuard, 'function');
  const guard = createGuard!();
  const oldPoll = guard.beginRead();
  guard.invalidateReads();
  assert.equal(guard.isCurrent(oldPoll), false, '创建或事件 mutation 后，旧 overview 不得覆盖新快照');
  const authoritativeRefresh = guard.beginRead();
  assert.equal(guard.isCurrent(authoritativeRefresh), true);
  guard.invalidateReads();
  assert.equal(guard.isCurrent(authoritativeRefresh), false);
});

test('P1-06 人员视图消费统一投影并展示待分配/待核对案件事项，三视图共享缺口与无日期区', async () => {
  const fs = await import('node:fs');
  const page = fs.readFileSync(new URL('./components/TeamSchedulePage.tsx', import.meta.url), 'utf8');
  assert.match(page, /poolDeadlineEntries/);
  assert.match(page, /案件.*?待分配|归属待核实/s);
  assert.match(page, /entry\.overdue/);
  assert.match(page, /scheduleProjection\.gapNotices\.length > 0/);
  assert.match(page, /日期待核实（\{undatedEntries\.length\} 项/);
  const calendar = fs.readFileSync(new URL('./components/DashboardMiniCalendar.tsx', import.meta.url), 'utf8');
  assert.match(calendar, /max-h-20 overflow-y-auto/);
  const today = fs.readFileSync(new URL('./components/TodayDashboard.tsx', import.meta.url), 'utf8');
  assert.match(today, /businessDateOf\(new Date\(\)\.toISOString\(\)\)/);
});

test('UX1/UX6 排期卡展示待接手/已接手/待核对徽标、直接确认接手与明确关键节点口径', () => {
  const pendingHtml = renderSchedule(makeOverview());
  assert.match(pendingHtml, /data-takeover-badge="待接手"/);
  assert.match(pendingHtml, /确认接手/);
  assert.match(pendingHtml, /开庭与保全关键节点/);
  assert.match(pendingHtml, /团队任务见下方排期/);
  assert.match(pendingHtml, /改派/);
  assert.match(pendingHtml, /拖拽卡片或点击「改派」都可以重新分配负责人/);
  assert.doesNotMatch(pendingHtml, /Append-Only|不可变事件流/);

  const acceptedHtml = renderSchedule(makeOverview({
    activeItems: [makeTodo({
      events: [{ eventId: 'e-accept', type: 'accepted', operator: 'p1', createdAt: '2026-12-21T09:00:00.000Z', operationId: 'op-accept' }]
    })]
  }));
  assert.match(acceptedHtml, /data-takeover-badge="已接手"/);
  assert.doesNotMatch(acceptedHtml, /确认接手/);

  const conflictHtml = renderSchedule(makeOverview({
    activeItems: [],
    historyItems: [makeTodo({ status: 'conflict', active: false })]
  }));
  assert.match(conflictHtml, /待核对/);
});

test('UX2/UX4 非负责人显示代为办结并要求轻确认；显式改派弹窗与统一任务文案存在', () => {
  const availableMembers = [
    { personKey: 'p1', name: '张律师', workLogFolder: '/virtual/zhang', available: true },
    { personKey: 'p2', name: '李律师', workLogFolder: '/virtual/li', available: true }
  ];
  const actingHtml = renderSchedule(makeOverview({
    members: availableMembers,
    currentOperator: availableMembers[1],
    activeItems: [makeTodo({ assignee: 'p1' })]
  }));
  assert.match(actingHtml, /代为办结/);
  assert.doesNotMatch(actingHtml, /<button[^>]*>[\s\S]*?<Check[^>]*\/>办结[\s\S]*?<\/button>/);
  const page = fs.readFileSync(new URL('./components/TeamSchedulePage.tsx', import.meta.url), 'utf8');
  assert.match(page, /ACTING_COMPLETE_CONFIRM_MESSAGE/);
  assert.match(page, /window\.confirm\(message\)/);
  assert.match(page, /改派任务/);
  assert.match(page, /选择新负责人/);
  assert.match(page, /确认改派/);
  assert.match(page, /openReassign/);
  assert.match(page, /为他人分配|新增任务/);
  assert.match(page, /创建任务/);
  assert.equal(teamTodoHelpers.ACTING_COMPLETE_CONFIRM_MESSAGE, '你不是当前负责人，将代为办结该任务。');
  assert.equal(teamTodoHelpers.isActingForOtherAssignee!(makeTodo({ assignee: 'p1' }), 'p2'), true);
  assert.equal(teamTodoHelpers.isActingForOtherAssignee!(makeTodo({ assignee: 'p1' }), 'p1'), false);
  assert.equal(teamTodoHelpers.getTeamTodoCompleteActionLabel!(makeTodo({ assignee: 'p1' }), 'p2'), '代为办结');
  assert.equal(teamTodoHelpers.getTeamTodoCompleteActionLabel!(makeTodo({ assignee: 'p1' }), 'p1'), '完成待办');
});

test('v0.187 P2-4 待分配池中的未分配团队任务卡片提供显式改派按钮', () => {
  const html = renderSchedule(makeOverview({
    activeItems: [makeTodo({ todoId: 'unassigned-todo', assignee: '', content: '未分配任务' })]
  }));
  assert.match(html, /待分配 \/ 未立项/);
  const card = (html.match(/<article[^>]*>[\s\S]*?未分配任务[\s\S]*?<\/article>/g) || []).find((item) => item.includes('未分配任务')) || '';
  assert.ok(card, '未分配任务应出现在待分配池');
  const reassignButton = (card.match(/<button[^>]*>[\s\S]*?<\/button>/g) || []).find((button) => button.includes('改派')) || '';
  assert.match(reassignButton, />\s*改派\s*<\/button>/);
  assert.doesNotMatch(reassignButton, /disabled=""/);
});

test('排期详情后续团队刷新失败不会被初始 ready props 掩盖', () => {
  const readySources = {
    local: { state: 'ready' }, shared: { state: 'ready' }, standalone: { state: 'ready' }, team: { state: 'ready' }
  };
  const html = renderSchedule(makeOverview(), {
    initialErrorChannels: { readError: '团队 503', operationError: '' },
    sources: readySources
  });
  assert.match(html, /上次读取 .*，当前未更新/);
  assert.match(html, /团队 503/);
});
