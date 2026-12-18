import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CASE_QUICK_COMMANDS,
  CASE_WORKSPACE_TABS,
  DEADLINE_DRAG_MIME,
  DEFAULT_CASE_TAB,
  normalizeCaseWorkspaceTab
} from './caseWorkspace';

test('单案工作区默认进入办案，待办与日志合为同一页签且兼容旧页签映射', () => {
  assert.equal(DEFAULT_CASE_TAB, 'assistant');
  assert.deepEqual(CASE_WORKSPACE_TABS.map((tab) => tab.id), ['assistant', 'fact-chronology', 'todos-logs', 'info']);
  assert.equal(new Set(CASE_WORKSPACE_TABS.map((tab) => tab.id)).size, 4);
  assert.equal(normalizeCaseWorkspaceTab('deadlines'), 'todos-logs');
  assert.equal(normalizeCaseWorkspaceTab('logs'), 'todos-logs');
  assert.equal(normalizeCaseWorkspaceTab('todos-logs'), 'todos-logs');
  assert.equal(normalizeCaseWorkspaceTab('info'), 'info');
  assert.equal(normalizeCaseWorkspaceTab('assistant'), 'assistant');
  assert.equal(normalizeCaseWorkspaceTab(undefined), 'assistant');
  assert.equal(DEADLINE_DRAG_MIME, 'application/x-litigation-deadline-id');
});

test('常用工作只有一套配置，读当前材料必须绑定预览文件', () => {
  assert.equal(CASE_QUICK_COMMANDS.length, 4);
  assert.equal(new Set(CASE_QUICK_COMMANDS.map((command) => command.label)).size, 4);
  assert.equal(CASE_QUICK_COMMANDS.find((command) => command.id === 'doc-deep-read')?.requireDoc, true);
  assert.ok(CASE_QUICK_COMMANDS.every((command) => command.prompt.length > 0));
});
