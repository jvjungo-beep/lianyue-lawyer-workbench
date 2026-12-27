import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { removeTempDir } from './helpers/winCompat.js';

const rawSandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-backup-r10-'));
const sandbox = fs.realpathSync.native(rawSandbox);
process.env.COLLAB_MODE = 'local';
process.env.CASE_STORAGE_ROOT = path.join(sandbox, 'private-db');
process.env.TEAM_COLLAB_DATA_ROOT = path.join(sandbox, 'private-config');
process.env.TEAM_COLLAB_BACKUP_ROOT = path.join(sandbox, 'private-backups');

const { runtimeConfig } = await import('../config.js');
const { getDb, closeDb, saveCaseRow, listDocuments } = await import('../db.js');
const { createApp } = await import('../index.js');
const { createLawyer } = await import('../lawyerService.js');
const { addCaseLog, updateCaseLog } = await import('../caseLogService.js');
const {
  createLogBackupPlan,
  getLogBackupJob,
  startLogBackup,
  listVerifiedBackupSources,
  getLogBackupInventory,
  selectLogBackup,
  verifyLogBackupWithSelection,
  resetBackupSelectionsForTest
} = await import('../modules/teamCollab/logBackupRuntime.js');
const { listLocalLogVersions } = await import('../modules/teamCollab/localLogVersions.js');
const { LogBackupError } = await import('../modules/teamCollab/logBackup.js');

const caseId = 'r10-case';
const rootPath = path.join(sandbox, 'case-root');
let lawyerId = '';
let logId = '';
let app: Awaited<ReturnType<typeof createApp>>;

before(async () => {
  fs.mkdirSync(rootPath, { recursive: true });
  saveCaseRow({
    caseId, caseName: 'R10合成案件', caseNumber: 'SYN-R10-1', court: '', causeOfAction: '',
    stage: '一审', ourPosition: 'plaintiff', ourParties: [], opponentParties: [], thirdParties: [],
    templateKey: 'civil_first', autoArchiveThreshold: 0.85, updatedAt: ''
  }, rootPath, true);
  lawyerId = createLawyer({ name: 'R10合成律师', phone: '', title: '律师', isDefault: true }).id;
  logId = addCaseLog(caseId, {
    date: '2026-12-24', content: 'R10状态A正文', operationId: 'r10-create', authorId: lawyerId
  }).id;
  app = await createApp();
});

after(async () => {
  await app?.close();
  closeDb();
  await removeTempDir(sandbox);
});

async function runBackup(operationId: string, password: string, destinationId = 'r10-dest') {
  const plan = await createLogBackupPlan({ scope: 'private', caseIds: [caseId], destinationId });
  let job = await startLogBackup({ operationId, planId: plan.planId, scope: 'private', caseIds: [caseId], destinationId, password });
  for (let i = 0; i < 300 && !['verified', 'failed'].includes(job.state); i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    job = (await getLogBackupJob(job.jobId))!;
  }
  assert.equal(job.state, 'verified', (job as { error?: string }).error || 'backup failed');
  return job as unknown as {
    backupId: string;
    result: { backupId: string; filePath: string; originalGeneratedAt: string; verifiedAt: string; reused: boolean };
  };
}

