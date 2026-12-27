import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { TeamTodoPanel } from './components/TeamTodoPanel';
import { getTeamTodoEventActionText, subscribeTeamTodoSettingsChanged, TEAM_TODO_SETTINGS_CHANGED_EVENT } from './teamTodo';

test('UX3 团队任务面板顶部可快速切换当前操作人，选中即保存并刷新，无需进入大设置弹窗', () => {
  const panel = fs.readFileSync(new URL('./components/TeamTodoPanel.tsx', import.meta.url), 'utf8');
  assert.match(panel, /aria-label="快速切换当前操作人"/);
  assert.match(panel, /teamTodoApi\.updateConfig\(\{ currentOperatorPersonKey: nextKey \}\)/);
  assert.match(panel, /当前操作人已切换为/);
  assert.match(panel, /await load\(\{ preserveConflicts: true \}\)/);
  assert.match(panel, /window\.dispatchEvent\(new Event\(TEAM_TODO_SETTINGS_CHANGED_EVENT\)\)/);
  assert.match(panel, /TEAM_TODO_SETTINGS_CHANGED_EVENT/);
  assert.match(panel, /记录自己的任务/);
  assert.match(panel, /给\{column\.name\}新增任务/);
  assert.match(panel, /派活人/);
  const html = renderToStaticMarkup(React.createElement(TeamTodoPanel, {
    open: true, onClose: () => {}, cases: []
  }));
  assert.match(html, /团队任务/);
  assert.match(html, /快速切换当前操作人/);
  assert.match(html, /当前操作人：/);
});

test('UX3 设置弹窗将日志备份与恢复、微信署名绑定折叠到高级设置，不挤占当前操作人首屏', () => {
  const settings = fs.readFileSync(new URL('./components/TeamTodoSettings.tsx', import.meta.url), 'utf8');
  assert.match(settings, /<details[^>]*>[\s\S]*?高级设置：日志备份与恢复[\s\S]*?<LogBackupSettings/);
  assert.match(settings, /<details[^>]*>[\s\S]*?高级设置：微信署名绑定（可选）[\s\S]*?微信署名绑定/);
  assert.match(settings, /当前团队任务操作人/);
  assert.match(settings, /保存目录与操作人/);
  assert.doesNotMatch(settings, /Append-Only/);
});

