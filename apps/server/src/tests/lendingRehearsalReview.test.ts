import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  lendingRuleDefaults as defaults,
  type LendingRuleInput,
  type RehearsalInput,
  type RehearsalReview,
  type RehearsalScenario,
} from '@litigation/shared';
import { reviewRehearsal } from '../modules/drafting/lendingRehearsalReview.js';

function review(
  scenario: RehearsalScenario,
  rules: Partial<LendingRuleInput> = {},
  decision?: RehearsalInput['decision'],
) {
  return reviewRehearsal({ rules: { ...defaults, ...rules }, scenario, ...(decision ? { decision } : {}) });
}

function row(result: RehearsalReview, rowId: string) {
  const found = result.elements.find(item => item.rowId === rowId);
  assert.ok(found, `缺少 ${rowId}`);
  return found;
}

function assertPaymentDependencyCleared(result: RehearsalReview) {
  assert.equal(result.preview.calculation, null);
  assert.deepEqual(result.preview.items, []);
  assert.equal(result.preview.totalFen, null);
  assert.deepEqual(result.preview.claims, []);
  assert.equal(result.preview.summary, '');
  assert.doesNotMatch(result.preview.evidence.join(''), /放款转账回单/);
  assert.deepEqual(row(result, 'claim-principal').candidates, []);
  assert.deepEqual(row(result, 'claim-interest').candidates, []);
  assert.equal(row(result, 'claim-total').selected, null);
  assert.equal(row(result, 'evidence-directory').selected, null);
}

test('matched 逐项回读统一虚拟事实、模拟名册、请求、证据与中文规则选项', () => {
  const result = review('matched');
  assert.deepEqual(result.issues, []);
  assert.deepEqual(result.preview.issues, []);
  assert.equal(result.preview.totalFen, 10_313_500);
  assert.ok(result.preview.claims.length > 0);

  const ids = result.elements.map(item => item.rowId);
  assert.equal(new Set(ids).size, ids.length);
  const payment = row(result, 'payment-2');
  assert.equal(payment.selected, 'receipt');
  assert.deepEqual(payment.candidates.map(item => item.value), ['2026-02-01；40,000元']);
  assert.equal(payment.candidates[0].revision, 'r1');
  assert.equal(payment.candidates[0].verified, true);
  assert.equal(payment.candidates[0].page, 1);
  assert.match(payment.candidates[0].quote ?? '', /40,000元/);
  for (const slot of ['FCT-06', 'FCT-18', 'CLM-01', 'CLM-02', 'CLM-04', 'CLM-08']) {
    assert.ok(payment.slots.includes(slot), slot);
  }

  assert.equal(row(result, 'claim-principal').candidates[0].value, '100,000元');
  assert.equal(row(result, 'claim-interest').candidates[0].value, '1,135元');
  assert.equal(row(result, 'claim-total').candidates[0].value, '103,135元');
  assert.deepEqual(row(result, 'guarantee-1').slots, ['FCT-14', 'CLM-00', 'CLM-04']);
  assert.ok(row(result, 'claim-guarantee').slots.includes('FCT-14'));
  assert.ok(row(result, 'lawyer-fee-1').slots.includes('CLM-05'));
  assert.ok(row(result, 'claim-lawyer-fee').slots.includes('FCT-18'));
  assert.match(row(result, 'rules').candidates[0].value, /年利率3\.65%/);
  assert.doesNotMatch(row(result, 'rules').candidates[0].value, /unit|year/);

  for (const candidate of result.elements.flatMap(item => item.candidates)) {
    assert.match(candidate.source, /^(?:虚拟|另一虚拟|模拟|第五轮)/);
    assert.doesNotMatch(candidate.source, /^(?:\/|[A-Za-z]:\\)|Volumes|LitigationHarness/);
    if (candidate.origin === 'fact') {
      assert.ok(candidate.page);
      assert.ok(candidate.quote);
    }
  }
});

test('日利率按日直接计算，适用报价以实际末个计息日为界，规则核验与放款核验分开', () => {
  for (const basis of [360, 365] as const) {
    const daily = row(review('matched', { unit: 'day', basis }), 'rules');
    assert.match(daily.candidates[0].value, /按日直接计算/);
    assert.doesNotMatch(daily.candidates[0].value, /天折算/);
  }
  for (const lprReset of [1, 15] as const) {
    const rules = { unit: 'lpr', lpr: 'missing', lprReset, cutoff: lprReset === 1 ? '2026-04-01' : '2026-04-15' } as const;
    const missing = review('matched', { ...rules, includeEnd: true });
    assert.equal(missing.preview.calculation, null);
    assert.equal(row(missing, 'rules').selected, null);
    assert.equal(row(missing, 'rules').candidates[0].verified, false);
    assert.match(row(missing, 'rules').candidates[0].value, /4月报价缺失，无法核算/);
    const before = review('matched', { ...rules, includeEnd: false });
    assert.ok(before.preview.calculation);
    assert.equal(row(before, 'rules').selected, 'selected-rules');
    assert.match(row(before, 'rules').candidates[0].value, /4月报价缺失，本期未用到/);
    assert.equal(row(review('missing', { ...rules, includeEnd: false }), 'rules').candidates[0].verified, true);
  }
  assert.equal(row(review('matched', { rate: 0, continuing: true }), 'rules').selected, null);
});

