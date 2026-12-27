import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { TeamTodoItem } from '@litigation/shared';
import {
  buildTeamTodoEventRequest,
  canAcceptTeamTodo,
  getTeamTodoEventLabel,
  getTeamTodoStatusVersion,
  getTeamTodoTakeoverState
} from './teamTodo';

function item(overrides: Partial<TeamTodoItem> = {}): TeamTodoItem {
  return {
    todoId: 'todo-r09-fixture',
    content: 'R09合成待办',
    recordedBy: 'person_a',
    assignee: 'person_a',
    status: 'pending',
    active: true,
    createdAt: '2026-12-27T00:00:00.000Z',
    events: [],
    source: 'workbench',
    operationId: 'op-create',
    ...overrides
  };
}

test('R09 接手确认只允许当前受派人，推进版本不办结，改派后需重新确认，请求带 base 与版本', () => {
  const fresh = item({ statusVersion: 0 });
  assert.equal(getTeamTodoTakeoverState(fresh), 'pending');
  assert.equal(canAcceptTeamTodo(fresh, 'person_a'), true);
  assert.equal(canAcceptTeamTodo(fresh, 'person_b'), false);
  const initialRequest = buildTeamTodoEventRequest(fresh, { type: 'accepted' }, 'person_a', 'op-accept');
  assert.equal(initialRequest.baseStatusEventId, null, '初始父事件明确为空');
  assert.equal(initialRequest.expectedStatusVersion, 0);
  assert.equal(initialRequest.requireCurrentBase, true);

  const accepted = item({
    assignee: 'person_b',
    statusVersion: 2,
    events: [
      { eventId: 'e-reassigned', type: 'reassigned', operator: 'person_a', createdAt: '2026-12-27T01:00:00.000Z', operationId: 'op-reassign', baseStatusEventId: 'e-accept-a', assigneePersonKey: 'person_b' },
      { eventId: 'e-accept-b', type: 'accepted', operator: 'person_b', createdAt: '2026-12-27T02:00:00.000Z', operationId: 'op-accept-b', baseStatusEventId: 'e-reassigned' }
    ]
  });
  assert.equal(getTeamTodoTakeoverState(accepted), 'accepted');
  assert.equal(canAcceptTeamTodo(accepted, 'person_b'), false, '已接手不可重复确认');
  assert.equal(getTeamTodoEventLabel({ eventId: 'e', type: 'accepted', operator: 'x', createdAt: '', operationId: 'op' }), '确认接手');
  assert.equal(getTeamTodoStatusVersion(accepted), 2);
  const nextRequest = buildTeamTodoEventRequest(accepted, { type: 'completed' }, 'person_b', 'op-complete');
  assert.equal(nextRequest.baseStatusEventId, 'e-accept-b');
  assert.equal(nextRequest.expectedStatusVersion, 2);
  assert.equal(canAcceptTeamTodo(item({ assignee: 'person_a', events: [{ eventId: 'e-r', type: 'reassigned', operator: 'x', createdAt: '', operationId: 'op-r', baseStatusEventId: 'e0', assigneePersonKey: 'person_a' }] }), 'person_a'), true, '改派后新受派人需重新确认');
});

