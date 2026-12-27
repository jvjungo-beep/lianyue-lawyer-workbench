import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { removeTempDir } from './helpers/winCompat.js';

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-archive-r21-')));
process.env.CASE_STORAGE_ROOT = root;

const { createApp } = await import('../index.js');
const { createNewCase, closeAllCaseWatchers } = await import('../caseManager.js');
const { getCaseRow, getDb, closeDb } = await import('../db.js');
const { updateCaseWorkStatus } = await import('../caseStatus.js');
const { createDeadline } = await import('../workflowService.js');
const { getCaseArchiveChecklist, previewCaseArchive, confirmCaseArchive, reopenCaseArchive, getLatestCaseArchive } = await import('../caseArchiveService.js');

const app = await createApp();
const UI_HEADERS = { 'X-Litigation-Workbench': '1', 'X-Litigation-Direct-User': '1', 'Content-Type': 'application/json' };

after(async () => {
  await app.close();
  await closeAllCaseWatchers();
  closeDb();
  await removeTempDir(root);
});

test('R21 正式归档：缺必需/未结项阻断，预览固定清单，二次确认追加编号；重开需理由且旧快照只读', async () => {
  const created = createNewCase({ caseName: 'R21合成归档案件', caseNumber: '（2099）测民初901号', attorney: '归档律师' });
  const caseId = created.profile.caseId;
  updateCaseWorkStatus(caseId, 'pending_archive');
  const pending = createDeadline({ caseId, eventType: '开庭', title: '未结开庭', eventDate: '2099-12-01' });
  const blocked = getCaseArchiveChecklist(caseId);
  assert.equal(blocked.ready, false);
  assert.ok(blocked.blockers.some((item) => item.code === 'open_items'));
  await assert.rejects(() => Promise.resolve().then(() => previewCaseArchive(caseId, { checklistDigest: blocked.checklistDigest })), /阻断/);
  // 清理测试待办状态（已办结）以便通过只读清单；不自动补日期。
  getDb().prepare("UPDATE deadlines SET status='done', result='合成完成' WHERE id=?").run(pending.id);

  const checklist = getCaseArchiveChecklist(caseId);
  assert.equal(checklist.ready, true, JSON.stringify(checklist.blockers));
  assert.equal(checklist.workStatus, 'pending_archive');
  const preview = previewCaseArchive(caseId, { checklistDigest: checklist.checklistDigest });
  assert.equal(preview.caseId, caseId);

  const unauthorized = await app.inject({
    method: 'POST', url: `/api/cases/${caseId}/formal-archive/confirm`,
    headers: { 'X-Litigation-Workbench': '1', 'content-type': 'application/json' },
    payload: JSON.stringify({ previewId: preview.previewId, operationId: 'archive-op-no-user', checklistDigest: checklist.checklistDigest, confirmed: true })
  });
  assert.equal(unauthorized.statusCode, 403);

  const confirmed = await app.inject({
    method: 'POST', url: `/api/cases/${caseId}/formal-archive/confirm`, headers: UI_HEADERS,
    payload: JSON.stringify({
      previewId: preview.previewId,
      operationId: 'archive-op-r21-1',
      checklistDigest: checklist.checklistDigest,
      confirmed: true
    })
  });
  assert.equal(confirmed.statusCode, 200, confirmed.body);
  const body = confirmed.json();
  assert.match(body.archiveNo, /^ARC-\d{4}-\d{4}$/);
  assert.equal(body.profile.workStatus, 'archived');
  assert.equal(body.profile.archiveNo, body.archiveNo);
  assert.equal(body.record.location, path.resolve(created.rootPath));
  assert.equal(getCaseRow(caseId)?.profile.workStatus, 'archived');
  assert.equal(fs.existsSync(created.rootPath), true, '归档不得搬移目录');

  // 同操作号重放只返回原回执，不新增第二套编号。
  const replay = confirmCaseArchive(caseId, {
    previewId: preview.previewId, operationId: 'archive-op-r21-1', checklistDigest: checklist.checklistDigest, confirmed: true
  });
  assert.equal(replay.replayed, true);
  assert.equal(replay.archiveNo, body.archiveNo);
  assert.equal(getLatestCaseArchive(caseId)?.archiveNo, body.archiveNo);

  // 旧预览不可重复使用（换新操作号）。
  await assert.rejects(() => Promise.resolve().then(() => confirmCaseArchive(caseId, {
    previewId: preview.previewId, operationId: 'archive-op-r21-2', checklistDigest: checklist.checklistDigest, confirmed: true
  })), /已使用|状态/);

  const missingReason = await app.inject({
    method: 'POST', url: `/api/cases/${caseId}/formal-archive/reopen`, headers: UI_HEADERS,
    payload: JSON.stringify({ operationId: 'reopen-no-reason', archiveNo: body.archiveNo, confirmed: true })
  });
  assert.equal(missingReason.statusCode, 400);

  const reopened = await app.inject({
    method: 'POST', url: `/api/cases/${caseId}/formal-archive/reopen`, headers: UI_HEADERS,
    payload: JSON.stringify({ operationId: 'reopen-op-r21-1', archiveNo: body.archiveNo, reason: '客户补充材料需继续办理', confirmed: true })
  });
  assert.equal(reopened.statusCode, 200, reopened.body);
  assert.equal(reopened.json().profile.workStatus, 'active');
  const record = getLatestCaseArchive(caseId);
  assert.equal(record?.status, 'reopened');
  assert.equal(record?.reopenReason, '客户补充材料需继续办理');
  assert.equal(record?.checklistDigest, checklist.checklistDigest, '旧快照只读保留');
  const reopenReplay = reopenCaseArchive(caseId, {
    operationId: 'reopen-op-r21-1', archiveNo: body.archiveNo, reason: '客户补充材料需继续办理', confirmed: true
  });
  assert.equal(reopenReplay.replayed, true);
  assert.equal(getLatestCaseArchive(caseId)?.status, 'reopened');
});

