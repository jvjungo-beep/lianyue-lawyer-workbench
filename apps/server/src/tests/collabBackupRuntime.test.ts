import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { removeTempDir } from './helpers/winCompat.js';

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'collab-runtime-'));
process.env.COLLAB_MODE = 'local';
process.env.CASE_STORAGE_ROOT = path.join(sandbox, 'private-db');
process.env.TEAM_COLLAB_DATA_ROOT = path.join(sandbox, 'private-config');
process.env.TEAM_COLLAB_BACKUP_ROOT = path.join(sandbox, 'private-backups');
const { runtimeConfig } = await import('../config.js');
const { closeDb, getDb, saveCaseRow } = await import('../db.js');
const { createLawyer } = await import('../lawyerService.js');
const { addCaseLog, updateCaseLog } = await import('../caseLogService.js');
const { createLogBackupPlan, getLogBackupJob, startLogBackup, verifySelectedLogBackup, listVerifiedBackupSources, resetVerifiedRestoreSourcesForTest } = await import('../modules/teamCollab/logBackupRuntime.js');
const { createClientExportPlan, executeClientExport } = await import('../modules/teamCollab/clientExportService.js');
const { establishLocalLogBaseline } = await import('../modules/teamCollab/localBaselineService.js');
const { listLocalLogVersions } = await import('../modules/teamCollab/localLogVersions.js');
const { createLogRestorePreview, restoreLogVersion } = await import('../modules/teamCollab/logRestoreService.js');
const { WORK_LOG_EXPORT_FOLDER } = await import('../caseLogExporter.js');

const caseId = 'runtime-case';
const rootPath = path.join(sandbox, 'case-root');
let lawyerId = '';
let logId = '';

before(() => {
  fs.mkdirSync(rootPath, { recursive: true });
  saveCaseRow({
    caseId, caseName: '合成运行层案件', caseNumber: 'SYN-RUNTIME-1', court: '', causeOfAction: '',
    stage: '一审', ourPosition: 'plaintiff', ourParties: [], opponentParties: [], thirdParties: [],
    templateKey: 'civil_first', autoArchiveThreshold: 0.85, updatedAt: ''
  }, rootPath, true);
  lawyerId = createLawyer({ name: '合成律师', phone: '', title: '律师', isDefault: true }).id;
  logId = addCaseLog(caseId, {
    date: '2026-12-24', content: '  固定快照正文\r\n', operationId: 'runtime-create', authorId: lawyerId
  }).id;
});

after(async () => {
  closeDb();
  await removeTempDir(sandbox);
});

