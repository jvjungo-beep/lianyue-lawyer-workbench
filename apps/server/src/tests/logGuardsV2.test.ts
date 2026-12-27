import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Fastify from 'fastify';
import { randomUUID } from 'node:crypto';

const sandbox = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'worklog-v2-guards-'));
process.env.CASE_STORAGE_ROOT = path.join(sandbox, 'private-db');
process.env.TEAM_COLLAB_DATA_ROOT = path.join(sandbox, 'private-collab');
process.env.TEAM_TODO_DATA_ROOT = path.join(sandbox, 'private-team-config');
process.env.COLLAB_MODE = 'local';
const { runtimeConfig } = await import('../config.js');
const app = Fastify();
const { registerTeamCollabRoutes } = await import('../routes/teamCollab.js');
registerTeamCollabRoutes(app);

const { closeDb, getDb, saveCaseRow } = await import('../db.js');
const { bindCaseIdentity } = await import('../caseIdentity.js');
const {
  bindWorkLogProfileFromCentral, syncWorkLogProfileV2
} = await import('../modules/teamCollab/logSyncV2.js');
const { upsertCaseLinkV2, listOutboxV2, createWorkbenchV2Preview, consumeWorkbenchV2Preview } = await import('../modules/teamCollab/logLocalStoreV2.js');
const { getProfileKey } = await import('../modules/teamCollab/logProfiles.js');
const {
  enqueueWorkLogCreateV2, enqueueWorkLogUpdateV2, reconcileWorkLogOperationV2
} = await import('../modules/teamCollab/logOutboxV2.js');
const {
  createLogRestorePreview, confirmLogRestore
} = await import('../modules/teamCollab/logRestoreService.js');
const { confirmLogDeletion } = await import('../modules/teamCollab/logDeleteService.js');
const {
  executeClientExport, retryClientExportTimeline, createV2ClientExportPlan, assertV2ExportDestinationSafe,
  retryV2ClientExportTimeline
} = await import('../modules/teamCollab/clientExportService.js');
const { startLogBackup } = await import('../modules/teamCollab/logBackupRuntime.js');
const { withAgentApproval, registerAgentExecutor, AgentApprovalError } = await import('../agentApprovals.js');
const { WorkLogV2Simulator } = await import('./helpers/workLogV2Simulator.js');
const { removeTempDir } = await import('./helpers/winCompat.js');

let sequence = 0;
before(() => { closeDb(); });
after(async () => {
  await app.close();
  closeDb();
  await removeTempDir(sandbox);
});

async function freshDb() {
  closeDb();
  const root = path.join(sandbox, `db-${++sequence}`);
  runtimeConfig.caseStorageRoot = path.join(root, 'private-db');
  process.env.TEAM_COLLAB_DATA_ROOT = path.join(root, 'private-collab');
  return getDb();
}

function addLocalCase(caseId: string, rootPath?: string, portableCaseId?: string) {
  const root = rootPath ?? path.join(sandbox, 'case-roots', caseId);
  fs.mkdirSync(root, { recursive: true });
  saveCaseRow({
    caseId, caseName: `守卫测试案-${caseId}`, caseNumber: '（2026）守卫1号', court: '', causeOfAction: '',
    stage: '一审', ourPosition: 'plaintiff', ourParties: [], opponentParties: [], thirdParties: [],
    templateKey: 'civil_first', autoArchiveThreshold: 0.85, updatedAt: ''
  }, root, true);
  if (portableCaseId) bindCaseIdentity(caseId, portableCaseId);
  return root;
}

async function bindSynced(db: ReturnType<typeof getDb>, sim: InstanceType<typeof WorkLogV2Simulator>, deviceId: string) {
  const token = sim.addDevice(deviceId);
  const bound = await bindWorkLogProfileFromCentral(db, {
    baseUrl: sim.url, workspaceId: sim.workspaceId, token, deviceId
  });
  await syncWorkLogProfileV2(db, bound.profile.profileId);
  return bound;
}

