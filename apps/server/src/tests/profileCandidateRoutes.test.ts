import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { removeTempDir } from './helpers/winCompat.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-profile-candidate-routes-'));
process.env.CASE_STORAGE_ROOT = root;

const { createApp } = await import('../index.js');
const { createNewCase, closeAllCaseWatchers } = await import('../caseManager.js');
const { closeDb, getCaseRow, updateSinglePageText } = await import('../db.js');
const { registerCaseFile } = await import('../wordEditor.js');
const { extractCaseProfileFromMaterials } = await import('../caseProfileExtractor.js');
const { upsertProfileCandidates, readProfileFieldManualEdits } = await import('../profileCandidates.js');
const app = await createApp();
const UI_HEADERS = {
  'Content-Type': 'application/json',
  'X-Litigation-Workbench': '1',
  'X-Litigation-Direct-User': '1'
};

after(async () => {
  await app.close();
  await closeAllCaseWatchers();
  closeDb();
  removeTempDir(root);
});

function createCase(name: string) {
  return createNewCase({ caseName: name });
}

test('候选路由：列表过滤、跨案 404 与抽取无材料时的稳定新字段', async () => {
  const created = createCase('候选路由测试案');
  const caseId = created.profile.caseId;
  const missingCase = 'case_missing_candidate_route';
  const notFound = await app.inject({ method: 'GET', url: `/api/cases/${missingCase}/profile-candidates`, headers: UI_HEADERS });
  assert.equal(notFound.statusCode, 404);

  const rows = upsertProfileCandidates(caseId, [
    { field: 'court', value: '甲法院', docId: 'doc_1', page: 3, quote: '甲法院', confidence: 0.8, source: '起诉状.md' },
    { field: 'causeOfAction', value: '运输合同纠纷', docId: 'doc_1', page: 2, confidence: 0.6, source: '起诉状.md' }
  ]);
  const list = await app.inject({ method: 'GET', url: `/api/cases/${caseId}/profile-candidates?status=pending`, headers: UI_HEADERS });
  assert.equal(list.statusCode, 200);
  const listBody = list.json() as { caseId: string; candidates: Array<Record<string, unknown>> };
  assert.equal(listBody.caseId, caseId);
  assert.deepEqual(listBody.candidates.map((item) => item.field), ['court', 'causeOfAction']);
  assert.equal(listBody.candidates[0].status, 'pending');
  assert.equal(listBody.candidates[0].page, 3);
  assert.equal(listBody.candidates[0].quoteVerified, true);
  assert.equal(listBody.candidates[0].id, rows[0].id);

  const confirmedEmpty = await app.inject({ method: 'GET', url: `/api/cases/${caseId}/profile-candidates?status=confirmed`, headers: UI_HEADERS });
  assert.equal(confirmedEmpty.statusCode, 200);
  assert.deepEqual((confirmedEmpty.json() as { candidates: unknown[] }).candidates, []);

  const extract = await app.inject({ method: 'POST', url: `/api/cases/${caseId}/extract-profile`, headers: UI_HEADERS, payload: {} });
  assert.equal(extract.statusCode, 200);
  const report = extract.json() as Record<string, unknown> & {
    conflicts: unknown[];
    candidates: unknown[];
    rejected: unknown[];
    warnings: string[];
    truncated: boolean;
  };
  assert.deepEqual(report.conflicts, []);
  assert.deepEqual(report.candidates, []);
  assert.deepEqual(report.rejected, []);
  assert.equal(report.truncated, false);
  assert.ok(Array.isArray(report.warnings));

  const extractMissing = await app.inject({ method: 'POST', url: `/api/cases/${missingCase}/extract-profile`, headers: UI_HEADERS, payload: {} });
  assert.equal(extractMissing.statusCode, 404);
});

