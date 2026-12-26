import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  lendingRuleDefaults,
  rehearsalScenarios,
  type RehearsalRecord,
  type RehearsalReview,
} from '@litigation/shared';
import { templateCenter } from './api/templateCenter';
import {
  buildRehearsalInput,
  candidateDecisionState,
  canReplayRehearsal,
  decisionForScenario,
  RehearsalRequestEpoch,
  rehearsalIssueCount,
  rehearsalScenarioOptions,
  rehearsalWordName,
  reuseRehearsalOperation,
} from './lendingRehearsal';

const emptyReview: RehearsalReview = {
  elements: [],
  issues: [],
  preview: { calculation: null, items: [], totalFen: null, issues: [], claims: [], summary: '', agency: [], evidence: [] },
};

function record(id = '11111111-1111-4111-8111-111111111111'): RehearsalRecord {
  return {
    id,
    parent: null,
    created: '2026-12-26T10:00:00.000Z',
    status: 'generated',
    input: buildRehearsalInput(lendingRuleDefaults, 'matched'),
    review: emptyReview,
    versions: { template: 't1', schema: 's1', mapping: 'm1', rules: 'r1', renderer: 'w1', dependencies: 'd1' },
    result: { sha256: 'a', visibleSha256: 'b' },
  };
}

test('九个共享场景均有唯一中文名称，表单快照与候选决定互不串用', () => {
  assert.equal(rehearsalScenarioOptions.length, 9);
  assert.deepEqual(rehearsalScenarioOptions.map(option => option.value), [...rehearsalScenarios]);
  assert.equal(new Set(rehearsalScenarioOptions.map(option => option.label)).size, 9);
  assert.ok(rehearsalScenarioOptions.every(option => /[\u3400-\u9fff]/.test(option.label)));

  const rules = { ...lendingRuleDefaults };
  const conflict = buildRehearsalInput(rules, 'conflict', { candidateId: 'receipt', revision: 'r1' });
  rules.cutoff = '2026-05-01';
  assert.equal(conflict.rules.cutoff, lendingRuleDefaults.cutoff);
  assert.deepEqual(conflict.decision, { candidateId: 'receipt', revision: 'r1' });
  assert.deepEqual(buildRehearsalInput(rules, 'matched', { candidateId: 'manual', revision: 'r1' }).decision, undefined);
  assert.deepEqual(buildRehearsalInput(rules, 'changed', { candidateId: 'receipt', revision: 'r2' }).decision,
    { candidateId: 'receipt', revision: 'r2' });
});

test('重选当前场景保留决定，真正换场景时旧决定仍需重选', () => {
  const old = { candidateId: 'receipt', revision: 'r1' } as const;
  const current = { candidateId: 'receipt', revision: 'r2' } as const;
  assert.equal(decisionForScenario('changed', 'changed', current), current);
  assert.equal(decisionForScenario('conflict', 'conflict', old), old);
  assert.deepEqual(decisionForScenario('conflict', 'changed', old), old);
  assert.equal(decisionForScenario('changed', 'conflict', current), undefined);
  assert.equal(decisionForScenario('conflict', 'matched', old), undefined);
  assert.equal(decisionForScenario('matched', 'changed'), undefined);
});

test('当前来源未核验与引用旧修订的决定分别提示，未选的其他候选不继承决定', () => {
  const decision = { candidateId: 'receipt', revision: 'r1' } as const;
  const receipt = { id: 'receipt', revision: 'r1', verified: false };
  assert.equal(candidateDecisionState(receipt, null, decision), 'pending');
  assert.equal(candidateDecisionState({ ...receipt, revision: 'r2' }, null, decision), 'stale');
  assert.equal(candidateDecisionState({ ...receipt, verified: true }, 'receipt', decision), 'adopted');
  assert.equal(candidateDecisionState({ ...receipt, id: 'manual' }, null, decision), 'none');
  assert.equal(candidateDecisionState(receipt, null), 'none');
  assert.equal(candidateDecisionState({ ...receipt, id: 'manual' }, 'manual'), 'pending');
});

test('写操作失败重试复用 UUID，输入或重放来源变化时使用新 UUID', () => {
  const input = buildRehearsalInput(lendingRuleDefaults, 'conflict', { candidateId: 'manual', revision: 'r1' });
  const ids = ['id-1', 'id-2', 'id-3'];
  const generate = () => ids.shift()!;
  const first = reuseRehearsalOperation(undefined, { kind: 'save', input }, generate);
  const retry = reuseRehearsalOperation(first, { kind: 'save', input: structuredClone(input) }, generate);
  assert.equal(retry, first);
  const changed = reuseRehearsalOperation(retry,
    { kind: 'save', input: buildRehearsalInput(lendingRuleDefaults, 'matched') }, generate);
  assert.equal(changed.operationId, 'id-2');
  const replay = reuseRehearsalOperation(changed, { kind: 'replay', id: 'version-a' }, generate);
  assert.equal(replay.operationId, 'id-3');
});

