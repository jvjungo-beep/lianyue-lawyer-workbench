import test from 'node:test';
import assert from 'node:assert/strict';
import { WECHAT_UNBOUND_PERSON_KEY, WECHAT_UNBOUND_PERSON_NAME } from '@litigation/shared';
import type { TeamPerson, TeamTodoConfig, TeamTodoEvent, TeamTodoEventType, TeamTodoItem, TeamTodoOverview } from '@litigation/shared';
import {
  applyTeamTodoMutation,
  collectTeamTodoHistory,
  filterTeamTodoHistory,
  getTeamTodoBaseStatusEventId,
  getTeamTodoDisplayStatus,
  getTeamTodoSourceLabel,
  getTeamTodoTakeoverBadgeLabel,
  groupTeamTodosByAssignee,
  hasTeamTodoDirectoryDegradation,
  reuseTeamTodoEventOperation,
  reuseTeamTodoEventRequest,
  reuseTeamTodoOperation,
  sameTeamTodoRootPath,
  setTeamTodoMemberFolderIncluded,
  TEAM_TODO_CONTENT_MAX_LENGTH,
  teamTodoCandidateFolders,
  teamTodoMemberName
} from './teamTodo';

const members: TeamPerson[] = [
  { personKey: 'p1', name: '张律师', workLogFolder: '/virtual/zhang', available: true },
  { personKey: 'p2', name: '李律师', workLogFolder: '/virtual/li', available: true }
];

function event(eventId: string, type: TeamTodoEventType, createdAt: string, content?: string): TeamTodoEvent {
  return { eventId, type, operator: 'p1', operationId: `op-${eventId}`, createdAt, content };
}

function todo(todoId: string, patch: Partial<TeamTodoItem> = {}): TeamTodoItem {
  return {
    todoId,
    content: `正文 ${todoId}`,
    recordedBy: 'p1',
    assignee: 'p1',
    status: 'pending',
    active: true,
    createdAt: '2026-12-01T08:00:00.000Z',
    events: [],
    source: 'workbench',
    operationId: `create-${todoId}`,
    ...patch
  };
}

function overview(activeItems: TeamTodoItem[], historyItems: TeamTodoItem[] = []): TeamTodoOverview {
  return {
    configured: true,
    members,
    activeItems,
    historyItems,
    issues: [],
    todoRoot: '/virtual/todos',
    workLogRoot: '/virtual/logs'
  };
}

test('当前待办按 assignee 分栏、按日期排序，并保留已离开目录的负责人', () => {
  const columns = groupTeamTodosByAssignee([
    todo('later', { assignee: 'p1', dueAt: '2026-12-03' }),
    todo('done', { assignee: 'p1', status: 'completed', active: false }),
    todo('first', { assignee: 'p1', dueAt: '2026-12-02' }),
    todo('orphan', { assignee: 'former', content: '历史成员的事项' })
  ], members);
  assert.deepEqual(columns.map((column) => column.personKey), ['p1', 'p2', 'former']);
  assert.deepEqual(columns[0].items.map((item) => item.todoId), ['first', 'later']);
  assert.equal(columns[1].items.length, 0);
  assert.equal(columns[2].name, 'former');
});

test('未绑定微信待办有独立可读分栏，不要求伪造团队成员', () => {
  const columns = groupTeamTodosByAssignee([
    todo('wechat-unbound', {
      recordedBy: WECHAT_UNBOUND_PERSON_KEY,
      assignee: WECHAT_UNBOUND_PERSON_KEY,
      source: 'wechat'
    })
  ], members);
  assert.equal(columns.at(-1)?.personKey, WECHAT_UNBOUND_PERSON_KEY);
  assert.equal(columns.at(-1)?.name, WECHAT_UNBOUND_PERSON_NAME);
  assert.equal(teamTodoMemberName(members, WECHAT_UNBOUND_PERSON_KEY), '微信发送人');
});

test('服务端冲突和本地 409 都只留历史并显示状态待核对，不回当前栏', () => {
  const serverConflict = todo('server', { status: 'conflict', active: false });
  const localConflict = todo('local');
  const completed = todo('completed', { status: 'completed', active: false });
  assert.equal(getTeamTodoDisplayStatus(serverConflict), 'conflict');
  assert.equal(getTeamTodoDisplayStatus(localConflict, new Set(['local'])), 'conflict');
  assert.deepEqual(groupTeamTodosByAssignee([serverConflict, localConflict, completed], members, new Set(['local', 'completed']))[0].items, []);
  const mutated = applyTeamTodoMutation(overview([todo('server')]), serverConflict);
  assert.equal(mutated.activeItems.length, 0);
  assert.equal(mutated.historyItems[0].status, 'conflict');
});