test('R09 设置/案页/待办详情展示核对状态、授权截止、设备未知与接手入口，不把目录写入冒充中央确认', () => {
  const settings = fs.readFileSync(new URL('./components/TeamCollabSettings.tsx', import.meta.url), 'utf8');
  assert.match(settings, /保护级别/);
  assert.match(settings, /目录已写.*不代表中央已收/);
  assert.match(settings, /试点受理/);
  assert.match(settings, /中央持久确认/);
  assert.match(settings, /设备版本确认/);
  assert.match(settings, /授权有效期至/);
  assert.match(settings, /接手建议上限.*8.*小时/);
  assert.match(settings, /逐条回执/);
  const caseLog = fs.readFileSync(new URL('./components/CaseLogPanel.tsx', import.meta.url), 'utf8');
  assert.match(caseLog, /授权至：/);
  assert.match(caseLog, /核权：/);
  assert.match(caseLog, /中央持久确认：/);
  assert.match(caseLog, /设备版本：/);
  const panel = fs.readFileSync(new URL('./components/TeamTodoPanel.tsx', import.meta.url), 'utf8');
  assert.match(panel, /接手确认/);
  assert.match(panel, /你是当前负责人；确认接手只确认收到任务，不办结，改派后需重新确认/);
  assert.match(panel, /等待 \{teamTodoMemberName\(members, selectedTodo\.assignee\)\} 接手，可改派给其他负责人/);
  assert.match(panel, /canAcceptTeamTodo/);
  assert.match(panel, /type: 'accepted'/);
});

test('R10c 未委托日志空列表/日志行均有历史与已删入口；复制只进草稿，回退固定预览/原号/一次性确认', () => {
  const daily = fs.readFileSync(new URL('./components/DailyCaseLog.tsx', import.meta.url), 'utf8');
  assert.match(daily, /未委托日志历史／已删（空列表也可找回）/);
  assert.match(daily, /onCopyToDraft=\{copyUnassignedHistoryToDraft\}/);
  assert.match(daily, /只进入草稿，未改动正式日志/);
  const panel = fs.readFileSync(new URL('./components/UnassignedLogHistoryPanel.tsx', import.meta.url), 'utf8');
  assert.match(panel, /历史／回退/);
  assert.match(panel, /找回已删/);
  assert.match(panel, /版本待核实（离线）/);
  assert.match(panel, /来源版本/);
  assert.match(panel, /当前正式版/);
  assert.match(panel, /当前草稿（不写正式版）/);
  assert.match(panel, /返回.*固定操作号|固定操作号/);
  assert.match(panel, /建立当前版基线/);
  assert.match(panel, /api\.createUnassignedRestorePreview/);
  assert.match(panel, /api\.confirmUnassignedRestore/);
  assert.match(panel, /api\.restoreUnassignedLog/);
  assert.match(panel, /已删恢复需一次性确认/);
  const api = fs.readFileSync(new URL('./api/teamCollab.ts', import.meta.url), 'utf8');
  for (const path of [
    '/api/team-collab/unassigned-logs',
    '/api/team-collab/unassigned-logs/deleted',
    '/api/team-collab/unassigned-logs/versions',
    '/api/team-collab/unassigned-logs/restore-preview',
    '/api/team-collab/unassigned-logs/confirm',
    '/api/team-collab/unassigned-logs/restore'
  ]) assert.ok(api.includes(path), path);
});

test('R10a/R10b 备份设置使用批准目录候选与一次性 selectionId，展示只读盘点且不提供后台删除', () => {
  const source = fs.readFileSync(new URL('./components/LogBackupSettings.tsx', import.meta.url), 'utf8');
  assert.match(source, /刷新批准目录候选/);
  assert.match(source, /无需手填路径/);
  assert.match(source, /api\.selectLogBackup/);
  assert.match(source, /selectionId: activeSelection\.selectionId/);
  assert.match(source, /verificationParts/);
  assert.match(source, /可恢复性/);
  assert.match(source, /已验包不等于整机可恢复；仍需恢复原库或重新连接团队/);
  assert.match(source, /只读容量盘点（不删除、不后台清理）/);
  assert.match(source, /预计可释放/);
  assert.match(source, /清理执行：已停用/);
  assert.match(source, /从旧记录重新选择并复核/);
  assert.doesNotMatch(source, /approval|pathApproved/);
  const api = fs.readFileSync(new URL('./api/teamCollab.ts', import.meta.url), 'utf8');
  assert.match(api, /\/api\/team-collab\/log-backups\/select/);
  assert.match(api, /\/api\/team-collab\/log-backups\/inventory/);
});
