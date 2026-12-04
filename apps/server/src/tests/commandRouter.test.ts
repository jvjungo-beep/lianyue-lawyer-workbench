import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-command-'));
process.env.CASE_STORAGE_ROOT = storage;
const { runtimeConfig } = await import('../config.js');
const { __setDshHarnessFactoryForTests, closeAllDshHarnesses } = await import('../dshBridge.js');
const { parseDeadlineByRules, routeCaseCommand } = await import('../commandRouter.js');

Object.assign(runtimeConfig, { chatProvider: 'openai-compatible', chatBaseUrl: 'http://127.0.0.1:1/v1', chatModel: 'qwen-mock' });
let next: object | Error;
let prompt = '';
__setDshHarnessFactoryForTests((options) => {
  assert.ok(options.launch?.args?.includes('sdk-minimal'));
  return {
    start: async () => undefined,
    close: async () => undefined,
    run: async (input: string) => {
      prompt = input;
      if (next instanceof Error) throw next;
      return { finalResponse: JSON.stringify(next) };
    }
  } as unknown as import('@deepseek-ai/dsh-sdk-client').DeepSeekHarness;
});
after(async () => {
  await closeAllDshHarnesses();
  __setDshHarnessFactoryForTests();
  fs.rmSync(storage, { recursive: true, force: true });
});

test('明确证据目录快捷入口不调用模型', async () => {
  assert.equal((await routeCaseCommand('生成本案证据目录')).action, 'evidence-list');
  assert.equal(prompt, '');
});

test('语言判断由工作台 skill 和 dsh 处理，否定导出与庭前准备均不触发写入', async () => {
  next = { route: 'case-qa' };
  assert.equal((await routeCaseCommand('先别生成工作日志，只告诉我里面记了什么')).kind, 'assistant');
  assert.match(prompt, /被否定/);
  assert.match(prompt, /先别生成工作日志/);
  next = { route: 'hearing-preparation' };
  assert.equal((await routeCaseCommand('明天有庭，给我拟好发问提纲')).skillId, 'hearing-preparation');
  next = { route: 'retainer-documents' };
  assert.equal((await routeCaseCommand('请只给我一份会见信 Word')).skillId, 'retainer-documents');
});

test('同一次 dsh 分流可返回多个待办，坏日期、坏时间和无原话的候选被丢弃', async () => {
  next = { route: 'deadline', deadline: { intent: 'create', nodes: [
    { title: '开庭', eventType: '开庭', eventDate: '2030-04-15', eventTime: '09:30', quote: '2030年4月15日上午9点半' },
    { title: '补证', eventType: '举证', eventDate: '2030-04-20', quote: '2030年4月20日' },
    { title: '伪造', eventType: '其他', eventDate: '2030-02-30', quote: '2030年4月20日' },
    { title: '伪造时间', eventType: '其他', eventDate: '2030-04-20', eventTime: '25:70', quote: '2030年4月20日' },
    { title: '无原话', eventType: '其他', eventDate: '2030-04-20', quote: '2030年4月28日' },
    { title: '旧新日期错位', eventType: '其他', eventDate: '2030-04-15', quote: '2030年4月20日' }
  ] } };
  const route = await routeCaseCommand('2030年4月15日上午9点半开庭；2030年4月20日补证，都登记');
  assert.equal(route.kind, 'deadline');
  assert.deepEqual(route.deadline?.drafts.map((draft) => draft.title), ['开庭','补证']);
  next = { route: 'deadline', deadline: { intent: 'cancel' } };
  assert.equal((await routeCaseCommand('撤消那一场庭')).deadline?.intent, 'cancel');
  next = { route: 'deadline', deadline: { intent: 'reschedule', change: {
    eventType: '开庭', originalDate: '2030-04-15', eventDate: '2030-04-21', eventTime: '15:00', quote: '2030年4月21日下午3点'
  } } };
  const move = await routeCaseCommand('原2030年4月15日的开庭挪到2030年4月21日下午3点');
  assert.equal(move.deadline?.change?.eventDate, '2030-04-21');
  assert.equal(move.deadline?.drafts.length, 0);
});

test('模型失败或返回未授权路由时保留原话供本案对话，绝不猜测写入动作', async () => {
  next = { route: 'local:foreign', args: { write: true } };
  assert.equal((await routeCaseCommand('不要记录开庭')).skillId, 'case-qa');
  next = new Error('fixture server offline');
  assert.equal((await routeCaseCommand('不要导出工作日志')).kind, 'assistant');
});

test('parses absolute dates and afternoon time without model access', () => {
  const drafts = parseDeadlineByRules('2026年12月18日下午3点在第二法庭开庭', new Date('2026-11-28T08:00:00'));
  assert.equal(drafts.length, 1);
  assert.equal(drafts[0].eventDate, '2026-12-18');
  assert.equal(drafts[0].eventTime, '15:00');
  assert.equal(drafts[0].eventType, '开庭');
  assert.equal(drafts[0].place, '第二法庭');
});

test('parses next weekday from a fixed local date', () => {
  const drafts = parseDeadlineByRules('下周三上午9点开庭', new Date('2026-11-28T08:00:00'));
  assert.equal(drafts[0].eventDate, '2026-12-02');
  assert.equal(drafts[0].eventTime, '09:00');
});

test('parses next weekday on Monday to the following week instead of current week', () => {
  const monday = new Date('2026-11-30T08:00:00');
  const nextWed = parseDeadlineByRules('下周三上午九点开庭', monday);
  assert.equal(nextWed.length, 1);
  assert.equal(nextWed[0].eventDate, '2026-12-09');
  assert.equal(nextWed[0].eventTime, '09:00');

  const thisWed = parseDeadlineByRules('本周三下午三点半开庭', monday);
  assert.equal(thisWed.length, 1);
  assert.equal(thisWed[0].eventDate, '2026-12-02');
  assert.equal(thisWed[0].eventTime, '15:30');
});

test('parses month-day without explicit year and rolls past dates to next year', () => {
  const base = new Date('2026-11-28T08:00:00');
  const dec = parseDeadlineByRules('12月18日前提交代理词', base);
  assert.equal(dec.length, 1);
  assert.equal(dec[0].eventDate, '2026-12-18');

  const jan = parseDeadlineByRules('1月5日上午10点开庭', base);
  assert.equal(jan.length, 1);
  assert.equal(jan[0].eventDate, '2027-01-05');
  assert.equal(jan[0].eventTime, '10:00');
});


test('missing dates never produce a candidate', () => {
  assert.deepEqual(parseDeadlineByRules('记得提交代理词'), []);
});