test('读取代次拒绝迟到结果，问题汇总不重复计算规则预览问题', () => {
  const epoch = new RehearsalRequestEpoch();
  const old = epoch.begin();
  const current = epoch.begin();
  assert.equal(epoch.isCurrent(old), false);
  assert.equal(epoch.isCurrent(current), true);
  epoch.invalidate();
  assert.equal(epoch.isCurrent(current), false);

  const issue = { code: 'RULE', rowId: 'rules', slots: ['CLM-08'], message: '待核对' };
  const review: RehearsalReview = {
    ...emptyReview,
    issues: [issue],
    preview: { ...emptyReview.preview, issues: [{ message: issue.message, slots: issue.slots }] },
  };
  assert.equal(rehearsalIssueCount(review), 1);
  assert.equal(canReplayRehearsal(record()), true);
  assert.equal(canReplayRehearsal({ ...record(), status: 'blocked', result: null }), false);
  assert.match(rehearsalWordName(record().id), /虚拟测试-禁止提交/);
});

test('虚拟演练六个接口均使用指定 POST 后缀、请求体和取消信号', async (t) => {
  const input = buildRehearsalInput(lendingRuleDefaults, 'matched');
  const saved = record();
  const { signal } = new AbortController();
  const list = { items: [{ id: saved.id, parent: null, created: saved.created, status: saved.status,
    cutoff: saved.input.rules.cutoff, scenario: saved.input.scenario, totalFen: null }], unavailable: 0 };
  const docx = { headers: { 'Content-Type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' } };
  const replies: Response[] = [
    Response.json(emptyReview), Response.json(saved), Response.json(list), Response.json(saved),
    new Response('word', docx), Response.json({ ...saved, parent: saved.id }),
  ];
  const seen: { url: string; body: unknown; signal?: AbortSignal | null }[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    seen.push({ url, body: JSON.parse(String(init.body)), signal: init.signal });
    assert.equal(init.method, 'POST');
    return replies.shift()!;
  });

  assert.deepEqual(await templateCenter.previewLendingRehearsal(input, signal), emptyReview);
  assert.equal((await templateCenter.saveLendingRehearsal(saved.id, input, signal)).id, saved.id);
  assert.equal((await templateCenter.listLendingRehearsals(signal)).items.length, 1);
  assert.equal((await templateCenter.readLendingRehearsal(saved.id, signal)).id, saved.id);
  assert.equal(await (await templateCenter.lendingRehearsalWord(saved.id, signal)).text(), 'word');
  assert.equal((await templateCenter.replayLendingRehearsal('22222222-2222-4222-8222-222222222222', saved.id, signal)).parent, saved.id);

  assert.deepEqual(seen.map(item => item.url), [
    '/api/drafting/lending-rehearsal/preview',
    '/api/drafting/lending-rehearsal/save',
    '/api/drafting/lending-rehearsal/list',
    '/api/drafting/lending-rehearsal/read',
    '/api/drafting/lending-rehearsal/word',
    '/api/drafting/lending-rehearsal/replay',
  ]);
  assert.deepEqual(seen.map(item => item.body), [
    input,
    { operationId: saved.id, input },
    {},
    { id: saved.id },
    { id: saved.id },
    { operationId: '22222222-2222-4222-8222-222222222222', id: saved.id },
  ]);
  assert.ok(seen.every(item => item.signal === signal));
});

test('第五轮入口保留原页面状态，独立视图没有上传或 SuperDoc 接口', () => {
  const directory = fileURLToPath(new URL('./components/drafting/', import.meta.url));
  const rules = readFileSync(directory + 'LendingRules.tsx', 'utf8');
  const rehearsal = readFileSync(directory + 'LendingRehearsal.tsx', 'utf8');
  assert.match(rules, /<header\b[^>]*hidden=\{rehearsalOpen\}/);
  assert.match(rules, /<main className="lending-rules"[^>]*hidden=\{rehearsalOpen\}/);
  assert.match(rules, /rehearsalOpen && <LendingRehearsal rules=\{rehearsalRules\}/);
  assert.match(rules, /来源核对与本机版本/);
  assert.match(rehearsal, /返回第二／四轮旧试填/);
  assert.doesNotMatch(rehearsal, /type=["']file["']|SuperDoc|upload/i);
});
