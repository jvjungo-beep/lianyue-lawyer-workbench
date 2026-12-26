import { test } from 'node:test';
import assert from 'node:assert/strict';
import { templateCenter } from './api/templateCenter';
import { readyToDownload, trialAmounts, trialDefaults, trialRequest } from './lendingTrial';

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

test('第四轮仅传首次还本，余额另扣逾期还本，校验上下界', () => {
  assert.equal(trialAmounts('80000', '50000', 'round4')?.balance, 140000);
  assert.equal(trialAmounts('1', '100000', 'round4')?.balance, 10001);
  assert.equal(trialAmounts('1', '100001', 'round4'), null);
  assert.equal(trialAmounts('80001', '1', 'round4'), null);
  assert.deepEqual(trialRequest(trialDefaults('round4')), { scenario: 'round4', secondPayment: 80000, repaid: 50000 });
});

test('主张留空时交给服务端联动，明确填写后始终保留，包括零元', () => {
  for (const scenario of ['round2', 'round4'] as const) {
    const form = trialDefaults(scenario);
    assert.deepEqual(trialRequest(form), { scenario, secondPayment: 80000, repaid: 50000 });
    for (const claimed of ['0', '150000', '200000']) {
      assert.equal(trialRequest({ ...form, claimed, paid: '60000' })?.claimed, Number(claimed));
    }
    for (const claimed of [' ', '00', '1e3', '1.2', '-1', '200001', '某某']) {
      assert.equal(trialRequest({ ...form, claimed }), null);
    }
  }
});

test('异常演示仅随第二轮提交，恢复样例移除独立主张与异常', () => {
  const form = { ...trialDefaults('round2'), variant: 'conflict' as const, claimed: '0' };
  assert.equal(trialRequest(form)?.variant, 'conflict');
  assert.equal(trialRequest({ ...form, scenario: 'round4' })?.variant, undefined);
  assert.deepEqual(trialRequest(trialDefaults(form.scenario)), { scenario: 'round2', secondPayment: 80000, repaid: 50000 });
});

test('仅有完整、无问题且主张和核算相符的结果可下载', () => {
  const result = { balance: 1, claimed: 1, claims: ['1、示例'], totalFen: 100, summary: '合计1元', issues: [], schedules: [] };
  assert.ok(readyToDownload(result));
  assert.equal(readyToDownload(), false);
  for (const diff of [{ balance: null }, { claimed: 0 }, { totalFen: null }, { summary: '' }, { claims: [] }]) {
    assert.equal(readyToDownload({ ...result, ...diff }), false);
  }
  for (const code of ['missing', 'invalid', 'conflict', 'difference'] as const) {
    assert.equal(readyToDownload({ ...result, issues: [{ code, message: '待核对', slots: [] }] }), false);
  }
});

test('预览和下载共用一份请求，透传取消信号，拒绝错误和空响应', async (t) => {
  const input = trialRequest(trialDefaults('round4'))!;
  const { signal } = new AbortController();
  const docx = { headers: { 'Content-Type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' } };
  const replies = [Response.json({ balance: 140000 }), new Response('word', docx), new Response('', docx),
    Response.json({}), Response.json({ message: '金额需核对' }, { status: 400 })];
  const urls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    urls.push(url);
    assert.equal(init.method, 'POST');
    assert.equal(init.signal, signal);
    assert.deepEqual(JSON.parse(String(init.body)), input);
    return replies.shift();
  });
  assert.equal((await templateCenter.previewLendingTrial(input, signal)).balance, 140000);
  assert.equal(await (await templateCenter.lendingTrial(input, signal)).text(), 'word');
  assert.deepEqual(urls, ['/api/drafting/lending-trial/preview', '/api/drafting/lending-trial']);
  await assert.rejects(templateCenter.lendingTrial(input, signal), /未收到有效/);
  await assert.rejects(templateCenter.lendingTrial(input, signal), /未收到有效/);
  await assert.rejects(templateCenter.lendingTrial(input, signal), /金额需核对/);
});
