import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lendingRuleDefaults, type LendingRulePreview } from '@litigation/shared';
import { templateCenter } from './api/templateCenter';
import {
  formatLendingRuleFen,
  hundredthsToMultiple,
  lendingRuleFileName,
  lendingRuleFormDefaults,
  lendingRuleFormIssue,
  lendingRuleRequest,
  millionthsToPercent,
  multipleToHundredths,
  percentToMillionths,
  readyToDownloadLendingRules,
  yuanToFen,
} from './lendingRules';

test('第五轮默认表单无损转换共享请求，不传姓名、路径或案件标识', () => {
  const request = lendingRuleRequest(lendingRuleFormDefaults());
  assert.deepEqual(request, lendingRuleDefaults);
  assert.deepEqual(Object.keys(request!).sort(), Object.keys(lendingRuleDefaults).sort());
});

test('固定利率按百分数四位小数转换为百万分率整数', () => {
  assert.equal(percentToMillionths('0'), 0);
  assert.equal(percentToMillionths('3.6500'), 36500);
  assert.equal(percentToMillionths('100.0000'), 1_000_000);
  assert.equal(millionthsToPercent(31000), '3.1000');
  for (const invalid of ['', '3.', '.5', '03.5', '3.65000', '100.0001', '-1', '1e1', ' 3']) {
    assert.equal(percentToMillionths(invalid), null, invalid);
  }
});

test('LPR 倍数按百分之一倍转换并校验 1 至 1000', () => {
  assert.equal(multipleToHundredths('0.01'), 1);
  assert.equal(multipleToHundredths('1.00'), 100);
  assert.equal(multipleToHundredths('10'), 1000);
  assert.equal(hundredthsToMultiple(125), '1.25');
  for (const invalid of ['', '0', '0.001', '10.01', '01', '-1', '1e0']) {
    assert.equal(multipleToHundredths(invalid), null, invalid);
  }
});

test('独立主张总额按元录入并精确转换整数分', () => {
  assert.equal(yuanToFen(''), undefined);
  assert.equal(yuanToFen('0'), 0);
  assert.equal(yuanToFen('0.01'), 1);
  assert.equal(yuanToFen('103500.25'), 10_350_025);
  assert.equal(yuanToFen('1000000000'), 100_000_000_000);
  for (const invalid of ['00', '.01', '1.', '1.001', '1000000000.01', '-1', '1e3', ' 1']) {
    assert.equal(yuanToFen(invalid), null, invalid);
  }
  const form = { ...lendingRuleFormDefaults(), claimedYuan: '103500.25' };
  assert.equal(lendingRuleRequest(form)?.claimedFen, 10_350_025);
});

test('不适用模式的隐藏利率输入不阻断请求', () => {
  const defaults = lendingRuleFormDefaults();
  const lpr = lendingRuleRequest({ ...defaults, unit: 'lpr', ratePercent: '编辑中的无效值' });
  assert.equal(lpr?.rate, lendingRuleDefaults.rate);
  const fixed = lendingRuleRequest({ ...defaults, unit: 'quarter', lprMultiple: '编辑中的无效值' });
  assert.equal(fixed?.lprFactor, lendingRuleDefaults.lprFactor);
  assert.match(lendingRuleFormIssue({ ...defaults, unit: 'lpr', lprMultiple: '0' }), /LPR 倍数/);
  assert.match(lendingRuleFormIssue({ ...defaults, unit: 'year', ratePercent: '101' }), /固定周期利率/);
});

test('LPR 模式显式提交季度首月一日或十五日重定价', () => {
  const defaults = lendingRuleFormDefaults();
  assert.equal(lendingRuleRequest({ ...defaults, unit: 'lpr', lprReset: 1 })?.lprReset, 1);
  assert.equal(lendingRuleRequest({ ...defaults, unit: 'lpr', lprReset: 15 })?.lprReset, 15);
  assert.equal(lendingRuleRequest({ ...defaults, unit: 'lpr', lprReset: undefined }), null);
  assert.ok(lendingRuleRequest({ ...defaults, unit: 'year', lprReset: undefined }));
});

