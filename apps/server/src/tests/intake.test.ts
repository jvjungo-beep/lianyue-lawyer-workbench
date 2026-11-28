import test from 'node:test';
import assert from 'node:assert/strict';
import type { CaseProfile } from '@litigation/shared';
import { deterministicPreMatch, normalizeCaseNumber } from '../intakeEngine.js';

function profile(caseId: string, caseNumber: string, ourName: string, opponentName: string): { profile: CaseProfile } {
  return {
    profile: {
      caseId,
      caseName: caseId,
      caseNumber,
      court: '测试法院',
      causeOfAction: '合同纠纷',
      stage: '一审',
      ourPosition: 'plaintiff',
      ourParties: [{ name: ourName, aliases: [] }],
      opponentParties: [{ name: opponentName, aliases: [] }],
      thirdParties: [],
      templateKey: 'civil_first',
      autoArchiveThreshold: 0.85,
      updatedAt: new Date().toISOString()
    }
  };
}

test('case number normalization handles full-width brackets', () => {
  assert.equal(normalizeCaseNumber('（2026）沪0104民初8888号'), normalizeCaseNumber('(2026)沪0104民初8888号'));
});

test('unique exact case number matches', () => {
  const cases = [profile('case_a', '（2026）沪0104民初8888号', '甲公司', '乙公司')];
  const hit = deterministicPreMatch('传票：（2026）沪0104民初8888号', cases);
  assert.equal(hit?.caseId, 'case_a');
});

test('same case number on two matters fails closed', () => {
  const cases = [
    profile('case_a', '（2026）沪0104民初8888号', '甲公司', '乙公司'),
    profile('case_b', '(2026)沪0104民初8888号', '丙公司', '丁公司')
  ];
  assert.equal(deterministicPreMatch('（2026）沪0104民初8888号', cases), null);
});

test('equal-strength party matches never select the first matter', () => {
  const cases = [
    profile('case_a', '', '甲公司', '乙公司'),
    profile('case_b', '', '甲公司', '乙公司')
  ];
  assert.equal(deterministicPreMatch('甲公司与乙公司合同纠纷', cases), null);
});

test('unique two-party match remains available as a reviewable candidate', () => {
  const cases = [profile('case_a', '', '甲公司', '乙公司')];
  const hit = deterministicPreMatch('甲公司与乙公司合同纠纷', cases);
  assert.equal(hit?.caseId, 'case_a');
  assert.equal(hit?.method, 'parties');
});
