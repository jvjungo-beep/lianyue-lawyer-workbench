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
const { saveLocalLogDraft, discardSubmittedLocalLogDraft, listLocalLogDrafts } = await import('../modules/teamCollab/localStore.js');
const { createLogRestorePreview, restoreLogVersion } = await import('../modules/teamCollab/logRestoreService.js');
const { listLocalLogVersions } = await import('../modules/teamCollab/localLogVersions.js');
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

  // N05：本机删除同样必须固定所见版本、原号及对象/版本绑定的一次性确认。
  const localLog = addCaseLog(caseId, { date: '2026-12-24', content: '版本绑定删除版', operationId: 'review-local-create', authorId: lawyerId });
  assert.throws(() => deleteCaseLog(caseId, localLog.id, { expectedRevision: 1, operationId: 'review-local-delete' }),
    (error: any) => error.statusCode === 403 && error.code === 'CONFIRMATION_REQUIRED');
  const localConfirmation = await confirmLogDeletion(getDb(), {
    caseId, logId: localLog.id, expectedRevision: 1, operationId: 'review-local-delete',
    reason: '本机版本绑定二次确认', userConfirmed: true
  });
  deleteCaseLog(caseId, localLog.id, {
    expectedRevision: 1, operationId: 'review-local-delete', confirmationId: localConfirmation.confirmationId
  });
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

test('N04 日志草稿保留内部标志与提交号，原号异用途 409，同参重放同 ID，另文新增独立', () => {
  const draft = saveLocalLogDraft(getDb(), {
    draftId: 'n04-draft', ownerKey: lawyerId, scope: 'private', caseId,
    date: '2026-12-24', content: '内部研判草稿', clientVisible: false, operationId: 'n04-pending-op'
  });
  assert.equal(draft.clientVisible, false);
  assert.equal(draft.operationId, 'n04-pending-op');
  const reloaded = listLocalLogDrafts(getDb(), lawyerId, caseId).find((item) => item.draftId === 'n04-draft');
  assert.equal(reloaded?.clientVisible, false);
  assert.equal(reloaded?.operationId, 'n04-pending-op');
  const changed = saveLocalLogDraft(getDb(), {
    draftId: 'n04-draft', ownerKey: lawyerId, scope: 'private', caseId,
    date: '2026-12-24', content: '内部研判草稿', expectedVersion: 1
  });
  assert.equal(changed.clientVisible, undefined, '清除内部勾选必须写回非内部草稿');
  assert.equal(changed.operationId, undefined);

  const internal = addCaseLog(caseId, {
    date: '2026-12-24', content: '同文异用途哨兵', operationId: 'n04-create-op', authorId: lawyerId, clientVisible: false
  });
  assert.equal(internal.clientVisible, false);
  assert.equal(internal.revision, 1);
  assert.throws(
    () => addCaseLog(caseId, { date: '2026-12-24', content: '同文异用途哨兵', operationId: 'n04-create-op', authorId: lawyerId }),
    (error: any) => error.statusCode === 409 && error.code === 'OPERATION_CONFLICT'
  );
  for (let i = 0; i < 10; i += 1) {
    const replay = addCaseLog(caseId, {
      date: '2026-12-24', content: '同文异用途哨兵', operationId: 'n04-create-op', authorId: lawyerId, clientVisible: false
    });
    assert.equal(replay.id, internal.id);
  }
  const another = addCaseLog(caseId, {
    date: '2026-12-24', content: '同文异用途哨兵', operationId: 'n04-create-op-2', authorId: lawyerId, clientVisible: false
  });
  assert.notEqual(another.id, internal.id, '有意同文另记必须使用新操作号新增');
  const sameList = listCaseLogs(caseId).filter((item) => item.id === internal.id);
  assert.equal(sameList.length, 1);

  const updated = updateCaseLog(caseId, internal.id, {
    clientVisible: true, expectedRevision: 1, operationId: 'n04-purpose-update'
  });
  assert.notEqual(updated.clientVisible, false, '显式条件更新可改用途');
  // 回退/未指定用途的修改绝不自动把内部记录扩为对客。
  const internal2 = addCaseLog(caseId, {
    date: '2026-12-24', content: '内部记录不改用途', operationId: 'n04-create-op-3', authorId: lawyerId, clientVisible: false
  });
  const untouched = updateCaseLog(caseId, internal2.id, {
    content: '内部记录改正文', expectedRevision: 1, operationId: 'n04-update-content'
  });
  assert.equal(untouched.clientVisible, false);
  assert.throws(
    () => updateCaseLog(caseId, internal2.id, { content: '缺版本', operationId: 'n04-missing-rev' }),
    (error: any) => error.statusCode === 426
  );
});