test('采纳路由：手填冲突 409 零写入，显式 overwriteManual 才覆盖并登账', async () => {
  const created = createCase('候选采纳路由测试案');
  const caseId = created.profile.caseId;
  const patch = await app.inject({
    method: 'PATCH',
    url: `/api/cases/${caseId}/profile`,
    headers: UI_HEADERS,
    payload: { court: '手动法院' }
  });
  assert.equal(patch.statusCode, 200);
  assert.equal(readProfileFieldManualEdits(caseId).court?.source, 'manual_edit');

  const candidate = upsertProfileCandidates(caseId, [{
    field: 'court',
    value: '候选法院',
    docId: 'doc_1',
    page: 1,
    quote: '候选法院',
    confidence: 0.9,
    source: '答辩状.md'
  }])[0];

  const conflict = await app.inject({
    method: 'POST',
    url: `/api/cases/${caseId}/profile-candidates/${candidate.id}/accept`,
    headers: UI_HEADERS,
    payload: { overwriteManual: false }
  });
  assert.equal(conflict.statusCode, 409);
  const conflictBody = conflict.json() as { code: string; error: string; field: string; candidate: { id: string; status: string } };
  assert.equal(conflictBody.code, 'PROFILE_FIELD_MANUALLY_EDITED');
  assert.equal(conflictBody.field, 'court');
  assert.equal(conflictBody.candidate.id, candidate.id);
  assert.equal(conflictBody.candidate.status, 'pending');
  assert.match(conflictBody.error, /手动修改|手动/);
  assert.equal(readProfileFieldManualEdits(caseId).court?.source, 'manual_edit', '409 不得改动手填账本');

  const pending = await app.inject({ method: 'GET', url: `/api/cases/${caseId}/profile-candidates?status=pending`, headers: UI_HEADERS });
  assert.ok((pending.json() as { candidates: Array<{ id: string }> }).candidates.some((item) => item.id === candidate.id), '409 后候选仍待确认');

  const over = await app.inject({
    method: 'POST',
    url: `/api/cases/${caseId}/profile-candidates/${candidate.id}/accept`,
    headers: UI_HEADERS,
    payload: { overwriteManual: true, decidedBy: '律师乙' }
  });
  assert.equal(over.statusCode, 200);
  const overBody = over.json() as { ok: boolean; manualOverride: boolean; candidate: { status: string; decidedBy?: string }; profile: { court: string } };
  assert.equal(overBody.ok, true);
  assert.equal(overBody.manualOverride, true);
  assert.equal(overBody.candidate.status, 'confirmed');
  assert.equal(overBody.candidate.decidedBy, '律师乙');
  assert.equal(overBody.profile.court, '候选法院');
  assert.equal(readProfileFieldManualEdits(caseId).court?.source, 'candidate_accept');
  const base = `/api/cases/${caseId}/profile-candidates/${candidate.id}`;
  for (const action of ['reject', 'reopen']) {
    const stale = await app.inject({ method: 'POST', url: `${base}/${action}`, headers: UI_HEADERS, payload: {} });
    assert.equal(stale.statusCode, 409);
    assert.equal(stale.json().code, 'PROFILE_CANDIDATE_DECIDED');
  }
  const repeated = await app.inject({ method: 'POST', url: `${base}/accept`, headers: UI_HEADERS, payload: {} });
  assert.equal(repeated.statusCode, 200);
  assert.equal(repeated.json().candidate.decidedBy, '律师乙');
  assert.equal(repeated.json().profile.court, '候选法院');

  const confirmed = await app.inject({ method: 'GET', url: `/api/cases/${caseId}/profile-candidates?status=confirmed`, headers: UI_HEADERS });
  assert.equal((confirmed.json() as { candidates: Array<{ id: string }> }).candidates[0]?.id, candidate.id);

  const missing = await app.inject({
    method: 'POST',
    url: `/api/cases/${caseId}/profile-candidates/cand_missing/accept`,
    headers: UI_HEADERS,
    payload: {}
  });
  assert.equal(missing.statusCode, 404);
});