test('UX5/UX6/UX7 统一任务入口与术语、关键节点口径与视图切换回归断言', () => {
  const schedule = fs.readFileSync(new URL('./components/TeamSchedulePage.tsx', import.meta.url), 'utf8');
  assert.match(schedule, /\n\s*新增任务\n/);
  assert.doesNotMatch(schedule, /新增任务 \/ 派活/);
  assert.match(schedule, /开庭与保全关键节点/);
  assert.match(schedule, /团队任务见下方排期/);
  assert.match(schedule, /创建任务/);
  assert.match(schedule, /setViewMode\(key\)/);
  assert.match(schedule, /viewMode === 'week'/);
  assert.match(schedule, /viewMode === 'month'/);
  const settingsModal = fs.readFileSync(new URL('./components/SettingsModal.tsx', import.meta.url), 'utf8');
  assert.match(settingsModal, /label: '团队任务'/);
  const today = fs.readFileSync(new URL('./components/TodayDashboard.tsx', import.meta.url), 'utf8');
  assert.match(today, /打开团队任务、历史回复与人员分栏/);
  const panel = fs.readFileSync(new URL('./components/TeamTodoPanel.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(panel, /记录自己的待办/);
  assert.doesNotMatch(panel, /确认派活/);
  assert.doesNotMatch(panel, /待办正文/);
});

test('v0.187 P2-2 失败提示按动作精确映射，改派弹窗内部展示 operationError', () => {
  const schedule = fs.readFileSync(new URL('./components/TeamSchedulePage.tsx', import.meta.url), 'utf8');
  assert.match(schedule, /getTeamTodoEventActionText\(input\.type\)\}失败/);
  assert.doesNotMatch(schedule, /input\.type === 'reassigned' \? '改派' : '办结'\}失败/);
  assert.match(schedule, /改派任务[\s\S]*?\{operationError && <p role="alert"[\s\S]*?<\/form>/);
  assert.equal(getTeamTodoEventActionText('reassigned'), '改派');
  assert.equal(getTeamTodoEventActionText('accepted'), '接手');
  assert.equal(getTeamTodoEventActionText('completed'), '办结');
  assert.equal(getTeamTodoEventActionText('comment'), '回复');
});

test('v0.187 P2-4 TeamLogControls 术语统一为团队任务/当前操作人', () => {
  const controls = fs.readFileSync(new URL('./components/TeamLogControls.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(controls, /团队待办/);
  assert.doesNotMatch(controls, /当前记录人/);
  assert.doesNotMatch(controls, /团队记录人/);
  assert.match(controls, /设置 → 团队任务选择目录和当前操作人/);
  assert.match(controls, /当前署名与当前操作人不一致/);
  assert.match(controls, /未署名记录将以当前操作人发布/);
});

test('v0.188 P2-A TeamSchedulePage 订阅操作人设置变更：注册、事件刷新、防重入与卸载清理', () => {
  const schedule = fs.readFileSync(new URL('./components/TeamSchedulePage.tsx', import.meta.url), 'utf8');
  assert.match(schedule, /const unsubscribe = subscribeTeamTodoSettingsChanged\(/);
  assert.match(schedule, /if \(disposed \|\| inflight\) return;/);
  assert.match(schedule, /refreshAllRef\.current\(\{ preserveConflicts: true \}\)/);
  assert.match(schedule, /refreshAllRef\.current = refreshAll/);
  assert.match(schedule, /disposed = true;/);
  assert.match(schedule, /inflight = null;/);
  assert.match(schedule, /unsubscribe\(\);/);

  const listeners = new Map<string, Set<() => void>>();
  const fakeWindow = {
    addEventListener: (type: string, handler: () => void) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(handler);
    },
    removeEventListener: (type: string, handler: () => void) => {
      listeners.get(type)?.delete(handler);
    }
  };
  const globalRecord = globalThis as unknown as { window?: unknown };
  const previous = globalRecord.window;
  globalRecord.window = fakeWindow;
  try {
    let delivered = 0;
    const unsubscribe = subscribeTeamTodoSettingsChanged(() => { delivered += 1; });
    assert.equal(listeners.get(TEAM_TODO_SETTINGS_CHANGED_EVENT)?.size, 1);
    for (const listener of listeners.get(TEAM_TODO_SETTINGS_CHANGED_EVENT) || []) listener();
    assert.equal(delivered, 1);
    unsubscribe();
    assert.equal(listeners.get(TEAM_TODO_SETTINGS_CHANGED_EVENT)?.size ?? 0, 0);
  } finally {
    if (previous === undefined) delete globalRecord.window;
    else globalRecord.window = previous;
  }
});

test('v0.188 P2-B 新增任务弹窗内联展示创建错误并保留草稿可重试原请求', () => {
  const schedule = fs.readFileSync(new URL('./components/TeamSchedulePage.tsx', import.meta.url), 'utf8');
  assert.match(schedule, /新增任务[\s\S]*?\{operationError && <p role="alert"[\s\S]*?<button type="submit"/);
  assert.match(schedule, /createRequestRef\.current \? '重试原请求'/);
  const panel = fs.readFileSync(new URL('./components/TeamTodoPanel.tsx', import.meta.url), 'utf8');
  assert.match(panel, /formAssignee !== null[\s\S]*?\{createError && <p role="alert"[\s\S]*?<\/form>/);
  assert.match(panel, /createError \? '重试提交' : '创建任务'/);
});


test('v0.189 设置页成员文件夹复选框可排除/恢复并随保存提交，空态与同目录提示非阻塞', () => {
  const settings = fs.readFileSync(new URL('./components/TeamTodoSettings.tsx', import.meta.url), 'utf8');
  assert.match(settings, /config\?\.memberFolderCandidates \|\| \[\]/);
  assert.match(settings, /type="checkbox"/);
  assert.match(settings, /aria-label=\{`\$\{candidate\.name\} 作为团队成员`\}/);
  assert.match(settings, /const included = event\.target\.checked;/);
  assert.match(settings, /setTeamTodoMemberFolderIncluded\(current, candidate\.name, included\)/);
  assert.match(settings, /excludedMemberFolders: excludedFolders/);
  assert.match(settings, /只影响本机成员识别；不会移动或删除任何文件/);
  assert.match(settings, /\{excluded \? '已排除' : '已纳入'\}/);
  assert.match(settings, /当前操作人/);
  assert.match(settings, /重新勾选「作为团队成员」并保存即可恢复/);
  assert.match(settings, /sameTeamTodoRootPath\(workLogRoot, todoRoot\)/);
  assert.match(settings, /建议分开设置/);
  assert.match(settings, /即使相同也不阻止保存/);
  assert.match(settings, /window\.dispatchEvent\(new Event\(TEAM_TODO_SETTINGS_CHANGED_EVENT\)\)/);
  assert.match(settings, /resolveTeamWorkLogRootSelection\(current, selected/);
  assert.match(settings, /excludedMemberFolders: excludedFolders \}/);
  assert.match(settings, /currentOperatorExcluded \? null : currentOperatorPersonKey \|\| null/);
  assert.match(settings, /if \(!included && candidate\.personKey && candidate\.personKey === currentOperatorPersonKey\) setCurrentPersonKey\(''\)/);
  // 既有折叠高级项与保存按钮保持。
  assert.match(settings, /保存目录与操作人/);
  assert.match(settings, /高级设置：日志备份与恢复/);
  assert.match(settings, /高级设置：微信署名绑定（可选）/);
});

test('v0.189 操作人/成员设置变更广播后团队任务面板订阅并刷新', () => {
  const panel = fs.readFileSync(new URL('./components/TeamTodoPanel.tsx', import.meta.url), 'utf8');
  assert.match(panel, /subscribeTeamTodoSettingsChanged\(/);
  assert.match(panel, /inflight = load\(\{ preserveConflicts: true \}\)/);
  assert.match(panel, /inflight = null/);
  assert.match(panel, /unsubscribe\(\)/);
  assert.match(panel, /if \(disposed \|\| inflight\) return;/);
  // 保存后设置页会回传服务端已过滤的成员列表，chips 与下拉只使用 config.members。
  assert.match(panel, /const members = useMemo\(\(\) => config\?\.members \|\| overview\.members \|\| \[\]/);
});