test('R10a A/A/B/C 只留三份：复用 A 不改创建时间，B/C 与独有 A 受保护，只读盘点可解释且无删除', async () => {
  const password = 'synthetic-r10-password-123';
  const firstA = await runBackup('r10-a1', password);
  const secondA = await runBackup('r10-a2', password);
  assert.equal(secondA.backupId, firstA.backupId);
  assert.equal(secondA.result.reused, true);
  assert.equal(secondA.result.originalGeneratedAt, firstA.result.originalGeneratedAt, '复用不得改变原创建时间');

  updateCaseLog(caseId, logId, { content: 'R10状态B正文', expectedRevision: 1, operationId: 'r10-edit-b' });
  const backupB = await runBackup('r10-b', password);
  updateCaseLog(caseId, logId, { content: 'R10状态C正文', expectedRevision: 2, operationId: 'r10-edit-c' });
  const backupC = await runBackup('r10-c', password);
  assert.notEqual(backupB.backupId, firstA.backupId);
  assert.notEqual(backupC.backupId, backupB.backupId);
  assert.equal(fs.readdirSync(path.join(sandbox, 'private-backups')).filter((name) => name.endsWith('.lhb')).length, 3, 'A/A/B/C 只保留三份成品');

  const inventory = await getLogBackupInventory();
  assert.equal(inventory.totalFiles, 3);
  assert.equal(inventory.cleanupExecution, 'disabled');
  assert.equal(inventory.estimatedReleasableBytes, 0);
  const fileA = inventory.files.find((file) => file.backupId === firstA.backupId)!;
  const fileB = inventory.files.find((file) => file.backupId === backupB.backupId)!;
  const fileC = inventory.files.find((file) => file.backupId === backupC.backupId)!;
  assert.ok(fileA && fileB && fileC);
  assert.equal(fileA.createdAt, firstA.result.originalGeneratedAt, '盘点保留 A 的原创建时间');
  assert.equal(fileA.reusedCount, 1);
  assert.equal(fileA.protected, true);
  assert.equal(fileB.protected, true);
  assert.equal(fileC.protected, true);
  assert.ok(fileB.protectionReasons.some((reason) => reason.includes('最近两个')));
  assert.ok(fileC.protectionReasons.some((reason) => reason.includes('最近两个')));
  assert.ok(fileA.protectionReasons.some((reason) => reason.includes('独有历史版本')));
  assert.equal(fileA.status, 'available');
  assert.equal(fileA.contentRangeKnown, true);
  assert.equal(fileA.contentRange?.versionCount, 1);
  assert.equal(inventory.warnings.length, 0);
});

test('R10b 选包一次性绑定并提供四类验包结论；错口令、旧选包、篡改/过期、只传路径均不改库', async (t) => {
  const password = 'synthetic-r10-password-123';
  const firstList = await selectLogBackup({ listOnly: true });
  assert.equal(firstList.systemPickerAvailable, false);
  assert.equal(firstList.candidates.length >= 3, true);
  const candidate = firstList.candidates[0];
  const selected = await selectLogBackup({ candidateId: candidate.candidateId });
  assert.ok(selected.selection);
  assert.equal(selected.selection.fileName, candidate.fileName);
  assert.equal(selected.selection.sha256.length, 64);
  assert.equal(selected.selection.subjectId, 'local:default');

  const versionsBefore = listLocalLogVersions(getDb(), caseId, logId).length;
  const docsBefore = listDocuments(caseId).length;
  // 错口令：选包已一次性消费，不写任何业务库。
  await assert.rejects(
    () => verifyLogBackupWithSelection({ selectionId: selected.selection!.selectionId, password: 'wrong-password-value' }),
    (error: unknown) => error instanceof LogBackupError && /口令|解密|验证|凭据|错误|失败/i.test(error.message)
  );
  assert.equal(listLocalLogVersions(getDb(), caseId, logId).length, versionsBefore);
  assert.equal(listDocuments(caseId).length, docsBefore);

  // 同一 selectionId 重放：已消费/过期拒绝。
  await assert.rejects(
    () => verifyLogBackupWithSelection({ selectionId: selected.selection!.selectionId, password }),
    (error: unknown) => error instanceof LogBackupError && error.code === 'BACKUP_SELECTION_EXPIRED'
  );

  // 正常选包验证：区分完整性、来源、版本、可恢复性。
  const selected2 = await selectLogBackup({ candidateId: (await selectLogBackup({ listOnly: true })).candidates[0].candidateId });
  const verified = await verifyLogBackupWithSelection({ selectionId: selected2.selection!.selectionId, password });
  assert.equal(verified.verificationParts.integrity.ok, true);
  assert.equal(verified.verificationParts.source.ok, true);
  assert.equal(verified.verificationParts.versions.ok, true);
  assert.equal(verified.verificationParts.recoverability.ok, true);
  assert.equal(verified.verificationParts.recoverability.requiresOriginalDatabase, true);
  assert.match(verified.verificationParts.recoverability.message, /仍需恢复原库或重新连接团队/);
  assert.equal(listLocalLogVersions(getDb(), caseId, logId).length, versionsBefore, '验包只读，不写业务版本');

  // 旧验包记录可重新选择验证。
  const source = listVerifiedBackupSources()[0];
  assert.ok(source);
  const reselected = await selectLogBackup({ sourceBackupId: source.backupId });
  assert.ok(reselected.selection);
  const reverified = await verifyLogBackupWithSelection({ selectionId: reselected.selection!.selectionId, password });
  assert.equal(reverified.backupId, source.backupId);

  // 选包后文件被替换/篡改：先复核真实路径、大小与摘要，零写入。
  resetBackupSelectionsForTest();
  const tamperSelection = await selectLogBackup({ candidateId: (await selectLogBackup({ listOnly: true })).candidates[0].candidateId });
  const targetPath = path.join(sandbox, 'private-backups', tamperSelection.selection!.fileName);
  fs.appendFileSync(targetPath, Buffer.from('tampered'));
  await assert.rejects(
    () => verifyLogBackupWithSelection({ selectionId: tamperSelection.selection!.selectionId, password }),
    (error: unknown) => error instanceof LogBackupError && error.code === 'BACKUP_SELECTION_CHANGED'
  );
  fs.writeFileSync(targetPath, fs.readFileSync(targetPath).subarray(0, fs.statSync(targetPath).size - 7));
  assert.equal(listLocalLogVersions(getDb(), caseId, logId).length, versionsBefore);

  // 过期 selectionId 拒绝（模拟时钟前进超过 5 分钟）。
  const expirySelection = await selectLogBackup({ candidateId: (await selectLogBackup({ listOnly: true })).candidates[0].candidateId });
  const realNow = Date.now.bind(Date);
  t.mock.method(Date, 'now', () => realNow() + 6 * 60_000);
  await assert.rejects(
    () => verifyLogBackupWithSelection({ selectionId: expirySelection.selection!.selectionId, password }),
    (error: unknown) => error instanceof LogBackupError && error.code === 'BACKUP_SELECTION_EXPIRED'
  );
  t.mock.restoreAll();
  assert.equal(listLocalLogVersions(getDb(), caseId, logId).length, versionsBefore);

  // HTTP：只传路径和布尔值拒绝；手填路径选包拒绝。
  const headers = { 'X-Litigation-Workbench': '1', 'X-Litigation-Direct-User': '1', 'content-type': 'application/json' };
  const rawVerify = await app.inject({
    method: 'POST', url: '/api/team-collab/log-backups/verify', headers,
    payload: JSON.stringify({ filePath: targetPath, password, approved: true })
  });
  assert.equal(rawVerify.statusCode, 400, rawVerify.body);
  assert.equal(rawVerify.json().code, 'BACKUP_SELECTION_REQUIRED');
  const rawSelect = await app.inject({
    method: 'POST', url: '/api/team-collab/log-backups/select', headers,
    payload: JSON.stringify({ filePath: targetPath })
  });
  assert.equal(rawSelect.statusCode, 400, rawSelect.body);
  assert.equal(rawSelect.json().code, 'BACKUP_SELECTION_REQUIRED');
});


