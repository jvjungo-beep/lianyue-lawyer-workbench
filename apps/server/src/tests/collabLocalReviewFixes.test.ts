import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { removeTempDir } from './helpers/winCompat.js';

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'collab-local-review-'));
process.env.COLLAB_MODE = 'local';
process.env.CASE_STORAGE_ROOT = path.join(sandbox, 'db');
process.env.TEAM_COLLAB_DATA_ROOT = path.join(sandbox, 'private');
const { closeDb, getDb, saveCaseRow } = await import('../db.js');
const { createLawyer } = await import('../lawyerService.js');
const { addCaseLog, deleteCaseLog, listCaseLogs, updateCaseLog } = await import('../caseLogService.js');
const { confirmLogDeletion } = await import('../modules/teamCollab/logDeleteService.js');
const { saveLocalLogDraft, discardSubmittedLocalLogDraft } = await import('../modules/teamCollab/localStore.js');
const caseId = 'review-local-case';
let lawyerId = '';

before(() => {
  saveCaseRow({
    caseId, caseName: '本地安全合成案', caseNumber: 'SYN-LOCAL-REVIEW', court: '', causeOfAction: '',
    stage: '一审', ourPosition: 'plaintiff', ourParties: [], opponentParties: [], thirdParties: [],
    templateKey: 'civil_first', autoArchiveThreshold: 0.85, updatedAt: ''
  }, path.join(sandbox, 'case-root'), true);
  lawyerId = createLawyer({ name: '安全合成律师', phone: '', title: '律师', isDefault: true }).id;
});

after(async () => { closeDb(); await removeTempDir(sandbox); });

test('无版本修改和无确认删除拒绝，合法一次性确认才删除', async () => {
  const log = addCaseLog(caseId, { date: '2026-12-24', content: '原版', operationId: 'review-create', authorId: lawyerId });
  assert.throws(() => updateCaseLog(caseId, log.id, { content: '无版本覆盖' }), (error: any) => error.statusCode === 426);
  assert.throws(() => deleteCaseLog(caseId, log.id), (error: any) => error.statusCode === 426);
  assert.throws(() => deleteCaseLog(caseId, log.id, { expectedRevision: 1, operationId: 'review-delete' }),
    (error: any) => error.statusCode === 403 && error.code === 'CONFIRMATION_REQUIRED');
  const confirmation = await confirmLogDeletion(getDb(), {
    caseId, logId: log.id, expectedRevision: 1, operationId: 'review-delete', reason: '明确合成二次确认', userConfirmed: true
  });
  deleteCaseLog(caseId, log.id, { expectedRevision: 1, operationId: 'review-delete', confirmationId: confirmation.confirmationId });
  assert.equal(listCaseLogs(caseId).some(item => item.id === log.id), false);

  // 本机直连 UI 二次确认后可省略一次性确认令牌（仍保留版本历史与软删恢复）。
  const localLog = addCaseLog(caseId, { date: '2026-12-24', content: '本机直删版', operationId: 'review-local-create', authorId: lawyerId });
  deleteCaseLog(caseId, localLog.id, { expectedRevision: 1, operationId: 'review-local-delete', localDirectConfirmed: true });
  assert.equal(listCaseLogs(caseId).some(item => item.id === localLog.id), false);
});

test('草稿不能凭owner任意清除，只有一致提交回执可清理', () => {
  const log = addCaseLog(caseId, { date: '2026-12-24', content: '  草稿正文\r\n', operationId: 'review-draft-create', authorId: lawyerId });
  const draft = saveLocalLogDraft(getDb(), {
    draftId: 'review-draft', ownerKey: lawyerId, scope: 'private', caseId,
    date: log.date, content: log.content
  });
  assert.throws(() => discardSubmittedLocalLogDraft(getDb(), draft.draftId, lawyerId, 1, 'unrelated-operation'), /回执/);
  assert.equal(discardSubmittedLocalLogDraft(getDb(), draft.draftId, lawyerId, 1, 'review-draft-create'), true);
});

test('remote 模式直调旧公共写函数 fail-closed，不产生本机日志', () => {
  const before = listCaseLogs(caseId).length;
  process.env.COLLAB_MODE = 'remote';
  try {
    assert.throws(() => addCaseLog(caseId, { date: '2026-12-24', content: '禁止双写', operationId: 'review-remote-old-write' }),
      (error: any) => error.statusCode === 426);
    assert.throws(() => updateCaseLog(caseId, 'any', { content: '禁止' }), (error: any) => error.statusCode === 426);
  } finally {
    process.env.COLLAB_MODE = 'local';
  }
  assert.equal(listCaseLogs(caseId).length, before);
});
