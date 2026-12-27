import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { TeamTodoPanel } from './components/TeamTodoPanel';

test('UX3 团队任务面板顶部可快速切换当前操作人，选中即保存并刷新，无需进入大设置弹窗', () => {
  const panel = fs.readFileSync(new URL('./components/TeamTodoPanel.tsx', import.meta.url), 'utf8');
  assert.match(panel, /aria-label="快速切换当前操作人"/);
  assert.match(panel, /teamTodoApi\.updateConfig\(\{ currentOperatorPersonKey: nextKey \}\)/);
  assert.match(panel, /当前操作人已切换为/);
  assert.match(panel, /await load\(\{ preserveConflicts: true \}\)/);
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
