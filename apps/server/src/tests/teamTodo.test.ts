import test, { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { WECHAT_UNBOUND_PERSON_KEY } from '@litigation/shared';
import type { AddTeamTodoEventInput, CreateTeamTodoInput, TeamPerson, TeamTodoEvent, TeamTodoItem } from '@litigation/shared';
import { assertPrivateFile, makeDirLink, makeFileLink, removeTempDir } from './helpers/winCompat.js';

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-team-todos-'));
process.env.CASE_STORAGE_ROOT = path.join(sandbox, 'case-storage');
fs.mkdirSync(process.env.CASE_STORAGE_ROOT, { recursive: true });
process.env.TEAM_TODO_DATA_ROOT = path.join(sandbox, 'bootstrap-private');

const { closeDb, getDb } = await import('../db.js');
const {
  addTeamTodoEvent,
  bindWechatUser,
  createTeamTodo,
  discoverTeamMembers,
  getTeamTodoConfig,
  getTeamTodoOverview,
  resolveWechatUser,
  syncTeamTodos,
  updateTeamTodoConfig
} = await import('../teamTodoService.js');
const { appendTeamTodoEventRecord, createTeamTodoItemRecord, readTeamTodoStore } = await import('../teamTodoStore.js');
const { handleWechatCommand } = await import('../wechatChannel/commandAdapter.js');

interface Fixture {
  root: string;
  todoRoot: string;
  workLogRoot: string;
  deviceA: string;
  deviceB: string;
  zhang: TeamPerson;
  li: TeamPerson;
}

let sequence = 0;
let fixture: Fixture;

async function useDevice(device: 'A' | 'B'): Promise<void> {
  process.env.TEAM_TODO_DATA_ROOT = device === 'A' ? fixture.deviceA : fixture.deviceB;
}

async function rejectsStatus(promise: Promise<unknown>, statusCode: number): Promise<void> {
  await assert.rejects(promise, (error: unknown) => {
    assert.equal((error as { statusCode?: number }).statusCode, statusCode);
    return true;
  });
}

function latestStatusEvent(item: TeamTodoItem): string | undefined {
  return item.events.filter((event) => event.type !== 'comment').at(-1)?.eventId;
}

/** 模拟另一台设备基于旧快照发布的不可变事件，不经过本机当前 base 写保护。 */
function appendConcurrentEvent(
  todoId: string,
  input: Omit<TeamTodoEvent, 'eventId' | 'createdAt' | 'baseStatusEventId'> & { baseStatusEventId?: string | null }
): void {
  const { baseStatusEventId, ...rest } = input;
  appendTeamTodoEventRecord(fixture.todoRoot, todoId, {
    ...rest, eventId: `event_${randomUUID()}`, createdAt: new Date().toISOString(),
    ...(baseStatusEventId ? { baseStatusEventId } : {})
  });
}

beforeEach(async () => {
  const root = path.join(sandbox, `fixture-${++sequence}`);
  const todoRoot = path.join(root, 'shared-todos');
  const workLogRoot = path.join(root, 'work-logs');
  const deviceA = path.join(root, 'private-a');
  const deviceB = path.join(root, 'private-b');
  for (const directory of [todoRoot, workLogRoot, deviceA, deviceB]) fs.mkdirSync(directory, { recursive: true });
  fs.mkdirSync(path.join(workLogRoot, '张律师'));
  fs.mkdirSync(path.join(workLogRoot, '李律师'));
  fixture = { root, todoRoot, workLogRoot, deviceA, deviceB, zhang: undefined!, li: undefined! };
  for (const device of ['A', 'B'] as const) {
    await useDevice(device);
    await updateTeamTodoConfig({ todoRoot, workLogRoot });
    const members = await discoverTeamMembers();
    const zhang = members.find((member) => member.name === '张律师' && member.available)!;
    const li = members.find((member) => member.name === '李律师' && member.available)!;
    await updateTeamTodoConfig({ currentOperatorPersonKey: zhang.personKey });
    fixture.zhang = device === 'A' ? zhang : fixture.zhang;
    fixture.li = device === 'A' ? li : fixture.li;
  }
  await useDevice('A');
});

after(async () => {
  closeDb();
  await removeTempDir(sandbox);
});

test('人员发现只看第一层普通目录，同名不同路径不合并，私有配置为 0600', async () => {
  for (const name of ['.hidden', '__MACOSX', '成果', '案件成果归档', '临时工作', 'tmp-cache', 'output', '~$草稿']) {
    fs.mkdirSync(path.join(fixture.workLogRoot, name));
  }
  fs.writeFileSync(path.join(fixture.workLogRoot, '普通文件.txt'), '不应读取正文');
  makeDirLink(path.join(fixture.workLogRoot, '张律师'), path.join(fixture.workLogRoot, '符号链接'));
  const initial = await discoverTeamMembers();
  assert.deepEqual(initial.filter((member) => member.available).map((member) => member.name).sort(), ['张律师', '李律师']);
  assert.ok(initial.every((member) => /^person_[0-9a-f]{32}$/.test(member.personKey)));
  assertPrivateFile(path.join(fixture.deviceA, 'team-todos.json'), fixture.deviceA);
  assert.equal(fs.existsSync(path.join(fixture.todoRoot, 'team-todos.json')), false);

  const secondRoot = path.join(fixture.root, 'second-work-logs');
  fs.mkdirSync(path.join(secondRoot, '张律师'), { recursive: true });
  await updateTeamTodoConfig({ workLogRoot: secondRoot });
  const members = await discoverTeamMembers();
  const sameName = members.filter((member) => member.name === '张律师');
  assert.equal(sameName.length, 2);
  assert.equal(new Set(sameName.map((member) => member.personKey)).size, 2);
  assert.equal(sameName.find((member) => member.workLogFolder === path.join(fixture.workLogRoot, '张律师'))?.available, false);
  assert.equal(sameName.find((member) => member.workLogFolder === path.join(secondRoot, '张律师'))?.available, true);
  assert.equal(members.length, 3);

  fs.renameSync(secondRoot, `${secondRoot}.offline`);
  const unavailable = await discoverTeamMembers();
  assert.equal(unavailable.length, 3);
  assert.ok(unavailable.every((member) => !member.available));
  assert.equal((await getTeamTodoConfig()).members.length, 3);
  const overview = await getTeamTodoOverview();
  assert.ok(overview.issues.some((item) => item.code === 'worklog_root_unavailable'));
  assert.equal((await getTeamTodoConfig()).members.length, 3);
});

test('读取配置即重新发现成员：工作日志目录新建文件夹后刷新可见，无需先保存', async () => {
  const before = await getTeamTodoConfig();
  assert.ok(!before.members.some((member) => member.name === '王律师'));
  fs.mkdirSync(path.join(fixture.workLogRoot, '王律师'));
  const refreshed = await getTeamTodoConfig();
  const wang = refreshed.members.find((member) => member.name === '王律师');
  assert.ok(wang?.available);
  // 发现结果已写回私有配置，与保存目录触发的发现一致
  const persisted = JSON.parse(fs.readFileSync(path.join(fixture.deviceA, 'team-todos.json'), 'utf-8')) as { members: TeamPerson[] };
  assert.ok(persisted.members.some((member) => member.name === '王律师' && member.available));
});

test('创建缺省派给记录人，不编造案件或日期，并发与跨设备重试幂等且冲突明确', async () => {
  const input: CreateTeamTodoInput = {
    content: '  核对合成材料并回复。  ',
    recordedByPersonKey: fixture.zhang.personKey,
    operationId: 'create-default-assignee',
    source: 'workbench'
  };
  const created = await createTeamTodo(input);
  assert.equal(created.content, '核对合成材料并回复。');
  assert.equal(created.assignee, fixture.zhang.personKey);
  assert.equal(created.dueAt, undefined);
  assert.equal(created.caseId, undefined);
  assert.equal(created.caseNameSnapshot, undefined);
  assert.deepEqual(await createTeamTodo(input), created);

  const concurrentInput: CreateTeamTodoInput = { ...input, content: '并发创建的合成待办', operationId: 'create-concurrent-retry' };
  const [left, right] = await Promise.all([createTeamTodo(concurrentInput), createTeamTodo(concurrentInput)]);
  assert.equal(left.todoId, right.todoId);
  await useDevice('B');
  assert.equal((await createTeamTodo(concurrentInput)).todoId, left.todoId);
  await rejectsStatus(createTeamTodo({ ...concurrentInput, content: '同 operationId 的不同正文' }), 409);

  const explicit = await createTeamTodo({
    content: '明确提供案件快照和日期的合成待办',
    recordedByPersonKey: fixture.zhang.personKey,
    assigneePersonKey: fixture.li.personKey,
    operationId: 'create-explicit-fields',
    source: 'wechat',
    caseId: 'synthetic-case-id',
    caseNameSnapshot: '合成案件快照',
    dueAt: '2027-02-28T09:30:00+08:00'
  });
  assert.equal(explicit.assignee, fixture.li.personKey);
  assert.equal(explicit.caseId, 'synthetic-case-id');
  assert.equal(explicit.caseNameSnapshot, '合成案件快照');
  assert.equal(explicit.dueAt, '2027-02-28T09:30:00+08:00');
  const explicitRetry: CreateTeamTodoInput = {
    content: explicit.content,
    recordedByPersonKey: fixture.zhang.personKey,
    assigneePersonKey: fixture.li.personKey,
    operationId: 'create-explicit-fields',
    source: 'wechat',
    caseId: explicit.caseId,
    caseNameSnapshot: explicit.caseNameSnapshot,
    dueAt: explicit.dueAt
  };
  for (const divergent of [
    { content: '同 operationId 的另一正文' },
    { assigneePersonKey: fixture.zhang.personKey },
    { dueAt: '2027-03-01' },
    { caseId: 'another-synthetic-case' },
    { caseNameSnapshot: '另一案件快照' }
  ]) {
    await rejectsStatus(createTeamTodo({ ...explicitRetry, ...divergent }), 409);
  }

  await rejectsStatus(createTeamTodo({ ...input, operationId: 'bad-empty', content: ' ' }), 400);
  await rejectsStatus(createTeamTodo({ ...input, operationId: 'bad-long', content: '长'.repeat(4001) }), 400);
  await rejectsStatus(createTeamTodo({ ...input, operationId: 'bad-date', dueAt: '2027-02-30' }), 400);
  await rejectsStatus(createTeamTodo({ ...input, operationId: 'bad-datetime-date', dueAt: '2027-02-30T09:30:00Z' }), 400);
  await rejectsStatus(createTeamTodo({ ...input, operationId: 'bad-datetime-hour', dueAt: '2027-02-28T24:00:00Z' }), 400);
  await rejectsStatus(createTeamTodo({ ...input, operationId: 'bad-relative-date', dueAt: '明天' }), 400);
  await rejectsStatus(createTeamTodo({ ...input, operationId: 'bad-recorder', recordedByPersonKey: 'person_unknown' }), 400);
  await rejectsStatus(createTeamTodo({ ...input, operationId: 'bad-assignee', assigneePersonKey: 'person_unknown' }), 400);
  const overview = await syncTeamTodos();
  assert.equal(overview.activeItems.length, 3);
  assert.ok(fs.readdirSync(path.join(fixture.todoRoot, 'items')).filter((name) => name.endsWith('.json')).length >= 3);
});

test('微信未绑定身份可独立落待办，不伪造目录成员；工作台仍禁止该身份', async () => {
  const input: CreateTeamTodoInput = {
    content: '未绑定微信发送人的合成待办',
    recordedByPersonKey: WECHAT_UNBOUND_PERSON_KEY,
    assigneePersonKey: WECHAT_UNBOUND_PERSON_KEY,
    operationId: 'wechat-unbound-create',
    source: 'wechat'
  };
  const created = await createTeamTodo(input);
  assert.equal(created.recordedBy, WECHAT_UNBOUND_PERSON_KEY);
  assert.equal(created.assignee, WECHAT_UNBOUND_PERSON_KEY);
  assert.equal((await getTeamTodoConfig()).members.some((member) => member.personKey === WECHAT_UNBOUND_PERSON_KEY), false);
  await rejectsStatus(createTeamTodo({ ...input, operationId: 'workbench-cannot-use-wechat-fallback', source: 'workbench' }), 400);

  fs.renameSync(fixture.workLogRoot, `${fixture.workLogRoot}.offline`);
  const offlineCreated = await createTeamTodo({ ...input, content: '成员目录不可用也不受绑定限制', operationId: 'wechat-unbound-offline-worklog' });
  assert.equal(offlineCreated.content, '成员目录不可用也不受绑定限制');
});

test('真实微信 command 与默认团队服务贯通：无绑定也落盘并可读回', async () => {
  await updateTeamTodoConfig({ currentOperatorPersonKey: null });
  const raw = '/团队待办 真实默认服务未绑定回归';
  const result = await handleWechatCommand(raw, {
    confirmArchive: true,
    sender: { fromUserId: 'wx-really-unbound' },
    message: { text: raw, fromUserId: 'wx-really-unbound', messageId: 8801 }
  });
  assert.match(result.text, /已记录团队待办/);
  assert.ok(result.todoId);
  const overview = await getTeamTodoOverview();
  const saved = overview.activeItems.find((item) => item.todoId === result.todoId);
  assert.equal(saved?.recordedBy, WECHAT_UNBOUND_PERSON_KEY);
  assert.equal(saved?.assignee, WECHAT_UNBOUND_PERSON_KEY);
  assert.equal(saved?.content, '真实默认服务未绑定回归');
});

test('两模拟设备完成派活、办结、回复、恢复、改派和取消，回复不改状态', async () => {
  const created = await createTeamTodo({
    content: '由张律师派给李律师的合成任务',
    recordedByPersonKey: fixture.zhang.personKey,
    assigneePersonKey: fixture.li.personKey,
    operationId: 'workflow-create',
    source: 'workbench'
  });
  await useDevice('B');
  assert.equal((await getTeamTodoOverview()).activeItems[0].todoId, created.todoId);
  const completed = await addTeamTodoEvent(created.todoId, {
    type: 'completed', operatorPersonKey: fixture.li.personKey, operationId: 'workflow-complete', content: '已办理', requireCurrentBase: true, baseStatusEventId: null
  });
  assert.equal(completed.status, 'completed');
  assert.equal(completed.active, false);
  assert.equal(completed.assignee, fixture.li.personKey);
  const completedEventId = latestStatusEvent(completed)!;
  const commented = await addTeamTodoEvent(created.todoId, {
    type: 'comment', operatorPersonKey: fixture.zhang.personKey, operationId: 'workflow-comment', content: '补充一条回复'
  });
  assert.equal(commented.status, 'completed');
  assert.equal(commented.active, false);
  assert.equal(commented.events.length, 2);

  await useDevice('A');
  assert.equal((await getTeamTodoOverview()).historyItems[0].status, 'completed');
  const reopened = await addTeamTodoEvent(created.todoId, {
    type: 'reopened', operatorPersonKey: fixture.zhang.personKey, operationId: 'workflow-reopen', requireCurrentBase: true, baseStatusEventId: completedEventId
  });
  assert.equal(reopened.status, 'pending');
  assert.equal(reopened.active, true);
  const reassigned = await addTeamTodoEvent(created.todoId, {
    type: 'reassigned', operatorPersonKey: fixture.zhang.personKey, operationId: 'workflow-reassign', assigneePersonKey: fixture.zhang.personKey,
    requireCurrentBase: true, baseStatusEventId: latestStatusEvent(reopened)
  });
  assert.equal(reassigned.assignee, fixture.zhang.personKey);
  assert.equal(reassigned.active, true);
  const cancelled = await addTeamTodoEvent(created.todoId, {
    type: 'cancelled', operatorPersonKey: fixture.zhang.personKey, operationId: 'workflow-cancel', requireCurrentBase: true, baseStatusEventId: latestStatusEvent(reassigned)
  });
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.active, false);
  assert.equal(cancelled.events.map((event) => event.type).join(','), 'completed,comment,reopened,reassigned,cancelled');
  const overview = await getTeamTodoOverview();
  assert.equal(overview.activeItems.length, 0);
  assert.equal(overview.historyItems[0].todoId, created.todoId);
  assert.equal(overview.currentOperator?.personKey, fixture.zhang.personKey);
});

