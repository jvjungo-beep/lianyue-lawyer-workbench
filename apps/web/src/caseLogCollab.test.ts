import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type {
  CaseLogEntry,
  CaseLogVersion,
  CollabSyncStatus,
  LocalLogDraft,
  LogBackupJob,
  TeamPerson,
  TeamTodoItem,
  TeamTodoOverview
} from '@litigation/shared';
import { CaseLogPanel } from './components/CaseLogPanel';
import { TeamLogControls } from './components/TeamLogControls';
import { TeamSchedulePage } from './components/TeamSchedulePage';
import { buildCaseLogView } from './caseLogTeam';
import {
  canShowBackupSuccess,
  caseLogDraftId,
  controlledBackupFilePath,
  diffCaseLogText,
  isCommittedOperation,
  normalizeLogBackupJob,
  readRevisionConflict,
  reuseLogOperation,
  shouldDiscardSubmittedDraft,
  rememberVerifiedBackupScope,
  verifiedBackupIdForCase
} from './caseLogRecovery';
import { groupTeamTodosByAssignee, teamTodoColumnKey } from './teamTodo';

const caseId = 'case-collab';
const remoteStatus: CollabSyncStatus = {
  mode: 'remote', configured: true, workspaceId: 'workspace-a', memberUuid: 'member-a', epoch: 3,
  lastSyncedAt: '2026-12-24T08:00:00.000Z', degraded: false, stale: false, pendingCount: 1, conflictCount: 0
};

function entry(id: string, patch: Partial<CaseLogEntry> = {}): CaseLogEntry {
  return {
    id, caseId, caseName: '协作测试案', date: '2026-12-24', content: '正文',
    source: 'manual', authorId: 'lawyer-a', authorName: '同名律师',
    createdAt: '2026-12-24T07:00:00.000Z', ...patch
  };
}

function draft(version: number, content: string): LocalLogDraft {
  return {
    draftId: 'draft-a', ownerKey: 'lawyer-a', scope: 'private', caseId,
    date: '2026-12-24', content, version, updatedAt: '2026-12-24T07:00:00.000Z'
  };
}

test('原始空白与 CRLF 参与固定请求，同请求复用操作号，变化后绝不异参复用', () => {
  const original = { date: '2026-12-24', content: '  第一行\r\n第二行  ', authorId: 'lawyer-a' };
  const first = reuseLogOperation(null, original, () => 'operation-original');
  const retry = reuseLogOperation(first, { ...original }, () => 'must-not-generate');
  assert.strictEqual(retry, first);
  assert.equal(retry.content, original.content);
  const changed = reuseLogOperation(first, { ...original, content: `${original.content}\n` }, () => 'operation-new');
  assert.equal(changed.operationId, 'operation-new');
  const internal = reuseLogOperation(first, { ...original, clientVisible: false }, () => 'operation-visible-toggle');
  assert.equal(internal.operationId, 'operation-visible-toggle', '切换不可对客必须生成新操作号');
  assert.equal(internal.clientVisible, false);
  const internalRetry = reuseLogOperation(internal, { ...original, clientVisible: false }, () => 'must-not-generate');
  assert.strictEqual(internalRetry, internal);
  assert.equal(caseLogDraftId('lawyer-a', null), caseLogDraftId('lawyer-a', null));
  assert.notEqual(caseLogDraftId('lawyer-a', null), caseLogDraftId('lawyer-b', null));
});

test('草稿只按已提交的 ID + 版本 + 原文清理，迟响应不能删更新版', () => {
  const submitted = { draftId: 'draft-a', draftVersion: 2, date: '2026-12-24', content: '提交版\r\n' };
  assert.equal(shouldDiscardSubmittedDraft(submitted, { ...draft(2, '提交版\r\n'), date: '2026-12-24' }), true);
  assert.equal(shouldDiscardSubmittedDraft(submitted, { ...draft(3, '提交版\r\n'), date: '2026-12-24' }), false);
  assert.equal(shouldDiscardSubmittedDraft(submitted, { ...draft(2, '新稿'), date: '2026-12-24' }), false);
  assert.equal(shouldDiscardSubmittedDraft(submitted, undefined), false);
});

test('409 冲突可从本机 details 或远程 details.details 读取，不自动合成最新版', () => {
  const currentVersion = { logId: 'log-a', revision: 4 } as CaseLogVersion;
  const conflict = readRevisionConflict({
    status: 409,
    details: { code: 'REVISION_CONFLICT', details: { logId: 'log-a', expectedRevision: 3, currentVersion } }
  });
  assert.equal(conflict?.code, 'REVISION_CONFLICT');
  assert.equal(conflict?.expectedRevision, 3);
  assert.strictEqual(conflict?.currentVersion, currentVersion);
  assert.equal(readRevisionConflict({ status: 409, code: 'IDEMPOTENCY_MISMATCH' }), null);
});

test('逐版差异保留 CRLF 与空白，不先规范化正文', () => {
  const diff = diffCaseLogText('  甲\r\n相同  ', '  甲\n相同  \n新增  ');
  assert.ok(diff.lines.some((line) => line.kind === 'removed' && line.text.includes('\r')));
  assert.ok(diff.lines.some((line) => line.kind === 'added' && line.text === '新增  '));
  assert.ok(diff.addedCount >= 1);
  assert.ok(diff.removedCount >= 1);
});

