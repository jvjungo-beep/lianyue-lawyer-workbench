import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

function readSource(relPath: string): string {
  return readFileSync(fileURLToPath(new URL(relPath, import.meta.url)), 'utf8');
}

/**
 * 固定收费 3.4.2 委托代理合同新增「二审阶段律师费」输入：
 * 表单有独立字段、向导把它放进生成指纹并随 342 请求发送（仅 civil + fixed）。
 */
test('固定收费二审阶段律师费：费用表单独立输入 + 向导指纹/请求接线', () => {
  const fields = readSource('./components/CaseIntakeFeeFields.tsx');
  assert.match(fields, /secondInstanceFee\?: string/);
  assert.match(fields, /二审阶段律师费（元/);
  assert.match(fields, /onChange\('secondInstanceFee'/);
  const wizard = readSource('./components/CaseIntakeWizard.tsx');
  assert.match(wizard, /secondInstanceFee: draft\.secondInstanceFeeCents === null \? '' : moneyFromCents\(draft\.secondInstanceFeeCents\)/);
  assert.match(wizard, /secondInstanceFee: form\.secondInstanceFee/);
  assert.match(wizard, /secondInstanceFee=\{form\.secondInstanceFee\}/);
  assert.match(wizard, /secondInstanceFee: generationCaseType === 'civil' && !letterOnly && form\.feeType === 'fixed'/);
});
