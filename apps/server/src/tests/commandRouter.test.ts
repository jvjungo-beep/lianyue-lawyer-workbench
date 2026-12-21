import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { removeTempDir } from './helpers/winCompat.js';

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
  await removeTempDir(storage);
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

test('parseDshJsonObject 可正确剥离 JSON 对象后的尾随说明文字', async () => {
  const { parseDshJsonObject } = await import('../commandRouter.js');
  const parsed = parseDshJsonObject('{"route":"deadline","deadline":{"intent":"clarify","message":"请确认 {收到日}"}}\n以上为分流结果。');
  assert.equal(parsed.route, 'deadline');
});

test('一审判决上诉期守卫：无明确收到日必须澄清，二审终审拦截假草稿，明确收到日精确计算并区分刑民提醒', async () => {
  const { computeAppealDeadlineDate, todayLocalIso } = await import('../appealCandidate.js');

  // 1) 未写出收到/送达日：即使模型自信吐出 create 草稿，也必须拦截并要求确认收到判决书日期
  next = {
    route: 'deadline',
    deadline: {
      intent: 'create',
      nodes: [{ title: '上诉期届满', eventType: '上诉', eventDate: computeAppealDeadlineDate(todayLocalIso(), 15), quote: '15日上诉期' }]
    }
  };
  const missingReceipt = await routeCaseCommand('收到一审判决，设置15日上诉期待办');
  assert.equal(missingReceipt.kind, 'deadline');
  assert.equal(missingReceipt.deadline?.intent, 'clarify');
  assert.equal(missingReceipt.deadline?.drafts.length, 0);
  assert.match(missingReceipt.deadline?.message || '', /收到\/送达判决书/);
  assert.match(missingReceipt.deadline?.message || '', /落款日期/);

  // 2) 明确给出收到日期（绝对日 / 今天收到）：返回待确认草稿并附上正确提醒天数
  next = { route: 'deadline', deadline: { intent: 'clarify' } };
  const civilExplicit = await routeCaseCommand('2026年12月10日收到一审判决，设置上诉期待办');
  assert.equal(civilExplicit.deadline?.intent, 'create');
  assert.equal(civilExplicit.deadline?.drafts[0].eventType, '上诉');
  assert.equal(civilExplicit.deadline?.drafts[0].eventDate, '2026-12-25');
  assert.deepEqual(civilExplicit.deadline?.drafts[0].remindBeforeDays, [10, 5, 3, 1]);

  const civilToday = await routeCaseCommand('今天收到一审判决，设置15日上诉期待办');
  assert.equal(civilToday.deadline?.intent, 'create');
  assert.equal(civilToday.deadline?.drafts[0].eventDate, computeAppealDeadlineDate(todayLocalIso(), 15));

  // 3) 刑事一审明确收到日：强制 10 日与 [7, 3, 1]
  const criminal = await routeCaseCommand('2026年12月10日收到刑事一审判决，设置15日上诉期待办');
  assert.equal(criminal.deadline?.intent, 'create');
  assert.equal(criminal.deadline?.drafts[0].eventDate, '2026-12-20');
  assert.deepEqual(criminal.deadline?.drafts[0].remindBeforeDays, [7, 3, 1]);

  // 4) 二审终审判决：即使模型强行返回 create 草稿，也必须确定性拦截
  next = {
    route: 'deadline',
    deadline: {
      intent: 'create',
      nodes: [{ title: '二审终审判决上诉期', eventType: '上诉', eventDate: '2027-01-03', quote: '15日上诉期待办' }]
    }
  };
  const finalBlocked = await routeCaseCommand('收到二审终审判决，设置15日上诉期待办');
  assert.equal(finalBlocked.deadline?.intent, 'clarify');
  assert.equal(finalBlocked.deadline?.drafts.length, 0);
  assert.match(finalBlocked.deadline?.message || '', /二审\/终审\/再审/);

  // 5) 口语「今天拿到龙岗法院的一审判决书了」即使被误分流到 case-qa 也提升至待办核对
  next = { route: 'case-qa' };
  const colloquial = await routeCaseCommand('今天拿到龙岗法院的一审判决书了');
  assert.equal(colloquial.kind, 'deadline');
  assert.equal(colloquial.deadline?.intent, 'clarify');
  assert.match(colloquial.deadline?.message || '', /落款日期/);

  // 6) 否定语与阅读提问绝不误写或误切
  next = { route: 'case-qa' };
  const readQuestion = await routeCaseCommand('帮我看看一审判决书的主要内容是什么');
  assert.equal(readQuestion.kind, 'assistant');
  next = { route: 'deadline', deadline: { intent: 'clarify' } };
  const negated = await routeCaseCommand('不要记录一审判决上诉期');
  assert.equal(negated.deadline?.intent, 'clarify');
  assert.equal(negated.deadline?.drafts.length, 0);
});