test('comment 只追加回复，不改变完成状态或状态事件基线', () => {
  const completed = todo('done', {
    status: 'completed',
    active: false,
    events: [event('status-1', 'completed', '2026-12-01T09:00:00.000Z'), event('comment-1', 'comment', '2026-12-01T10:00:00.000Z', '已复核')]
  });
  const reopened = todo('reopened', {
    events: [event('status-2', 'reopened', '2026-12-01T09:00:00.000Z'), event('comment-2', 'comment', '2026-12-01T10:00:00.000Z')]
  });
  assert.equal(getTeamTodoDisplayStatus(completed), 'completed');
  assert.equal(getTeamTodoBaseStatusEventId(completed), 'status-1');
  assert.equal(getTeamTodoDisplayStatus(reopened), 'reopened');
  assert.equal(getTeamTodoBaseStatusEventId(reopened), 'status-2');
});

test('reassigned 参与 base 链但不伪装成生命周期状态，后续恢复不会从旧完成事件分叉', () => {
  const reassignedAfterCompletion = todo('reassigned', {
    status: 'completed',
    active: false,
    assignee: 'p2',
    events: [
      event('done-before-assign', 'completed', '2026-12-01T09:00:00.000Z'),
      { ...event('assign-new-owner', 'reassigned', '2026-12-01T10:00:00.000Z'), assigneePersonKey: 'p2' },
      event('comment-after-assign', 'comment', '2026-12-01T11:00:00.000Z')
    ]
  });
  assert.equal(getTeamTodoBaseStatusEventId(reassignedAfterCompletion), 'assign-new-owner');
  assert.equal(getTeamTodoDisplayStatus(reassignedAfterCompletion), 'completed');

  const reassignedActive = todo('active-assigned', {
    assignee: 'p2',
    events: [{ ...event('assign-active', 'reassigned', '2026-12-01T10:00:00.000Z'), assigneePersonKey: 'p2' }]
  });
  assert.equal(getTeamTodoBaseStatusEventId(reassignedActive), 'assign-active');
  assert.equal(getTeamTodoDisplayStatus(reassignedActive), 'active');
});

test('历史筛选同时支持人员、正文和状态，并能搜索来源与案件快照', () => {
  const items = [
    todo('evidence', { content: '整理证据', assignee: 'p1', recordedBy: 'p2' }),
    todo('document', { content: '起草文书', assignee: 'p2', recordedBy: 'p1', status: 'completed', active: false }),
    todo('wechat', { content: '核对开庭', source: 'wechat', caseNameSnapshot: '某合同纠纷' })
  ];
  assert.deepEqual(filterTeamTodoHistory(items, { personKey: 'p2' }, members).map((item) => item.todoId), ['evidence', 'document']);
  assert.deepEqual(filterTeamTodoHistory(items, { query: '李律师' }, members).map((item) => item.todoId), ['evidence', 'document']);
  assert.deepEqual(filterTeamTodoHistory(items, { status: 'completed' }, members).map((item) => item.todoId), ['document']);
  assert.deepEqual(filterTeamTodoHistory(items, { query: '微信' }, members).map((item) => item.todoId), ['wechat']);
  assert.deepEqual(filterTeamTodoHistory(items, { query: '合同纠纷' }, members).map((item) => item.todoId), ['wechat']);
  assert.equal(getTeamTodoSourceLabel(items[2]), '微信');
});

test('历史归并同一 todoId 时采用最新事件快照，不按列表顺序误用旧记录', () => {
  const old = todo('same', { events: [event('old', 'completed', '2026-12-01T09:00:00.000Z')], status: 'completed', active: false });
  const latest = todo('same', { events: [...old.events, event('new', 'reopened', '2026-12-01T11:00:00.000Z')] });
  const result = collectTeamTodoHistory(overview([latest], [old]));
  assert.equal(result.length, 1);
  assert.equal(getTeamTodoDisplayStatus(result[0]), 'reopened');
});