test('待选依据随换件失效，重提更新同一候选，文件只改时间不拦截采纳', async () => {
  const { rootPath, profile: { caseId } } = createCase('合成登记候选');
  const source = '受理通知书.txt';
  const file = path.join(rootPath, source);
  const court = '甲区人民法院';
  fs.writeFileSync(file, court + '受理通知书。');
  const register = async () => (await registerCaseFile(caseId, source, { previewOnly: true })).document;
  const doc = await register();
  const extract = () => extractCaseProfileFromMaterials(caseId, async () => ({
    court, confidence: 0.3, evidence: [{ field: 'court', quote: court }]
  }));
  const [first] = (await extract()).candidates;
  const base = `/api/cases/${caseId}/profile-candidates`;
  const pending = async () => (await app.inject({
    method: 'GET', url: base + '?status=pending', headers: UI_HEADERS
  })).json().candidates;
  const accept = () => app.inject({ method: 'POST', url: `${base}/${first.id}/accept`, headers: UI_HEADERS, payload: { overwriteManual: true } });
  const checkStale = async () => {
    const [entry] = await pending();
    assert.equal(entry.quoteVerified, false);
    assert.match(entry.reason, /重新提取/);
    const response = await accept();
    assert.equal(response.statusCode, 409);
    assert.equal(response.json().code, 'PROFILE_CANDIDATE_SOURCE_CHANGED');
    assert.equal(getCaseRow(caseId)?.profile.court, '');
    assert.equal(readProfileFieldManualEdits(caseId).court, undefined);
  };
  fs.renameSync(file, file + '.bak');
  await checkStale();
  fs.renameSync(file + '.bak', file);
  updateSinglePageText(doc.id, 1, court + '受理通知书（已校正）。');
  await checkStale();
  fs.writeFileSync(file, court + '另一份受理通知书。');
  assert.equal((await register()).id, doc.id);
  await checkStale();
  assert.equal((await extract()).candidates[0].id, first.id);
  fs.utimesSync(file, 1234567890, 1234567890);
  const entries = await pending();
  assert.equal(entries.length, 1);
  assert.equal(entries[0].quoteVerified, true);
  assert.equal(entries[0].locatorType, 'line_range');
  assert.equal(entries[0].locatorLabel, '第1至1行');
  assert.equal('basis' in entries[0], false);
  assert.equal((await accept()).statusCode, 200);
  assert.equal(getCaseRow(caseId)?.profile.court, court);
  fs.renameSync(file, file + '.bak');
  assert.equal((await accept()).statusCode, 200);
});

test('无登记候选按分组和原件复核，手工采纳无引文候选仍可用', async () => {
  const { rootPath, profile: { caseId } } = createNewCase({ caseName: '合成磁盘候选', ourPosition: 'plaintiff' });
  fs.writeFileSync(path.join(rootPath, '起诉状.txt'), '原告：甲公司。此致合成法院。');
  const { candidates } = await extractCaseProfileFromMaterials(caseId, async () => ({
    ourParties: ['甲公司'], court: '合成法院', confidence: 0.3, evidence: [{ field: 'ourParties', quote: '原告：甲公司' }]
  }));
  const base = `/api/cases/${caseId}`;
  const patch = await app.inject({ method: 'PATCH', url: base + '/profile', headers: UI_HEADERS, payload: { ourPosition: 'defendant' } });
  assert.equal(patch.statusCode, 200);
  const accept = (field: string) => app.inject({
    method: 'POST', url: `${base}/profile-candidates/${candidates.find(c => c.field === field)!.id}/accept`,
    headers: UI_HEADERS, payload: {}
  });
  const stale = await accept('ourParties');
  assert.equal(stale.statusCode, 409);
  assert.match(stale.json().error, /诉讼地位/);
  assert.deepEqual(getCaseRow(caseId)?.profile.ourParties, []);
  const accepted = await accept('court');
  assert.equal(accepted.statusCode, 200);
  assert.equal(accepted.json().candidate.docId, '');
  assert.equal(accepted.json().candidate.quote, '');
  assert.equal(accepted.json().profile.court, '合成法院');
});

