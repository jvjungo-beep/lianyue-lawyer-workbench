import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lendingRuleDefaults } from '@litigation/shared';
import { calculateLendingRules } from '../modules/drafting/lendingRuleCalc.js';

test('从放款日逐日复算 3840 组口径，按笔检查未重计、未漏日、还款基数及汇总取分', () => {
  const start = Date.UTC(2026, 0, 1);
  const days = 86_400_000;
  const index = (iso: string) => (Date.parse(iso) - start) / days;
  let count = 0;
  // 用从零开始的自然日序号独立记账。2/1 为 31，2/28 为 58，3/31 为 89，4/10 为 99。
  for (const reset of [1, 15] as const)
  for (const allocation of ['oldest', 'newest'] as const)
  for (const reduction of ['same', 'next'] as const)
  for (const basis of [360, 365] as const)
  for (const includeStart of [true, false])
  for (const includeEnd of [true, false])
  for (const unit of ['year', 'quarter', 'month', 'day', 'lpr'] as const)
  for (const last of [58, 59, 89, 90, 91, 99, 100, 103, 104, 105, 109, 180]) {
    const cutoff = new Date(start + days * last).toISOString().slice(0, 10);
    const result = calculateLendingRules({
      ...lendingRuleDefaults, lprReset: reset, allocation, reduction, basis, includeStart, includeEnd,
      unit, rate: 7823, lprFactor: 125, cutoff, rounding: 'total',
    });
    const denominator = BigInt(unit === 'day' ? 1e6 : unit === 'lpr' ? 1e8 * basis : 1e6 * basis);
    let numerator = 0n;
    const spans = result.rows.map(row => ({ ...row, from: index(row.start), to: index(row.end) }));
    for (const span of spans) {
      assert.equal(span.to - span.from + 1, span.days);
      assert.ok(span.from >= 0 && span.to <= last && span.days > 0);
    }
    for (let day = 0; day <= last; day++) {
      const paid = [58, 99].filter(d => day > d || (day === d && reduction === 'same')).length;
      for (const tranche of [1, 2]) {
        const base = (tranche === 1 ? 8e6 : 4e6) - ((allocation === 'oldest' ? 1 : 2) === tranche ? paid * 1e6 : 0);
        const active = day >= (tranche === 1 ? 0 : 31) + (includeStart ? 0 : 1) && (day < last || includeEnd);
        const rows = spans.filter(s => s.tranche === tranche && s.from <= day && s.to >= day);
        assert.equal(rows.length, Number(active));
        if (!active) continue;
        assert.equal(rows[0].baseFen, base);
        const rate = unit === 'lpr' ? 125 * (day >= 89 + reset ? 31000 : 30000)
          : 7823 * ({ year: 1, quarter: 4, month: 12, day: 1 })[unit];
        numerator += BigInt(base) * BigInt(rate);
      }
    }
    assert.equal(result.interestFen, Number((numerator + denominator / 2n) / denominator));
    assert.equal(result.principalFen, last < 99 ? 11000000 : 10000000);
    assert.equal(result.overdueDays, Math.max(0, last - 89));
    count++;
  }
  assert.equal(count, 3840);
});
