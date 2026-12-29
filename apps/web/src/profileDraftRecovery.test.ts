import test from 'node:test';
import assert from 'node:assert/strict';
import { applyProfileRecoveryChoice, captureProfileDraft, compareProfileRecovery, shouldPersistProfileRecovery } from './profileDraftRecovery';
import { makeCaseProfileDraft } from './caseProfileAutoSave';
import type { CaseProfile } from '@litigation/shared';

const base: CaseProfile = { caseId: 'case-a', caseName: '甲案', caseNumber: '', court: '', causeOfAction: '原案由', stage: '一审', ourPosition: 'plaintiff', ourParties: [], opponentParties: [], thirdParties: [], templateKey: 'civil_first', autoArchiveThreshold: 0.8, notes: '原备注', updatedAt: 'v1' };

test('档案失败草稿三方比较区分已应用、待提交和双方冲突', () => {
  const draft = makeCaseProfileDraft(base);
  draft.causeOfAction = '本机修改';
  const recovery = captureProfileDraft({ caseId: 'case-a', baseline: base, draft, dirtyFields: ['causeOfAction'], pendingPatch: { causeOfAction: '本机修改' } });
  assert.equal(recovery.baseUpdatedAt, 'v1');
  assert.deepEqual(compareProfileRecovery({ ...base, causeOfAction: '本机修改', updatedAt: 'v2' }, recovery), { causeOfAction: 'applied' });
  assert.deepEqual(compareProfileRecovery(base, recovery), { causeOfAction: 'local' });
  assert.deepEqual(compareProfileRecovery({ ...base, causeOfAction: '另一窗修改', updatedAt: 'v2' }, recovery), { causeOfAction: 'conflict' });
});

test('干净案件不写空草稿，冲突字段可由用户选用本机值并以最新版本重试', () => {
  const draft = makeCaseProfileDraft(base);
  draft.causeOfAction = '本机修改';
  const recovery = captureProfileDraft({ caseId: 'case-a', baseline: base, draft, dirtyFields: ['causeOfAction'], pendingPatch: { causeOfAction: '本机修改' } });
  assert.equal(shouldPersistProfileRecovery(new Set(), undefined), false);
  assert.equal(shouldPersistProfileRecovery(new Set(), { causeOfAction: '旧值' } as any), true);
  assert.equal(shouldPersistProfileRecovery(new Set(['causeOfAction'] as any), undefined), true);
  const current = { ...base, causeOfAction: '另一窗修改', updatedAt: 'v2' };
  const selected = applyProfileRecoveryChoice(current, recovery, 'causeOfAction' as any, 'local');
  assert.equal(selected.draft.causeOfAction, '本机修改');
  assert.equal(selected.baseline.updatedAt, 'v2');
  assert.equal(selected.patch.causeOfAction, '本机修改');
  assert.equal(selected.expectedValues.causeOfAction, '另一窗修改');
});