test('私有备份经真实任务生成、独立解密验包并复用同内容成品', async () => {
  const input = { scope: 'private' as const, caseIds: [caseId], destinationId: 'runtime-backup' };
  const plan = await createLogBackupPlan(input);
  assert.equal(plan.entryCount, 1);
  assert.equal(plan.versionCount, 1);
  const password = 'synthetic-restore-password-123';
  let job = await startLogBackup({ ...input, planId: plan.planId, operationId: 'runtime-backup-1', password });
  for (let count = 0; count < 200 && !['verified', 'failed'].includes(job.state); count += 1) {
    await new Promise(resolve => setTimeout(resolve, 25));
    job = (await getLogBackupJob(job.jobId))!;
  }
  assert.equal(job.state, 'verified', (job as any).error || (job as any).failureReason);
  const result = (job as any).result;
  const filePath = result?.filePath || (job as any).location;
  assert.equal(fs.existsSync(filePath), true);
  assert.equal(path.basename(filePath).includes('合成运行层案件'), false);
  const verified = await verifySelectedLogBackup({ filePath, password });
  assert.equal(verified.logs[0].versions[0].content, '  固定快照正文\r\n');
  const secondPlan = await createLogBackupPlan(input);
  let reused = await startLogBackup({ ...input, planId: secondPlan.planId, operationId: 'runtime-backup-2', password });
  for (let count = 0; count < 200 && !['verified', 'failed'].includes(reused.state); count += 1) {
    await new Promise(resolve => setTimeout(resolve, 25));
    reused = (await getLogBackupJob(reused.jobId))!;
  }
  assert.equal(reused.state, 'verified');
  assert.equal((reused as any).backupId, (job as any).backupId);
  assert.equal((reused as any).result.reused, true);

  updateCaseLog(caseId, logId, {
    content: '验包后误改的第二版', expectedRevision: 1, operationId: 'runtime-after-backup-edit'
  });
  resetVerifiedRestoreSourcesForTest();
  assert.equal(listVerifiedBackupSources()[0].requiresReverify, true);
  await assert.rejects(createLogRestorePreview(getDb(), {
    caseId, logId, sourceRevision: 1, expectedRevision: 2, backupId: (job as any).backupId
  }), /重新输入独立凭据/);
  await verifySelectedLogBackup({ filePath, password });
  const preview = await createLogRestorePreview(getDb(), {
    caseId, logId, sourceRevision: 1, expectedRevision: 2, backupId: (job as any).backupId
  });
  assert.equal(preview.backupId, (job as any).backupId);
  const restored = await restoreLogVersion(getDb(), {
    previewId: preview.previewId, operationId: 'runtime-backup-restore', sourceRevision: 1,
    expectedRevision: 2, reason: '从已验包来源恢复合成误改'
  });
  assert.equal(restored.revision, 3);
  assert.equal(listLocalLogVersions(getDb(), caseId, logId)[0].content, '  固定快照正文\r\n');
});

test('客户版固定计划导出同号复用 Word/JPG，不重复生成', async () => {
  const plan = await createClientExportPlan({ caseId, scope: 'private', destinationId: 'runtime-client' });
  const renderer = async ({ outputPath }: { outputPath: string }) => {
    fs.writeFileSync(outputPath, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
  };
  const confirmedEntries = (plan.entries || []).map((entry) => ({ logId: entry.logId, included: true, clientContent: entry.content }));
  const first = await executeClientExport({ caseId, planId: plan.planId, operationId: 'runtime-client-export', confirmedManifestDigest: plan.manifestDigest, confirmedEntries, timelineRenderer: renderer });
  const second = await executeClientExport({ caseId, planId: plan.planId, operationId: 'runtime-client-export', confirmedManifestDigest: plan.manifestDigest, confirmedEntries, timelineRenderer: renderer });
  assert.equal(second.wordDocument.id, first.wordDocument.id);
  assert.equal(second.timelineDocument?.id, first.timelineDocument?.id);
  const target = path.join(rootPath, WORK_LOG_EXPORT_FOLDER);
  assert.equal(fs.readdirSync(target).filter(name => name.endsWith('.docx')).length, 1);
  assert.equal(fs.readdirSync(target).filter(name => name.endsWith('.jpg')).length, 1);
});

test('既有日志先独立备份再建立当前行基线，随后条件编辑追加新版', () => {
  const oldId = randomUUID();
  getDb().prepare(`INSERT INTO case_logs(id,case_id,case_name,log_date,content,source,operation_id,author_id,author_name,created_at)
    VALUES (?,?,?,?,?,'manual',?,?,?,?)`)
    .run(oldId, caseId, '合成运行层案件', '2026-12-20', '旧行原文', 'legacy-old-row', lawyerId, '合成律师', new Date().toISOString());
  const baseline = establishLocalLogBaseline(caseId, oldId);
  assert.equal(baseline.versions.length, 1);
  assert.equal(fs.existsSync(baseline.backupPath!), true);
  assert.match(baseline.versions[0].reason || '', /此前历史不存在/);
  updateCaseLog(caseId, oldId, {
    date: '2026-12-21', content: '  旧行新版\r\n', expectedRevision: 1, operationId: 'legacy-first-edit'
  });
  const versions = listLocalLogVersions(getDb(), caseId, oldId);
  assert.equal(versions.length, 2);
  assert.equal(versions[0].content, '  旧行新版\r\n');
});
