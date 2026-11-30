import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CASE_QUICK_COMMANDS, CASE_WORKSPACE_TABS, DEFAULT_CASE_TAB } from './caseWorkspace';

test('单案工作区默认进入办案，四个主功能使用真实互斥页签', () => {
  assert.equal(DEFAULT_CASE_TAB, 'assistant');
  assert.deepEqual(CASE_WORKSPACE_TABS.map((tab) => tab.id), ['assistant', 'deadlines', 'logs', 'info']);
  assert.equal(new Set(CASE_WORKSPACE_TABS.map((tab) => tab.id)).size, 4);
});

test('常用工作只有一套配置，读当前材料必须绑定预览文件', () => {
  assert.equal(CASE_QUICK_COMMANDS.length, 4);
  assert.equal(new Set(CASE_QUICK_COMMANDS.map((command) => command.label)).size, 4);
  assert.equal(CASE_QUICK_COMMANDS.find((command) => command.id === 'doc-deep-read')?.requireDoc, true);
  assert.ok(CASE_QUICK_COMMANDS.every((command) => command.prompt.length > 0));
});
