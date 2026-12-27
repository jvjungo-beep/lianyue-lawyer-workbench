import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { removeTempDir } from './helpers/winCompat.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-profile-candidates-'));
process.env.CASE_STORAGE_ROOT = root;

const { createNewCase, closeAllCaseWatchers } = await import('../caseManager.js');
const { closeDb, getCaseRow, getDb } = await import('../db.js');
const { registerCaseFile } = await import('../wordEditor.js');
const {
  acceptProfileCandidate,
  computeProfileCandidateDedupeKey,
  getProfileCandidate,
  listProfileCandidates,
  listRejectedCandidateValues,
  readProfileFieldManualEdits,
  recordManualProfileEdits,
  rejectProfileCandidate,
  reopenProfileCandidate,
  upsertProfileCandidates,
  writeProfileFieldManualEdits
} = await import('../profileCandidates.js');

after(async () => {
  await closeAllCaseWatchers();
  closeDb();
  removeTempDir(root);
});

test('候选去重与 upsert：同字段同归一值不新增行，且不重置已驳回状态', () => {
  const created = createNewCase({ caseName: '候选去重测试案' });
  const caseId = created.profile.caseId;
  const first = upsertProfileCandidates(caseId, [{
    field: 'caseNumber',
    value: '（2026）沪0115民初123号',
    docId: 'doc_a',
    page: 1,
    sourceKind: 'document_text',
    quote: '案号：（2026）沪0115民初123号',
    confidence: 0.9,
    source: '起诉状.md'
  }]);
  assert.equal(first.length, 1);
  assert.equal(first[0].status, 'pending');
  assert.equal(first[0].dedupeKey, computeProfileCandidateDedupeKey({
    field: 'caseNumber',
    value: '(2026)沪0115民初123号',
    docId: 'doc_a',
    page: 1,
    sourceKind: 'document_text'
  }));
  assert.equal(rejectProfileCandidate(caseId, first[0].id)?.status, 'rejected');

  const second = upsertProfileCandidates(caseId, [{
    field: 'caseNumber',
    value: '(2026) 沪0115民初123号',
    docId: 'doc_a',
    page: 1,
    sourceKind: 'document_text',
    quote: '新引文',
    confidence: 0.95,
    source: '起诉状.md'
  }]);
  assert.equal(second.length, 1);
  assert.equal(second[0].id, first[0].id);
  assert.equal(second[0].status, 'rejected', '重复 upsert 不得重置已驳回状态');
  assert.equal(second[0].value, '(2026) 沪0115民初123号');
  assert.equal(second[0].quote, '新引文');
  assert.equal(listProfileCandidates(caseId).length, 1);
  assert.deepEqual(listRejectedCandidateValues(caseId).map((item) => item.field), ['caseNumber']);
  assert.deepEqual(upsertProfileCandidates(caseId, [
    { field: 'notAField', value: 'x' },
    { field: 'court', value: '   ' }
  ]), []);
});

test('未登记的同页同值按来源区分，旧键只复用同一来源的决定', () => {
  const { profile: { caseId } } = createNewCase({ caseName: '虚构磁盘材料来源' });
  const value = { field: 'court' as const, value: '示例法院', sourceKind: 'disk_preview', page: 2, confidence: 0.4 };
  const item = { ...value, source: '卷/甲.txt', quote: '甲交示例法院' };
  const [first] = upsertProfileCandidates(caseId, [item]);
  const old = computeProfileCandidateDedupeKey(value);
  assert.notEqual(first.dedupeKey, old);
  // 模拟旧记录的空 docId 键和已驳回状态。
  getDb().prepare('UPDATE case_profile_candidates SET dedupe_key = ? WHERE case_id = ? AND id = ?').run(old, caseId, first.id);
  const rejected = rejectProfileCandidate(caseId, first.id)!;
  const [second, same] = upsertProfileCandidates(caseId, [
    { ...value, source: '卷/乙.txt', quote: '乙交示例法院' },
    { ...item, source: '卷\\甲.txt', quote: '甲新交示例法院', locatorType: 'line_range' }
  ]);
  assert.equal(same.id, first.id);
  assert.equal(same.status, 'rejected');
  assert.equal(same.decidedAt, rejected.decidedAt);
  assert.deepEqual([same.source, same.quote, same.locatorType], ['卷/甲.txt', '甲新交示例法院', 'line_range']);
  assert.notEqual(second.id, same.id);
  assert.equal(second.status, 'pending');
  assert.deepEqual([second.source, second.quote], ['卷/乙.txt', '乙交示例法院']);
  assert.equal(upsertProfileCandidates(caseId, [{ ...value, source: '卷/./乙.txt' }])[0].id, second.id);
  assert.equal(listProfileCandidates(caseId).length, 2);
});