test('未到期可核算，但四月一日前拒绝独立违约费用', () => {
  const defaults = lendingRuleFormDefaults();
  assert.ok(lendingRuleRequest({ ...defaults, cutoff: '2026-03-01', penalty: false, loss: false }));
  assert.equal(lendingRuleRequest({ ...defaults, cutoff: '2026-03-31', penalty: true }), null);
  assert.ok(lendingRuleRequest({ ...defaults, cutoff: '2026-04-01', penalty: true, loss: true }));
  assert.equal(lendingRuleRequest({ ...defaults, cutoff: '2026-02-30' }), null);
});

function completePreview(): LendingRulePreview {
  return {
    calculation: {
      principalFen: 10_000,
      interestFen: 50,
      differenceFen: 0,
      matured: true,
      overdueDays: 1,
      rateLabel: '年利率3.6500%',
      notes: [],
      rows: [{ tranche: 1, start: '2026-01-01', end: '2026-01-05', days: 5, baseFen: 10_000,
        rateLabel: '年利率3.6500%', amountFen: 50 }],
    },
    items: [
      { label: '尚欠本金', amountFen: 10_000, included: true, reason: '本金' },
      { label: '暂计利息', amountFen: 50, included: true, reason: '利息' },
      { label: '诉讼费', amountFen: 500, included: false, reason: '另列' },
    ],
    totalFen: 10_050,
    issues: [],
    claims: ['1、判令偿还本金。'],
    summary: '以上诉讼请求暂计人民币100.50元。',
    agency: ['有☑'],
    evidence: ['借款合同（1份）'],
  };
}

test('下载门禁同时核对问题、分段行、计入明细和合计', () => {
  const preview = completePreview();
  assert.equal(readyToDownloadLendingRules(preview), true);
  assert.equal(readyToDownloadLendingRules(undefined), false);
  assert.equal(readyToDownloadLendingRules({ ...preview, issues: [{ message: '待核对', slots: [] }] }), false);
  assert.equal(readyToDownloadLendingRules({ ...preview, totalFen: 10_051 }), false);
  assert.equal(readyToDownloadLendingRules({ ...preview, items: [] }), false);
  assert.equal(readyToDownloadLendingRules({ ...preview, calculation: { ...preview.calculation!, rows: [] } }), false);
  assert.equal(readyToDownloadLendingRules({ ...preview,
    calculation: { ...preview.calculation!, interestFen: 51 } }), false);
  assert.equal(readyToDownloadLendingRules({ ...preview,
    items: [{ label: '待核', amountFen: null, included: true, reason: '缺金额' }] }), false);
});

test('金额展示保留分，独立下载名包含虚拟标记和毫秒时间戳', () => {
  assert.equal(formatLendingRuleFen(0), '0.00 元');
  assert.equal(formatLendingRuleFen(12_345_678), '123,456.78 元');
  assert.equal(formatLendingRuleFen(null), '待核对');
  const name = lendingRuleFileName(1_767_225_600_123);
  assert.match(name, /^虚拟测试-民间借贷规则试填-\d{17}-1767225600123\.docx$/);
});

test('规则预览和下载使用独立接口、同一请求及取消信号', async (t) => {
  const input = lendingRuleRequest(lendingRuleFormDefaults())!;
  const { signal } = new AbortController();
  const docx = { headers: { 'Content-Type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' } };
  const replies = [Response.json(completePreview()), new Response('word', docx), new Response('', docx),
    Response.json({}), Response.json({ message: '规则待核对' }, { status: 422 })];
  const urls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    urls.push(url);
    assert.equal(init.method, 'POST');
    assert.equal(init.signal, signal);
    assert.deepEqual(JSON.parse(String(init.body)), input);
    return replies.shift();
  });
  assert.equal((await templateCenter.previewLendingRules(input, signal)).totalFen, 10_050);
  assert.equal(await (await templateCenter.lendingRules(input, signal)).text(), 'word');
  assert.deepEqual(urls, ['/api/drafting/lending-rules/preview', '/api/drafting/lending-rules']);
  await assert.rejects(templateCenter.lendingRules(input, signal), /未收到有效/);
  await assert.rejects(templateCenter.lendingRules(input, signal), /未收到有效/);
  await assert.rejects(templateCenter.lendingRules(input, signal), /规则待核对/);
});
