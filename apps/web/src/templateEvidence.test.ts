import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  evidence, rank, grouped, roleAt, confirmedFieldKey, evidenceReviewReducer, type EvidenceReviewState,
} from './templateEvidence';
import { fieldsFor } from './templateCenter';
const src = [{ name: '材料', text: '〔第 2 页〕 甲公司与乙公司，案号001，备选号002' }];
test('reject invented quotes and ungrounded values, never copy guessed dates', () => {
  const rows = [
    { index: 0, value: '001', source: 0, quote: '案号001' },
    { index: 0, value: '003', source: 0, quote: '案号001' },
    { index: 0, value: '001', source: 0, quote: '案号003' },
    { index: 1, value: '001', source: 0, quote: '案号001' },
  ];
  const hits = evidence(JSON.stringify(rows), src, ['案号', '年']);
  assert.equal(hits.length, 1);
  assert.match(hits[0].location, /2/);
  assert.equal(grouped([...hits, { ...hits[0], value: '002' }])[0].conflict, true);
});
test('document specific ranking and strict roles', () => {
  assert.ok(rank('撤回起诉', '和解协议.pdf') > rank('撤回起诉', '其他.pdf'));
  assert.equal(roleAt('被申请人：【姓名】'), '被申请人');
  assert.equal(roleAt('申请人（签名或者盖章）'), '');
});
test('整段身份不按姓名记忆，逐栏确认的姓名和同次填入的独立字段可复用', () => {
  const fields = fieldsFor(['原告：【姓名】，住所地：【住所地】', '案号：【案号】']);
  const parties = { 0: ['甲，住所地：虚构甲路'] };
  assert.equal(confirmedFieldKey(fields, 0, parties), '');
  assert.equal(confirmedFieldKey(fields, 2, parties), '案号');
  assert.equal(confirmedFieldKey(fields, 0, {}), '原告/姓名');
});
test('证据提取失败保留旧候选、勾选和理由，成功空结果可以明确清空', () => {
  const old: EvidenceReviewState = {
    materialKey: 'material-v1',
    sources: src,
    hits: [{ index: 0, source: 0, value: '001', quote: '案号001', location: '材料' }],
    picks: [0],
    reason: '旧理由',
    picksRevision: 0,
  };
  assert.equal(evidenceReviewReducer(old, { type: 'extract/failed' }), old);
  assert.equal(evidenceReviewReducer(old, { type: 'reason/failed' }), old);
  const cleared = evidenceReviewReducer(old, { type: 'extract/succeeded', materialKey: 'material-v1', hits: [] });
  assert.deepEqual(cleared.hits, []);
  assert.deepEqual(cleared.picks, []);
  assert.equal(cleared.reason, '');
  assert.equal(cleared.sources, old.sources);
});

test('材料实际变化使旧候选引用失效，迟到的旧材料结果不得写回', () => {
  const old: EvidenceReviewState = {
    materialKey: 'material-v1',
    sources: src,
    hits: [{ index: 0, source: 0, value: '001', quote: '案号001', location: '材料' }],
    picks: [0],
    reason: '旧理由',
    picksRevision: 0,
  };
  assert.equal(evidenceReviewReducer(old, { type: 'materials/changed', materialKey: 'material-v1', sources: src }), old);
  const changed = evidenceReviewReducer(old, {
    type: 'materials/changed',
    materialKey: 'material-v2',
    sources: [{ name: '新材料', text: '新正文' }],
  });
  assert.deepEqual(changed, { materialKey: 'material-v2', sources: [{ name: '新材料', text: '新正文' }], hits: [], picks: [], reason: '', picksRevision: 1 });
  const stale = evidenceReviewReducer(changed, {
    type: 'extract/succeeded',
    materialKey: 'material-v1',
    hits: old.hits,
  });
  assert.equal(stale, changed);
  const fresh = evidenceReviewReducer(changed, { type: 'extract/succeeded', materialKey: 'material-v2', hits: old.hits });
  assert.equal(fresh.hits, old.hits);
  assert.deepEqual(fresh.picks, []);
  assert.equal(fresh.reason, '');
});

test('证据勾选变化会清除基于旧勾选生成的理由', () => {
  const old: EvidenceReviewState = { materialKey: 'v1', sources: [], hits: [], picks: [0], reason: '旧理由', picksRevision: 0 };
  assert.deepEqual(evidenceReviewReducer(old, { type: 'picks/changed', picks: [1] }), { ...old, picks: [1], reason: '', picksRevision: 1 });
  assert.equal(evidenceReviewReducer(old, { type: 'reason/succeeded', materialKey: 'v1', picksRevision: 0, reason: '新理由' }).reason, '新理由');
});