test('同 parent 的不同状态和不同负责人均标 conflict，只有评论可继续追加', async () => {
  const statusTodo = await createTeamTodo({
    content: '合成状态冲突任务', recordedByPersonKey: fixture.zhang.personKey, operationId: 'conflict-status-create', source: 'workbench'
  });
  await addTeamTodoEvent(statusTodo.todoId, {
    type: 'completed', operatorPersonKey: fixture.zhang.personKey, operationId: 'conflict-complete', requireCurrentBase: true, baseStatusEventId: null
  });
  await useDevice('B');
  appendConcurrentEvent(statusTodo.todoId, {
    type: 'cancelled', operator: fixture.li.personKey, operationId: 'conflict-cancel', baseStatusEventId: null
  });
  const conflicted = (await getTeamTodoOverview()).historyItems.find((item) => item.todoId === statusTodo.todoId)!;
  assert.equal(conflicted.status, 'conflict');
  assert.equal(conflicted.active, false);
  const overview = await getTeamTodoOverview();
  assert.ok(overview.issues.some((item) => item.code === 'state_conflict' && item.todoId === statusTodo.todoId));
  assert.ok(overview.issues.some((item) => item.message.includes('状态待核对')));
  const withComment = await addTeamTodoEvent(statusTodo.todoId, {
    type: 'comment', operatorPersonKey: fixture.zhang.personKey, operationId: 'conflict-comment', content: '人工核对中'
  });
  assert.equal(withComment.status, 'conflict');
  await rejectsStatus(addTeamTodoEvent(statusTodo.todoId, {
    type: 'reopened', operatorPersonKey: fixture.zhang.personKey, operationId: 'conflict-reopen', requireCurrentBase: true, baseStatusEventId: null
  }), 409);

  await useDevice('A');
  const assignmentTodo = await createTeamTodo({
    content: '合成负责人冲突任务', recordedByPersonKey: fixture.zhang.personKey, operationId: 'conflict-assignment-create', source: 'workbench'
  });
  const base: AddTeamTodoEventInput = {
    type: 'reassigned', operatorPersonKey: fixture.zhang.personKey, operationId: 'conflict-assign-li', assigneePersonKey: fixture.li.personKey, requireCurrentBase: true, baseStatusEventId: null
  };
  await addTeamTodoEvent(assignmentTodo.todoId, base);
  appendConcurrentEvent(assignmentTodo.todoId, {
    type: 'reassigned', operator: fixture.zhang.personKey, operationId: 'conflict-assign-zhang',
    assigneePersonKey: fixture.zhang.personKey, baseStatusEventId: null
  });
  const assignmentOverview = await getTeamTodoOverview();
  assert.equal(assignmentOverview.historyItems.find((item) => item.todoId === assignmentTodo.todoId)?.status, 'conflict');
  assert.equal(assignmentOverview.activeItems.some((item) => item.todoId === assignmentTodo.todoId), false);

  const sameEffect = await createTeamTodo({
    content: '同状态可安全去重的合成任务', recordedByPersonKey: fixture.zhang.personKey, operationId: 'same-effect-create', source: 'workbench'
  });
  await addTeamTodoEvent(sameEffect.todoId, { type: 'completed', operatorPersonKey: fixture.zhang.personKey, operationId: 'same-effect-a', requireCurrentBase: true, baseStatusEventId: null });
  appendConcurrentEvent(sameEffect.todoId, { type: 'completed', operator: fixture.zhang.personKey, operationId: 'same-effect-b', baseStatusEventId: null });
  assert.equal((await getTeamTodoOverview()).historyItems.find((item) => item.todoId === sameEffect.todoId)?.status, 'completed');
});