test('只有应用服务端 completed 快照后才移出当前栏，reopened 快照会恢复', () => {
  const original = todo('one');
  const initial = overview([original]);
  const completed = todo('one', { status: 'completed', active: false, events: [event('done', 'completed', '2026-12-01T09:00:00.000Z')] });
  const afterComplete = applyTeamTodoMutation(initial, completed);
  assert.equal(afterComplete.activeItems.length, 0);
  assert.equal(afterComplete.historyItems[0].status, 'completed');
  assert.equal(initial.activeItems.length, 1, '原快照不得被原地修改');

  const reopened = todo('one', { events: [...completed.events, event('reopen', 'reopened', '2026-12-01T10:00:00.000Z')] });
  const afterReopen = applyTeamTodoMutation(afterComplete, reopened);
  assert.deepEqual(afterReopen.activeItems.map((item) => item.todoId), ['one']);
  assert.equal(getTeamTodoDisplayStatus(afterReopen.activeItems[0]), 'reopened');
});

test('创建表单同一会话复用 operationId，重新打开才生成新标识', () => {
  let generated = 0;
  const generate = () => `id-${++generated}`;
  const first = reuseTeamTodoOperation(null, 1, generate);
  const retry = reuseTeamTodoOperation(first, 1, generate);
  const reopenedForm = reuseTeamTodoOperation(retry, 2, generate);
  assert.equal(first.operationId, 'id-1');
  assert.strictEqual(retry, first);
  assert.equal(reopenedForm.operationId, 'id-2');
  assert.equal(generated, 2);
  assert.equal(reuseTeamTodoOperation({ formSession: 3, operationId: '  ' }, 3, generate).operationId, 'id-3');
});

test('同一事件动作失败重试复用 operationId，不同动作互不影响且不原地改映射', () => {
  const initial: Record<string, string> = {};
  const first = reuseTeamTodoEventOperation(initial, 'todo-1:completed', () => 'event-1');
  const retry = reuseTeamTodoEventOperation(first.operations, 'todo-1:completed', () => 'must-not-generate');
  const comment = reuseTeamTodoEventOperation(first.operations, 'todo-1:comment:进展', () => 'event-2');
  assert.equal(first.operationId, 'event-1');
  assert.equal(retry.operationId, 'event-1');
  assert.strictEqual(retry.operations, first.operations);
  assert.equal(comment.operationId, 'event-2');
  assert.deepEqual(initial, {});
  assert.deepEqual(comment.operations, { 'todo-1:completed': 'event-1', 'todo-1:comment:进展': 'event-2' });
});

test('事件网络重试复用完整原请求，不改 base、不换 operationId 也不会变成完成', () => {
  const first = reuseTeamTodoEventRequest({}, 'todo-1:reassign', () => ({
    type: 'reassigned', operatorPersonKey: 'p1', operationId: 'original-operation',
    assigneePersonKey: 'p2', baseStatusEventId: 'original-base'
  }));
  const retry = reuseTeamTodoEventRequest(first.requests, 'todo-1:reassign', () => ({
    type: 'completed', operatorPersonKey: 'p2', operationId: 'new-operation', baseStatusEventId: 'new-base'
  }));
  assert.strictEqual(retry.request, first.request);
  assert.strictEqual(retry.requests, first.requests);
  assert.deepEqual(retry.request, {
    type: 'reassigned', operatorPersonKey: 'p1', operationId: 'original-operation',
    assigneePersonKey: 'p2', baseStatusEventId: 'original-base'
  });
});

test('当前待办和历史更新时间都按 epoch 排序，带时区偏移不参与字典序误判', () => {
  const first = todo('epoch-first', { dueAt: '2027-01-01T09:00:00+08:00' });
  const second = todo('epoch-second', { dueAt: '2027-01-01T02:00:00Z' });
  const columns = groupTeamTodosByAssignee([second, first], members);
  assert.deepEqual(columns[0].items.map((item) => item.todoId), ['epoch-first', 'epoch-second']);

  const newer = todo('newer', { createdAt: '2026-12-01T02:00:00Z' });
  const older = todo('older', {
    createdAt: '2026-12-01T01:00:00Z',
    events: [event('offset-older', 'comment', '2026-12-01T09:30:00+08:00')]
  });
  assert.deepEqual(collectTeamTodoHistory(overview([], [older, newer])).map((item) => item.todoId), ['newer', 'older']);
});