test('列表按字段顺序与置信度排序，confirmed 与 accepted 同义', () => {
  const created = createNewCase({ caseName: '候选排序测试案' });
  const caseId = created.profile.caseId;
  const rows = upsertProfileCandidates(caseId, [
    { field: 'court', value: '甲法院', docId: 'd1', page: 1, confidence: 0.7, source: 'a.md' },
    { field: 'court', value: '乙法院', docId: 'd2', page: 2, confidence: 0.9, source: 'b.md' },
    { field: 'caseNumber', value: '（2026）沪0115民初1号', docId: 'd1', page: 1, confidence: 0.8, source: 'a.md' }
  ]);
  const accepted = acceptProfileCandidate(caseId, rows[1].id);
  assert.equal(accepted.ok, true);
  const confirmed = listProfileCandidates(caseId, 'confirmed');
  assert.equal(confirmed.length, 1);
  assert.equal(confirmed[0].id, rows[1].id);
  const pending = listProfileCandidates(caseId, 'pending');
  assert.deepEqual(pending.map((item) => item.field), ['caseNumber', 'court']);
  const all = listProfileCandidates(caseId);
  assert.deepEqual(all.map((item) => `${item.field}:${item.value}`), ['caseNumber:（2026）沪0115民初1号', 'court:乙法院', 'court:甲法院']);
});

test('采纳成功写入概况与 candidate_accept 账本；重复采纳幂等', async () => {
  const created = createNewCase({ caseName: '采纳候选测试案' });
  const caseId = created.profile.caseId;
  fs.writeFileSync(path.join(created.rootPath, '起诉状.md'), '甲'.repeat(2200) + '\n此致上海市浦东新区人民法院');
  const { document, pages } = await registerCaseFile(caseId, '起诉状.md', { previewOnly: true });
  assert.match(pages[1].text, /上海市浦东新区人民法院/);
  const candidate = upsertProfileCandidates(caseId, [{
    field: 'court',
    value: '上海市浦东新区人民法院',
    docId: document.id,
    page: 2,
    sourceKind: 'document_text',
    quote: '上海市浦东新区人民法院',
    confidence: 0.92,
    source: '起诉状.md'
  }])[0];
  const result = acceptProfileCandidate(caseId, candidate.id);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.candidate.status, 'accepted');
  assert.equal(result.manualOverride, false);
  assert.equal(result.profile?.court, '上海市浦东新区人民法院');
  assert.equal(getCaseRow(caseId)?.profile.court, '上海市浦东新区人民法院');
  const ledger = readProfileFieldManualEdits(caseId);
  assert.equal(ledger.court?.source, 'candidate_accept');
  assert.equal(ledger.court?.candidateId, candidate.id);
  assert.equal(ledger.court?.value, '上海市浦东新区人民法院');
  const decidedAt = ledger.court?.decidedAt;
  const again = acceptProfileCandidate(caseId, candidate.id);
  assert.equal(again.ok, true);
  if (again.ok) assert.equal(again.manualOverride, false);
  assert.equal(readProfileFieldManualEdits(caseId).court?.decidedAt, decidedAt, '重复采纳不得重复记账');
});

test('手填保护：409 前零写入，显式 overwriteManual 才覆盖', () => {
  const created = createNewCase({ caseName: '手填保护测试案', court: '手动法院' });
  const caseId = created.profile.caseId;
  writeProfileFieldManualEdits(caseId, {
    court: {
      value: '手动法院',
      source: 'manual_edit',
      decidedAt: '2026-01-01T00:00:00.000Z',
      decidedBy: 'workbench'
    }
  });
  const candidate = upsertProfileCandidates(caseId, [{
    field: 'court',
    value: '候选法院',
    docId: 'doc_x',
    page: 1,
    quote: '候选法院',
    confidence: 0.9,
    source: 'b.md'
  }])[0];
  const conflict = acceptProfileCandidate(caseId, candidate.id);
  assert.equal(conflict.ok, false);
  if (!conflict.ok) {
    assert.equal(conflict.reason, 'manual_conflict');
    assert.equal(conflict.field, 'court');
    assert.equal(conflict.candidate?.id, candidate.id);
  }
  assert.equal(getProfileCandidate(caseId, candidate.id)?.status, 'pending', '409 前零写入');
  assert.equal(getCaseRow(caseId)?.profile.court, '手动法院');
  assert.equal(readProfileFieldManualEdits(caseId).court?.source, 'manual_edit');

  const over = acceptProfileCandidate(caseId, candidate.id, { overwriteManual: true });
  assert.equal(over.ok, true);
  if (!over.ok) return;
  assert.equal(over.manualOverride, true);
  assert.equal(over.profile?.court, '候选法院');
  assert.equal(readProfileFieldManualEdits(caseId).court?.source, 'candidate_accept');
});

