import { test } from 'node:test';
import assert from 'node:assert/strict';
import { trialAmounts } from './lendingTrial';

test('虚拟试填按两笔放款扣除还本，不重复加计保证责任', () => {
  assert.deepEqual(trialAmounts('80000', '50000'), { secondPayment: 80000, repaid: 50000, principal: 200000, balance: 150000 });
  assert.equal(trialAmounts('70000', '60000')?.balance, 130000);
  assert.equal(trialAmounts('1', '120000')?.balance, 1);
});
test('虚拟试填拒绝空白、非整数和越界金额', () => {
  for (const invalid of ['', '0', '-1', '1e3', '5.1', ' 1', '010', '120001']) {
    assert.equal(trialAmounts('1', invalid), null);
    assert.equal(trialAmounts(invalid, '1'), null);
  }
  assert.equal(trialAmounts('80001', '1'), null);
});
