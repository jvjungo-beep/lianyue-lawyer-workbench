import { test } from 'node:test';
import assert from 'node:assert/strict';
import { strFromU8, unzipSync } from 'fflate';
import { lendingRuleDefaults, rehearsalScenarios, type RehearsalInput } from '@litigation/shared';
import { reviewRehearsal } from '../modules/drafting/lendingRehearsalReview.js';
import { documentHashes } from '../modules/drafting/lendingRehearsalStore.js';
import { generateLendingRuleWord } from '../modules/drafting/lendingRuleWord.js';

// 预期只根据输入组合判断，不用预览里的判定反推。独立覆盖截止日前后、担保与无代理的交叉情形。
function shouldGenerate({ scenario, decision, rules: { agency } }: RehearsalInput) {
  if (agency === 'unknown') return false;
  if (scenario === 'conflict' || scenario === 'changed') {
    return decision?.candidateId === 'receipt' && decision.revision === (scenario === 'conflict' ? 'r1' : 'r2');
  }
  if (decision) return false;
  if (scenario === 'noRoster' || scenario === 'noMandate') return agency === 'none';
  return scenario === 'matched' || scenario === 'duplicate';
}

function* cases(): Generator<RehearsalInput> {
  const decisions: RehearsalInput['decision'][] = [
    undefined, { candidateId: 'manual', revision: 'r1' },
    { candidateId: 'receipt', revision: 'r1' }, { candidateId: 'receipt', revision: 'r2' },
  ];
  for (const scenario of rehearsalScenarios) {
    for (const decision of decisions) {
      for (const agency of ['shared', 'separate', 'multiple', 'none', 'unknown'] as const) {
        for (const cutoff of ['2026-03-31', '2026-04-09', '2026-04-10', '2026-04-20']) {
          for (const secured of [true, false]) {
            yield { rules: { ...lendingRuleDefaults, agency, cutoff, secured }, scenario, decision };
          }
        }
      }
    }
  }
}

test('虚拟来源与规则交叉核对 1440 组，144 组允许生成并逐份比对 Word', () => {
  let generated = 0;
  let blocked = 0;
  for (const input of cases()) {
    const { rules } = input;
    const { issues, preview, elements } = reviewRehearsal(input);
    const context = JSON.stringify(input);
    const ids = new Set(elements.map(e => e.rowId));
    assert.equal(ids.size, elements.length, context);
    assert.ok(issues.every(x => x.slots.length && ids.has(x.rowId)), context);
    assert.ok(elements.every(e => !e.selected || e.candidates.some(c => c.id === e.selected)), context);
    assert.equal(ids.has('repayment-2'), rules.cutoff >= '2026-04-10', context);
    if (!rules.secured) assert.ok(elements.every(e => !e.slots.includes('CLM-04')), context);
    if (!shouldGenerate(input)) {
      blocked++;
      assert.ok(issues.length, context);
      assert.equal(preview.summary, '', context);
      assert.equal(preview.claims.length, 0, context);
      continue;
    }
    generated++;
    assert.equal(issues.length, 0, context);
    assert.equal(preview.calculation?.principalFen, rules.cutoff < '2026-04-10' ? 11_000_000 : 10_000_000, context);
    const word = generateLendingRuleWord(rules, preview);
    const xml = strFromU8(unzipSync(word)['word/document.xml']);
    const text = xml.replace(/<[^>]+>/g, '').replace(/\s/g, '');
    assert.ok(preview.summary && text.includes(preview.summary.replace(/\s/g, '')), context);
    assert.equal(text.includes('方戊'), rules.secured, context);
    assert.equal(text.includes('010-00000001'), rules.agency !== 'none', context);
    const repeated = generateLendingRuleWord(rules, reviewRehearsal(input).preview);
    assert.equal(documentHashes(word).visibleSha256, documentHashes(repeated).visibleSha256, context);
  }
  assert.deepEqual({ generated, blocked }, { generated: 144, blocked: 1296 });
});
