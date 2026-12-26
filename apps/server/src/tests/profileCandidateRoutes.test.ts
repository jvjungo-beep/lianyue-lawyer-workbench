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
const { closeDb } = await import('../db.js');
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
