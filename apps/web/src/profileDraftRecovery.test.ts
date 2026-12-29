import test from 'node:test';
import assert from 'node:assert/strict';
import { captureProfileDraft, compareProfileRecovery } from './profileDraftRecovery';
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
