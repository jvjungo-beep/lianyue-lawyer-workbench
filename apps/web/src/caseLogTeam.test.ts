import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { CaseLogEntry, TeamLogStatus } from '@litigation/shared';
import { CaseLogPanel } from './components/CaseLogPanel';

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
} = {}) {
  return renderToStaticMarkup(React.createElement(CaseLogPanel, {
    caseId: options.currentCaseId || caseId,
    visible: true,
    timelineSidebar: true,
    initialLogs: options.logs || [],
    initialTeam: options.team,
    initialTeamStatus: teamStatus,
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

test('V5 空态只在本机与团队均无记录时出现，客户导出仍按本机记录可用性禁用', () => {
  const teamOnly = renderPanel({
    logs: [],
    team: { caseId, logs: [teamLog], shared: [] }
  });
  assert.match(teamOnly, /共 1 条/);
  assert.doesNotMatch(teamOnly, /本案暂无办案日志/);
  const exportButton = teamOnly.match(/<button[^>]*>[\s\S]*?导出 Word<\/button>/)?.[0] || '';
  assert.match(exportButton, /disabled=""/, '只有团队只读副本时不得误导导出客户版');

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
