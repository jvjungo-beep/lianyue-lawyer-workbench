import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createTaskStore } from './taskStore';
import { formatBusinessDateTime, formatTaskElapsedSeconds } from './taskDisplay';

const read = (rel: string) => fs.readFileSync(new URL(rel, import.meta.url), 'utf8');

test('R2-14 轮询刷新保留同 ID 较高 revision，已移出窗口的旧任务不残留', async () => {
  let round = 0;
  const overview = (items: unknown[], counts = { active: 1, pendingApprovals: 0, unseenDone: 0, failed: 0 }) => ({
    asOf: `t${++round}`,
    counts,
    items
  } as any);
  const store = createTaskStore({
    loadOverview: async () => round === 0
      ? overview([{ id: 't-hi', revision: 5, status: 'done' }, { id: 't-gone', revision: 2, status: 'done' }])
      : overview([{ id: 't-hi', revision: 1, status: 'failed' }])
  });
  await store.refresh();
  assert.equal(store.getBucketItems('active').find((item) => item.id === 't-hi')?.revision, 5);
  await store.refresh();
  const polled = store.getBucketItems('active');
  assert.equal(polled.find((item) => item.id === 't-hi')?.revision, 5, '低 revision 的轮询结果不得覆盖高版本');
  assert.equal(polled.find((item) => item.id === 't-gone'), undefined, '窗口外旧任务不得幽灵残留');
  store.dispose();
});

test('R2-08 / R2-14 业务时区日期时间与耗时展示边界', () => {
  assert.equal(formatBusinessDateTime('2026-12-31T20:23:00.000Z'), '2027-01-01 04:23');
  assert.equal(formatBusinessDateTime(''), '时间未知');
  assert.equal(formatBusinessDateTime('not-a-date'), 'not-a-date');
  assert.equal(formatTaskElapsedSeconds('2027-01-01T00:00:00.000Z', '2027-01-01T00:00:03.000Z'), '3 秒');
  assert.equal(formatTaskElapsedSeconds('bad', '2027-01-01T00:00:03.000Z'), '耗时未知');
  assert.equal(formatTaskElapsedSeconds(undefined, undefined), '耗时未知');
});

test('Round 2 关键接线：指导字段透传/损坏记录 fail-closed/未署名交接/弹窗栈/预览重试/任务分页与文案', () => {
  const route = read('../../server/src/routes/intake.ts');
  assert.match(route, /allowedFields: body\.allowedFields/);
  assert.match(route, /lockedFields: body\.lockedFields/);
  assert.match(route, /items: body\.items as IntakeGuidanceItemScope/);
  const engine = read('../../server/src/intakeEngine.ts');
  assert.match(engine, /listPendingIntakeCommitOperationsWithDiagnostics\(\)/);
  assert.match(engine, /diagnostics\.unreadableCount > 0/);

  const daily = read('./components/DailyCaseLog.tsx');
  assert.match(daily, /stageUnassignedDraftHandoff/);
  assert.match(daily, /consumeUnassignedDraftHandoff/);
  assert.match(daily, /hasStagedUnassignedDraftHandoff/);
  const workAuthor = read('./workAuthor.ts');
  assert.match(workAuthor, /sharedAuthorListenerRefs/);
  assert.match(workAuthor, /bindSharedAuthorListeners/);
  const app = read('./App.tsx');
  assert.match(app, /readWorkAuthor\(\)\?\.id/);
  assert.match(app, /const previousMessages = messages;/);
  assert.match(app, /const previousConversation = conversation;/);
  assert.match(app, /const sent = new Set\(options\.externalReferences\?\.map\(r => r\.id\)\);[\s\S]*?if \(!here\(\)\) return;/);

  const modal = read('./useModalDialog.ts');
  assert.match(modal, /document\.querySelector\('dialog\[open\]'\)/);
  assert.match(modal, /addEventListener\('keydown', onKeyDown, false\)/);
  const docModal = read('./components/StandaloneTodoDocumentModal.tsx');
  assert.match(docModal, /useModalDialog\(true, onClose, \{ busy \}\)/);
  const wechatModal = read('./components/WechatConversationModal.tsx');
  assert.match(wechatModal, /useModalDialog\(true, onClose\)/);

  const todoActions = read('./components/StandaloneTodoActions.tsx');
  assert.match(todoActions, /onBusyChange\?\.\(false\)/);
  assert.match(todoActions, /setRefreshBlocked\(false\);\n      onError\?\.\(''\);/);
  const today = read('./components/TodayDashboard.tsx');
  assert.match(today, /\{miniStandaloneError && <p role="alert"/);
  assert.match(today, /scheduleDetailRef\.current = scheduleDetailOpen/);
  assert.match(today, /includeTeam: !scheduleDetailRef\.current/);
  const team = read('./components/TeamSchedulePage.tsx');
  assert.match(team, /refreshKey\?: number/);
  assert.match(team, /externalRefreshRef\.current === refreshKey/);

  const preview = read('./components/PreviewPane.tsx');
  assert.match(preview, /doc\.parseStatus === 'failed'/);
  assert.match(preview, /setDocxLocatorNotice/);
  assert.match(preview, /serverErrorMessage/);
  assert.match(read('../../server/src/wordEditor.ts'), /pageCount: 0,\n    parseStatus: 'parsing'/);

  const intake = read('./components/GlobalIntakeModal.tsx');
  assert.match(intake, /收起结果/);
  assert.match(intake, /ensureStagedSnapshot/);
  assert.match(intake, /disabled=\{busy \|\| \(!stagedItems\.length && !pendingFiles\.length\)\}/);

  const taskCenter = read('./components/TaskCenter.tsx');
  assert.match(taskCenter, /展开全文/);
  assert.match(taskCenter, /font-mono text-\[11px\] text-slate-500/);
  assert.match(taskCenter, /title=\{summary\}/);
  const approval = read('./components/AgentApprovalCenter.tsx');
  assert.match(approval, /dialogPanelRef/);
  assert.match(read('./components/TeamCollabSettings.tsx'), /在「模型与密钥」保存律所 Key 不会自动修改此处绑定/);
  assert.doesNotMatch(read('./components/TeamCollabSettings.tsx'), /自动完成此处绑定/);
  const cleanup = read('./components/ContractReviewCleanupCard.tsx');
  assert.match(cleanup, /onCasesChanged/);
  assert.match(cleanup, /已写入跨机排除标记|跨机排除标记/);
  const suspect = read('./components/SuspectDismissModal.tsx');
  assert.match(suspect, /目录已去除「结案」标记并重命名/);
});
