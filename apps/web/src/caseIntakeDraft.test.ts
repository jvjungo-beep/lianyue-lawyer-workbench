import test from 'node:test';
import assert from 'node:assert/strict';
import { createCaseIntakeDraftSnapshot, createCaseIntakeWizardId, hasCaseIntakeContent, isCaseCreateResultUnknown, restoreCaseIntakeDraft, summarizeCaseIntakeDraft } from './caseIntakeDraft';

test('建案草稿保留步骤、合法字段与冻结操作号，不恢复确认、金助理和档案授权', () => {
  const snapshot = createCaseIntakeDraftSnapshot({
    step: 2,
    form: { caseName: '虚构案', causeOfAction: '合同纠纷', caseParentDir: '/private/mock', finalFormConfirmed: true, conflictCleared: true, formReviewed: true },
    partyDrafts: [{ id: 'p1', name: '甲公司' }],
    selectedLawyerIds: ['lawyer-a'],
    proceduralTemplateIds: ['template-a'],
    createAttempt: { key: '{}', operationId: 'op-frozen' }
  } as any);
  assert.equal(snapshot.step, 2);
  assert.equal(snapshot.createAttempt?.operationId, 'op-frozen');
  assert.equal((snapshot.form as any).finalFormConfirmed, undefined);
  assert.equal((snapshot.form as any).conflictCleared, undefined);
  assert.equal((snapshot.form as any).caseName, '虚构案');
  const restored = restoreCaseIntakeDraft(snapshot);
  assert.equal(restored.step, 2);
  assert.equal(restored.form.caseName, '虚构案');
  assert.equal(restored.createAttempt?.operationId, 'op-frozen');
});

test('新建向导使用独立 ID，草稿清单显示案名、步骤与时间且不含授权状态', () => {
  assert.notEqual(createCaseIntakeWizardId(), createCaseIntakeWizardId());
  const snapshot = createCaseIntakeDraftSnapshot({ step: 2,
    form: { caseName: '多草稿甲案', finalFormConfirmed: true, conflictCleared: true },
    partyDrafts: [{ name: '甲公司' }] });
  const summary = summarizeCaseIntakeDraft('wizard-a', snapshot, '2026-12-29T01:02:03Z');
  assert.equal(summary.wizardId, 'wizard-a');
  assert.equal(summary.caseName, '多草稿甲案');
  assert.equal(summary.step, 2);
  assert.equal(summary.updatedAt, '2026-12-29T01:02:03Z');
  assert.equal((summary as any).form.finalFormConfirmed, undefined);
  assert.equal((summary as any).form.conflictCleared, undefined, '清单和恢复都不得携带历史授权');
});

test('完全空白的新向导不产生未完成草稿，合法输入或后续步骤才保留', () => {
  assert.equal(hasCaseIntakeContent(createCaseIntakeDraftSnapshot({ step: 1, form: {} })), false);
  assert.equal(hasCaseIntakeContent(createCaseIntakeDraftSnapshot({ step: 1, form: { attorney: '张律师' } })), true);
  assert.equal(hasCaseIntakeContent(createCaseIntakeDraftSnapshot({ step: 2, form: {} })), true);
});

test('建案明确参数拒绝不属于结果不明，网络失败与冲突回包必须先核实', () => {
  assert.equal(isCaseCreateResultUnknown(Object.assign(new Error('bad'), { status: 400 })), false);
  assert.equal(isCaseCreateResultUnknown(Object.assign(new Error('missing'), { status: 404 })), false);
  assert.equal(isCaseCreateResultUnknown(Object.assign(new Error('conflict'), { status: 409 })), true);
  assert.equal(isCaseCreateResultUnknown(Object.assign(new Error('down'), { status: 500 })), true);
  assert.equal(isCaseCreateResultUnknown(new Error('offline')), true);
});