test('M2.4 V2 个人空间备份：权限/洁净清单门禁、固定快照预览不含凭据草稿未决，旧备份入口封闭', async () => {
  const { WorkLogV2Simulator } = await import('./helpers/workLogV2Simulator.js');
  const {
    bindWorkLogProfileFromCentral, syncWorkLogProfileV2
  } = await import('../modules/teamCollab/logSyncV2.js');
  const {
    upsertCaseLinkV2, saveDraftV2
  } = await import('../modules/teamCollab/logLocalStoreV2.js');
  const { getProfileKey } = await import('../modules/teamCollab/logProfiles.js');
  const { enqueueWorkLogUpdateV2 } = await import('../modules/teamCollab/logOutboxV2.js');
  const {
    assertV2BackupEligible, assertV2BackupManifestClean, v2BackupPackageHeader
  } = await import('../modules/teamCollab/logBackup.js');
  const { createV2LogBackupPlan } = await import('../modules/teamCollab/logBackupRuntime.js');

  assert.throws(
    () => assertV2BackupEligible({
      privileges: { read: true, history: true, view_deleted: true, log_backup: false },
      logs: [{ logId: 'log-1' }]
    }),
    (error: any) => error instanceof LogBackupError && error.code === 'BACKUP_POLICY_DENIED' && error.statusCode === 403
  );
  assert.deepEqual(assertV2BackupEligible({
    privileges: { read: true, history: true, view_deleted: true, log_backup: true },
    logs: [{ logId: 'log-1', clientVisible: false, deleted: false }]
  }), [{ logId: 'log-1', clientVisible: false, deleted: false }]);
  assert.throws(
    () => assertV2BackupManifestClean({ logs: [], drafts: [{ content: 'x' }] }),
    (error: any) => error instanceof LogBackupError && error.code === 'BACKUP_MANIFEST_UNSAFE'
  );
  assert.throws(
    () => assertV2BackupManifestClean({ logs: [{ logId: 'log-1', outbox: {} }] }),
    (error: any) => error instanceof LogBackupError && error.code === 'BACKUP_MANIFEST_UNSAFE'
  );
  assert.doesNotThrow(() => assertV2BackupManifestClean({ logs: [{ logId: 'log-1' }] }));
  assert.equal(v2BackupPackageHeader({
    workspaceId: 'ws', serverInstanceId: 'inst', profileId: 'p', spaceKind: 'personal',
    audience: 'personal', policyDigest: 'a'.repeat(64), manifestDigest: 'b'.repeat(64)
  }).formatVersion, 2);

  const sim = new WorkLogV2Simulator({ serverInstanceId: 'backup-sim' });
  const seeded = sim.seedLog({
    portableCaseId: 'sim-backup-case', logId: 'backup-log-1', logDate: '2026-12-24',
    content: 'V2 备份合成正文-v1', clientVisible: false
  });
  await sim.start();
  try {
    const token = sim.addDevice('backup-device');
    const bound = await bindWorkLogProfileFromCentral(getDb(), {
      baseUrl: sim.url, workspaceId: sim.workspaceId, token, deviceId: 'backup-device'
    });
    const profileId = bound.profile.profileId;
    await syncWorkLogProfileV2(getDb(), profileId);
    upsertCaseLinkV2(getDb(), { profileId, localCaseId: caseId, portableCaseId: 'sim-backup-case', confirmed: true });
    await enqueueWorkLogUpdateV2(getDb(), profileId, {
      logId: 'backup-log-1', expectedRevision: 1, content: 'V2 备份合成正文-v2', operationId: 'backup-edit-1'
    });
    await syncWorkLogProfileV2(getDb(), profileId);
    const key = getProfileKey(profileId);
    const draftMarker = 'V2备份绝密草稿-不进包-B2';
    saveDraftV2(getDb(), key, {
      profileId, draftId: 'backup-draft-1', caseId, portableCaseId: 'sim-backup-case',
      date: '2026-12-24', content: draftMarker
    });

    sim.denyBackupSnapshot = true;
    await assert.rejects(
      () => createV2LogBackupPlan({ profileId, caseId, destinationId: 'v2-backup-dest' }),
      (error: any) => error.statusCode === 403
    );
    sim.denyBackupSnapshot = false;
    const preview = await createV2LogBackupPlan({ profileId, caseId, destinationId: 'v2-backup-dest' });
    assert.equal(preview.purpose, 'log_backup');
    assert.equal(preview.entryCount, 1);
    assert.equal(preview.versionCount, 2);
    assert.equal(preview.deletedCount, 0);
    assert.match(preview.manifestDigest, /^[a-f0-9]{64}$/);
    const planRow = getDb().prepare("SELECT plan_json FROM collab_jobs WHERE job_id=? AND kind='log-backup-plan-v2'")
      .get(preview.planId) as { plan_json: string };
    const planText = planRow.plan_json;
    assert.equal(planText.includes(draftMarker), false, '备份计划不得包含草稿正文');
    assert.equal(planText.includes(token), false, '备份计划不得包含设备令牌');
    assert.equal(planText.includes('password'), false);
    const planJson = JSON.parse(planText) as { packageHeader?: { formatVersion?: number }; privileges?: string[] };
    assert.equal(planJson.packageHeader?.formatVersion, 2);
    assert.deepEqual(planJson.privileges, ['read', 'history', 'view_deleted', 'log_backup']);
    assert.equal(JSON.stringify(preview).includes(draftMarker), false);

    // 旧备份入口对已接管 V2 案件封闭，必须改走桌面端 V2 清单。
    await assert.rejects(
      () => createLogBackupPlan({ scope: 'private', caseIds: [caseId], destinationId: 'legacy-dest' }),
      (error: any) => error.code === 'V2_AGENT_DISABLED'
    );
    void seeded;
  } finally {
    await sim.stop();
  }
});