test('目录 degraded 有独立标识，正文上限前后端统一为 4000', () => {
  assert.equal(TEAM_TODO_CONTENT_MAX_LENGTH, 4000);
  assert.equal(hasTeamTodoDirectoryDegradation(overview([])), false);
  assert.equal(hasTeamTodoDirectoryDegradation({
    ...overview([]), issues: [{ code: 'todo_root_unavailable', message: '模拟目录离线' }]
  }), true);
});

test('P1-06 共享别名不再取首个成员，显示待核对而非静默归人', () => {
  const shared: TeamPerson[] = [
    { personKey: 'p1', name: '张律师', aliases: ['张律'], workLogFolder: '/z', available: true },
    { personKey: 'p2', name: '张律师二', aliases: ['张律'], workLogFolder: '/l', available: true }
  ];
  assert.match(teamTodoMemberName(shared, '张律'), /同名待核对/);
  assert.equal(teamTodoMemberName(shared, 'p1'), '张律师');
  assert.equal(teamTodoMemberName(members, '李律师'), '李律师');
});

test('UX7 派活来源替代低价值“工作台”，接手徽标与冲突核对统一', () => {
  assert.equal(getTeamTodoSourceLabel(todo('workbench-src', { source: 'workbench' })), '派活');
  assert.equal(getTeamTodoTakeoverBadgeLabel(todo('pending-badge')), '待接手');
  assert.equal(getTeamTodoTakeoverBadgeLabel(todo('accepted-badge', {
    events: [{ eventId: 'e1', type: 'accepted', operator: 'p1', operationId: 'op1', createdAt: '2026-12-01T09:00:00.000Z' }]
  })), '已接手');
  assert.equal(getTeamTodoTakeoverBadgeLabel(todo('conflict-badge'), new Set(['conflict-badge'])), '待核对');
});


test('v0.189 成员文件夹勾选/恢复、候选合并与同目录提示辅助函数', () => {
  assert.deepEqual(setTeamTodoMemberFolderIncluded([], '模板', false), ['模板']);
  assert.deepEqual(setTeamTodoMemberFolderIncluded(['模板', '03案件库'], '模板', true), ['03案件库']);
  // NFC 归一化后去重，重复取消勾选不会产生重复项。
  assert.deepEqual(setTeamTodoMemberFolderIncluded(['Café'], 'Cafe\u0301', false), ['Café']);
  assert.deepEqual(setTeamTodoMemberFolderIncluded(['Cafe\u0301'], 'Café', false), ['Café']);
  assert.deepEqual(setTeamTodoMemberFolderIncluded(['模板'], '模板', true), []);

  const config: TeamTodoConfig = {
    todoRoot: '/virtual/root/',
    workLogRoot: '/virtual/root',
    excludedMemberFolders: ['待办事项'],
    currentOperatorPersonKey: null,
    wechatBindings: {},
    members: [{ personKey: 'p1', name: '张律师', workLogFolder: '/virtual/root/张律师', available: true }],
    memberFolderCandidates: [
      { name: '张律师', excluded: false, available: true, personKey: 'p1', memberName: '张律师' },
      { name: '待办事项', excluded: false, available: true }
    ]
  };
  const candidates = teamTodoCandidateFolders(config);
  assert.deepEqual(candidates.map((candidate) => [candidate.name, candidate.excluded]), [
    ['张律师', false],
    ['待办事项', true]
  ]);
  assert.equal(sameTeamTodoRootPath('/virtual/root', '/virtual/root/'), true);
  assert.equal(sameTeamTodoRootPath('C:\\logs\\', 'C:/logs'), true);
  assert.equal(sameTeamTodoRootPath('/virtual/logs', '/virtual/todos'), false);
  assert.equal(sameTeamTodoRootPath('', ''), false);

  // 排除后的成员不在分栏与成员候选中出现；历史待办仍保留其归属键。
  const excludedMembers: TeamPerson[] = members.filter((member) => member.personKey !== 'p2');
  const columns = groupTeamTodosByAssignee([todo('kept', { assignee: 'p1' }), todo('orphan', { assignee: 'p2' })], excludedMembers);
  assert.deepEqual(columns.map((column) => column.personKey), ['p1', 'p2']);
  assert.deepEqual(columns.find((column) => column.personKey === 'p1')?.items.map((item) => item.todoId), ['kept']);
  assert.equal(teamTodoMemberName(excludedMembers, 'p2'), 'p2');
});
