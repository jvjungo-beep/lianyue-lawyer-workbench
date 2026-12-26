import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { CaseLogEntry, CaseProfile, TeamLogStatus } from '@litigation/shared';
import { CaseLogPanel } from './components/CaseLogPanel';
import { CaseContextBar } from './components/CaseContextBar';
import * as caseLogHelpers from './caseLogTeam';

const badgeHelpers = caseLogHelpers as typeof caseLogHelpers & {
  readCaseLogCount?: (
    caseId: string,
    readLocal: () => Promise<CaseLogEntry[]>,
    readTeam: () => Promise<{ caseId: string; logs: CaseLogEntry[]; shared: string[] }>
  ) => Promise<number>;
};

const caseId = 'case-v5-team';

function log(id: string, content: string, options: Partial<CaseLogEntry> = {}): CaseLogEntry {
  return {
    id,
    caseId,
    caseName: 'V5 团队日志测试案',
    date: '2026-12-21',
    content,
    source: 'manual',
    authorId: 'author-local',
    authorName: '本机律师',
    createdAt: '2026-12-21T08:00:00.000Z',
    ...options
  };
}

const localLog = log('local-log', '本机工作记录');
const teamLog = log('team-log', '其他成员共享记录', {
  caseId,
  authorId: null,
  authorName: '团队律师',
  teamReadOnly: true,
  createdAt: '2026-12-21T09:00:00.000Z'
});
const teamStatus: TeamLogStatus = {
  enabled: true,
  member: '本机律师',
  scope: 'scope-v5',
  root: '/private/team-log-root',
  pending: 0,
  published: 1,
  degraded: false,
  issues: [],
  unmapped: []
};

function renderPanel(options: {
  currentCaseId?: string;
  logs?: CaseLogEntry[];
  team?: { caseId: string; logs: CaseLogEntry[]; shared: string[] };
  initialError?: string;
  initialReadFailed?: boolean;
} = {}) {
  return renderToStaticMarkup(React.createElement(CaseLogPanel, {
    caseId: options.currentCaseId || caseId,
    visible: true,
    timelineSidebar: true,
    initialLogs: options.logs || [],
    initialTeam: options.team,
    initialTeamStatus: teamStatus,
    initialError: options.initialError,
    initialReadFailed: options.initialReadFailed,
    onDocumentsChanged: async () => {},
    onPreviewDocument: () => {}
  } as never));
}

function article(html: string, id: string): string {
  return html.match(new RegExp(`<article[^>]*data-log-id="${id}"[\\s\\S]*?</article>`))?.[0] || '';
}