test('单个候选名称中的标点原样保留，已有多名当事人及别名保持独立', () => {
  for (const field of ['ourParties', 'opponentParties', 'thirdParties'] as const) {
    const names = ['Sample Harbor Co., Ltd.', '甲、乙联合机构（合成，测试）', '某单位；部门'];
    const original = [{ name: '合成甲', aliases: ['甲别名'] }, { name: '合成乙', aliases: [] }];
    const { profile: { caseId } } = createNewCase({ caseName: '逐人候选' + field, [field]: original });
    const items = upsertProfileCandidates(caseId, [...names, names[0].toUpperCase()].map((value, index) => ({
      field, value, source: `卷/${index}.txt`, confidence: 0.9
    })));
    for (const item of items) assert.equal(acceptProfileCandidate(caseId, item.id, { overwriteManual: true }).ok, true);
    const actual = getCaseRow(caseId)!.profile[field];
    assert.deepEqual(actual.map(party => party.name), [...original.map(party => party.name), ...names]);
    assert.deepEqual(actual[0].aliases, original[0].aliases);
    assert.deepEqual(readProfileFieldManualEdits(caseId)[field]?.values, actual.map(party => party.name));
  }
});

test('当事人候选追加去重，账本同步保存 values 数组', () => {
  const created = createNewCase({
    caseName: '当事人候选测试案',
    ourParties: [{ name: '甲公司', aliases: [] }]
  });
  const caseId = created.profile.caseId;
  const candidate = upsertProfileCandidates(caseId, [{
    field: 'ourParties',
    value: '乙公司',
    docId: 'doc_p',
    page: 1,
    quote: '原告乙公司',
    confidence: 0.9,
    source: '起诉状.md'
  }])[0];
  const result = acceptProfileCandidate(caseId, candidate.id);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(result.profile?.ourParties.map((party) => party.name), ['甲公司', '乙公司']);
  const ledger = readProfileFieldManualEdits(caseId);
  assert.deepEqual(ledger.ourParties?.values, ['甲公司', '乙公司']);
  assert.equal(ledger.ourParties?.value, '甲公司、乙公司');
  assert.equal(ledger.ourParties?.source, 'candidate_accept');
});

test('驳回/恢复状态流转与跨案保护', () => {
  const firstCase = createNewCase({ caseName: '候选状态测试案一' });
  const secondCase = createNewCase({ caseName: '候选状态测试案二' });
  const caseId = firstCase.profile.caseId;
  const candidate = upsertProfileCandidates(caseId, [{
    field: 'causeOfAction',
    value: '运输合同纠纷',
    docId: 'doc_1',
    page: 1,
    confidence: 0.6,
    source: 'a.md'
  }])[0];

  const cross = acceptProfileCandidate(secondCase.profile.caseId, candidate.id);
  assert.equal(cross.ok, false);
  if (!cross.ok) assert.equal(cross.reason, 'not_found');
  assert.equal(getProfileCandidate(caseId, candidate.id)?.status, 'pending');

  const rejected = rejectProfileCandidate(caseId, candidate.id, { decidedBy: '律师甲' });
  assert.equal(rejected?.status, 'rejected');
  assert.equal(rejected?.decidedBy, '律师甲');
  assert.deepEqual(listRejectedCandidateValues(caseId), [{ field: 'causeOfAction', value: '运输合同纠纷' }]);
  const rejectedAgain = rejectProfileCandidate(caseId, candidate.id);
  assert.equal(rejectedAgain?.decidedAt, rejected?.decidedAt, '重复驳回不更新时间');

  const reopened = reopenProfileCandidate(caseId, candidate.id);
  assert.equal(reopened?.status, 'pending');
  assert.equal(reopened?.decidedAt, undefined);
  assert.equal(reopened?.decidedBy, undefined);
  assert.equal(reopenProfileCandidate(caseId, candidate.id)?.status, 'pending');
  assert.equal(reopenProfileCandidate(caseId, 'cand_missing'), null);
});

test('recordManualProfileEdits 只登记真正变化的六字段', () => {
  const created = createNewCase({ caseName: '手动登记测试案', court: '原法院', notes: '原备注' });
  const caseId = created.profile.caseId;
  const edits = recordManualProfileEdits(caseId, { court: '新法院', notes: '新备注' });
  assert.deepEqual(Object.keys(edits), ['court']);
  assert.equal(edits.court?.source, 'manual_edit');
  assert.equal(edits.court?.value, '新法院');
});