test('多名代理人时标明样例指定联系人，缺名册或授权时不推定', () => {
  const mode = (scenario: RehearsalScenario) => row(review(scenario, { agency: 'multiple' }), 'agency-mode').candidates[0];
  assert.match(mode('matched').value, /指定许庚为两名原告的联系人（010-00000002）/);
  for (const scenario of ['noMandate', 'noRoster'] as const) assert.doesNotMatch(mode(scenario).value, /联系人|010-/);
});

test('暂计日只列已发生还本，无保证时所有行都不残留 CLM-04', () => {
  const result = review('matched', {
    cutoff: '2026-03-31', secured: false, agency: 'none', fee: false, continuing: false,
  });
  assert.deepEqual(result.issues, []);
  assert.ok(result.elements.some(item => item.rowId === 'repayment-1'));
  assert.ok(!result.elements.some(item => item.rowId === 'repayment-2'));
  assert.ok(!result.elements.some(item => item.rowId === 'guarantee-1' || item.rowId === 'claim-guarantee'));
  assert.ok(result.elements.every(item => !item.slots.includes('CLM-04')));
  assert.doesNotMatch(JSON.stringify(result), /保证合同|同债保证/);
});

test('duplicate 保留两个同值来源但只维护一行、只核算一次，任何决定均拒绝', () => {
  const matched = review('matched');
  const duplicate = review('duplicate');
  const payment = row(duplicate, 'payment-2');
  assert.deepEqual(duplicate.issues, []);
  assert.equal(duplicate.elements.filter(item => item.rowId === 'payment-2').length, 1);
  assert.equal(payment.candidates.length, 2);
  assert.equal(new Set(payment.candidates.map(item => item.value)).size, 1);
  assert.equal(payment.selected, 'receipt');
  assert.equal(duplicate.preview.calculation?.principalFen, matched.preview.calculation?.principalFen);
  assert.equal(duplicate.preview.totalFen, matched.preview.totalFen);

  for (const candidateId of ['receipt', 'manual'] as const) {
    for (const revision of ['r1', 'r2'] as const) {
      const rejected = review('duplicate', {}, { candidateId, revision });
      assert.ok(rejected.issues.some(issue => issue.code === 'UNEXPECTED_DECISION'));
      assert.deepEqual(rejected.preview.claims, []);
      assert.equal(rejected.preview.summary, '');
    }
  }
});

test('conflict 和 changed 仅当前 receipt 决定放行，未决、旧决定与手填均撤销依赖核算', () => {
  const cases = [
    ['conflict', undefined, 'VALUE_CONFLICT'],
    ['conflict', { candidateId: 'receipt', revision: 'r2' }, 'DECISION_STALE'],
    ['conflict', { candidateId: 'manual', revision: 'r1' }, 'SELECTION_UNVERIFIED'],
    ['changed', undefined, 'VALUE_CONFLICT'],
    ['changed', { candidateId: 'receipt', revision: 'r1' }, 'DECISION_STALE'],
    ['changed', { candidateId: 'manual', revision: 'r2' }, 'SELECTION_UNVERIFIED'],
  ] as const;
  for (const [scenario, decision, code] of cases) {
    const result = review(scenario, {}, decision);
    assert.ok(result.issues.some(issue => issue.code === code), `${scenario} ${code}`);
    assertPaymentDependencyCleared(result);
  }

  for (const [scenario, revision] of [['conflict', 'r1'], ['changed', 'r2']] as const) {
    const accepted = review(scenario, {}, { candidateId: 'receipt', revision });
    assert.deepEqual(accepted.issues, []);
    assert.equal(row(accepted, 'payment-2').selected, 'receipt');
    assert.equal(accepted.preview.totalFen, 10_313_500);
    assert.ok(accepted.preview.claims.length > 0);
    assert.deepEqual(row(accepted, 'payment-2').candidates.map(item => item.revision), [revision, revision]);
  }
});

test('missing、unverified、foreign 均定位 payment-2，隐藏依赖计算与既定放款证明', () => {
  const cases = [
    ['missing', 'SOURCE_MISSING'],
    ['unverified', 'SOURCE_UNVERIFIED'],
    ['foreign', 'SOURCE_FOREIGN'],
  ] as const;
  for (const [scenario, code] of cases) {
    const result = review(scenario);
    const issue = result.issues.find(item => item.code === code);
    assert.equal(issue?.rowId, 'payment-2');
    assert.ok(issue?.slots.includes('FCT-18'));
    assertPaymentDependencyCleared(result);
    const payment = row(result, 'payment-2');
    assert.equal(payment.selected, null);
    assert.ok(payment.candidates.every(candidate => !candidate.verified));
  }
});