test('事件重试返回原待办，不同内容复用 operationId 明确冲突且非法 base 被拒绝', async () => {
  const created = await createTeamTodo({
    content: '合成事件重试任务', recordedByPersonKey: fixture.zhang.personKey, operationId: 'event-retry-create', source: 'workbench'
  });
  const comment: AddTeamTodoEventInput = {
    type: 'comment', operatorPersonKey: fixture.zhang.personKey, operationId: 'event-retry-comment', content: '同一条回复'
  };
  const first = await addTeamTodoEvent(created.todoId, comment);
  const retried = await addTeamTodoEvent(created.todoId, comment);
  assert.deepEqual(retried, first);
  assert.equal(retried.events.length, 1);
  await rejectsStatus(addTeamTodoEvent(created.todoId, { ...comment, content: '不同回复' }), 409);

  const complete: AddTeamTodoEventInput = {
    type: 'completed', operatorPersonKey: fixture.zhang.personKey, operationId: 'event-retry-complete', requireCurrentBase: true, baseStatusEventId: null
  };
  const completed = await addTeamTodoEvent(created.todoId, complete);
  assert.deepEqual(await addTeamTodoEvent(created.todoId, complete), completed);
  assert.equal(completed.events.filter((event) => event.type === 'completed').length, 1);
  await rejectsStatus(addTeamTodoEvent(created.todoId, {
    type: 'reopened', operatorPersonKey: fixture.zhang.personKey, operationId: 'bad-base', requireCurrentBase: true, baseStatusEventId: 'event_does-not-exist'
  }), 409);
  await rejectsStatus(addTeamTodoEvent(created.todoId, {
    type: 'comment', operatorPersonKey: 'person_unknown', operationId: 'bad-operator', content: '无效操作人'
  }), 400);
});

test('同 parent 同效果事件的后续分歧也必须进入冲突历史', async () => {
  const created = await createTeamTodo({
    content: '同效果分支后继续分叉', recordedByPersonKey: fixture.zhang.personKey, operationId: 'same-effect-descendant-create', source: 'workbench'
  });
  await addTeamTodoEvent(created.todoId, {
    type: 'completed', operatorPersonKey: fixture.zhang.personKey, operationId: 'same-effect-parent-a', requireCurrentBase: true, baseStatusEventId: null
  });
  appendConcurrentEvent(created.todoId, {
    type: 'completed', operator: fixture.zhang.personKey, operationId: 'same-effect-parent-b', baseStatusEventId: null
  });
  const sameEffect = (await getTeamTodoOverview()).historyItems.find(item => item.todoId === created.todoId)!;
  assert.equal(sameEffect.status, 'completed');
  const parentA = sameEffect.events.find(event => event.operationId === 'same-effect-parent-a')!;
  const parentB = sameEffect.events.find(event => event.operationId === 'same-effect-parent-b')!;
  appendConcurrentEvent(created.todoId, {
    type: 'reopened', operator: fixture.zhang.personKey, operationId: 'same-effect-child-reopen', baseStatusEventId: parentA.eventId
  });
  appendConcurrentEvent(created.todoId, {
    type: 'cancelled', operator: fixture.zhang.personKey, operationId: 'same-effect-child-cancel', baseStatusEventId: parentB.eventId
  });
  const overview = await getTeamTodoOverview();
  assert.equal(overview.activeItems.some((item) => item.todoId === created.todoId), false);
  assert.equal(overview.historyItems.find((item) => item.todoId === created.todoId)?.status, 'conflict');
});