test('P1-2/P1-3 仅有 log_case_links_v2 映射时旧写/恢复/删除确认/导出执行/备份启动/Agent 批量删除均被 V2 守卫拒绝', async () => {
  const db = await freshDb();
  const caseId = `link-only-${randomUUID().slice(0, 6)}`;
  addLocalCase(caseId); // 故意不写 case_identity_bindings，只有 V2 mapping
  const sim = new WorkLogV2Simulator({ serverInstanceId: 'guards-sim-p13' });
  sim.seedLog({ portableCaseId: 'guard-portable', logId: 'guard-log-1', content: 'V2 接管日志正文' });
  await sim.start();
  try {
    const bound = await bindSynced(db, sim, 'guards-device');
    const profileId = bound.profile.profileId;
    upsertCaseLinkV2(db, { profileId, localCaseId: caseId, portableCaseId: 'guard-portable', confirmed: true });
    // 映射写入后确保案件接管权威已写入（sync 时该 portableCase 已写入 case_log_authority_v2）。

    const oldCreate = await app.inject({
      method: 'POST', url: `/api/cases/${caseId}/logs`,
      headers: { 'x-litigation-direct-user': '1' },
      payload: { date: '2026-12-24', content: '旧入口尝试', operationId: `old-${randomUUID()}` }
    });
    assert.equal(oldCreate.statusCode, 426, oldCreate.body);
    assert.equal(oldCreate.json().code, 'CLIENT_UPGRADE_REQUIRED');
    const oldPatch = await app.inject({
      method: 'PATCH', url: `/api/cases/${caseId}/logs/guard-log-1`,
      headers: { 'x-litigation-direct-user': '1' },
      payload: { content: '旧入口修改', operationId: `old-p-${randomUUID()}`, expectedRevision: 1 }
    });
    assert.equal(oldPatch.statusCode, 426, oldPatch.body);
    const oldDelete = await app.inject({
      method: 'DELETE', url: `/api/cases/${caseId}/logs/guard-log-1`,
      headers: { 'x-litigation-direct-user': '1' },
      payload: { operationId: `old-d-${randomUUID()}`, expectedRevision: 1 }
    });
    assert.equal(oldDelete.statusCode, 426, oldDelete.body);

    await assert.rejects(
      () => createLogRestorePreview(db, { caseId, logId: 'guard-log-1', sourceRevision: 1, expectedRevision: 1 }),
      (error: any) => error.code === 'CLIENT_UPGRADE_REQUIRED' && error.statusCode === 426
    );
    await assert.rejects(
      () => confirmLogDeletion(db, { caseId, logId: 'guard-log-1', expectedRevision: 1, operationId: `del-${randomUUID()}`, reason: '旧删除确认', userConfirmed: true }),
      (error: any) => error.code === 'CLIENT_UPGRADE_REQUIRED'
    );

    // 手工构造旧恢复预览单据，确认阶段同样必须拦截。
    const previewId = randomUUID();
    const expired = new Date(Date.now() + 10 * 60_000).toISOString();
    db.prepare(`INSERT INTO collab_jobs(job_id,operation_id,owner_key,kind,plan_json,request_fingerprint,state,created_at,updated_at)
      VALUES (?,?,?,?,?,?, 'verified',?,?)`).run(
      previewId, `preview:${previewId}`, 'local:test', 'log-restore-preview',
      JSON.stringify({
        preview: {
          previewId, scope: 'private', caseId, logId: 'guard-log-1', sourceRevision: 1,
          sourceDigest: 'a'.repeat(64), expectedRevision: 2, currentDeleted: false, expiresAt: expired
        },
        ownerKey: 'local:test'
      }), 'f'.repeat(64), new Date().toISOString(), new Date().toISOString()
    );
    await assert.rejects(
      () => confirmLogRestore(db, { previewId, operationId: `confirm-${randomUUID()}`, reason: '旧恢复确认', userConfirmed: true }),
      (error: any) => error.code === 'CLIENT_UPGRADE_REQUIRED'
    );

    await assert.rejects(
      () => executeClientExport({ caseId, planId: 'missing-plan', operationId: 'op', confirmedManifestDigest: 'a'.repeat(64) }),
      (error: any) => error.code === 'V2_AGENT_DISABLED'
    );
    await assert.rejects(
      () => retryClientExportTimeline({ caseId, planId: 'missing-plan', operationId: 'op' }),
      (error: any) => error.code === 'V2_AGENT_DISABLED'
    );

    // 旧备份启动入口：即使存在旧计划也必须因 V2 接管拒绝。
    const legacyPlanId = randomUUID();
    db.prepare(`INSERT INTO collab_jobs(job_id,operation_id,owner_key,kind,plan_json,request_fingerprint,state,created_at,updated_at)
      VALUES (?,?,?,?,?,?, 'verified',?,?)`).run(
      legacyPlanId, `plan:${legacyPlanId}`, 'local:test', 'log-backup-plan',
      JSON.stringify({
        planId: legacyPlanId, source: 'private', subjectId: 'local:test',
        scope: { caseIds: [caseId], unassignedLogIds: [] }, centralScope: { caseIds: [caseId], unassignedLogIds: [] },
        destinationId: 'legacy-dest', destinationDirectory: path.join(sandbox, 'backups'),
        snapshotDigest: 'pending', expiresAt: expired
      }), 'f'.repeat(64), new Date().toISOString(), new Date().toISOString()
    );
    await assert.rejects(
      () => startLogBackup({
        operationId: `backup-${randomUUID()}`, planId: legacyPlanId, scope: 'private',
        caseIds: [caseId], destinationId: 'legacy-dest', password: 'synthetic-password-123'
      }),
      (error: any) => error.code === 'V2_AGENT_DISABLED' || error.code === 'CLIENT_UPGRADE_REQUIRED'
    );

    // Agent 批量删除审批在创建前即被拒绝（只有 V2 mapping，无案件身份绑定）。
    registerAgentExecutor('delete_case_todos_logs', () => ({ ok: true }));
    registerAgentExecutor('delete_case_log', () => ({ ok: true }));
    await assert.rejects(
      () => withAgentApproval({
        tool: 'delete_case_todos_logs', sessionKind: 'mcp', sessionKey: caseId,
        args: { caseId, deadlineIds: [], logIds: ['guard-log-1'] }
      }),
      (error: any) => error instanceof AgentApprovalError && error.code === 'APPROVAL_REJECTED'
    );
    await assert.rejects(
      () => withAgentApproval({
        tool: 'delete_case_log', sessionKind: 'mcp', sessionKey: caseId,
        args: { caseId, logId: 'guard-log-1' }
      }),
      (error: any) => error instanceof AgentApprovalError && error.code === 'APPROVAL_REJECTED'
    );
  } finally { await sim.stop(); }
});

