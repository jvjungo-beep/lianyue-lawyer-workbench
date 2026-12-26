import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { strFromU8, unzipSync } from 'fflate';
import { lendingRuleDefaults as defaults, type LendingRulePreview } from '@litigation/shared';
import { lendingRuleItems, previewLendingRules } from '../modules/drafting/lendingRulePlan.js';

test('SPEC 3 · 独立金额、同债保证、待续费用与已知诉讼费用', () => {
  const input = { ...defaults, penalty: true, loss: true };
  const calc = { principalFen: 10_000_000, interestFen: 100_000 };
  const all = lendingRuleItems(input, calc);
  assert.equal(all.totalFen, 10_350_000);
  assert.deepEqual(all.items.filter(i => !i.included).map(i => i.label), ['诉讼费', '保全费', '同债保证', '后续利息']);
  for (const flag of ['costs', 'secured', 'continuing']) {
    assert.equal(lendingRuleItems({ ...input, [flag]: false }, calc).totalFen, all.totalFen);
  }
  assert.equal(lendingRuleItems({ ...input, fee: false }, calc).totalFen, 10_150_000);
});

test('SPEC 4～5 · 暂计日、续计起日、利率及还款切换', () => {
  const p = previewLendingRules(defaults);
  assert.deepEqual(p.issues, []);
  // 3.65% / 365，按月分开手算，不复用计息实现。
  assert.equal(p.totalFen, (100000 + 248 + 336 + 341 + 110 + 100 + 2000) * 100);
  assert.match(p.claims.join(''), /4月21日起/);
  for (const unit of ['year', 'quarter', 'month', 'day', 'lpr'] as const) {
    const interest = previewLendingRules({ ...defaults, unit }).claims[1];
    assert.match(interest, /分别按[^按]/);
  }
  const exclusive = previewLendingRules({ ...defaults, includeStart: false, includeEnd: false });
  assert.equal(exclusive.totalFen, p.totalFen! - 2200);
  assert.match(exclusive.claims.join(''), /1月2日.*4月20日.*4月20日起/);
  assert.equal(previewLendingRules({ ...defaults, reduction: 'same' }).totalFen, p.totalFen! - 200);
  assert.doesNotMatch(previewLendingRules({ ...defaults, continuing: false }).claims.join(''), /续计/);
  const early = previewLendingRules({ ...defaults, cutoff: '2026-03-01' });
  assert.match(early.calculation!.notes.join(''), /尚未逾期/);
  assert.equal(early.calculation?.principalFen, 11000000);
  assert.deepEqual(early.claims, []);
  assert.match(early.issues[0].message, /尚未到期/);
});

test('未核验或未发生的事实不列为已证明，续计必须有利率依据', () => {
  const early = previewLendingRules({ ...defaults, penalty: true, loss: true, cutoff: '2026-03-31' });
  assert.doesNotMatch(early.evidence.join(''), /违约金确认单|损失结算单/);
  assert.doesNotMatch(previewLendingRules({ ...defaults, evidence: 'unverified' }).evidence.join(''), /放款转账回单/);
  assert.match(previewLendingRules({ ...defaults, rate: 0 }).issues[0].message, /取消续计/);
  assert.match(previewLendingRules({ ...defaults, unit: 'lpr' }).claims[1], /首期自1月1日起适用.*每季首日.*虚拟报价.*附表一/);
  const zero = previewLendingRules({ ...defaults, rate: 0, continuing: false });
  assert.equal(zero.totalFen, 10200000);
  assert.doesNotMatch(zero.claims.join(''), /续计|支付利息/);
});

const root = mkdtempSync(join(tmpdir(), 'rule-api-'));
async function setup() {
  process.env.CASE_STORAGE_ROOT = root;
  const { registerDraftingRoutes } = await import('../routes/drafting.js');
  const { runtimeConfig } = await import('../config.js');
  assert.equal(runtimeConfig.caseStorageRoot, root);
  const app = Fastify();
  registerDraftingRoutes(app);
  const path = '/api/drafting/lending-rules';
  const send = (input: object, preview = false) => app.inject({
    method: 'POST', url: path + (preview ? '/preview' : ''), payload: input,
  });
  return { app, root, send };
}