test('V5 时间线真实挂载可折叠团队控件，合并本机与团队日志且团队记录只读', () => {
  const html = renderPanel({
    logs: [localLog],
    team: { caseId, logs: [teamLog], shared: [localLog.id] }
  });

  assert.match(html, /<details[^>]*open=""/, '团队控件应可折叠且默认展开');
  assert.match(html, /<summary[^>]*>[\s\S]*坚果云协作/, 'V5 应挂载 TeamLogControls');
  assert.match(html, /记一条新日志/, '保留 V5 单行快记');
  assert.match(html, /本机工作记录/);
  assert.match(html, /其他成员共享记录/);
  assert.match(html, /共 2 条/, '标题与底部计数应包含本机和团队记录');
  assert.match(html, /已加入同步/);
  assert.match(html, /删除时将追加撤回通知/);

  const readonlyArticle = article(html, teamLog.id);
  assert.match(readonlyArticle, /团队 · 只读/);
  assert.doesNotMatch(readonlyArticle, /aria-label="编辑日志/);
  assert.doesNotMatch(readonlyArticle, /aria-label="删除日志/);
  assert.doesNotMatch(readonlyArticle, /确认删除这条工作日志/);

  const editableArticle = article(html, localLog.id);
  assert.match(editableArticle, /aria-label="编辑日志/);
  assert.match(editableArticle, /aria-label="删除日志/);
});

test('日志面板提供不可对客勾选入口，内部记录在时间线显示明确标记', () => {
  const panelSource = fs.readFileSync(new URL('./components/CaseLogPanel.tsx', import.meta.url), 'utf8');
  assert.match(panelSource, /不可对客（仅内部记录，导出客户版时默认排除）/);
  assert.match(panelSource, /clientVisible: false/);
  const internalLog = log('internal-log', '内部底稿不对客', { clientVisible: false });
  const html = renderPanel({ logs: [localLog, internalLog], team: { caseId, logs: [], shared: [] } });
  const internalArticle = article(html, internalLog.id);
  assert.match(internalArticle, /内部记录 · 不对客/);
  const normalArticle = article(html, localLog.id);
  assert.doesNotMatch(normalArticle, /内部记录 · 不对客/);
});

test('V5 空态只在本机与团队均无记录时出现，客户导出仍按本机记录可用性禁用', () => {
  const teamOnly = renderPanel({
    logs: [],
    team: { caseId, logs: [teamLog], shared: [] }
  });
  assert.match(teamOnly, /共 1 条/);
  assert.doesNotMatch(teamOnly, /本案暂无办案日志/);
  const exportButton = teamOnly.match(/<button[^>]*>[\s\S]*?导出客户版<\/button>/)?.[0] || '';
  assert.match(exportButton, /disabled=""/, '只有团队只读副本时不得误导导出客户版');
  assert.match(teamOnly, /一键导出本机备份/);
  assert.match(teamOnly, /已删除/);

  const empty = renderPanel({ logs: [], team: { caseId, logs: [], shared: [] } });
  assert.match(empty, /共 0 条/);
  assert.match(empty, /本案暂无办案日志/);
});

test('切案后不得展示上一案件团队记录或共享标记', () => {
  const html = renderPanel({
    logs: [localLog],
    team: { caseId: 'case-before-switch', logs: [teamLog], shared: [localLog.id] }
  });
  assert.match(html, /本机工作记录/);
  assert.doesNotMatch(html, /其他成员共享记录/);
  assert.doesNotMatch(html, /已加入同步/);
  assert.match(html, /共 1 条/);
});

test('纯 helper 将时间线与客户导出数据源分离，旧案件团队数据永不并入', async () => {
  const helpers = await import('./caseLogTeam');
  const view = helpers.buildCaseLogView(caseId, [localLog], {
    caseId,
    logs: [teamLog],
    shared: [localLog.id]
  });
  assert.deepEqual(view.timeline.map((entry) => entry.id), [teamLog.id, localLog.id]);
  assert.deepEqual(view.customerExport.map((entry) => entry.id), [localLog.id]);
  assert.equal(view.localCount, 1);
  assert.equal(view.teamCount, 1);
  assert.equal(view.totalCount, 2);
  assert.deepEqual(view.shared, [localLog.id]);
  assert.match(helpers.caseLogDeleteNotice(true), /撤回通知/);
  assert.doesNotMatch(helpers.caseLogDeleteNotice(false), /撤回通知/);

  const stale = helpers.buildCaseLogView(caseId, [localLog], {
    caseId: 'case-before-switch',
    logs: [teamLog],
    shared: [localLog.id]
  });
  assert.deepEqual(stale.timeline.map((entry) => entry.id), [localLog.id]);
  assert.deepEqual(stale.customerExport.map((entry) => entry.id), [localLog.id]);
  assert.deepEqual(stale.shared, []);
});

test('V5 快记收起时仍有常驻错误出口，读取失败不得伪装成真实空态', () => {
  const html = renderPanel({
    logs: [],
    team: { caseId, logs: [], shared: [] },
    initialError: '日志读取失败：模拟数据库不可用',
    initialReadFailed: true
  });
  assert.match(html, /记一条新日志/, '快记默认收起');
  assert.match(html, /role="alert"[^>]*>[\s\S]*?日志读取失败：模拟数据库不可用/);
  assert.doesNotMatch(html, /本案暂无办案日志/);
  assert.match(html, /暂时无法核实|读取失败，暂不能确认是否为空/);

  const exportFailure = renderPanel({ initialError: '导出失败：模拟磁盘写入失败' });
  assert.match(exportFailure, /role="alert"[^>]*>[\s\S]*?导出失败：模拟磁盘写入失败/);
  const editFailure = renderPanel({ logs: [localLog], initialError: '编辑失败：模拟保存冲突' });
  assert.match(editFailure, /role="alert"[^>]*>[\s\S]*?编辑失败：模拟保存冲突/);
  const deleteFailure = renderPanel({ logs: [localLog], initialError: '删除失败：模拟撤回失败' });
  assert.match(deleteFailure, /role="alert"[^>]*>[\s\S]*?删除失败：模拟撤回失败/);
});

test('日志角标读取与合并时间线使用同一本机加团队口径，旧案件团队记录不计入', async () => {
  const readCount = badgeHelpers.readCaseLogCount;
  assert.equal(typeof readCount, 'function', 'App 与 CaseLogPanel 应复用合并计数读取 helper');
  const count = await readCount!(caseId, async () => [localLog], async () => ({
    caseId,
    logs: [teamLog],
    shared: [localLog.id]
  }));
  assert.equal(count, 2);
  const staleCount = await readCount!(caseId, async () => [localLog], async () => ({
    caseId: 'case-before-switch',
    logs: [teamLog],
    shared: []
  }));
  assert.equal(staleCount, 1);

  const html = renderToStaticMarkup(React.createElement(CaseContextBar, {
    profile: {
      caseName: 'V5 团队日志测试案', stage: '审理中', attorney: '张律师', caseNumber: '（2026）测1号'
    } as CaseProfile,
    activeTab: 'logs',
    showTree: true,
    showPreview: false,
    logCount: count,
    onSelectTab: () => {},
    onToggleTree: () => {},
    onTogglePreview: () => {}
  }));
  const logsTab = html.match(/<button[^>]*id="case-tab-logs"[\s\S]*?<\/button>/)?.[0] || '';
  assert.match(logsTab, />2</, '页签角标应展示本机与团队合计 2 条');
});