test('备份核心响应归一化后，只有 verified 且有 backupId 才允许成功文案', () => {
  const normalized = normalizeLogBackupJob({
    jobId: 'job-a', operationId: 'op-a', planId: 'plan-a', state: 'verified',
    source: 'private', scope: { caseIds: ['case-a'], unassignedLogIds: [] },
    createdAt: '2026-12-24T01:00:00Z', updatedAt: '2026-12-24T01:01:00Z',
    backupId: 'backup-a', counts: { logCount: 2, versionCount: 5, deletedLogCount: 1 },
    result: { filePath: '/private/backup-a.lhb', sizeBytes: 1024, verifiedAt: '2026-12-24T01:02:00Z' }
  } as unknown as LogBackupJob);
  assert.equal(normalized.scope, 'private');
  assert.deepEqual(normalized.caseIds, ['case-a']);
  assert.equal(normalized.entryCount, 2);
  assert.equal(normalized.versionCount, 5);
  assert.equal(normalized.location, '/private/backup-a.lhb');
  assert.equal(normalized.sizeBytes, 1024);
  assert.equal(canShowBackupSuccess(normalized), true);
  assert.equal(canShowBackupSuccess({ ...normalized, backupId: undefined }), false);
  assert.equal(canShowBackupSuccess({ ...normalized, state: 'verifying' }), false);
  assert.equal(controlledBackupFilePath({ path: '/private/backup-a.lhb' } as unknown as File), '/private/backup-a.lhb');
  assert.equal(controlledBackupFilePath({} as unknown as File), '');
});

test('同名成员按 personKey/memberUuid 分列，成员 UUID 也能归到正确列', () => {
  const members: TeamPerson[] = [
    { personKey: 'p1', memberUuid: 'uuid-1', name: '同名律师', workLogFolder: '/one', available: true },
    { personKey: 'p2', memberUuid: 'uuid-2', name: '同名律师', workLogFolder: '/two', available: true }
  ];
  const items: TeamTodoItem[] = ['one', 'two'].map((id, index) => ({
    todoId: id, content: id, recordedBy: 'p1', assignee: index === 0 ? 'p1' : 'uuid-2',
    status: 'pending', active: true, createdAt: '2026-12-24T00:00:00Z', events: [], source: 'workbench', operationId: `op-${id}`
  }));
  const columns = groupTeamTodosByAssignee(items, members);
  assert.equal(columns.length, 2);
  assert.deepEqual(columns.map(teamTodoColumnKey), ['uuid-1', 'uuid-2']);
  assert.deepEqual(columns.map((column) => column.items.map((item) => item.todoId)), [['one'], ['two']]);

  const overview: TeamTodoOverview = {
    configured: true, members, activeItems: items, historyItems: [], issues: [],
    todoRoot: '/todos', workLogRoot: '/logs', currentOperator: members[0]
  };
  const html = renderToStaticMarkup(React.createElement(TeamSchedulePage, {
    cases: [], dashboardData: null, loadingDashboard: false, initialTeamOverview: overview,
    onBack: () => {}, onEnterCase: () => {}, onOpenTodoDocument: () => {}, onOpenSyncModal: () => {},
    onOpenTeamTodosModal: () => {}, onRefreshDashboard: async () => {}
  } as never));
  assert.match(html, /data-member-key="uuid-1"/);
  assert.match(html, /data-member-key="uuid-2"/);
});

test('中央模式显示真实 workspace/member/lastSynced/degraded/stale，不冒充旧迁移控件', () => {
  const html = renderToStaticMarkup(React.createElement(TeamLogControls, {
    caseId, revision: [], initialCollabStatus: { ...remoteStatus, degraded: true, stale: true }, onRecords: () => {}
  }));
  for (const text of ['中央团队协作', 'workspace-a', 'member-a', 'degraded=true', 'stale=true', '同步中央日志']) assert.match(html, new RegExp(text));
  for (const text of ['开启本案同步', '预览历史日志', '共享已选', '坚果云协作']) assert.doesNotMatch(html, new RegExp(text));
});