test('缺名册或授权时有委托即阻断并清空代理预览，明确无代理则通过且无残留', () => {
  for (const [scenario, code] of [['noRoster', 'ROSTER_MISSING'], ['noMandate', 'MANDATE_MISSING']] as const) {
    const blocked = review(scenario);
    assert.ok(blocked.issues.some(issue => issue.code === code));
    assert.deepEqual(blocked.preview.agency, []);
    assert.deepEqual(blocked.preview.claims, []);

    const none = review(scenario, { agency: 'none' });
    assert.deepEqual(none.issues, []);
    assert.ok(none.preview.claims.length > 0);
    assert.ok(!none.elements.some(item => item.rowId.startsWith('agent-') || item.rowId.startsWith('mandate-')));
    assert.doesNotMatch(none.preview.agency.join(''), /程己|许庚|010-|具体详见授权委托书/);
  }

  const unknown = review('matched', { agency: 'unknown' });
  const issue = unknown.issues.find(item => item.message.includes('委托关系'));
  assert.equal(issue?.code, 'RULE_BLOCKED');
  assert.equal(issue?.rowId, 'agency-mode');
  assert.ok(unknown.elements.some(item => item.rowId === issue?.rowId));
});

test('原规则问题逐条汇总到顶层并保留不依赖冲突来源的核对项', () => {
  const result = review('matched', { evidence: 'absent', special: 'ambiguous', claimedFen: 0 });
  const original = result.preview.issues;
  const aggregate = result.issues.filter(issue => issue.code === 'RULE_BLOCKED');
  assert.equal(aggregate.length, original.length);
  for (const issue of original) {
    const found = aggregate.find(item => item.message === issue.message);
    assert.ok(found);
    assert.deepEqual(found.slots, issue.slots);
  }
  assert.ok(result.preview.calculation);
  assert.ok(result.preview.items.length > 0);
  assert.notEqual(result.preview.totalFen, null);
  assert.deepEqual(result.preview.claims, []);
  assert.equal(result.preview.summary, '');
});

test('来源不可用时只保留原始主张待核，不用默认金额计算或披露差额', () => {
  for (const scenario of ['conflict', 'missing', 'unverified', 'foreign'] as const) {
    const result = review(scenario, { claimedFen: 1 });
    const messages = result.issues.map(issue => issue.message).join('\n');
    assert.match(messages, /独立主张总额0\.01元已保留.*暂不能核算分项或差额/);
    assert.doesNotMatch(messages, /103,135|相差/);
    const claim = row(result, 'claim-total');
    assert.equal(claim.selected, null);
    assert.deepEqual(claim.candidates.map(item => ({ value: item.value, verified: item.verified })), [
      { value: '0.01元', verified: false },
    ]);
    assertPaymentDependencyCleared(result);
  }
});

test('规则声明放款证据未核验时，两笔放款均不得显示为已选或已核验', () => {
  const result = review('matched', { evidence: 'unverified' });
  assert.ok(result.issues.some(issue => issue.message.includes('放款事实缺少核验依据')));
  for (const id of ['payment-1', 'payment-2']) {
    const payment = row(result, id);
    assert.equal(payment.selected, null);
    assert.ok(payment.candidates.length > 0);
    assert.ok(payment.candidates.every(candidate => !candidate.verified));
  }
  assertPaymentDependencyCleared(result);
});

test('非冲突场景全部拒绝意外决定，纯函数不修改输入且重复结果相同', () => {
  for (const scenario of ['matched', 'duplicate', 'missing', 'unverified', 'foreign', 'noRoster', 'noMandate'] as const) {
    for (const candidateId of ['receipt', 'manual'] as const) {
      for (const revision of ['r1', 'r2'] as const) {
        const result = review(scenario, {}, { candidateId, revision });
        assert.ok(result.issues.some(issue => issue.code === 'UNEXPECTED_DECISION'),
          `${scenario} ${candidateId} ${revision}`);
        assert.deepEqual(result.preview.claims, []);
        assert.equal(result.preview.summary, '');
      }
    }
  }

  const input: RehearsalInput = {
    rules: { ...defaults, unit: 'lpr', lprFactor: 125, lprReset: 15 },
    scenario: 'changed', decision: { candidateId: 'receipt', revision: 'r2' },
  };
  const before = JSON.stringify(input);
  const first = reviewRehearsal(input);
  const second = reviewRehearsal(input);
  assert.equal(JSON.stringify(input), before);
  assert.deepEqual(second, first);
  assert.match(row(first, 'rules').candidates[0].value, /一年期LPR1\.25倍.*15日生效/);
});