test('同 operationId 的重复创建归并后，别名可重试且 base 在合并事件集合校验', async () => {
  const input: CreateTeamTodoInput = {
    content: '跨设备重复创建后从别名继续',
    recordedByPersonKey: fixture.zhang.personKey,
    operationId: 'canonical-alias-create',
    source: 'workbench'
  };
  const canonical = await createTeamTodo(input);
  const canonicalPath = path.join(fixture.todoRoot, 'items', `${canonical.todoId}.json`);
  const aliasId = 'todo_20000000-0000-4000-8000-000000000001';
  const aliasRecord = { ...JSON.parse(fs.readFileSync(canonicalPath, 'utf8')), todoId: aliasId };
  fs.writeFileSync(path.join(fixture.todoRoot, 'items', `${aliasId}.json`), JSON.stringify(aliasRecord));

  const complete: AddTeamTodoEventInput = {
    type: 'completed', operatorPersonKey: fixture.zhang.personKey, operationId: 'canonical-alias-complete', requireCurrentBase: true, baseStatusEventId: null
  };
  const completed = await addTeamTodoEvent(canonical.todoId, complete);
  const viaAliasRetry = await addTeamTodoEvent(aliasId, complete);
  assert.equal(viaAliasRetry.todoId, completed.todoId);
  assert.deepEqual(viaAliasRetry, completed);

  const completedEventId = latestStatusEvent(completed)!;
  const reopened = await addTeamTodoEvent(aliasId, {
    type: 'reopened', operatorPersonKey: fixture.zhang.personKey, operationId: 'canonical-alias-reopen', requireCurrentBase: true, baseStatusEventId: completedEventId
  });
  assert.equal(reopened.todoId, completed.todoId);
  assert.equal(reopened.status, 'pending');
  assert.equal((await getTeamTodoOverview()).activeItems.filter((item) => item.operationId === input.operationId).length, 1);
});

test('损坏、超大、符号链接和半截文件隔离进 issues，不删除也不拖垮有效待办', async () => {
  const created = await createTeamTodo({
    content: '仍应显示的合成待办', recordedByPersonKey: fixture.zhang.personKey, operationId: 'invalid-files-create', source: 'workbench'
  });
  const itemsDir = path.join(fixture.todoRoot, 'items');
  const validItemPath = path.join(itemsDir, `${created.todoId}.json`);
  const original = fs.readFileSync(validItemPath, 'utf8');
  const corruptPath = path.join(itemsDir, 'todo_00000000-0000-4000-8000-000000000001.json');
  const oversizedPath = path.join(itemsDir, 'todo_00000000-0000-4000-8000-000000000002.json');
  const symlinkPath = path.join(itemsDir, 'todo_00000000-0000-4000-8000-000000000003.json');
  const temporaryPath = path.join(itemsDir, 'todo_00000000-0000-4000-8000-000000000004.json.tmp');
  fs.writeFileSync(corruptPath, '{broken json');
  fs.writeFileSync(oversizedPath, Buffer.alloc(1024 * 1024 + 1, 65));
  makeFileLink(validItemPath, symlinkPath);
  fs.writeFileSync(temporaryPath, '{half JSON');
  const eventDir = path.join(fixture.todoRoot, 'events', created.todoId);
  fs.mkdirSync(eventDir);
  const corruptEventPath = path.join(eventDir, 'event_00000000-0000-4000-8000-000000000005.json');
  fs.writeFileSync(corruptEventPath, '{broken event');

  const overview = await getTeamTodoOverview();
  assert.equal(overview.activeItems.find((item) => item.todoId === created.todoId)?.content, '仍应显示的合成待办');
  assert.ok(overview.issues.filter((item) => item.code === 'invalid_item').length >= 3);
  assert.ok(overview.issues.some((item) => item.code === 'invalid_event' && item.todoId === created.todoId));
  assert.equal(overview.issues.some((item) => item.path === temporaryPath), false);
  assert.equal(fs.readFileSync(validItemPath, 'utf8'), original);
  for (const target of [corruptPath, oversizedPath, symlinkPath, temporaryPath, corruptEventPath]) assert.equal(fs.lstatSync(target).isFile() || fs.lstatSync(target).isSymbolicLink(), true);
});

test('共享入站 item/event 的本机路径分别形成 issue，不按正常记录接收', async () => {
  const badItemId = 'todo_30000000-0000-4000-8000-000000000021';
  const badEventItemId = 'todo_30000000-0000-4000-8000-000000000022';
  const base = {
    content: '入站前安全正文', recordedBy: fixture.zhang.personKey, assignee: fixture.zhang.personKey,
    status: 'pending' as const, active: true, createdAt: new Date().toISOString(), events: [], source: 'workbench' as const
  };
  createTeamTodoItemRecord(fixture.todoRoot, { ...base, todoId: badItemId, operationId: 'inbound-local-path-item' });
  createTeamTodoItemRecord(fixture.todoRoot, { ...base, todoId: badEventItemId, operationId: 'inbound-local-path-event-item' });
  const itemPath = path.join(fixture.todoRoot, 'items', badItemId + '.json');
  const unsafeItem = JSON.parse(fs.readFileSync(itemPath, 'utf8'));
  unsafeItem.content = '入站紧邻/Users/zhang/案件.pdf';
  fs.writeFileSync(itemPath, JSON.stringify(unsafeItem));
  const eventId = 'event_30000000-0000-4000-8000-000000000023';
  appendTeamTodoEventRecord(fixture.todoRoot, badEventItemId, {
    eventId, type: 'comment', operator: fixture.zhang.personKey, content: '入站前安全评论',
    createdAt: new Date().toISOString(), operationId: 'inbound-local-path-event'
  });
  const eventPath = path.join(fixture.todoRoot, 'events', badEventItemId, eventId + '.json');
  const unsafeEvent = JSON.parse(fs.readFileSync(eventPath, 'utf8'));
  unsafeEvent.content = '位置:/Volumes/external 4t/案件.pdf';
  fs.writeFileSync(eventPath, JSON.stringify(unsafeEvent));
  const snapshot = readTeamTodoStore(fixture.todoRoot);
  assert.ok(snapshot.issues.some(issue => issue.code === 'invalid_item' && issue.todoId === badItemId));
  assert.ok(snapshot.issues.some(issue => issue.code === 'invalid_event' && issue.todoId === badEventItemId && issue.eventId === eventId));
  assert.ok(!snapshot.records.some(record => record.item.todoId === badItemId));
  assert.ok(!snapshot.records.some(record => record.events.some(event => event.eventId === eventId)));
});

test('首次无缓存遇到 invalid_event 不得保存完整快照并阻断写入', async () => {
  const todoId = 'todo_30000000-0000-4000-8000-000000000001';
  const item: TeamTodoItem = {
    todoId, content: '首次读取的权威创建记录', recordedBy: fixture.zhang.personKey, assignee: fixture.zhang.personKey,
    status: 'pending', active: true, createdAt: new Date().toISOString(), events: [], source: 'workbench', operationId: 'first-invalid-event-create'
  };
  createTeamTodoItemRecord(fixture.todoRoot, item);
  appendTeamTodoEventRecord(fixture.todoRoot, todoId, {
    eventId: 'event_30000000-0000-4000-8000-000000000002', type: 'comment', operator: fixture.zhang.personKey,
    content: '有效评论', createdAt: new Date().toISOString(), operationId: 'first-invalid-event-valid-comment'
  });
  fs.writeFileSync(path.join(fixture.todoRoot, 'events', todoId, 'event_30000000-0000-4000-8000-000000000003.json'), '{broken');
  const cacheFiles = () => fs.readdirSync(fixture.deviceA).filter(name => name.startsWith('todo-cache-'));
  assert.deepEqual(cacheFiles(), []);
  const snapshot = readTeamTodoStore(fixture.todoRoot);
  assert.ok(snapshot.issues.some(issue => issue.code === 'invalid_event'));
  assert.ok(snapshot.issues.some(issue => issue.code === 'events_unavailable'), '坏事件必须显式降级');
  assert.deepEqual(cacheFiles(), [], '不完整事件集合不得固化为完整缓存');
  await rejectsStatus(createTeamTodo({
    content: '事件不完整时不得新增', recordedByPersonKey: fixture.zhang.personKey,
    operationId: 'first-invalid-event-block-write', source: 'workbench'
  }), 503);
});

