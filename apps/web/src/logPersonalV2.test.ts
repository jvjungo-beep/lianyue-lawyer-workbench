import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { WorkLogProfileInfo, WorkLogV2Draft } from '@litigation/shared';
import {
  applyOperationErrorV2, buildThreeWayComparison, classifyWorkLogReceiptV2, createPersonalLogState,
  mapDraftToView, normalizeLogV2ConflictCurrent, resolveThreeWayChoice, shouldDiscardPersonalDraftV2, summarizeTwoDeviceRestore,
  switchPersonalProfile, validatePersonalDeleteConfirmation, verifyWorkLogReceiptV2
} from './logPersonalV2';
import { LogAudiencePicker, audienceSummary } from './components/LogAudiencePicker';
import { PersonalLogV2Panel } from './components/PersonalLogV2Panel';

const profile: WorkLogProfileInfo = {
  profileId: 'profile-a', serverInstanceId: 'instance-a', workspaceId: 'ws-a', memberUuid: 'member-a',
  deviceId: 'device-a', accountRef: 'acct_a', spaceKind: 'personal', mode: 'personal_sync',
  mappingVersion: 1, confirmedAt: null, createdAt: '2026-12-27T00:00:00.000Z',
  updatedAt: '2026-12-27T00:00:00.000Z',
  featureFlags: { personalSync: true, teamLogs: false, caseChannels: false, importEnabled: false }
};

test('M2.3 换号冻结旧稿：切换分区清空旧视图并保留冻结原稿，不转成新分区或团队稿', () => {
  const initial = createPersonalLogState('profile-a');
  const withDraft = {
    ...initial,
    logs: [{
      id: 'log-1', logId: 'log-1', caseId: 'case-1', portableCaseId: 'p-case-1', caseName: '甲案',
      date: '2026-12-24', content: '旧稿', authorId: null, authorName: null, revision: 1,
      deleted: false, audience: 'personal' as const, clientVisible: false, source: 'personal_sync' as const
    }],
    drafts: [{
      draftId: 'draft-1', profileId: 'profile-a', caseId: 'case-1', date: '2026-12-24',
      content: '分区 A 未提交原稿', clientVisible: false, version: 2
    }]
  };
  const switched = switchPersonalProfile(withDraft, 'profile-b');
  assert.equal(switched.profileId, 'profile-b');
  assert.equal(switched.audience, 'personal');
  assert.deepEqual(switched.logs, []);
  assert.deepEqual(switched.drafts, []);
  assert.equal(switched.frozenDrafts.length, 1);
  assert.equal(switched.frozenDrafts[0]!.content, '分区 A 未提交原稿');
  assert.equal(switched.frozenDrafts[0]!.frozen, true);
  assert.equal(switchPersonalProfile(withDraft, 'profile-a'), withDraft, '同分区不误清稿');
  const toLocal = switchPersonalProfile(withDraft, null);
  assert.equal(toLocal.audience, 'local_only');
});

test('M2.3 三方对照只建议不自动合并；逐字段选择以当前版为基线；已删不能静默复活', () => {
  const comparison = buildThreeWayComparison({
    opened: { date: '2026-12-20', content: '打开正文', revision: 1 },
    localDraft: { date: '2026-12-21', content: '本机稿正文' },
    current: { date: '2026-12-20', content: '当前版正文', revision: 2 }
  });
  assert.equal(comparison.canAutoMerge, false);
  assert.equal(comparison.suggestedOnly, true);
  assert.equal(comparison.fields.content.differs, true);
  assert.equal(comparison.fields.date.differs, true);
  const resolved = resolveThreeWayChoice(comparison, { date: 'current', content: 'local' });
  assert.equal(resolved.blocked, false);
  if (!resolved.blocked) {
    assert.equal(resolved.date, '2026-12-20');
    assert.equal(resolved.content, '本机稿正文');
    assert.equal(resolved.baseRevision, 2);
  }
  const deleted = buildThreeWayComparison({
    opened: { date: '2026-12-20', content: '正文', revision: 1 },
    localDraft: { date: '2026-12-21', content: '离线改稿' },
    current: { date: '2026-12-20', content: '', revision: 2, deleted: true }
  });
  // P1-8：中央 409 current 使用 logDate，归一化为 date；缺失 revision 视为无效。
  const normalized = normalizeLogV2ConflictCurrent({
    logDate: '2026-12-22', content: '中央当前正文', revision: 3, deleted: false
  });
  assert.deepEqual(normalized, { date: '2026-12-22', content: '中央当前正文', revision: 3, deleted: false });
  assert.equal(normalizeLogV2ConflictCurrent({ logDate: '2026-12-22', content: 'x', revision: 0 }), null);
  const blocked = resolveThreeWayChoice(deleted, { date: 'local', content: 'local' });
  assert.equal(blocked.blocked, true);
  if (blocked.blocked) {
    assert.equal(blocked.reason, 'DELETED');
    assert.equal(blocked.requiresExplicitRestore, true);
  }
});