test('旧登记候选没有单列引文时核对原页取值，换件后不采纳，恢复同值仍可判断', async () => {
  const { profile: { caseId }, rootPath } = createCase('合成旧登记来源');
  const source = '通知书.txt';
  const register = async (text: string) => {
    fs.writeFileSync(path.join(rootPath, source), text);
    return (await registerCaseFile(caseId, source, { previewOnly: true })).document;
  };
  const doc = await register('甲区人民法院');
  const [candidate] = upsertProfileCandidates(caseId, [{
    field: 'court', value: '甲区人民法院', docId: doc.id, page: 1, source, sourceKind: 'document_text', confidence: 0.3
  }]);
  const url = `/api/cases/${caseId}/profile-candidates/${candidate.id}/accept`;
  const accept = () => app.inject({ method: 'POST', url, headers: UI_HEADERS, payload: {} });
  assert.equal((await register('乙区人民法院')).id, doc.id);
  assert.equal((await accept()).json().code, 'PROFILE_CANDIDATE_SOURCE_CHANGED');
  assert.equal(getCaseRow(caseId)?.profile.court, '');
  await register('受理机关：甲区 人民法院。');
  assert.equal((await accept()).json().profile.court, '甲区人民法院');
});

test('旧磁盘来源按原页核对引文或聚类案号，单条恢复和待选列表一致', async () => {
  const { profile: { caseId }, rootPath } = createCase('合成旧磁盘来源');
  const source = '受理通知.md';
  const file = path.join(rootPath, source);
  const quote = '受理机关：甲区人民法院';
  const number = '〔2026〕沪0115民初523号';
  const fill = '甲'.repeat(2200);
  fs.writeFileSync(file, fill + '\n' + quote + '。' + number);
  const item = { source, page: 2, confidence: 0.3, locatorType: 'line_range', startLine: 2, endLine: 2 };
  const [court, cluster] = upsertProfileCandidates(caseId, [
    { ...item, sourceKind: 'disk_preview', field: 'court', value: '甲区人民法院', quote },
    { ...item, sourceKind: 'case_number_cluster', field: 'caseNumber', value: '（2026）沪0115民初523号' }
  ]);
  const base = `/api/cases/${caseId}/profile-candidates`;
  const act = (id: string, action: string) => app.inject({ method: 'POST', url: `${base}/${id}/${action}`, headers: UI_HEADERS, payload: {} });
  const list = async () => (await app.inject({ method: 'GET', url: base + '?status=pending', headers: UI_HEADERS })).json().candidates;
  assert.equal((await act(court.id, 'reject')).statusCode, 200);
  const reopened = (await act(court.id, 'reopen')).json().candidate;
  assert.equal(reopened.quoteVerified, true);
  assert.deepEqual((await list())[1], reopened);
  // 值仍在第 2 页，但原句只在第 1 页，不能降级为只核对值。
  fs.writeFileSync(file, quote + fill + '\n甲区人民法院。' + number);
  assert.equal((await list())[1].quoteVerified, false);
  assert.equal((await act(court.id, 'accept')).statusCode, 409);
  fs.writeFileSync(file, number + fill + '\n〔2026〕沪0115民初524号');
  assert.equal((await act(cluster.id, 'accept')).statusCode, 409);
  fs.writeFileSync(file, fill + '\n' + number);
  assert.equal((await act(cluster.id, 'accept')).statusCode, 200);
  fs.renameSync(file, file + '.bak');
  assert.equal((await act(cluster.id, 'accept')).statusCode, 200);
});