test('N06 回退回执先核对主体与请求一致性，旧回执不推断成功，同参重放同一版', async () => {
  const log = addCaseLog(caseId, {
    date: '2026-12-24', content: 'v1 原文', operationId: 'n06-create', authorId: lawyerId
  });
  const v2 = updateCaseLog(caseId, log.id, { content: 'v2 来源版', expectedRevision: 1, operationId: 'n06-update-v2' });
  const v3 = updateCaseLog(caseId, log.id, { content: 'v3 中间版', expectedRevision: 2, operationId: 'n06-update-v3' });
  const v4 = updateCaseLog(caseId, log.id, { content: 'v4 当前版', expectedRevision: 3, operationId: 'n06-update-v4' });
  assert.equal(listLocalLogVersions(getDb(), caseId, log.id).length, 4);

  const preview = await createLogRestorePreview(getDb(), {
    caseId, logId: log.id, sourceRevision: 2, expectedRevision: 4
  });
  const first = await restoreLogVersion(getDb(), {
    previewId: preview.previewId, operationId: 'n06-restore-1', sourceRevision: 2, expectedRevision: 4,
    reason: '误改回退到 v2', logId: log.id
  });
  assert.equal(first.state, 'committed');
  assert.equal(first.revision, 5);
  assert.equal(listCaseLogs(caseId).find((item) => item.id === log.id)?.content, 'v2 来源版');
  assert.equal(listLocalLogVersions(getDb(), caseId, log.id).length, 5);

  // 原号原参十次重放只返回同一 v5，不因已消费确认或版本推进再写一版
  for (let i = 0; i < 10; i += 1) {
    const replay = await restoreLogVersion(getDb(), {
      previewId: preview.previewId, operationId: 'n06-restore-1', sourceRevision: 2, expectedRevision: 4,
      reason: '误改回退到 v2', logId: log.id
    });
    assert.equal(replay.state, 'committed');
    assert.equal(replay.revision, 5);
  }
  assert.equal(listLocalLogVersions(getDb(), caseId, log.id).length, 5);

  // 同号改理由：无成功回执、无新版本
  await assert.rejects(() => restoreLogVersion(getDb(), {
    previewId: preview.previewId, operationId: 'n06-restore-1', sourceRevision: 2, expectedRevision: 4,
    reason: '换一个理由', logId: log.id
  }), (error: any) => error.statusCode === 409 && error.code === 'OPERATION_CONFLICT');
  assert.equal(listLocalLogVersions(getDb(), caseId, log.id).length, 5);

  // 复用编辑操作号：旧回执缺少回退动作/摘要/预览绑定，只能待核实，不得报成功
  await assert.rejects(() => restoreLogVersion(getDb(), {
    previewId: preview.previewId, operationId: 'n06-update-v4', sourceRevision: 2, expectedRevision: 4,
    reason: '误改回退到 v2', logId: log.id
  }), (error: any) => error.statusCode === 409 && error.code === 'RECEIPT_UNVERIFIED');
  assert.equal(listLocalLogVersions(getDb(), caseId, log.id).length, 5);

  // 换另一日志但复用原成功号：拒绝且另一日志无新版本
  const other = addCaseLog(caseId, {
    date: '2026-12-24', content: '另一条日志 v1', operationId: 'n06-other-create', authorId: lawyerId
  });
  updateCaseLog(caseId, other.id, { content: '另一条日志 v2', expectedRevision: 1, operationId: 'n06-other-v2' });
  const otherPreview = await createLogRestorePreview(getDb(), {
    caseId, logId: other.id, sourceRevision: 1, expectedRevision: 2
  });
  await assert.rejects(() => restoreLogVersion(getDb(), {
    previewId: otherPreview.previewId, operationId: 'n06-restore-1', sourceRevision: 1, expectedRevision: 2,
    reason: '另一个日志', logId: other.id
  }), (error: any) => error.statusCode === 409 && error.code === 'OPERATION_CONFLICT');
  assert.equal(listCaseLogs(caseId).find((item) => item.id === other.id)?.content, '另一条日志 v2');
  assert.equal(listLocalLogVersions(getDb(), caseId, other.id).length, 2);

  // 预览过期零写；版本变化零写
  const expiredPreview = await createLogRestorePreview(getDb(), {
    caseId, logId: log.id, sourceRevision: 3, expectedRevision: 5
  });
  const job = getDb().prepare('SELECT plan_json FROM collab_jobs WHERE job_id=?').get(expiredPreview.previewId) as { plan_json: string };
  const plan = JSON.parse(job.plan_json) as { preview: { expiresAt: string } };
  plan.preview.expiresAt = new Date(Date.now() - 1000).toISOString();
  getDb().prepare('UPDATE collab_jobs SET plan_json=? WHERE job_id=?').run(JSON.stringify(plan), expiredPreview.previewId);
  await assert.rejects(() => restoreLogVersion(getDb(), {
    previewId: expiredPreview.previewId, operationId: 'n06-expired', sourceRevision: 3, expectedRevision: 5,
    reason: '过期', logId: log.id
  }), /过期/);
  assert.equal(listLocalLogVersions(getDb(), caseId, log.id).length, 5);

  const stalePreview = await createLogRestorePreview(getDb(), {
    caseId, logId: log.id, sourceRevision: 3, expectedRevision: 5
  });
  updateCaseLog(caseId, log.id, { content: 'v6 别人新写的', expectedRevision: 5, operationId: 'n06-update-v6' });
  await assert.rejects(() => restoreLogVersion(getDb(), {
    previewId: stalePreview.previewId, operationId: 'n06-stale', sourceRevision: 3, expectedRevision: 5,
    reason: '旧预览', logId: log.id
  }), (error: any) => error.statusCode === 409 && error.code === 'REVISION_CONFLICT');
  assert.equal(listCaseLogs(caseId).find((item) => item.id === log.id)?.content, 'v6 别人新写的');
  assert.equal(listLocalLogVersions(getDb(), caseId, log.id).length, 6);
  assert.equal(v2.content, 'v2 来源版');
  assert.equal(v3.content, 'v3 中间版');
  assert.equal(v4.content, 'v4 当前版');
});