test('M2.3 回执分类与错回执：isolated 仅试点受理，错回执进待核实；删除缺二次确认零写', () => {
  const base = {
    workspaceId: 'ws-a', memberUuid: 'member-a', operationId: 'op-1', objectId: 'log-1',
    state: 'committed' as const, lastSeq: 5, durableWatermark: 5,
    requestFingerprint: 'a'.repeat(64)
  };
  const confirmed = { ...base, protectionLevel: 'protected' as const, nonProduction: false };
  assert.equal(classifyWorkLogReceiptV2(confirmed), 'central_confirmed');
  assert.equal(verifyWorkLogReceiptV2(confirmed, {
    operationId: 'op-1', workspaceId: 'ws-a', memberUuid: 'member-a', objectId: 'log-1',
    requestFingerprint: 'a'.repeat(64)
  }).ok, true);
  assert.equal(classifyWorkLogReceiptV2({ ...confirmed, protectionLevel: 'isolated', nonProduction: true }), 'pilot_accepted');
  const wrong = verifyWorkLogReceiptV2({ ...confirmed, operationId: 'op-other' }, {
    operationId: 'op-1', workspaceId: 'ws-a', memberUuid: 'member-a', objectId: 'log-1'
  });
  assert.equal(wrong.ok, false);
  if (!wrong.ok) assert.equal(wrong.classification, 'pending_verification');
  const wrongMember = verifyWorkLogReceiptV2(confirmed, {
    operationId: 'op-1', workspaceId: 'ws-a', memberUuid: 'member-other', objectId: 'log-1'
  });
  assert.equal(wrongMember.ok, false);

  assert.equal(validatePersonalDeleteConfirmation({ logId: 'log-1', expectedRevision: 1, reason: '删除', userConfirmed: false }).ok, false);
  assert.equal(validatePersonalDeleteConfirmation({ logId: 'log-1', expectedRevision: 1, reason: '删除', userConfirmed: true }).ok, true);
  const conflictState = applyOperationErrorV2(createPersonalLogState('profile-a'), {
    status: 409, code: 'REVISION_CONFLICT', message: '版本冲突', details: { current: { revision: 3 } }
  });
  assert.equal(conflictState.error?.code, 'REVISION_CONFLICT');
  assert.equal(conflictState.error?.currentRevision, 3);
  const deletedState = applyOperationErrorV2(conflictState, { status: 410, code: 'DELETED', message: '已删除' });
  assert.equal(deletedState.error?.code, 'DELETED');
  const upgradeState = applyOperationErrorV2(deletedState, { status: 426, code: 'CLIENT_UPGRADE_REQUIRED', message: '旧入口封闭' });
  assert.equal(upgradeState.error?.code, 'CLIENT_UPGRADE_REQUIRED');

  const draft: WorkLogV2Draft = {
    draftId: 'd1', profileId: 'profile-a', caseId: 'case-1', portableCaseId: 'p-case-1',
    date: '2026-12-24', content: '提交原文', audience: 'personal', clientVisible: false, version: 2,
    updatedAt: '2026-12-27T00:00:00.000Z'
  };
  assert.equal(shouldDiscardPersonalDraftV2(mapDraftToView(draft), {
    operationId: 'op-1', date: '2026-12-24', content: '提交原文'
  }), true);
  assert.equal(shouldDiscardPersonalDraftV2(mapDraftToView({ ...draft, content: '已有新输入' }), {
    operationId: 'op-1', date: '2026-12-24', content: '提交原文'
  }), false, '新输入不得被回执清理');
});