async function checkDiskBeforeRegistration(versioned: boolean) {
  const { profile: { caseId }, rootPath } = createCase('合成补登记' + (versioned ? '新版' : '旧版'));
  const source = '受理通知书.txt';
  const file = path.join(rootPath, source);
  const court = '甲区人民法院';
  const caseNumber = '（2026）沪0115民初523号';
  const suffix = '。案号：' + caseNumber;
  const original = court + (versioned ? ' '.repeat(Buffer.byteLength(suffix)) : '');
  fs.writeFileSync(file, original);
  const [old] = versioned
    ? (await extractCaseProfileFromMaterials(caseId, async () => ({
      court, confidence: 0.3, evidence: [{ field: 'court', quote: court }]
    }))).candidates
    : upsertProfileCandidates(caseId, [{
      field: 'court', value: court, quote: court, page: 1, source, sourceKind: 'disk_preview', confidence: 0.3
    }]);
  fs.writeFileSync(file, court + suffix);
  await registerCaseFile(caseId, source, { previewOnly: true });
  await extractCaseProfileFromMaterials(caseId, async () => ({
    caseNumber, confidence: 0.3, evidence: [{ field: 'caseNumber', quote: caseNumber }]
  }));
  fs.writeFileSync(file, original);
  const base = `/api/cases/${caseId}/profile-candidates`;
  const [number, pending] = (await app.inject({ method: 'GET', url: base + '?status=pending', headers: UI_HEADERS })).json().candidates;
  assert.equal(number.field, 'caseNumber');
  assert.equal(number.quoteVerified, false);
  assert.equal(pending.id, old.id);
  assert.equal(pending.quoteVerified, true);
  const response = await app.inject({ method: 'POST', url: `${base}/${old.id}/accept`, headers: UI_HEADERS, payload: {} });
  assert.equal(response.json().profile.court, court);
}

test('同路径先补读后登记，登记失效不遮蔽仍可核实的旧磁盘来源', () => checkDiskBeforeRegistration(false));
test('新版补读件恢复原字节，后登记的同大小文件失效不影响原候选', () => checkDiskBeforeRegistration(true));

test('同路径补读超限时，仍按登记件核实当前大件', async () => {
  const { profile: { caseId }, rootPath } = createCase('合成补读后登记大件');
  const source = '受理通知书.txt';
  const court = '甲区人民法院';
  upsertProfileCandidates(caseId, [{
    field: 'court', value: court, quote: court, page: 1, source, sourceKind: 'disk_preview', confidence: 0.3
  }]);
  const causeOfAction = '运输合同纠纷';
  fs.writeFileSync(path.join(rootPath, source), court + '。案由：' + causeOfAction + '\n' + ' '.repeat(20 * 1024 * 1024));
  await registerCaseFile(caseId, source, { previewOnly: true });
  await extractCaseProfileFromMaterials(caseId, async () => ({
    causeOfAction, confidence: 0.3, evidence: [{ field: 'causeOfAction', quote: causeOfAction }]
  }));
  const base = `/api/cases/${caseId}/profile-candidates`;
  const [disk, registered] = (await app.inject({ method: 'GET', url: base + '?status=pending', headers: UI_HEADERS })).json().candidates;
  assert.equal(disk.quoteVerified, false);
  assert.equal(registered.field, 'causeOfAction');
  assert.equal(registered.quoteVerified, true);
  const response = await app.inject({ method: 'POST', url: `${base}/${registered.id}/accept`, headers: UI_HEADERS, payload: {} });
  assert.equal(response.json().profile.causeOfAction, causeOfAction);
});

test('候选回读区分已知行段、无范围旧行段和文档结构，不把段序作为页码', async () => {
  const { profile: { caseId } } = createCase('虚构来源定位');
  const base = { field: 'court', value: '虚构法院', page: 2, confidence: 0.2 };
  upsertProfileCandidates(caseId, [
    { ...base, source: '卷/甲.txt', locatorType: 'line_range', startLine: 18, endLine: 23 },
    { ...base, source: '卷/乙.txt', locatorType: 'line_range' },
    { ...base, source: '卷/丙.docx', locatorType: 'document_structure' },
    { ...base, source: '卷/旧.txt', locatorType: 'physical_page' }
  ]);
  const response = await app.inject({ method: 'GET', url: `/api/cases/${caseId}/profile-candidates`, headers: UI_HEADERS });
  assert.equal(response.statusCode, 200);
  const [known, legacy, structured, oldText] = response.json().candidates;
  assert.deepEqual([known.locatorType, known.startLine, known.endLine, known.locatorLabel], ['line_range', 18, 23, '第18至23行']);
  assert.equal(legacy.locatorLabel, '行号待核');
  assert.equal(structured.locatorLabel, '第2段');
  assert.equal(oldText.locatorLabel, '行号待核');
});

