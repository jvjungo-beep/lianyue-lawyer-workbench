import assert from 'node:assert/strict';
import { test } from 'node:test';
import { reviewLending, type LendingReviewInput } from '../modules/drafting/lendingReview.js';

const amount = (yuan: number) => [{ yuan }];

// ROUND2.md 仅取被校验的字段，证据第 5、6 组分别拆成通知和回执。
const round2: LendingReviewInput = {
  agreed: amount(200000), advances: [amount(120000), amount(80000)], repaid: amount(50000),
  claimed: amount(150000), total: amount(150000),
  clauses: [
    { contract: '《借款合同》', article: '第一条', terms: '本金200000元，分两笔转账交付' },
    { contract: '《借款合同》', article: '第二条', terms: '到期一次还本，允许提前部分还本' },
    { contract: '《借款合同》', article: '第三条', terms: '借期内与逾期均无息', rateClause: true },
    { contract: '《保证合同》', article: '第一条', terms: '连带责任保证' },
    { contract: '《保证合同》', article: '第二条', terms: '限未还本金' },
    { contract: '《保证合同》', article: '第三条', terms: '保证期间为2026-03-02至2028-03-01' },
  ],
  evidence: [
    { name: '《借款合同》', count: 1 }, { name: '《保证合同》', count: 1 },
    { name: '放款转账回单', count: 2 }, { name: '还本转账回单', count: 1 },
    { name: '还款催告函', count: 1 }, { name: '陈乙签收回执', count: 1 },
    { name: '承担保证责任通知书', count: 1 }, { name: '赵丙签收回执', count: 1 },
  ],
  agency: 'present',
  agent: { name: '周丁', firm: 'A市示例律师事务所', title: '律师', phone: '010-00000000',
    authority: '特别授权', note: '具体详见授权委托书' },
};

test('ROUND2 两笔交付、同一余额保证，无差异且重复核对结果一致', () => {
  const result = reviewLending(round2);
  assert.deepEqual(result.issues, []);
  assert.equal(result.advanced, 200000);
  assert.equal(result.balance, 150000);
  assert.equal(result.representation['AGT-01'], '有');
  assert.equal(result.representation['AGT-07'], round2.agent?.note);
  assert.equal(result.representation['NP-07'], round2.agent?.phone);
  assert.deepEqual(reviewLending(round2), result);
});

test('缺条号时保留合同名称及约定，逐条提示总述与依据', () => {
  const clauses = round2.clauses.map(({ contract, terms }) => ({ contract, terms }));
  const result = reviewLending({ ...round2, clauses: round2.clauses.map(c => ({ ...c, article: undefined })) });
  assert.deepEqual(result.clauses, clauses);
  assert.equal(result.issues.length, clauses.length);
  result.issues.forEach((issue, i) => {
    assert.equal(issue.path, `clauses[${i}].article`);
    assert.equal(issue.code, 'missing');
    assert.equal(issue.slots.includes('FCT-05'), !!round2.clauses[i].rateClause);
    for (const slot of ['FCT-17', 'FCT-summary', 'CLM-00']) assert.ok(issue.slots.includes(slot));
  });
});

test('缺证据数量时逐项定位并保留名称，不补一份', () => {
  const evidence = round2.evidence.map(({ name }) => ({ name }));
  const result = reviewLending({ ...round2, evidence });
  assert.deepEqual(result.evidence, evidence);
  assert.deepEqual(result.issues, evidence.map((_, i) => ({
    code: 'missing', path: `evidence[${i}].count`, slots: ['FCT-18'],
  })));
});

for (const agency of ['unknown', 'none'] as const) {
  test(`代理状态 ${agency} 忽略旧代理资料，原告电话与授权说明留空`, () => {
    const result = reviewLending({ ...round2, agency });
    assert.deepEqual(result.representation, {
      'AGT-01': agency === 'none' ? '无' : '', 'AGT-02': '', 'AGT-03': '', 'AGT-04': '',
      'AGT-05': '', 'AGT-06': '', 'AGT-07': '', 'NP-07': '',
    });
    assert.deepEqual(result.issues.map(i => i.path), agency === 'none' ? [] : ['agency']);
  });
}

for (const change of [{ advances: [amount(120000), amount(70000)] }, { repaid: amount(60000) }]) {
  test(`${change.advances ? '第二笔改七万' : '还本改六万'} 提示差额一万，原诉请不变`, () => {
    const input = { ...round2, ...change };
    const snapshot = structuredClone(input);
    const result = reviewLending(input);
    assert.deepEqual(input, snapshot);
    assert.equal(result.advanced, change.advances ? 190000 : 200000);
    assert.equal(result.balance, 140000);
    assert.deepEqual(result.issues.map(i => i.path), change.advances ? ['agreed', 'claimed'] : ['claimed']);
    const issue = result.issues.find(i => i.path === 'claimed');
    assert.ok(issue?.code === 'difference');
    assert.equal(issue.delta, 10000);
    assert.equal(issue.supplied, 150000);
    assert.equal(issue.checked, 140000);
    for (const slot of ['CLM-00', 'CLM-01', 'CLM-04', 'CLM-08', 'FCT-summary']) assert.ok(issue.slots.includes(slot));
  });
}

test('同笔放款多来源冲突保留全部来源，不按首值或多数值核算', () => {
  const choices = [{ yuan: 80000, source: '回单' }, { yuan: 70000, source: '记录' }, { yuan: 80000 }];
  const result = reviewLending({ ...round2, advances: [amount(120000), choices] });
  assert.equal(result.advanced, undefined);
  assert.equal(result.balance, undefined);
  assert.equal(result.issues.length, 1);
  const [issue] = result.issues;
  assert.ok(issue.code === 'conflict');
  assert.equal(issue.path, 'advances[1]');
  assert.ok(issue.slots.includes('FCT-06'));
  assert.deepEqual(issue.candidates, choices);
});

test('同值多来源只核算一次，保证金额重复计入总额时单独提示', () => {
  const result = reviewLending({ ...round2, repaid: [{ yuan: 50000 }, { yuan: 50000 }], total: amount(300000) });
  assert.equal(result.balance, 150000);
  assert.deepEqual(result.issues, [{ path: 'total', code: 'difference', slots: ['CLM-01', 'CLM-08'],
    supplied: 300000, checked: 150000, delta: 150000 }]);
});

test('缺项或无效金额不按零计，明确还本零元可核算', () => {
  const result = reviewLending({ ...round2, advances: [], repaid: amount(-1), claimed: [] });
  assert.equal(result.balance, undefined);
  assert.deepEqual(result.issues.map(i => [i.path, i.code]), [
    ['repaid', 'invalid'], ['claimed', 'missing'], ['advances', 'missing'],
  ]);
  assert.equal(reviewLending({ ...round2, repaid: amount(0) }).balance, 200000);
  assert.equal(reviewLending({ ...round2, repaid: amount(200001) }).balance, undefined);
});