test('已有缓存遇到 invalid_event 保留最近权威快照且不混入同批有效新事件', async () => {
  const created = await createTeamTodo({
    content: '已有权威快照', recordedByPersonKey: fixture.zhang.personKey,
    operationId: 'cached-invalid-event-create', source: 'workbench'
  });
  await addTeamTodoEvent(created.todoId, {
    type: 'completed', operatorPersonKey: fixture.zhang.personKey,
    operationId: 'cached-invalid-event-complete', requireCurrentBase: true, baseStatusEventId: null
  });
  const cacheFile = fs.readdirSync(fixture.deviceA).filter(name => name.startsWith('todo-cache-'))
    .map(name => path.join(fixture.deviceA, name))[0];
  const authoritative = fs.readFileSync(cacheFile, 'utf8');
  appendTeamTodoEventRecord(fixture.todoRoot, created.todoId, {
    eventId: 'event_30000000-0000-4000-8000-000000000012', type: 'comment', operator: fixture.zhang.personKey,
    content: '与坏事件同批到达的有效评论', createdAt: new Date().toISOString(), operationId: 'cached-invalid-event-new-comment'
  });
  fs.writeFileSync(path.join(fixture.todoRoot, 'events', created.todoId, 'event_30000000-0000-4000-8000-000000000013.json'), '{broken');
  const snapshot = readTeamTodoStore(fixture.todoRoot);
  assert.ok(snapshot.issues.some(issue => issue.code === 'invalid_event'));
  assert.ok(snapshot.issues.some(issue => issue.code === 'events_unavailable'));
  assert.deepEqual(snapshot.records, JSON.parse(authoritative), '必须完整保留最近权威快照');
  assert.equal(fs.readFileSync(cacheFile, 'utf8'), authoritative, '不得用缺事件的磁盘视图推进缓存');
  await rejectsStatus(addTeamTodoEvent(created.todoId, {
    type: 'comment', operatorPersonKey: fixture.zhang.personKey,
    operationId: 'cached-invalid-event-block-write', content: '应阻断'
  }), 503);
});

test('工作日志或共享目录未挂载均不误删配置，新写入明确拒绝，符号链接根不可用', async () => {
  const membersBefore = (await getTeamTodoConfig()).members;
  fs.renameSync(fixture.workLogRoot, `${fixture.workLogRoot}.offline`);
  const workLogOverview = await getTeamTodoOverview();
  assert.equal(workLogOverview.members.length, membersBefore.length);
  assert.equal((await getTeamTodoConfig()).members.length, membersBefore.length);
  await rejectsStatus(createTeamTodo({
    content: '目录不可用时不能新增', recordedByPersonKey: fixture.zhang.personKey, operationId: 'unmounted-worklog', source: 'workbench'
  }), 503);

  fs.renameSync(`${fixture.workLogRoot}.offline`, fixture.workLogRoot);
  await discoverTeamMembers();
  const created = await createTeamTodo({
    content: '保留在共享目录的合成待办', recordedByPersonKey: fixture.zhang.personKey, operationId: 'before-todo-root-offline', source: 'workbench'
  });
  assert.ok(created.todoId);
  fs.renameSync(fixture.todoRoot, `${fixture.todoRoot}.offline`);
  const todoOverview = await getTeamTodoOverview();
  assert.ok(todoOverview.issues.some((item) => item.code === 'todo_root_unavailable'));
  await rejectsStatus(createTeamTodo({
    content: '共享目录不可用', recordedByPersonKey: fixture.zhang.personKey, operationId: 'unmounted-todo-root', source: 'workbench'
  }), 503);

  fs.renameSync(`${fixture.todoRoot}.offline`, fixture.todoRoot);
  const realRoot = path.join(fixture.root, 'real-todo-root');
  const linkedRoot = path.join(fixture.root, 'linked-todo-root');
  fs.mkdirSync(realRoot);
  makeDirLink(realRoot, linkedRoot);
  await updateTeamTodoConfig({ todoRoot: linkedRoot });
  await rejectsStatus(createTeamTodo({
    content: '符号链接根写入应被拒绝', recordedByPersonKey: fixture.zhang.personKey, operationId: 'symlink-todo-root', source: 'workbench'
  }), 400);
});

test('不可变 item/event 文件冲突时绝不覆盖，同步副本按 operationId 去重或标冲突', async () => {
  const todoId = 'todo_10000000-0000-4000-8000-000000000001';
  const item: TeamTodoItem = {
    todoId,
    content: '不可变合成记录',
    recordedBy: fixture.zhang.personKey,
    assignee: fixture.zhang.personKey,
    status: 'pending',
    active: true,
    createdAt: new Date().toISOString(),
    events: [],
    source: 'workbench',
    operationId: 'immutable-item-operation'
  };
  createTeamTodoItemRecord(fixture.todoRoot, item);
  const itemPath = path.join(fixture.todoRoot, 'items', `${todoId}.json`);
  const original = fs.readFileSync(itemPath, 'utf8');
  assert.throws(() => createTeamTodoItemRecord(fixture.todoRoot, { ...item, content: '试图覆盖' }), { statusCode: 409 });
  assert.equal(fs.readFileSync(itemPath, 'utf8'), original);
  const event = {
    eventId: 'event_10000000-0000-4000-8000-000000000002',
    type: 'comment' as const,
    operator: fixture.zhang.personKey,
    content: '原始评论',
    createdAt: new Date().toISOString(),
    operationId: 'immutable-event-operation'
  };
  appendTeamTodoEventRecord(fixture.todoRoot, todoId, event);
  const eventPath = path.join(fixture.todoRoot, 'events', todoId, `${event.eventId}.json`);
  const originalEvent = fs.readFileSync(eventPath, 'utf8');
  assert.throws(() => appendTeamTodoEventRecord(fixture.todoRoot, todoId, { ...event, content: '试图覆盖评论' }), { statusCode: 409 });
  assert.equal(fs.readFileSync(eventPath, 'utf8'), originalEvent);

  const duplicateId = 'todo_10000000-0000-4000-8000-000000000003';
  const duplicate = JSON.parse(original) as Record<string, unknown>;
  duplicate.todoId = duplicateId;
  const duplicatePath = path.join(fixture.todoRoot, 'items', `${duplicateId}.json`);
  fs.writeFileSync(duplicatePath, JSON.stringify(duplicate));
  let overview = await getTeamTodoOverview();
  assert.equal(overview.activeItems.filter((candidate) => candidate.operationId === item.operationId).length, 1);
  duplicate.content = '同 operationId 的并发不同正文';
  fs.writeFileSync(duplicatePath, JSON.stringify(duplicate));
  overview = await getTeamTodoOverview();
  assert.equal(overview.activeItems.filter((candidate) => candidate.operationId === item.operationId).length, 0);
  assert.equal(overview.historyItems.filter((candidate) => candidate.operationId === item.operationId && candidate.status === 'conflict').length, 2);
  assert.ok(overview.issues.some((issue) => issue.code === 'operation_conflict'));
});

test('切换工作日志根会立即发现新成员并清除旧记录人，currentOperator 只保留可用成员', async () => {
  const secondRoot = path.join(fixture.root, 'replacement-work-logs');
  fs.mkdirSync(path.join(secondRoot, '王律师'), { recursive: true });
  const updated = await updateTeamTodoConfig({
    workLogRoot: secondRoot,
    currentOperatorPersonKey: fixture.zhang.personKey
  });
  assert.equal(updated.currentOperatorPersonKey, null, '切根时不得把旧记录人重新写回');
  assert.ok(updated.members.some((member) => member.name === '王律师' && member.available));
  const wang = updated.members.find((member) => member.name === '王律师' && member.available)!;
  await updateTeamTodoConfig({ currentOperatorPersonKey: wang.personKey });
  assert.equal((await getTeamTodoOverview()).currentOperator?.personKey, wang.personKey);
  const created = await createTeamTodo({
    content: '目录降级前的事项', recordedByPersonKey: wang.personKey, operationId: 'before-worklog-degraded', source: 'workbench'
  });

  fs.renameSync(secondRoot, `${secondRoot}.offline`);
  const degraded = await getTeamTodoOverview();
  assert.equal(degraded.currentOperator, undefined);
  assert.ok(degraded.issues.some((issue) => issue.code === 'worklog_root_unavailable'));
  await rejectsStatus(addTeamTodoEvent(created.todoId, {
    type: 'comment', operatorPersonKey: wang.personKey, operationId: 'degraded-comment', content: '不应写入'
  }), 503);
});