test('P1-5 本机回查权威 not_found 必须核对 epoch 与 serverInstanceId，错代次不再置 not_found 或重发', async () => {
  const db = await freshDb();
  const sim = new WorkLogV2Simulator({ serverInstanceId: 'guards-sim-p15' });
  await sim.start();
  try {
    const bound = await bindSynced(db, sim, 'epoch-device');
    const profileId = bound.profile.profileId;
    const operationId = `epoch-op-${randomUUID()}`;
    sim.dropNextWriteBeforeApply = true;
    const first = await enqueueWorkLogCreateV2(db, profileId, {
      portableCaseId: 'sim-case-jia', logDate: '2026-12-24', content: 'P1-5 正文', operationId, logId: 'epoch-log'
    });
    assert.equal(first.state, 'unknown');
    sim.operationOverride.set(operationId, {
      status: 'not_found', operationId, authoritative: true, ledger: 'complete',
      memberUuid: sim.memberUuid, epoch: sim.epoch + 1, serverInstanceId: sim.serverInstanceId
    });
    const postsBefore = sim.requests.filter((req) => req.method === 'POST' && req.path.endsWith('/logs')).length;
    const reconciled = await reconcileWorkLogOperationV2(db, profileId, operationId, { resend: true });
    assert.equal(reconciled.state, 'unknown');
    assert.equal(reconciled.errorCode, 'EPOCH_MISMATCH_NO_AUTO_RESEND');
    assert.equal(sim.requests.filter((req) => req.method === 'POST' && req.path.endsWith('/logs')).length, postsBefore,
      '代次不匹配不得据 not_found 重发');
    assert.equal(sim.getLogs().length, 0);
  } finally { await sim.stop(); }
});

test('P1-8 冲突时保存中央 409 current 加密快照（logDate -> date 归一化来源）', async () => {
  const db = await freshDb();
  const sim = new WorkLogV2Simulator({ serverInstanceId: 'guards-sim-p18' });
  sim.seedLog({ portableCaseId: 'sim-case-jia', logId: 'conflict-log', content: 'v1 初始正文' });
  await sim.start();
  try {
    const bound = await bindSynced(db, sim, 'conflict-device');
    const profileId = bound.profile.profileId;
    // 模拟另一设备先改为 v2。
    await enqueueWorkLogUpdateV2(db, profileId, {
      logId: 'conflict-log', expectedRevision: 1, content: '中央最新正文-v2', operationId: `other-${randomUUID()}`
    });
    const staleOp = `stale-conflict-${randomUUID()}`;
    const conflict = await enqueueWorkLogUpdateV2(db, profileId, {
      logId: 'conflict-log', expectedRevision: 1, content: '本机旧稿正文', operationId: staleOp
    });
    assert.equal(conflict.state, 'conflict');
    assert.equal(conflict.errorCode, 'REVISION_CONFLICT');
    const conflictCurrent = conflict.conflictCurrent as Record<string, unknown> | undefined;
    assert.ok(conflictCurrent, '冲突记录必须保留中央 409 details.current');
    assert.equal(conflictCurrent!.content, '中央最新正文-v2');
    assert.equal(Number(conflictCurrent!.revision), 2);
    assert.equal(conflictCurrent!.logDate, '2026-12-24');
    const key = getProfileKey(profileId);
    const stored = listOutboxV2(db, key, profileId).find((item) => item.operationId === staleOp)!;
    assert.equal((stored.conflictCurrent as Record<string, unknown>).logDate, '2026-12-24');
    // 本机加密存储：SQLite 不得含冲突正文明文。
    const raw = db.prepare('SELECT conflict_ciphertext FROM log_outbox_v2 WHERE profile_id=? AND operation_id=?')
      .get(profileId, staleOp) as { conflict_ciphertext: string };
    assert.equal(raw.conflict_ciphertext.includes('中央最新正文-v2'), false);
  } finally { await sim.stop(); }
});

