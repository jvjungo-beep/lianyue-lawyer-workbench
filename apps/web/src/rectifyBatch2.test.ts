import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  buildRetainerProfileSyncDiff,
  pickRetainerProfileSyncFields,
  retainerPartyRemovalSignature
} from './retainerProfileSync';
import type { CaseProfile, RetainerProfileSyncField } from '@litigation/shared';

function profile(overrides: Partial<CaseProfile> = {}): CaseProfile {
  const now = '2026-12-27T00:00:00.000Z';
  return {
    caseId: 'case_r15_fixture',
    caseName: '合成档案案',
    caseNumber: '（2099）测民初9号',
    court: '原合成法院',
    causeOfAction: '买卖合同纠纷',
    stage: '一审',
    ourPosition: 'plaintiff',
    businessCategory: 'civil',
    attorney: '原律师',
    ourParties: [{ name: '甲方', aliases: ['甲方别名'] }, { name: '丙方', aliases: [] }],
    opponentParties: [{ name: '乙方', aliases: [] }],
    thirdParties: [],
    templateKey: 'civil_first',
    autoArchiveThreshold: 0.8,
    updatedAt: now,
    ...overrides
  };
}

test('R15 档案同步差分只包含已变化字段，移除当事人生成明确姓名列表并可单独选择字段', () => {
  const current = profile();
  const diff = buildRetainerProfileSyncDiff(current, {
    ourPartyName: '甲方',
    oppPartyName: '乙方',
    attorney: '新律师',
    court: '原合成法院',
    stage: '一审'
  });
  assert.deepEqual(diff.fields.sort(), ['attorney', 'ourParties']);
  assert.deepEqual(diff.removedParties, [{ field: 'ourParties', name: '丙方' }]);
  assert.equal(retainerPartyRemovalSignature(diff.removedParties), 'ourParties:丙方');
  const selected = pickRetainerProfileSyncFields(diff, new Set<RetainerProfileSyncField>(['attorney']));
  assert.deepEqual(selected.fields, ['attorney']);
  assert.deepEqual(selected.patch, { attorney: '新律师' });
  assert.deepEqual(selected.removedParties, [], '未选当事人字段时不得夹带移除确认');

  const same = buildRetainerProfileSyncDiff(current, {
    ourPartyName: '甲方、丙方',
    oppPartyName: '乙方',
    attorney: '原律师',
    court: '原合成法院',
    stage: '一审'
  });
  assert.deepEqual(same.fields, [], '未改变字段不进入同步计划');
});

test('R15/N15 向导默认不写档案，独立勾选同步并二次确认移除，生成与档案回执分开', () => {
  const source = fs.readFileSync(new URL('./components/CaseIntakeWizard.tsx', import.meta.url), 'utf8');
  // 单函入口与普通生成都不再调用旧 syncIntakeProfile 先写档案；只有独立档案同步接口会在生成后执行。
  assert.doesNotMatch(source, /const synced = await syncIntakeProfile\(selectedAttorney\);/);
  assert.match(source, /默认只生成本次文书，绝不改档案/);
  assert.match(source, /生成文件后按授权同步案件档案（默认关闭）/);
  assert.match(source, /profileSyncEnabled/);
  assert.match(source, /api\.syncRetainerProfile\(created\.caseId, \{ \.\.\.plan, authorized: true \}\)/);
  assert.match(source, /档案回执（与文书回执分开记录）/);
  assert.match(source, /仅同步所选档案字段（不重新生成文书）/);
  assert.match(source, /核实并重试旧同步操作（沿用原操作号，不重新生成文书）/);
  assert.match(source, /二次确认移除档案当事人/);
  assert.match(source, /确认移除当事人明细行/);
  assert.match(source, /取消不会丢失任何字段/);
  assert.match(source, /buildProfileSyncPlan\(plannedSyncDiff, created\.profile\.updatedAt, result\.recordId\)/);
  // 单函抬头仅进入本次文书请求，不再通过 PATCH 写档案。
  assert.match(source, /court: form\.court\.trim\(\) \|\| created\.profile\.court \|\| undefined/);
});

test('R15/N15 案件信息面板移除当事人先提示姓名和影响，确认后才带确认列表 PATCH', () => {
  const source = fs.readFileSync(new URL('./components/CaseInfoPanel.tsx', import.meta.url), 'utf8');
  assert.match(source, /removedPartyNamesFromPatch/);
  assert.match(source, /setPartyRemovalPrompt\(\{ fields, removed: removedParties \}\)/);
  assert.match(source, /确认移除当事人/);
  assert.match(source, /取消（保留原名单）/);
  assert.match(source, /二次确认移除并保存/);
  assert.match(source, /confirmRemovedParties \? \{ confirmRemovedParties \} : undefined/);
  const api = fs.readFileSync(new URL('./api/casesAndDashboard.ts', import.meta.url), 'utf8');
  assert.match(api, /confirmRemovedParties/);
});

test('R13 合同转正 UI 初始不选目标、逐件白名单默认批注不选、底稿 JSON 仅本机，并展示原计划进度', () => {
  const source = fs.readFileSync(new URL('./components/ContractReviewView.tsx', import.meta.url), 'utf8');
  assert.match(source, /useState<TempProjectConversionMode \| ''>\(''\)/);
  assert.match(source, /请选择已有案件…/);
  assert.match(source, /修订批注版（默认不选）/);
  assert.match(source, /内部底稿 JSON 只留本机，不会进入方案/);
  assert.match(source, /原件、清洁版或修订批注版/);
  assert.match(source, /CONVERSION_FILE_STATUS_LABEL/);
  assert.match(source, /已完成.*待补.*待核实/s);
  assert.match(source, /原转正计划（已冻结目标与逐件摘要，不能改选其他案件\/容器）/);
  assert.match(source, /operationId: stableOperationId/);
  assert.match(source, /artifacts: selectedArtifacts/);
  assert.match(source, /api\.getTempProject\(review\.tempProjectId\)/);
});