test('当前待办按真实 epoch 排序，而不是按带时区偏移的字符串排序', async () => {
  const base = {
    recordedByPersonKey: fixture.zhang.personKey,
    source: 'workbench' as const
  };
  const firstByEpoch = await createTeamTodo({
    ...base, content: 'UTC 01:00', operationId: 'epoch-sort-plus-eight', dueAt: '2027-01-01T09:00:00+08:00'
  });
  const secondByEpoch = await createTeamTodo({
    ...base, content: 'UTC 02:00', operationId: 'epoch-sort-zulu', dueAt: '2027-01-01T02:00:00Z'
  });
  const active = (await getTeamTodoOverview()).activeItems;
  assert.ok(active.findIndex((item) => item.todoId === firstByEpoch.todoId) < active.findIndex((item) => item.todoId === secondByEpoch.todoId));
});

test('律师名册只有唯一精确同名才关联 lawyerId，重名不猜测', async () => {
  const now = new Date().toISOString();
  const insert = getDb().prepare(`INSERT INTO lawyers (id, name, phone, title, is_default, sort_order, created_at, updated_at)
    VALUES (?, ?, '', '律师', 0, 0, ?, ?)`);
  insert.run('team-todo-zhang', '张律师', now, now);
  insert.run('team-todo-li-a', '李律师', now, now);
  insert.run('team-todo-li-b', '李律师', now, now);
  try {
    const members = await discoverTeamMembers();
    assert.equal(members.find((member) => member.name === '张律师')?.lawyerId, 'team-todo-zhang');
    assert.equal(members.find((member) => member.name === '李律师')?.lawyerId, undefined);
    getDb().prepare("DELETE FROM lawyers WHERE id = 'team-todo-li-b'").run();
    const afterUnique = await discoverTeamMembers();
    assert.equal(afterUnique.find((member) => member.name === '李律师')?.lawyerId, 'team-todo-li-a');
  } finally {
    getDb().prepare("DELETE FROM lawyers WHERE id IN ('team-todo-zhang', 'team-todo-li-a', 'team-todo-li-b')").run();
  }
});

test('微信绑定只使用显式模拟 fromUserId，可解析到已发现成员', async () => {
  assert.equal(await resolveWechatUser('synthetic-wechat-user'), null);
  const updated = await bindWechatUser('synthetic-wechat-user', fixture.li.personKey);
  assert.equal(updated.wechatBindings['synthetic-wechat-user'], fixture.li.personKey);
  assert.equal((await resolveWechatUser('synthetic-wechat-user'))?.personKey, fixture.li.personKey);
  assert.equal((await getTeamTodoConfig()).wechatBindings['synthetic-wechat-user'], fixture.li.personKey);
  await rejectsStatus(bindWechatUser('another-synthetic-user', 'person_unknown'), 400);
  const sharedText = fs.existsSync(path.join(fixture.todoRoot, 'items'))
    ? fs.readdirSync(path.join(fixture.todoRoot, 'items')).map((name) => fs.readFileSync(path.join(fixture.todoRoot, 'items', name), 'utf8')).join('\n')
    : '';
  assert.doesNotMatch(sharedText, /synthetic-wechat-user/);
});

test('异构目录、NFC 与首次改派：跨设备收件、旧画面拒办、同步中断保留历史', async () => {
  const other = path.join(fixture.root, 'windows');
  const logs = path.join(other, 'logs');
  const todos = path.join(other, 'todos');
  fs.mkdirSync(path.join(fixture.workLogRoot, 'Cafe\u0301'));
  const author = (await discoverTeamMembers()).find(m => m.name === 'Café')!;
  const t = await createTeamTodo({ content: '异构交办', recordedByPersonKey: fixture.zhang.personKey,
    assigneePersonKey: author.personKey, source: 'workbench', operationId: 'cross' });
  fs.mkdirSync(path.join(logs, 'Café'), { recursive: true });
  fs.cpSync(path.join(fixture.workLogRoot, '张律师'), path.join(logs, '张律师'), { recursive: true });
  fs.cpSync(fixture.todoRoot, todos, { recursive: true });
  process.env.TEAM_TODO_DATA_ROOT = path.join(other, 'private');
  await updateTeamTodoConfig({ workLogRoot: logs, todoRoot: todos });
  await updateTeamTodoConfig({ currentOperatorPersonKey: author.personKey });
  const v = await getTeamTodoOverview();
  assert.equal(v.activeItems[0].assignee, v.currentOperator?.personKey);
  const reassigned = await addTeamTodoEvent(t.todoId, { type: 'reassigned', operationId: 'change',
    operatorPersonKey: author.personKey, assigneePersonKey: fixture.zhang.personKey, requireCurrentBase: true, baseStatusEventId: null });
  await rejectsStatus(addTeamTodoEvent(t.todoId, { type: 'completed', operationId: 'stale',
    operatorPersonKey: author.personKey, requireCurrentBase: true, baseStatusEventId: null }), 409);
  await addTeamTodoEvent(t.todoId, { type: 'completed', operationId: 'fresh',
    operatorPersonKey: fixture.zhang.personKey, requireCurrentBase: true, baseStatusEventId: latestStatusEvent(reassigned) });
  fs.renameSync(path.join(todos, 'events'), path.join(other, 'delayed'));
  for (const offline of [false, true]) {
    if (offline) fs.renameSync(todos, todos + '-offline');
    const overview = await syncTeamTodos();
    assert.equal(overview.historyItems[0].status, 'completed');
    assert.equal(overview.activeItems.length, 0);
    assert.ok(overview.issues.some(i => i.code === 'events_unavailable'));
    await rejectsStatus(addTeamTodoEvent(t.todoId, { type: 'comment', operatorPersonKey: author.personKey,
      operationId: 'blocked', content: '拒写' }), 503);
  }
});

test('非评论状态事件强制显式当前 base：旧客户端 426、缺字段 409、初始 null 与改派过期可区分', async () => {
  const created = await createTeamTodo({
    content: '服务端 base 写保护', recordedByPersonKey: fixture.zhang.personKey,
    operationId: 'required-current-base-create', source: 'workbench'
  });
  await rejectsStatus(addTeamTodoEvent(created.todoId, {
    type: 'completed', operatorPersonKey: fixture.zhang.personKey,
    operationId: 'required-current-base-old-client', baseStatusEventId: null
  }), 426);
  await rejectsStatus(addTeamTodoEvent(created.todoId, {
    type: 'completed', operatorPersonKey: fixture.zhang.personKey,
    operationId: 'required-current-base-missing', requireCurrentBase: true
  }), 409);
  await rejectsStatus(addTeamTodoEvent(created.todoId, {
    type: 'completed', operatorPersonKey: fixture.zhang.personKey,
    operationId: 'required-current-base-undefined', requireCurrentBase: true, baseStatusEventId: undefined
  }), 409);
  const initial = await addTeamTodoEvent(created.todoId, {
    type: 'reassigned', operatorPersonKey: fixture.zhang.personKey, assigneePersonKey: fixture.li.personKey,
    operationId: 'required-current-base-initial', requireCurrentBase: true, baseStatusEventId: null
  });
  const initialBase = latestStatusEvent(initial)!;
  const reassigned = await addTeamTodoEvent(created.todoId, {
    type: 'reassigned', operatorPersonKey: fixture.li.personKey, assigneePersonKey: fixture.zhang.personKey,
    operationId: 'required-current-base-reassign', requireCurrentBase: true, baseStatusEventId: initialBase
  });
  assert.equal(reassigned.assignee, fixture.zhang.personKey);
  await rejectsStatus(addTeamTodoEvent(created.todoId, {
    type: 'completed', operatorPersonKey: fixture.zhang.personKey,
    operationId: 'required-current-base-stale-complete', requireCurrentBase: true, baseStatusEventId: initialBase
  }), 409);
  const commented = await addTeamTodoEvent(created.todoId, {
    type: 'comment', operatorPersonKey: fixture.zhang.personKey,
    operationId: 'required-current-base-comment', content: '评论不要求 base'
  });
  assert.ok(commented.events.some(event => event.type === 'comment' && event.content === '评论不要求 base'));
});