test('本地坚果云只读记录保持旧控件；中央记录可授权编辑且无回执不标本次已同步', () => {
  const central = entry('central-log', { teamReadOnly: true, revision: 2, content: '  团队正文\r\n' });
  const remoteHtml = renderToStaticMarkup(React.createElement(CaseLogPanel, {
    caseId, visible: true, timelineSidebar: true, initialLogs: [], initialCollabStatus: remoteStatus,
    initialTeam: { caseId, logs: [central], shared: [central.id] },
    onDocumentsChanged: async () => {}, onPreviewDocument: () => {}
  } as never));
  assert.match(remoteHtml, /团队正文/);
  assert.match(remoteHtml, /aria-label="编辑日志/);
  assert.doesNotMatch(remoteHtml, /团队 · 只读/);
  const remoteArticle = remoteHtml.match(/<article[^>]*data-log-id="central-log"[\s\S]*?<\/article>/)?.[0] || '';
  assert.match(remoteArticle, /团队正式版本/);
  assert.doesNotMatch(remoteArticle, /已同步 ·/);
  assert.match(remoteHtml, /导出客户版/);
  assert.match(remoteHtml, /一键导出本机备份/);

  const localHtml = renderToStaticMarkup(React.createElement(CaseLogPanel, {
    caseId, visible: true, timelineSidebar: true, initialLogs: [], initialTeam: { caseId, logs: [central], shared: [] },
    initialTeamStatus: { enabled: true, member: '同名律师', scope: 's', root: '/nutstore', pending: 0, published: 1, degraded: false, issues: [], unmapped: [] },
    onDocumentsChanged: async () => {}, onPreviewDocument: () => {}
  } as never));
  assert.match(localHtml, /坚果云协作/);
  assert.match(localHtml, /团队 · 只读/);
  assert.doesNotMatch(localHtml, /aria-label="编辑日志/);
});

test('中央视图合并当前正式快照用于客户预览范围，旧案副本不混入', () => {
  const central = entry('central-log', { teamReadOnly: true, revision: 2 });
  const view = buildCaseLogView(caseId, [], { caseId, logs: [central], shared: [central.id] }, 'team');
  assert.deepEqual(view.customerExport.map((item) => item.id), [central.id]);
  assert.equal(view.localCount, 0);
  assert.equal(view.teamCount, 1);
  const stale = buildCaseLogView(caseId, [], { caseId: 'other', logs: [entry('other')], shared: [] }, 'team');
  assert.equal(stale.totalCount, 0);
});

test('操作回查只认 committed，processing/not_found 都不能伪装成功', () => {
  assert.equal(isCommittedOperation({ operationId: 'op', state: 'committed' }), true);
  assert.equal(isCommittedOperation({ operationId: 'op', state: 'processing' }), false);
  assert.equal(isCommittedOperation({ operationId: 'op', state: 'not_found' }), false);
});

test('验包 ID 只绑定明确案件范围，不保存正文路径或凭据', () => {
  rememberVerifiedBackupScope({ backupId: 'backup-a', caseIds: ['case-a'] });
  assert.equal(verifiedBackupIdForCase('case-a'), 'backup-a');
  assert.equal(verifiedBackupIdForCase('case-b'), undefined);
  rememberVerifiedBackupScope({ backupId: 'backup-team', caseIds: ['portable-case-a'] });
  assert.equal(verifiedBackupIdForCase('case-a', 'portable-case-a'), 'backup-team');
  assert.equal(verifiedBackupIdForCase('case-a'), undefined, '没有明确 portableCaseId 时不得猜测团队映射');
  const stored = typeof sessionStorage === 'undefined'
    ? '' : sessionStorage.getItem('litigation.team-collab.verified-backup.v1') || '';
  assert.equal(stored.includes('正文'), false);
  assert.equal(stored.includes('/private/'), false);
  assert.equal(stored.includes('password'), false);
});

test('N04 手写日志草稿保存内部标志与提交号，切换/重开恢复', () => {
  const panel = fs.readFileSync(new URL('./components/CaseLogPanel.tsx', import.meta.url), 'utf8');
  assert.match(panel, /clientVisible: false/);
  assert.match(panel, /restored\.clientVisible === false/);
  assert.match(panel, /operationId: operation\.operationId/);
  assert.match(panel, /operationId\?: string/);
  assert.match(panel, /saveLogDraft\(draftId,[\s\S]{0,500}operationId/);
  assert.match(panel, /改用途|不可对客（内部记录，导出客户版时排除）/);
  const recovery = fs.readFileSync(new URL('./caseLogRecovery.ts', import.meta.url), 'utf8');
  assert.match(recovery, /\(submitted\.clientVisible === false\) === \(latest\.clientVisible === false\)/);
});


test('M0.1 旧日志入口与默认功能开关：旧模式来源/版本保留，新功能开关全部默认关闭', async () => {
  const shared = await import('@litigation/shared');
  const flags = shared.defaultWorkLogFeatureFlags();
  assert.deepEqual(flags, { personalSync: false, teamLogs: false, caseChannels: false, importEnabled: false });
  const localLog = entry('local-m0', { revision: 1 });
  const view = buildCaseLogView(caseId, [localLog], undefined, 'private');
  assert.equal(view.totalCount, 1);
  assert.equal(view.customerExport[0]?.id, 'local-m0');
  assert.equal(view.customerExport[0]?.authorId, 'lawyer-a');
  assert.equal(view.customerExport[0]?.revision, 1);
  const panelSource = fs.readFileSync(new URL('./components/CaseLogPanel.tsx', import.meta.url), 'utf8');
  assert.match(panelSource, /保存办案日志/);
  assert.match(panelSource, /确认删除所见版本/);
  const audit = fs.readFileSync(new URL('./components/LogAudiencePicker.tsx', import.meta.url), 'utf8');
  assert.match(audit, /团队互读（稳定团队，首版暂未开放）/);
  assert.match(audit, /默认不对客/);
});
