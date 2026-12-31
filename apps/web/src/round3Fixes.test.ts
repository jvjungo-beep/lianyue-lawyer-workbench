import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (rel: string) => fs.readFileSync(new URL(rel, import.meta.url), 'utf8');

test('R3-01 未署名交接遇目标律师旧稿不自动覆写，且不向 local:default 留幽灵稿', () => {
  const daily = read('./components/DailyCaseLog.tsx');
  assert.match(daily, /handoffConflict/);
  assert.match(daily, /prepareUnassignedHandoff/);
  assert.match(daily, /resolveHandoffConflict\('merge'\)/);
  assert.match(daily, /resolveHandoffConflict\('overwrite'\)/);
  assert.match(daily, /resolveHandoffConflict\('restore'\)/);
  assert.match(daily, /stale\.ownerKey === 'local:default'/);
  assert.match(daily, /handedOffUnassignedRef\.current \|\| hasStagedUnassignedDraftHandoff\(\) \|\| handoffConflictRef\.current/);
  assert.match(daily, /该律师已有未发出的工作日志草稿，已暂停自动保存/);
  // 冲突态不把目标律师旧草稿作为 draftRef 基线直接自动保存。
  assert.match(daily, /handoffConflictRef\.current = true;[\s\S]*?draftRef\.current = null;[\s\S]*?setDailyDraft\(null\);/);
  assert.match(daily, /handoffConflictRef\.current \|\| draftLoadFailedRef\.current\) return null/);
});

test('R3-02 / R3-08 移出摘要绑定、合同清理确认集合与改名披露、去标文案', () => {
  const caseInfo = read('./components/CaseInfoPanel.tsx');
  assert.match(caseInfo, /onDismissCase\(dismissImpact\.digest\)/);
  assert.match(caseInfo, /DISMISS_IMPACT_CHANGED/);
  assert.match(caseInfo, /api\.previewDismissImpact\(profile\.caseId\)/);
  const app = read('./App.tsx');
  assert.match(app, /api\.dismissCase\(caseId, \{ confirmed: true, impactDigest \}\)/);
  assert.match(app, /目录已去除案件类型标记并重命名为/);
  const service = read('../../server/src/contractReviewCleanup.ts');
  assert.match(service, /impactDigest: impact\.digest/);
  assert.match(service, /const dismissed = await dismissCase\(candidate\.caseId, 'manual'\)/);
  assert.match(service, /rootPath: dismissed\.rootPath/);
  assert.match(service, /byId\.size !== candidates\.length/);
  const route = read('../../server/src/routes/casesAndDashboard.ts');
  assert.doesNotMatch(route, /directUser && body\.confirmed === true\) \{\s*confirmations/);
  assert.match(route, /byId\.size !== current\.length/);
  const card = read('./components/ContractReviewCleanupCard.tsx');
  assert.match(card, /confirmations: candidates\.map/);
  assert.match(card, /去除该标记并重命名目录/);
  assert.match(card, /目录已去除案件类型标记并重命名/);
  for (const rel of ['./components/BulkCaseActionModal.tsx', './components/SuspectDismissModal.tsx']) {
    const src = read(rel);
    assert.match(src, /目录已去除案件类型标记并重命名/);
    assert.doesNotMatch(src, /去除「结案」标记/);
  }
});

test('R3-03 高频弹窗统一进入 modalStack，跨栈 Escape 不抢占底层', () => {
  const hook = read('./useModalDialog.ts');
  assert.match(hook, /shouldIgnoreEscape\?: \(event: KeyboardEvent\) => boolean/);
  assert.match(hook, /skipAutoFocus\?: boolean/);
  assert.match(hook, /optionsRef\.current\.shouldIgnoreEscape\?\.\(event\)/);
  const approval = read('./components/AgentApprovalCenter.tsx');
  assert.match(approval, /useModalDialog<HTMLDivElement>\(open/);
  assert.match(approval, /核对审批对象/);
  assert.doesNotMatch(approval, /window\.addEventListener\('keydown'/);
  const intake = read('./components/GlobalIntakeModal.tsx');
  assert.match(intake, /useModalDialog<HTMLDivElement>\(open, requestClose, \{ busy \}\)/);
  assert.doesNotMatch(intake, /window\.addEventListener\('keydown'/);
  const team = read('./components/TeamTodoPanel.tsx');
  assert.match(team, /useModalDialog<HTMLElement>\(open, onClose\)/);
  assert.match(team, /formModalRef/);
  assert.match(team, /detailModalRef/);
  const caseInfo = read('./components/CaseInfoPanel.tsx');
  for (const label of ['正式归档核对', '确认移除当事人', '确认移出平台']) {
    assert.match(caseInfo, new RegExp(`role="dialog" aria-modal="true" aria-label="${label}"`));
  }
  for (const rel of ['./components/InternalReportView.tsx', './components/SupplementReviewModal.tsx', './components/DeadlineEditorModal.tsx', './components/CaseLogHistory.tsx', './components/CaseOcrModal.tsx', './components/LocalScanModal.tsx', './components/PendingReviewModal.tsx', './components/ToLogConfirmDialog.tsx', './components/ContractReviewView.tsx']) {
    assert.match(read(rel), /useModalDialog/, `${rel} 应接入 useModalDialog`);
  }
});

test('R3-04 / R3-05 上传失败 pageCount=0、失败 Word 禁用编辑、503 提示不被覆盖', () => {
  const route = read('../../server/src/routes/intake.ts');
  assert.match(route, /sha256,\n\s*pageCount: 0,\n\s*parseStatus: 'parsing'/);
  assert.match(route, /pageCount: 0,\n\s*parseStatus: 'failed'/);
  const preview = read('./components/PreviewPane.tsx');
  assert.match(preview, /const wordEditBlocked = Boolean\(doc && isDocx && doc\.parseStatus === 'failed'\)/);
  assert.match(preview, /<option value="office" disabled=\{wordEditBlocked\}>/);
  assert.match(preview, /<option value="editor" disabled=\{wordEditBlocked\}>/);
  assert.match(preview, /disabled=\{wordEditBlocked\}/);
  const intake = read('./components/GlobalIntakeModal.tsx');
  assert.match(intake, /Promise<\{ ok: true; snapshot: IntakeStagingSnapshot \| null \} \| \{ ok: false \}>/);
  assert.match(intake, /if \(!result\.ok\) return;/);
});

test('R3-06 / R3-07 跨机重建刷新列表与内部报告透传 SHA-256', () => {
  const settings = read('./components/SettingsModal.tsx');
  assert.match(settings, /<CrossMachineSyncCard onNotify=\{onNotify\} onCasesChanged=\{onCasesChanged\} \/>/);
  const sync = read('./components/CrossMachineSyncCard.tsx');
  assert.match(sync, /onCasesChanged\?: \(\) => unknown \| Promise<unknown>/);
  assert.match(sync, /result\.created \+ result\.bound \+ result\.pathUpdated > 0/);
  assert.match(sync, /await onCasesChanged\?\.\(\)/);
  const review = read('./components/ContractReviewView.tsx');
  assert.match(review, /setFullReportData\(\{ data: result\.data, sha256: result\.sha256 \}\)/);
  assert.match(review, /reportSha256=\{fullReportData\.sha256\}/);
});