test('独立成员目录绑定仅保存在本机，改名仍识别 UUID，禁止泄漏绝对路径', async () => {
  const member = path.join(fixture.root, '独立成员');
  fs.mkdirSync(member);
  const config = await updateTeamTodoConfig({ memberFolders: [member] });
  const person = config.members.find(m => m.name === '独立成员')!;
  await updateTeamTodoConfig({ currentOperatorPersonKey: person.personKey });
  const renamed = member + '改名';
  fs.renameSync(member, renamed);
  const next = await updateTeamTodoConfig({ memberFolders: [renamed] });
  assert.equal(next.currentOperatorPersonKey, person.personKey);
  assert.ok(!fs.readFileSync(path.join(renamed, 'workbench-member.json'), 'utf8').includes(member));
  assert.equal(next.members.find(m => m.name === '独立成员改名')?.memberUuid, person.memberUuid);
  await rejectsStatus(createTeamTodo({ recordedByPersonKey: person.personKey, source: 'workbench',
    operationId: 'unsafe-path', content: '检查 C:\\Users\\test\\file.pdf' }), 400);
});

test('R09 接手确认仅当前受派人可追加 accepted：只推进版本不办结，改派后需重新确认，评论独立保留', async () => {
  const created = await createTeamTodo({
    content: 'R09接手确认测试待办',
    recordedByPersonKey: fixture.zhang.personKey,
    assigneePersonKey: fixture.zhang.personKey,
    operationId: 'r09-create-1',
    source: 'workbench'
  } as CreateTeamTodoInput);
  await rejectsStatus(addTeamTodoEvent(created.todoId, {
    type: 'accepted', operatorPersonKey: fixture.li.personKey, operationId: 'r09-li-accept',
    requireCurrentBase: true, baseStatusEventId: null
  } as AddTeamTodoEventInput), 403);
  const accepted = await addTeamTodoEvent(created.todoId, {
    type: 'accepted', operatorPersonKey: fixture.zhang.personKey, operationId: 'r09-zhang-accept',
    requireCurrentBase: true, baseStatusEventId: null
  } as AddTeamTodoEventInput);
  assert.equal(accepted.status, 'pending');
  assert.equal(accepted.active, true);
  assert.equal(accepted.assignee, fixture.zhang.personKey);
  assert.equal(accepted.events.at(-1)?.type, 'accepted');
  const acceptedEventId = accepted.events.at(-1)!.eventId;
  assert.equal(acceptedEventId, latestStatusEvent(accepted));

  // 同一旧 base 的接手/改派竞争：只允许一项成功。
  await rejectsStatus(addTeamTodoEvent(created.todoId, {
    type: 'accepted', operatorPersonKey: fixture.zhang.personKey, operationId: 'r09-zhang-accept-old-base',
    requireCurrentBase: true, baseStatusEventId: null
  } as AddTeamTodoEventInput), 409);
  await rejectsStatus(addTeamTodoEvent(created.todoId, {
    type: 'reassigned', operatorPersonKey: fixture.zhang.personKey, operationId: 'r09-reassign-old-base',
    assigneePersonKey: fixture.li.personKey, requireCurrentBase: true, baseStatusEventId: null
  } as AddTeamTodoEventInput), 409);

  const reassigned = await addTeamTodoEvent(created.todoId, {
    type: 'reassigned', operatorPersonKey: fixture.zhang.personKey, operationId: 'r09-reassign-li',
    assigneePersonKey: fixture.li.personKey, requireCurrentBase: true, baseStatusEventId: acceptedEventId
  } as AddTeamTodoEventInput);
  assert.equal(reassigned.assignee, fixture.li.personKey);
  assert.equal(reassigned.status, 'pending');
  // 改派后旧受派人不能再按旧版本接手；新受派人必须重新确认。
  await rejectsStatus(addTeamTodoEvent(created.todoId, {
    type: 'accepted', operatorPersonKey: fixture.zhang.personKey, operationId: 'r09-zhang-old-assignee',
    requireCurrentBase: true, baseStatusEventId: acceptedEventId
  } as AddTeamTodoEventInput), 409);
  const reassignedEventId = reassigned.events.at(-1)!.eventId;
  await rejectsStatus(addTeamTodoEvent(created.todoId, {
    type: 'accepted', operatorPersonKey: fixture.li.personKey, operationId: 'r09-li-stale-base',
    requireCurrentBase: true, baseStatusEventId: acceptedEventId
  } as AddTeamTodoEventInput), 409);
  const reaccepted = await addTeamTodoEvent(created.todoId, {
    type: 'accepted', operatorPersonKey: fixture.li.personKey, operationId: 'r09-li-accept-current',
    requireCurrentBase: true, baseStatusEventId: reassignedEventId
  } as AddTeamTodoEventInput);
  assert.equal(reaccepted.assignee, fixture.li.personKey);
  assert.equal(reaccepted.events.at(-1)?.type, 'accepted');

  // 评论独立追加，不带 base，两人并发评论都保留。
  const comment1 = await Promise.all([
    addTeamTodoEvent(created.todoId, {
      type: 'comment', operatorPersonKey: fixture.zhang.personKey, operationId: 'r09-comment-a', content: '甲评论'
    } as AddTeamTodoEventInput),
    addTeamTodoEvent(created.todoId, {
      type: 'comment', operatorPersonKey: fixture.li.personKey, operationId: 'r09-comment-b', content: '乙评论'
    } as AddTeamTodoEventInput)
  ]);
  const final = comment1[1];
  assert.deepEqual(
    final.events.filter((event) => event.type === 'comment').map((event) => event.content).sort(),
    ['乙评论', '甲评论'].sort()
  );
  assert.equal(final.status, 'pending');
  assert.equal(final.assignee, fixture.li.personKey);
});

test('v0.189 排除非成员文件夹：候选列表、成员发现、当前操作人与恢复保持原身份', async () => {
  for (const name of ['模板', '03案件库', '待办事项']) fs.mkdirSync(path.join(fixture.workLogRoot, name));
  const initialConfig = await getTeamTodoConfig();
  assert.deepEqual(initialConfig.excludedMemberFolders, []);
  assert.deepEqual(
    initialConfig.members.filter(m => m.available).map(m => m.name).sort(),
    ['03案件库', '张律师', '李律师', '待办事项', '模板'].sort()
  );
  const initialCandidates = initialConfig.memberFolderCandidates!;
  assert.deepEqual(initialCandidates.map(c => c.name).sort(), ['03案件库', '张律师', '李律师', '待办事项', '模板'].sort());
  assert.ok(initialCandidates.every(c => !c.excluded && c.available));
  assert.ok(!JSON.stringify(initialCandidates).includes(fixture.root), '候选列表不得泄漏本机绝对路径');

  const zhang = initialConfig.members.find(m => m.name === '张律师')!;
  await updateTeamTodoConfig({ currentOperatorPersonKey: zhang.personKey });
  assert.equal((await getTeamTodoOverview()).currentOperator?.personKey, zhang.personKey);

  // 排除非成员文件夹与当前操作人文件夹：只保留勾选的李律师；当前操作人被清空。
  const excluded = await updateTeamTodoConfig({ excludedMemberFolders: ['模板', '03案件库', '待办事项', '张律师'] });
  assert.deepEqual(excluded.excludedMemberFolders, ['模板', '03案件库', '待办事项', '张律师']);
  assert.equal(excluded.currentOperatorPersonKey, null, '当前操作人所在文件夹被排除后必须清空');
  assert.deepEqual(excluded.members.filter(m => m.available).map(m => m.name), ['李律师']);
  assert.ok(!excluded.members.some(m => m.name === '张律师'), '被排除的历史成员不得继续作为成员返回');
  const excludedCandidates = excluded.memberFolderCandidates!;
  assert.deepEqual(
    excludedCandidates.filter(c => c.excluded).map(c => c.name).sort(),
    ['03案件库', '张律师', '待办事项', '模板'].sort()
  );
  assert.ok(excludedCandidates.find(c => c.name === '李律师')?.excluded === false);

  const overview = await getTeamTodoOverview();
  assert.deepEqual(overview.members.filter(m => m.available).map(m => m.name), ['李律师']);
  assert.equal(overview.currentOperator, undefined);
  const refreshed = await getTeamTodoConfig();
  assert.deepEqual(refreshed.excludedMemberFolders, ['模板', '03案件库', '待办事项', '张律师']);
  assert.deepEqual(refreshed.members.filter(m => m.available).map(m => m.name), ['李律师']);
  // 持久化在私有配置，不进入共享目录。
  const persisted = JSON.parse(fs.readFileSync(path.join(fixture.deviceA, 'team-todos.json'), 'utf8')) as Record<string, unknown>;
  assert.deepEqual(persisted.excludedMemberFolders, ['模板', '03案件库', '待办事项', '张律师']);
  assert.equal(fs.existsSync(path.join(fixture.todoRoot, 'team-todos.json')), false);
  // 被排除成员不可被选为操作人、绑定微信或写入待办。
  await rejectsStatus(updateTeamTodoConfig({ currentOperatorPersonKey: zhang.personKey }), 400);
  await rejectsStatus(bindWechatUser('excluded-wechat-user', zhang.personKey), 400);
  await rejectsStatus(createTeamTodo({
    content: '被排除成员不得作为记录人', recordedByPersonKey: zhang.personKey,
    operationId: 'excluded-recorder', source: 'workbench'
  }), 400);

  // 重新纳入：同一个 personKey / memberUuid 恢复，不制造重复身份。
  const restored = await updateTeamTodoConfig({ excludedMemberFolders: ['模板', '03案件库', '待办事项'] });
  const restoredZhang = restored.members.find(m => m.name === '张律师');
  assert.ok(restoredZhang?.available);
  assert.equal(restoredZhang.personKey, zhang.personKey);
  assert.equal(restoredZhang.memberUuid, zhang.memberUuid);
  assert.equal(restored.members.filter(m => m.name === '张律师').length, 1);
  assert.equal(restored.members.length, 2);
});

