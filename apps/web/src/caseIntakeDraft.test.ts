import test from 'node:test';
import assert from 'node:assert/strict';
import { createCaseIntakeDraftSnapshot, restoreCaseIntakeDraft } from './caseIntakeDraft';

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