test('驳回与恢复路由：状态流转、待确认列表刷新与候选不存在 404', async () => {
  const created = createCase('候选驳回路由测试案');
  const caseId = created.profile.caseId;
  const candidate = upsertProfileCandidates(caseId, [{
    field: 'causeOfAction',
    value: '买卖合同纠纷',
    docId: 'doc_1',
    page: 1,
    quote: '买卖合同纠纷',
    confidence: 0.7,
    source: '起诉状.md'
  }])[0];

  const reject = await app.inject({
    method: 'POST',
    url: `/api/cases/${caseId}/profile-candidates/${candidate.id}/reject`,
    headers: UI_HEADERS,
    payload: { decidedBy: '律师丙' }
  });
  assert.equal(reject.statusCode, 200);
  const rejectBody = reject.json() as { ok: boolean; candidate: { status: string; decidedBy?: string } };
  assert.equal(rejectBody.ok, true);
  assert.equal(rejectBody.candidate.status, 'rejected');
  assert.equal(rejectBody.candidate.decidedBy, '律师丙');
  const stale = await app.inject({
    method: 'POST', url: `/api/cases/${caseId}/profile-candidates/${candidate.id}/accept`,
    headers: UI_HEADERS, payload: { overwriteManual: true }
  });
  assert.equal(stale.statusCode, 409);
  assert.equal(stale.json().code, 'PROFILE_CANDIDATE_DECIDED');
  assert.equal(readProfileFieldManualEdits(caseId).causeOfAction, undefined);

  const rejectedList = await app.inject({ method: 'GET', url: `/api/cases/${caseId}/profile-candidates?status=rejected`, headers: UI_HEADERS });
  assert.equal((rejectedList.json() as { candidates: unknown[] }).candidates.length, 1);

  const reopen = await app.inject({
    method: 'POST',
    url: `/api/cases/${caseId}/profile-candidates/${candidate.id}/reopen`,
    headers: UI_HEADERS,
    payload: {}
  });
  assert.equal(reopen.statusCode, 200);
  const reopenBody = reopen.json() as { ok: boolean; candidate: { status: string; decidedAt?: string; decidedBy?: string } };
  assert.equal(reopenBody.ok, true);
  assert.equal(reopenBody.candidate.status, 'pending');
  assert.equal(reopenBody.candidate.decidedAt, undefined);
  assert.equal(reopenBody.candidate.decidedBy, undefined);

  const pending = await app.inject({ method: 'GET', url: `/api/cases/${caseId}/profile-candidates?status=pending`, headers: UI_HEADERS });
  assert.equal((pending.json() as { candidates: unknown[] }).candidates.length, 1);

  const rejectMissing = await app.inject({ method: 'POST', url: `/api/cases/${caseId}/profile-candidates/cand_missing/reject`, headers: UI_HEADERS, payload: {} });
  assert.equal(rejectMissing.statusCode, 404);
  const reopenMissing = await app.inject({ method: 'POST', url: `/api/cases/${caseId}/profile-candidates/cand_missing/reopen`, headers: UI_HEADERS, payload: {} });
  assert.equal(reopenMissing.statusCode, 404);
  const listMissing = await app.inject({ method: 'GET', url: '/api/cases/case_missing_list/profile-candidates', headers: UI_HEADERS });
  assert.equal(listMissing.statusCode, 404);
});
