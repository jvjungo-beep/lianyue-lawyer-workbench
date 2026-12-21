import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type {
  CaseLogEntry,
  CreateTeamTodoInput,
  TeamLogAction,
  TeamLogStatus,
  TeamTodoItem,
  TeamTodoOverview
} from '@litigation/shared';
import { TeamLogControls } from './components/TeamLogControls';
import * as caseLogHelpers from './caseLogTeam';
import * as teamTodoHelpers from './teamTodo';

interface CreateRequestRef {
  formSession: number;
  request: CreateTeamTodoInput;
}

interface WorkLogRootSelection {
  workLogRoot: string;
  memberFolders: string[];
  currentOperatorPersonKey: string;
}

const recoveryHelpers = teamTodoHelpers as typeof teamTodoHelpers & {
  reuseTeamTodoCreateRequest?: (
    current: CreateRequestRef | null,
    formSession: number,
    create: () => CreateTeamTodoInput
  ) => CreateRequestRef;
  canWriteTeamTodoEvent?: (
    overview: TeamTodoOverview,
    todo: TeamTodoItem,
    operatorPersonKey: string,
    localConflictIds?: ReadonlySet<string>
  ) => boolean;
  resolveTeamWorkLogRootSelection?: (
    current: WorkLogRootSelection,
    nextRoot: string,
    confirm: (message: string) => boolean
  ) => WorkLogRootSelection;
};

const logRecoveryHelpers = caseLogHelpers as typeof caseLogHelpers & {
  shouldRunTeamLogBackgroundRead?: (input: { hidden: boolean; busy: boolean; preview: boolean }) => boolean;
  runTeamLogActionWithScopeRecovery?: (
    caseId: string,
    scope: string | undefined,
    action: Omit<TeamLogAction, 'scope'> | undefined,
    request: (caseId: string, action?: TeamLogAction) => Promise<{
      logs: CaseLogEntry[];
      shared: string[];
      status: TeamLogStatus;
    }>
  ) => Promise<{
    logs: CaseLogEntry[];
    shared: string[];
    status: TeamLogStatus;
    scopeRecovered?: boolean;
  }>;
};

const members = [
  { personKey: 'p1', name: '张律师', workLogFolder: '/virtual/zhang', available: true },
  { personKey: 'p2', name: '李律师', workLogFolder: '/virtual/li', available: true }
];

const todo: TeamTodoItem = {
  todoId: 'todo-recovery',
  content: '原待办正文',
  recordedBy: 'p1',
  assignee: 'p1',
  status: 'pending',
  active: true,
  createdAt: '2026-12-21T08:00:00.000Z',
  events: [],
  source: 'workbench',
  operationId: 'create-recovery'
};

const overview: TeamTodoOverview = {
  configured: true,
  members,
  activeItems: [todo],
  historyItems: [],
  issues: [],
  todoRoot: '/virtual/todos',
  workLogRoot: '/virtual/logs',
  currentOperator: members[0]
};

const teamStatus: TeamLogStatus = {
  enabled: false,
  member: '张律师',
  scope: 'scope-before',
  root: '/private/team-log-root',
  pending: 0,
  published: 0,
  degraded: false,
  issues: [],
  unmapped: []
};

test('创建失败重试复用完整原请求，新表单会话才生成新 operationId', () => {
  const reuse = recoveryHelpers.reuseTeamTodoCreateRequest;
  assert.equal(typeof reuse, 'function');
  const original: CreateTeamTodoInput = {
    content: '第一次提交的正文',
    recordedByPersonKey: 'p1',
    assigneePersonKey: 'p2',
    operationId: 'operation-original',
    source: 'workbench'
  };
  const first = reuse!(null, 1, () => original);
  const retry = reuse!(first, 1, () => ({
    ...original,
    content: '失败后编辑过的新正文',
    operationId: 'operation-must-not-replace'
  }));
  assert.strictEqual(retry, first);
  assert.strictEqual(retry.request, original);
  assert.equal(retry.request.content, '第一次提交的正文');
  assert.equal(retry.request.operationId, 'operation-original');
  const nextSession = reuse!(retry, 2, () => ({ ...original, operationId: 'operation-next-session' }));
  assert.equal(nextSession.request.operationId, 'operation-next-session');
});

test('冲突与 degraded 对回复、办结和改派使用同一写保护', () => {
  const canWrite = recoveryHelpers.canWriteTeamTodoEvent;
  assert.equal(typeof canWrite, 'function');
  assert.equal(canWrite!(overview, todo, 'p1'), true);
  assert.equal(canWrite!(overview, todo, 'p1', new Set([todo.todoId])), false);
  assert.equal(canWrite!(overview, { ...todo, status: 'conflict', active: false }, 'p1'), false);
  assert.equal(canWrite!({
    ...overview,
    issues: [{ code: 'worklog_root_unavailable', message: '模拟目录离线' }]
  }, todo, 'p1'), false);
  assert.equal(canWrite!(overview, todo, ''), false);
});

