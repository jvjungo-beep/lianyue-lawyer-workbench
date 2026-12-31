import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { freezeCommand } from './caseCommandController';
import { retryEvidenceList, verifyEvidenceReceipt } from './commandReceipt';

const read = (path: string) => fs.readFileSync(new URL(path, import.meta.url), 'utf8');

test('第二轮审计 UI 黑底按钮统一为浅色主题，保留品牌主操作与危险确认', () => {
  const cardGrid = read('./components/CaseCardGrid.tsx');
  const contextBar = read('./components/CaseContextBar.tsx');
  const threadBar = read('./components/ChatThreadBar.tsx');
  assert.doesNotMatch(cardGrid, /bg-\[#17243a\][^"'`]*text-white/);
  assert.match(cardGrid, /border-slate-300 bg-slate-100 text-slate-800/);
  assert.match(cardGrid, /border-\[#e7c9d2\] bg-\[#fdf6f8\][^"'`]*text-\[#9f1e3a\]/);
  assert.doesNotMatch(contextBar, /bg-\[#1e293b\]/);
  assert.match(contextBar, /border-\[#cbd5e1\] bg-\[#eef1f5\] text-\[#17243a\]/);
  assert.doesNotMatch(threadBar, /bg-\[#1e293b\][^"'`]*text-white/);
  assert.match(threadBar, /bg-\[#f9edf0\][^"'`]*text-\[#9f1e3a\]/);
});

test('团队任务重试前修改表单会作废旧原请求，不会以旧正文重放', () => {
  const page = read('./components/TeamSchedulePage.tsx');
  assert.match(page, /const invalidateCreateRetry = \(\) => \{/);
  assert.match(page, /createRequestRef\.current = null;/);
  assert.match(page, /表单已修改，将作为新请求创建/);
  assert.match(page, /onChange=\{\(e\) => \{ invalidateCreateRetry\(\); setNewContent\(e\.target\.value\); \}\}/);
});

test('文件夹协作草稿迁移到私有草稿层，不在 localStorage 保存草稿正文，读取失败锁写且 403 清旧内容', () => {
  const panel = read('./components/FolderCollabPanel.tsx');
  assert.match(panel, /useProtectedDraft/);
  assert.match(panel, /kind: 'folder-collab'/);
  assert.doesNotMatch(panel, /window\.localStorage/);
  assert.match(panel, /const canWrite = Boolean\(snapshot && !blockedReason && !readError && !loading\)/);
  assert.match(panel, /status === 401 \|\| status === 403/);
  assert.match(panel, /已暂停写入/);
  // 根版本变化只隔离旧 base/重试，不清空用户输入
  const isolate = panel.slice(panel.indexOf('const isolateDraftForRootChange'), panel.indexOf('const load = useCallback'));
  assert.doesNotMatch(isolate, /setTaskContent\(''\)|setLogContent\(''\)/);
});

test('R3-01 默认全量证据请求省略 documentIds，冻结快照可通过同构核实并按原号重试', async () => {
  const frozen = freezeCommand({
    operationId: 'op-default', caseId: 'case-a', threadId: 'default', originTab: 'assistant',
    text: '生成证据清单', rawInput: '生成证据清单', referencedDocIds: [],
    draftVersion: 1, draftId: 'draft-a', phase: 'routed', kind: 'evidence-list',
    requestBody: { operationId: 'op-default' }
  });
  assert.deepEqual(frozen.requestBody, { operationId: 'op-default' });
  assert.equal('documentIds' in (frozen.requestBody || {}), false);
  const lookup = { kind: 'evidence-list' as const, caseId: 'case-a', operationId: 'op-default', requestBody: frozen.requestBody };
  const pending = { state: 'not_applied', caseId: 'case-a', operationId: 'op-default', canRetry: true };
  const verified = verifyEvidenceReceipt(lookup, pending);
  assert.equal(verified.state, 'not_applied');
  assert.equal(verified.canRetry, true);
  let captured: { caseId: string; documentIds?: string[]; operationId?: string; retryConfirmed?: boolean } | undefined;
  await retryEvidenceList(lookup, verified, (async (caseId: string, documentIds?: string[], operationId?: string, _sourceVersions?: unknown, retryConfirmed?: boolean) => {
    captured = { caseId, documentIds, operationId, retryConfirmed };
    return {} as never;
  }));
  assert.deepEqual(captured, { caseId: 'case-a', documentIds: undefined, operationId: 'op-default', retryConfirmed: true });
});

test('单条移除、失败卡关闭、AI 候选放弃均需二次确认', () => {
  const intake = read('./components/GlobalIntakeModal.tsx');
  const commandBar = read('./components/CaseCommandBar.tsx');
  const deadlines = read('./components/DeadlinesPanel.tsx');
  assert.match(intake, /confirmRemovePendingId/);
  assert.match(intake, /确认移出《\{f\.name\}》？/);
  assert.match(commandBar, /confirmCloseCardId/);
  assert.match(commandBar, /确认放弃原卡片？/);
  assert.match(commandBar, /待核实请求不能直接放弃/);
  assert.match(deadlines, /confirmDiscardIndex/);
  assert.match(deadlines, /确认放弃「\{draft\.title \|\| '未命名事项'\}」？/);
});

test('收件箱目录读取失败显示警告，仅加待办逐项回执不吞部分成功', () => {
  const intake = read('./components/GlobalIntakeModal.tsx');
  assert.match(intake, /caseFolderErrors/);
  assert.match(intake, /本案真实目录读取失败/);
  assert.match(intake, /const todoResults:/);
  assert.match(intake, /失败\/待核实/);
  assert.match(intake, /已添加 \$\{succeeded\.length\} 条未立项待办/);
});

test('审批中心外部定位强制切到待确认，并传递当前案件给审批中心', () => {
  const center = read('./components/AgentApprovalCenter.tsx');
  const topBar = read('./components/TopBar.tsx');
  assert.match(center, /setTab\('pending'\)/);
  assert.match(center, /approvalFocusFromEvent\(e\)/);
  assert.match(center, /requestSeq|request\.current/);
  assert.match(topBar, /<AgentApprovalCenter activeCaseId=\{currentCase\?\.caseId\} \/>/);
});

test('证据回执冻结原请求字段并接入命令卡与 App 文档刷新', () => {
  const frozen = freezeCommand({
    operationId: 'op-ev', caseId: 'case-a', threadId: 'default', originTab: 'assistant',
    text: '生成证据清单', rawInput: '生成证据清单', referencedDocIds: ['doc-a'],
    draftVersion: 1, draftId: 'draft-a', phase: 'review', kind: 'evidence-list',
    requestBody: { operationId: 'op-ev', documentIds: ['doc-a'], sourceVersions: [{ docId: 'doc-a', sha256: 'a'.repeat(64) }] },
    receipt: { caseId: 'case-a', documentId: 'result-doc', relPath: '证据目录.docx', sha256: 'b'.repeat(64), sizeBytes: 128, entryCount: 1 },
    refreshState: 'ready'
  });
  assert.deepEqual(frozen.requestBody, { operationId: 'op-ev', documentIds: ['doc-a'], sourceVersions: [{ docId: 'doc-a', sha256: 'a'.repeat(64) }] });
  assert.equal(frozen.receipt?.documentId, 'result-doc');
  assert.equal(frozen.refreshState, 'ready');
  const bar = read('./components/CaseCommandBar.tsx');
  const app = read('./App.tsx');
  assert.match(bar, /<EvidenceReceiptActions/);
  assert.match(bar, /confirmCloseCardId/);
  assert.match(bar, /requestBody: card\.requestBody/);
  assert.match(app, /onDocumentsUpdated=\{\(docs\) => setDocuments\(docs\)\}/);
  assert.match(app, /onOpenDocument=\{\(documentId\) => showNewFile\(currentCaseId, documentId\)\}/);
  assert.match(app, /refreshState: 'failed'/);
  assert.match(app, /phase: 'review', receipt/);
});

test('首页同日/同刻摘要按来源精确分派且未立项可打开操作详情', () => {
  const today = read('./components/TodayDashboard.tsx');
  assert.match(today, /const openSummaryEntry = \(entry: ScheduleEntry\) => \{/);
  assert.match(today, /if \(entry\.standalone\) \{[\s\S]*?setMiniStandaloneId\(entry\.standalone\.id\)/);
  assert.match(today, /if \(entry\.source === 'team'\)[\s\S]*?onOpenTeamTodos/);
  assert.doesNotMatch(today, /onClick=\{\(\) => entry\.caseId && onEnterCase\(entry\.caseId, 'deadlines', entry\.deadline\?\.id\)\}/);
  assert.match(read('./scheduleCalendar.ts'), /\.\.\.\(data\.unscheduledItems \|\| \[\]\)/);
  assert.match(read('./components/TeamSchedulePage.tsx'), /const unscheduled = dashboardData\?\.unscheduledItems \|\| \[\]/);
});

test('未立项写回执与看板读取失败分离，不出现成功+失败矛盾反馈', () => {
  const today = read('./components/TodayDashboard.tsx');
  assert.match(today, /const load = async \(options: \{ includeTeam\?: boolean \} = \{\}\): Promise<boolean>/);
  assert.match(today, /const refreshAfterWrite = async \(\) => \{/);
  assert.match(today, /if \(!\(await load\(\)\)\) throw new Error\('看板列表刷新失败'\)/);
  assert.match(today, /setOperationError\(''\)/);
  assert.match(today, /onChanged=\{refreshAfterWrite\}/);
});
