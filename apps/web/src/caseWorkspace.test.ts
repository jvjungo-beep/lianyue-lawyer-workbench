import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CASE_QUICK_COMMANDS,
  CASE_WORKSPACE_TABS,
  DEADLINE_DRAG_MIME,
  DEFAULT_CASE_TAB,
  DEFAULT_TAB_PANEL_LAYOUT,
  normalizeCaseWorkspaceTab
} from './caseWorkspace';

test('单案工作区默认进入办案，含事实梳理的五个独立页签并兼容旧页签映射', () => {
  assert.equal(DEFAULT_CASE_TAB, 'assistant');
  assert.deepEqual(CASE_WORKSPACE_TABS.map((tab) => tab.id), ['assistant', 'fact-chronology', 'todos', 'logs', 'info']);
  assert.equal(new Set(CASE_WORKSPACE_TABS.map((tab) => tab.id)).size, 5);
  assert.equal(normalizeCaseWorkspaceTab('deadlines'), 'todos');
  assert.equal(normalizeCaseWorkspaceTab('todos-logs'), 'todos');
  assert.equal(normalizeCaseWorkspaceTab('todos'), 'todos');
  assert.equal(normalizeCaseWorkspaceTab('logs'), 'logs');
  assert.equal(normalizeCaseWorkspaceTab('fact-chronology'), 'fact-chronology');
  assert.equal(normalizeCaseWorkspaceTab('info'), 'info');
  assert.equal(normalizeCaseWorkspaceTab('assistant'), 'assistant');
  assert.equal(normalizeCaseWorkspaceTab(undefined), 'assistant');
  assert.equal(DEADLINE_DRAG_MIME, 'application/x-litigation-deadline-id');
  assert.deepEqual(DEFAULT_TAB_PANEL_LAYOUT.assistant, { showTree: true, showPreview: true });
  assert.deepEqual(DEFAULT_TAB_PANEL_LAYOUT['fact-chronology'], { showTree: true, showPreview: false });
  assert.deepEqual(DEFAULT_TAB_PANEL_LAYOUT.todos, { showTree: true, showPreview: false });
  assert.deepEqual(DEFAULT_TAB_PANEL_LAYOUT.logs, { showTree: false, showPreview: true });
  assert.deepEqual(DEFAULT_TAB_PANEL_LAYOUT.info, { showTree: true, showPreview: false });
});

test('常用工作只有一套配置，读当前材料必须绑定预览文件', () => {
  assert.equal(CASE_QUICK_COMMANDS.length, 4);
  assert.equal(new Set(CASE_QUICK_COMMANDS.map((command) => command.label)).size, 4);
  assert.equal(CASE_QUICK_COMMANDS.find((command) => command.id === 'doc-deep-read')?.requireDoc, true);
  assert.ok(CASE_QUICK_COMMANDS.every((command) => command.prompt.length > 0));
});
