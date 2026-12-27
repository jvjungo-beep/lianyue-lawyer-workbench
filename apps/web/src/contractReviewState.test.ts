import test from 'node:test';
import assert from 'node:assert/strict';
import type { ContractReviewConversionResponse, ContractReviewRecord } from '@litigation/shared';
import { createReviewRequests, currentTransferCaseId, expectedTransfer, hasRevisionHistory, missingReviewFiles, prependReview, projectNameError, reviewAfterConversion, supplementAnswers, transferSummary } from './contractReviewState';

test('转正和临时项目按完整名称校验，超限提示缩短，只有临时名可留空', () => {
  for (const [kind, limit] of [['temporary', 160], ['retainer', 120]] as const) {
    assert.equal(projectNameError(' ' + '合'.repeat(limit - 2) + '📄 ', kind), '');
    assert.match(projectNameError('合'.repeat(limit - 1) + '📄', kind), /请缩短/);
    assert.match(projectNameError('合\uD83D', kind), /不完整/);
  }
  assert.equal(projectNameError(' ', 'temporary'), '');
  assert.match(projectNameError(' ', 'retainer'), /请填写/);
});

test('转正选案按编号保留，移除或排除后清空，恢复列表也不代选首案', () => {
  const cases = [{ id: 'A', excluded: false }, { id: 'B', excluded: false }, { id: 'C', excluded: false }];
  assert.equal(currentTransferCaseId('B', [...cases].reverse()), 'B');
  assert.equal(currentTransferCaseId('B', [{ id: 'B', excluded: true }, cases[0]]), '');
  const cleared = currentTransferCaseId('B', [cases[0], cases[2]]);
  assert.equal(cleared, '');
  assert.equal(currentTransferCaseId(cleared, cases), '');
  assert.equal(currentTransferCaseId('C', cases), 'C');
});

test('补审答案只认实际填写的编号，原型同名编号可填写、调序与清空', () => {
  const ids = ['constructor', 'toString', 'Q2'];
  const answers = new Map<string, string>();
  assert.deepEqual(supplementAnswers(ids, answers), []);
  answers.set('toString', ' 五日内 ');
  assert.deepEqual(supplementAnswers(ids, answers), [{ question_id: 'toString', answer: '五日内' }]);
  answers.set('constructor', '三日内');
  answers.set('toString', '  ');
  assert.deepEqual(supplementAnswers([...ids].reverse(), answers), [{ question_id: 'constructor', answer: '三日内' }]);
});

test('按转正响应同步已载的同项目记录，保留其他项目的选择', () => {
  const original = { id: 'first', tempProjectId: 'P', tempProjectStatus: 'active', caseId: null } as ContractReviewRecord;
  const supplement = { ...original, id: 'second' };
  const other = { ...original, id: 'other', tempProjectId: 'Q' };
  const result = { tempProject: { id: 'P', status: 'converted' }, caseId: 'case-P' } as ContractReviewConversionResponse;
  const updated = [original, other, supplement].map(review => reviewAfterConversion(review, result));
  assert.deepEqual(updated, [
    { ...original, tempProjectStatus: 'converted', caseId: 'case-P' },
    other,
    { ...supplement, tempProjectStatus: 'converted', caseId: 'case-P' }
  ]);
  assert.equal(reviewAfterConversion(other, result), other);
  assert.equal(original.caseId, null);
});

test('补审确认后立即计入预计交付，重试同一记录不重复计数', () => {
  const original = {
    id: 'original', tempProjectId: 'P', status: 'succeeded',
    redlineAvailable: true, cleanAvailable: true, reportAvailable: true
  } as ContractReviewRecord;
  const supplement = { ...original, id: 'confirmed' };
  const withSupplement = prependReview([original], supplement);
  assert.deepEqual(prependReview(withSupplement, supplement), [supplement, original]);
  assert.equal(expectedTransfer('P', withSupplement), '原件 1 份、修订版 2 份、清洁版 2 份、底稿 JSON 2 份');
});

test('历史修订与各文件可用性分开判断，保留真正的仅意见结论', () => {
  const advice = {
    tempProjectId: 'P', status: 'succeeded', applied: 0, appended: 0,
    redlineAvailable: false, cleanAvailable: false, reportAvailable: true
  } as ContractReviewRecord;
  assert.equal(hasRevisionHistory(advice), false);
  assert.deepEqual(missingReviewFiles(advice), []);
  assert.deepEqual(missingReviewFiles({ ...advice, reportAvailable: false }), ['底稿 JSON']);
  for (const history of [{ applied: 1 }, { appended: 2 }, { cleanSha256: 'a'.repeat(64) }]) {
    const missing = { ...advice, ...history, reportAvailable: false };
    assert.equal(hasRevisionHistory(missing), true);
    assert.deepEqual(missingReviewFiles(missing), ['修订版', '清洁版', '底稿 JSON']);
    assert.equal(expectedTransfer('P', [missing]), '原件 1 份');
  }
  const partial = { ...advice, cleanAvailable: true };
  assert.deepEqual(missingReviewFiles(partial), ['修订版']);
  const reviews = [advice, partial, { ...advice, tempProjectId: 'Q' }, { ...advice, status: 'failed' as const }];
  assert.equal(expectedTransfer('P', reviews), '原件 1 份、底稿 JSON 2 份、清洁版 1 份');
  assert.equal(transferSummary(['original', 'report']), '原件 1 份、底稿 JSON 1 份');
});

test('记录切换使全文与分节请求失效，切回原记录也不能接受旧结果', () => {
  const requests = createReviewRequests();
  requests.select('A');
  const history = requests.begin('history');
  const fullA = requests.begin('full', 'A');
  const partsA = requests.begin('parts', 'A');
  assert.ok(fullA() && partsA() && history());
  requests.select('B');
  const fullB = requests.begin('full', 'B');
  assert.ok(!fullA() && !partsA() && fullB() && history());
  requests.select('A');
  assert.ok(!fullA() && !partsA() && !fullB());
  assert.equal(requests.selectedId, 'A');
});

test('最新历史和当前节各自决定数据、错误及加载结束，刷新同一条记录保留当前请求', () => {
  const requests = createReviewRequests();
  const firstList = requests.begin('history');
  requests.select('B');
  const lastList = requests.begin('history');
  const manifest = requests.begin('parts', 'B');
  const firstPart = requests.begin('parts', 'B');
  const lastPart = requests.begin('parts', 'B');
  const full = requests.begin('full', 'B');
  assert.equal(requests.select('B'), false);
  assert.ok(!firstList() && !manifest() && !firstPart());
  assert.ok(lastList() && lastPart() && full());
});