test('scope 409 只重读无 scope 的权威状态，绝不用旧 scope 重试写操作', async () => {
  const run = logRecoveryHelpers.runTeamLogActionWithScopeRecovery;
  assert.equal(typeof run, 'function');
  const calls: Array<TeamLogAction | undefined> = [];
  const recoveredStatus = { ...teamStatus, scope: 'scope-authoritative' };
  const result = await run!('case-recovery', 'scope-before', { action: 'sync' }, async (_caseId, action) => {
    calls.push(action);
    if (action) throw { status: 409, message: '记录人、共享目录或案件已变化，请刷新' };
    return { logs: [], shared: ['local-shared-after-pause'], status: recoveredStatus };
  });
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0], { action: 'sync', scope: 'scope-before' });
  assert.equal(calls[1], undefined);
  assert.equal(result.status.scope, 'scope-authoritative');
  assert.equal(result.scopeRecovered, true, '调用方必须知道原写操作未执行，不能按成功清态');
  assert.deepEqual(result.shared, ['local-shared-after-pause']);
});

test('日志内容变化与案件已处理的 409 保留原错误，绝不补读伪装成功', async () => {
  const run = logRecoveryHelpers.runTeamLogActionWithScopeRecovery;
  assert.equal(typeof run, 'function');
  const scenarios: Array<{ message: string; action: Omit<TeamLogAction, 'scope'> }> = [
    { message: '日志内容已变化，请重新预览', action: { action: 'migrate', tokens: ['token-1'] } },
    { message: '该案件已处理或不在待核对列表', action: { action: 'link', portableCaseId: 'portable-1' } }
  ];
  for (const scenario of scenarios) {
    const original = { status: 409, message: scenario.message };
    const calls: Array<TeamLogAction | undefined> = [];
    await assert.rejects(
      run!('case-recovery', 'scope-current', scenario.action, async (_caseId, action) => {
        calls.push(action);
        if (action) throw original;
        return { logs: [], shared: [], status: { ...teamStatus, scope: 'scope-authoritative' } };
      }),
      (error) => error === original
    );
    assert.equal(calls.length, 1, scenario.message);
    assert.deepEqual(calls[0], { ...scenario.action, scope: 'scope-current' });
  }
});

test('本案未开启同步也能刷新，degraded 与 issues 明确标注离线快照', () => {
  const enabledFalse = renderToStaticMarkup(React.createElement(TeamLogControls, {
    caseId: 'case-recovery',
    revision: [],
    initialStatus: teamStatus,
    onRecords: () => {}
  }));
  assert.match(enabledFalse, /立即刷新/);

  const degraded = renderToStaticMarkup(React.createElement(TeamLogControls, {
    caseId: 'case-recovery',
    revision: [],
    initialStatus: {
      ...teamStatus,
      degraded: true,
      issues: ['模拟坚果云目录离线']
    },
    onRecords: () => {}
  }));
  assert.match(degraded, /离线快照/);
  assert.match(degraded, /模拟坚果云目录离线/);
  assert.match(degraded, /禁止|禁用|暂停/);
});

test('focus 遇到历史预览时跳过刷新，预览与 tokens 勾选完整保留', () => {
  const shouldRefresh = logRecoveryHelpers.shouldRunTeamLogBackgroundRead;
  assert.equal(typeof shouldRefresh, 'function');
  const selectedTokens = ['token-1', 'token-2'];
  let preview: string[] | null = ['历史日志正文'];
  let refreshCalls = 0;
  const onFocus = () => {
    if (!shouldRefresh!({ hidden: false, busy: false, preview: preview !== null })) return;
    refreshCalls += 1;
    selectedTokens.length = 0;
    preview = null;
  };
  onFocus();
  assert.equal(refreshCalls, 0);
  assert.deepEqual(selectedTokens, ['token-1', 'token-2']);
  assert.deepEqual(preview, ['历史日志正文']);
  assert.equal(shouldRefresh!({ hidden: false, busy: false, preview: false }), true);
  assert.equal(shouldRefresh!({ hidden: false, busy: true, preview: false }), false);
  assert.equal(shouldRefresh!({ hidden: true, busy: false, preview: false }), false);
});

test('更换工作日志根目录解除独立成员映射前列出全部对象，取消则完整保留原选择', () => {
  const resolve = recoveryHelpers.resolveTeamWorkLogRootSelection;
  assert.equal(typeof resolve, 'function');
  const current: WorkLogRootSelection = {
    workLogRoot: '/virtual/old-root',
    memberFolders: ['/virtual/independent/zhang', '/virtual/independent/li'],
    currentOperatorPersonKey: 'p1'
  };
  let confirmation = '';
  const cancelled = resolve!(current, '/virtual/new-root', (message) => {
    confirmation = message;
    return false;
  });
  assert.strictEqual(cancelled, current);
  assert.match(confirmation, /\/virtual\/independent\/zhang/);
  assert.match(confirmation, /\/virtual\/independent\/li/);
  assert.match(confirmation, /解除|清除/);
  assert.deepEqual(current.memberFolders, ['/virtual/independent/zhang', '/virtual/independent/li']);

  const accepted = resolve!(current, '/virtual/new-root', () => true);
  assert.equal(accepted.workLogRoot, '/virtual/new-root');
  assert.deepEqual(accepted.memberFolders, []);
  assert.equal(accepted.currentOperatorPersonKey, '');
});