test('P2-3 V2 导出目的地若位于坚果云同步根必须拒绝（含预览阶段）', async () => {
  assert.throws(
    () => assertV2ExportDestinationSafe(path.join(sandbox, 'Nutstore Files', 'sync-case')),
    (error: any) => error.code === 'EXPORT_DESTINATION_SYNCED_CONFLICT'
  );
  assert.doesNotThrow(() => assertV2ExportDestinationSafe(path.join(sandbox, 'normal-local-case')));
  const db = await freshDb();
  const caseId = `nutstore-case-${randomUUID().slice(0, 6)}`;
  const nutstoreRoot = path.join(sandbox, 'Nutstore Files', 'case-root');
  addLocalCase(caseId, nutstoreRoot);
  const sim = new WorkLogV2Simulator({ serverInstanceId: 'guards-sim-p23' });
  sim.seedLog({ portableCaseId: 'nutstore-portable', logId: 'nutstore-log', content: '对客正文', clientVisible: true });
  await sim.start();
  try {
    const bound = await bindSynced(db, sim, 'nutstore-device');
    upsertCaseLinkV2(db, { profileId: bound.profile.profileId, localCaseId: caseId, portableCaseId: 'nutstore-portable', confirmed: true });
    await assert.rejects(
      () => createV2ClientExportPlan({
        profileId: bound.profile.profileId, caseId, destinationId: `case-client-report:${caseId}`
      }),
      (error: any) => error.code === 'EXPORT_DESTINATION_SYNCED_CONFLICT'
    );
    // P2-A：已落库的 V2 计划在补图（retryV2ClientExportTimeline）路径同样必须拒绝坚果云落点。
    const planId = randomUUID();
    const now = new Date().toISOString();
    const expiresAt = new Date(Date.now() + 10 * 60_000).toISOString();
    db.prepare(`INSERT INTO collab_jobs(job_id,operation_id,owner_key,kind,plan_json,request_fingerprint,state,created_at,updated_at)
      VALUES (?,?,?,?,?,?, 'verified',?,?)`).run(
      planId, `plan-v2:${planId}`, `v2:${bound.profile.profileId}`, 'client-export-plan-v2',
      JSON.stringify({
        planId, profileId: bound.profile.profileId, caseId, portableCaseId: 'nutstore-portable',
        caseName: '坚果云导出案', caseNumber: '', rootPath: nutstoreRoot,
        realRootPath: fs.realpathSync.native(nutstoreRoot), destinationId: `case-client-report:${caseId}`,
        logs: [], capturedAt: now, expiresAt, snapshotId: 's', watermark: 1,
        snapshotManifestDigest: 'a'.repeat(64), manifestDigest: 'a'.repeat(64)
      }), 'f'.repeat(64), now, now
    );
    await assert.rejects(
      () => retryV2ClientExportTimeline({
        profileId: bound.profile.profileId, caseId, planId, operationId: `retry-${randomUUID()}`
      }),
      (error: any) => error.code === 'EXPORT_DESTINATION_SYNCED_CONFLICT'
    );
  } finally { await sim.stop(); }
});

test('P1-B 高危动作预览凭证绑定桌面启动会话，其他会话无法消费代签删除/恢复/吊销', async () => {
  const db = await freshDb();
  const issued = createWorkbenchV2Preview(db, {
    profileId: 'profile-session-a', action: 'delete_log', targetId: 'log-1', expectedRevision: 1,
    payload: { logId: 'log-1', expectedRevision: 1 }, sessionId: 'desktop-session-a-01234567890123456789'
  });
  assert.throws(
    () => consumeWorkbenchV2Preview(db, {
      profileId: 'profile-session-a', previewToken: issued.previewToken,
      action: 'delete_log', targetId: 'log-1', expectedRevision: 1,
      sessionId: 'other-session-b-01234567890123456789'
    }),
    (error: any) => error.code === 'PREVIEW_SESSION_MISMATCH' && error.statusCode === 403
  );
  assert.throws(
    () => consumeWorkbenchV2Preview(db, {
      profileId: 'profile-session-a', previewToken: issued.previewToken,
      action: 'delete_log', targetId: 'log-1', expectedRevision: 1
    }),
    (error: any) => error.code === 'PREVIEW_SESSION_MISMATCH'
  );
  const payload = consumeWorkbenchV2Preview(db, {
    profileId: 'profile-session-a', previewToken: issued.previewToken,
    action: 'delete_log', targetId: 'log-1', expectedRevision: 1,
    sessionId: 'desktop-session-a-01234567890123456789'
  });
  assert.equal(payload.logId, 'log-1');
});