test('M2.3 同一历史版本两机竞争恢复只应有一台成功', () => {
  const summary = summarizeTwoDeviceRestore([
    { profileId: 'device-1', statusCode: 200, outboxState: 'committed' },
    { profileId: 'device-2', statusCode: 200, outboxState: 'conflict', errorCode: 'REVISION_CONFLICT' }
  ]);
  assert.deepEqual(summary.winners, ['device-1']);
  assert.equal(summary.losers[0]!.profileId, 'device-2');
  assert.equal(summary.consistent, true);
  const bad = summarizeTwoDeviceRestore([
    { profileId: 'device-1', statusCode: 200, outboxState: 'committed' },
    { profileId: 'device-2', statusCode: 200, outboxState: 'committed' }
  ]);
  assert.equal(bad.consistent, false);
});

test('M2.3 读者范围选择器：默认个人空间与默认不对客；团队/协作组默认关闭', () => {
  const html = renderToStaticMarkup(React.createElement(LogAudiencePicker, {
    value: 'personal', onChange: () => undefined, deviceCount: 2
  }));
  assert.match(html, /仅此电脑/);
  assert.match(html, /仅我 · 两台设备/);
  assert.match(html, /团队互读（稳定团队，首版暂未开放）/);
  assert.match(html, /指定协作组（临时外协，首版暂未开放）/);
  assert.match(html, /可对客（默认不对客/);
  assert.match(html, /已登记 2 台/);
  assert.match(audienceSummary('personal', 2), /8 小时/);
  // 未勾选时 checkbox 不带 checked 属性。
  assert.equal(/type="checkbox" checked/.test(html), false);

  const panelHtml = renderToStaticMarkup(React.createElement(PersonalLogV2Panel, {
    profileId: 'profile-a', profiles: [profile], onProfileChange: () => undefined,
    localCaseId: 'case-1', portableCaseId: 'p-case-1', caseName: '甲案'
  }));
  assert.match(panelHtml, /个人空间日志（V2 · 仅我 · 跨设备）/);
  assert.match(panelHtml, /默认不对客/);
  assert.match(panelHtml, /不会把团队稿或个人稿自动互转/);
  const source = fs.readFileSync(new URL('./components/PersonalLogV2Panel.tsx', import.meta.url), 'utf8');
  assert.match(source, /previewToken/);
  assert.match(source, /再次点击确认清理草稿/);
  assert.match(source, /回查原号/);
  assert.match(source, /不会自动合并/);
  // P1-8：三方对照消费中央 409 current（logDate 归一化），不依赖未同步的旧投影。
  assert.match(source, /conflictCurrent/);
  assert.match(source, /normalizeLogV2ConflictCurrent/);
  // P2-5：版本历史/已删恢复/设备吊销 UI 已接线至工作台会话保护的 V2 接口。
  assert.match(source, /listWorkLogV2Versions/);
  assert.match(source, /previewWorkLogV2Restore/);
  assert.match(source, /listWorkLogV2Deleted/);
  assert.match(source, /listWorkLogV2Devices/);
  assert.match(source, /previewWorkLogV2DeviceRevoke/);
  assert.match(source, /previewWorkLogV2Delete/);
  assert.match(source, /previewWorkLogV2DraftClear/);
  const history = fs.readFileSync(new URL('./components/CaseLogHistory.tsx', import.meta.url), 'utf8');
  assert.match(history, /三方对照：打开时/);
  assert.match(history, /不会自动合并/);
  const panel = fs.readFileSync(new URL('./components/CaseLogPanel.tsx', import.meta.url), 'utf8');
  assert.match(panel, /<PersonalLogV2Panel/);
});