test('v0.189 排除列表校验、NFC 去重与变更 workLogRoot 清空', async () => {
  const invalidValues: unknown[] = [
    '模板', [''], ['   '], ['a/b'], ['a\\b'], ['.'], ['..'], [10], ['x'.repeat(201)],
    Array.from({ length: 201 }, (_, index) => `dir-${index}`)
  ];
  for (const value of invalidValues) {
    await rejectsStatus(updateTeamTodoConfig({ excludedMemberFolders: value as string[] }), 400);
  }
  // 非法请求不得改写已有排除列表。
  await updateTeamTodoConfig({ excludedMemberFolders: ['模板'] });
  await rejectsStatus(updateTeamTodoConfig({ excludedMemberFolders: ['../越界'] }), 400);
  assert.deepEqual((await getTeamTodoConfig()).excludedMemberFolders, ['模板']);

  // NFD / NFC 归一化后去重，目录名按 NFC 匹配。
  fs.mkdirSync(path.join(fixture.workLogRoot, 'Café'));
  const normalized = await updateTeamTodoConfig({
    excludedMemberFolders: [' Caf\u00e9 ', 'Cafe\u0301']
  });
  assert.deepEqual(normalized.excludedMemberFolders, ['Café']);
  assert.ok(!normalized.members.some(m => m.name === 'Café'));
  const persisted = JSON.parse(fs.readFileSync(path.join(fixture.deviceA, 'team-todos.json'), 'utf8')) as { excludedMemberFolders: string[] };
  assert.deepEqual(persisted.excludedMemberFolders, ['Café']);

  // 变更 workLogRoot 清空排除列表，并保持清空独立成员目录与当前操作人的既有语义。
  const explicit = path.join(fixture.root, 'explicit-member');
  fs.mkdirSync(explicit);
  await updateTeamTodoConfig({ memberFolders: [explicit], currentOperatorPersonKey: fixture.zhang.personKey });
  const secondRoot = path.join(fixture.root, 'new-work-logs');
  fs.mkdirSync(path.join(secondRoot, '王律师'), { recursive: true });
  const switched = await updateTeamTodoConfig({ workLogRoot: secondRoot });
  assert.deepEqual(switched.excludedMemberFolders, []);
  assert.equal(switched.memberFolders?.length ?? 0, 0);
  assert.equal(switched.currentOperatorPersonKey, null);
  assert.deepEqual(switched.members.filter(m => m.available).map(m => m.name), ['王律师']);
  const persistedAfterSwitch = JSON.parse(fs.readFileSync(path.join(fixture.deviceA, 'team-todos.json'), 'utf8')) as Record<string, unknown>;
  assert.deepEqual(persistedAfterSwitch.excludedMemberFolders, []);
  assert.equal('memberFolderCandidates' in persistedAfterSwitch, false);
  assert.equal('discoveryWarning' in persistedAfterSwitch, false);
});

test('v0.189 历史待办引用被排除成员时给出明确 issue 且不改派，恢复后消除', async () => {
  const created = await createTeamTodo({
    content: '排除成员的历史任务', recordedByPersonKey: fixture.li.personKey,
    assigneePersonKey: fixture.zhang.personKey, operationId: 'excluded-history-todo', source: 'workbench'
  });
  await updateTeamTodoConfig({ excludedMemberFolders: ['张律师'] });
  let overview = await getTeamTodoOverview();
  assert.ok(!overview.members.some(m => m.name === '张律师'));
  const item = overview.activeItems.find(entry => entry.todoId === created.todoId);
  assert.ok(item, '历史待办不得静默丢失');
  assert.equal(item.assignee, fixture.zhang.personKey, '不得静默改派历史待办');
  assert.equal(item.recordedBy, fixture.li.personKey);
  const excludedIssues = overview.issues.filter(issue => issue.todoId === created.todoId);
  assert.ok(excludedIssues.some(issue => issue.code === 'excluded_member' && issue.message.includes('张律师') && issue.message.includes('张律师')));
  assert.ok(!excludedIssues.some(issue => issue.code === 'unknown_member'), '被排除成员应给出专有 issue 而不是泛化为未知成员');

  await updateTeamTodoConfig({ excludedMemberFolders: [] });
  overview = await getTeamTodoOverview();
  assert.ok(overview.members.some(m => m.name === '张律师' && m.available));
  assert.ok(!overview.issues.some(issue => issue.todoId === created.todoId && issue.code === 'excluded_member'));
  const restoredItem = overview.activeItems.find(entry => entry.todoId === created.todoId);
  assert.equal(restoredItem?.assignee, fixture.zhang.personKey);
});

test('v0.189 显式 memberFolders 独立目录是显式纳入，不受根目录排除名单影响', async () => {
  const explicitRoot = path.join(fixture.root, 'explicit-share');
  const explicitMember = path.join(explicitRoot, '模板');
  fs.mkdirSync(explicitMember, { recursive: true });
  const updated = await updateTeamTodoConfig({
    memberFolders: [explicitMember],
    excludedMemberFolders: ['模板']
  });
  const member = updated.members.find(m => m.name === '模板');
  assert.ok(member?.available, '显式独立成员目录不得因同名排除项被隐藏');
  assert.ok(updated.members.some(m => m.name === '张律师' && m.available));
  assert.ok(updated.members.some(m => m.name === '李律师' && m.available));
});


test('v0.189 排除全部候选文件夹时成员列表为空且状态明确，恢复可回', async () => {
  const zhang = (await getTeamTodoConfig()).members.find(m => m.name === '张律师')!;
  await updateTeamTodoConfig({ currentOperatorPersonKey: zhang.personKey });
  const allExcluded = await updateTeamTodoConfig({ excludedMemberFolders: ['张律师', '李律师'] });
  assert.equal(allExcluded.members.length, 0);
  assert.equal(allExcluded.currentOperatorPersonKey, null);
  assert.ok(allExcluded.memberFolderCandidates?.every(c => c.excluded && c.available));
  const overview = await getTeamTodoOverview();
  assert.deepEqual(overview.members, []);
  assert.equal(overview.currentOperator, undefined);
  const restored = await updateTeamTodoConfig({ excludedMemberFolders: [] });
  assert.deepEqual(restored.members.filter(m => m.available).map(m => m.name).sort(), ['张律师', '李律师']);
});