test('R21 清单阻断：不是结案待归档、待确认收件材料、文件缺失/摘要变化均禁止正式归档', async () => {
  const created = createNewCase({ caseName: 'R21阻断归档案件', businessCategory: 'civil' });
  const caseId = created.profile.caseId;
  const activeChecklist = getCaseArchiveChecklist(caseId);
  assert.equal(activeChecklist.ready, false);
  assert.ok(activeChecklist.blockers.some((item) => item.code === 'not_pending_archive'));
  updateCaseWorkStatus(caseId, 'pending_archive');
  const fileRel = '06_待确认收件箱/待人工复核归档/合成归档材料.txt';
  const abs = path.join(created.rootPath, ...fileRel.split('/'));
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, '合成归档材料原文', 'utf-8');
  const { registerCaseFile } = await import('../wordEditor.js');
  const registered = await registerCaseFile(caseId, fileRel, { previewOnly: true });
  const pendingIntake = getCaseArchiveChecklist(caseId);
  assert.equal(pendingIntake.ready, false);
  assert.ok(pendingIntake.blockers.some((item) => item.code === 'pending_intake'));
  // 模拟材料已确认归档（离开待确认目录）后仍可因摘要变化阻断；同一文件路径在案内归档目录。
  const cleanRel = '01_基础信息与代理手续/合成归档材料.txt';
  const cleanAbs = path.join(created.rootPath, ...cleanRel.split('/'));
  fs.mkdirSync(path.dirname(cleanAbs), { recursive: true });
  fs.writeFileSync(cleanAbs, '合成归档材料原文', 'utf-8');
  const registeredClean = await registerCaseFile(caseId, cleanRel, { previewOnly: true });
  getDb().prepare("DELETE FROM documents WHERE case_id=? AND id!=?").run(caseId, registeredClean.document.id);
  getDb().prepare('UPDATE documents SET needs_review=0, rel_path=? WHERE id=?').run(cleanRel, registeredClean.document.id);
  const cleanChecklist = getCaseArchiveChecklist(caseId);
  assert.equal(cleanChecklist.ready, true, JSON.stringify(cleanChecklist.blockers));
  const preview = previewCaseArchive(caseId, { checklistDigest: cleanChecklist.checklistDigest });
  fs.writeFileSync(cleanAbs, '被替换后的内容', 'utf-8');
  await assert.rejects(() => Promise.resolve().then(() => confirmCaseArchive(caseId, {
    previewId: preview.previewId, operationId: 'archive-tamper-op', checklistDigest: cleanChecklist.checklistDigest, confirmed: true
  })), /阻断|变化|摘要/);
  assert.equal(getCaseRow(caseId)?.profile.workStatus, 'pending_archive');
  assert.equal(fs.existsSync(abs) || registered.document.id.length > 0, true);
});