test('第五轮独立路由拒绝越界和真实字段，直接下载重新核对并阻断', async t => {
  const { app, root, send } = await setup();
  t.after(() => app.close());
  const before = readdirSync(root);
  for (const patch of [
    { caseId: 'x' }, { formal: false }, { input: {} }, { template: 'x' }, { preview: {} }, { agency: null },
    { cutoff: '2026-02-29' }, { cutoff: '2026-07-01' }, { cutoff: '2026-02-27' },
    { rate: -1 }, { rate: 1000001 }, { basis: 366 }, { unit: 'foo' }, { lprFactor: 0 },
    { unit: 'lpr', lprReset: undefined }, { lprReset: 14 }, { includeEnd: undefined },
    { claimedFen: 0.5 }, { claimedFen: '1' }, { claimedFen: 100000000001 },
  ]) {
    for (const preview of [true, false]) {
      const res = await send({ ...defaults, ...patch }, preview);
      assert.equal(res.statusCode, 400, JSON.stringify(patch));
      assert.equal(res.headers['content-disposition'], undefined);
    }
  }
  for (const [patch, expected] of [
    [{ claimedFen: 0 }, /主张总额0元.*相差103,135元/], [{ special: 'ambiguous' }, /并选/],
    [{ agency: 'unknown' }, /委托/], [{ evidence: 'absent' }, /目录/], [{ evidence: 'noCount' }, /份数/],
    [{ evidence: 'unverified' }, /核验/], [{ unit: 'lpr', lpr: 'missing' }, /LPR/],
    [{ cutoff: '2026-03-31', penalty: true }, /4月1日/], [{ cutoff: '2026-02-28' }, /未到期/],
  ] as const) {
    const input = { ...defaults, ...patch };
    const res = await send(input, true);
    assert.equal(res.statusCode, 200);
    const p = res.json<LendingRulePreview>();
    assert.deepEqual(p.claims, []);
    assert.equal(p.summary, '');
    assert.ok(p.issues.every(issue => issue.slots.length > 0));
    assert.match(p.issues.map(issue => issue.message).join(''), expected);
    const download = await send(input);
    assert.equal(download.statusCode, 422);
    assert.match(download.json().message, expected);
    assert.equal(download.headers['content-disposition'], undefined);
  }
  assert.deepEqual(readdirSync(root), before);
});

test('SPEC 1、2、6～9 · 接口逐项回读通栏、附表、代理、无担保、证据目录和虚拟标记', async t => {
  const { app, root, send } = await setup();
  t.after(() => app.close());
  const before = readdirSync(root);
  for (const patch of [
    {}, { secured: false, agency: 'separate', evidence: 'generate', loss: true, penalty: true },
    { agency: 'multiple', unit: 'lpr', rounding: 'total', lprFactor: 125 },
    { agency: 'none', secured: false, costs: false, fee: false, continuing: false, cutoff: '2026-03-31' },
  ]) {
    const input = { ...defaults, ...patch };
    const response = await send(input, true);
    assert.equal(response.headers['cache-control'], 'no-store');
    const p = response.json<LendingRulePreview>();
    assert.deepEqual(p.issues, []);
    const res = await send(input);
    assert.equal(res.statusCode, 200, res.statusCode !== 200 ? res.body : '');
    assert.equal(res.headers['cache-control'], 'no-store');
    assert.match(String(res.headers['content-type']), /wordprocessingml/);
    const xml = strFromU8(unzipSync(res.rawPayload)['word/document.xml']);
    const text = xml.replace(/<[^>]+>/g, '').replace(/\s/g, '');
    assert.match(text, /^民事起诉状（民间借贷纠纷）虚拟测试，禁止提交/);
    assert.match(text, /具状人（签字、盖章）：日期：/);
    assert.match(text, /详见证据目录/);
    assert.equal(text.includes('方戊'), input.secured);
    assert.equal(text.includes('保证合同》'), input.secured);
    assert.equal(text.includes('010-00000001'), input.agency !== 'none');
    assert.equal(text.includes('010-00000002'), ['separate', 'multiple'].includes(input.agency));
    assert.equal(text.includes('具体详见授权委托书'), input.agency !== 'none');
    for (const line of [...p.claims, p.summary]) assert.ok(text.includes(line.replace(/\s/g, '')), line);
    if (input.evidence === 'generate') {
      for (const line of p.evidence) assert.ok(text.includes(line.replace(/\s/g, '')), line);
    }
  }
  assert.deepEqual(readdirSync(root), before);
});
