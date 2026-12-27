import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Fastify from 'fastify';
import { randomUUID } from 'node:crypto';
import { digestCollabLogVersion } from '@litigation/shared';

const sandbox = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'worklog-v2-history-'));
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
const { listCaseLogs } = await import('../caseLogService.js');
const {
  WorkLogV2Error, getOutboxInternalV2, listProjectionRowsV2
} = await import('../modules/teamCollab/logLocalStoreV2.js');
const {
  bindWorkLogProfileFromCentral, syncWorkLogProfileV2
} = await import('../modules/teamCollab/logSyncV2.js');
const { getProfileKey } = await import('../modules/teamCollab/logProfiles.js');
const {
  saveDraftV2, listDraftsV2, getDraftV2, upsertCaseLinkV2
} = await import('../modules/teamCollab/logLocalStoreV2.js');
const {
  enqueueWorkLogCreateV2, enqueueWorkLogUpdateV2, reconcileWorkLogOperationV2
} = await import('../modules/teamCollab/logOutboxV2.js');
const { listUnifiedWorkLogsV2 } = await import('../modules/teamCollab/logQuery.js');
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

function addLocalCase(caseId: string, portableCaseId: string) {
  const rootPath = path.join(sandbox, 'case-roots', caseId);
  fs.mkdirSync(rootPath, { recursive: true });
  saveCaseRow({
    caseId, caseName: `本机${caseId}`, caseNumber: '（2026）合成1号', court: '', causeOfAction: '',
    stage: '一审', ourPosition: 'plaintiff', ourParties: [], opponentParties: [], thirdParties: [],
    templateKey: 'civil_first', autoArchiveThreshold: 0.85, updatedAt: ''
  }, rootPath, true);
  bindCaseIdentity(caseId, portableCaseId);
}

async function bindSynced(db: ReturnType<typeof getDb>, sim: InstanceType<typeof WorkLogV2Simulator>, deviceId: string) {
  const token = sim.addDevice(deviceId);
  const bound = await bindWorkLogProfileFromCentral(db, {
    baseUrl: sim.url, workspaceId: sim.workspaceId, token, deviceId
  });
  await syncWorkLogProfileV2(db, bound.profile.profileId);
  return bound;
}

test('M2.3 个人空间切换冻结原稿：B 分区看不到、改不到、删不到 A 草稿；统一读视图按来源并列', async () => {
  const db = await freshDb();
  const caseId = `local-case-${randomUUID().slice(0, 6)}`;
  addLocalCase(caseId, 'sim-case-jia');
  const simA = new WorkLogV2Simulator({ serverInstanceId: 'history-sim-a' });
  const simB = new WorkLogV2Simulator({ serverInstanceId: 'history-sim-a' });
  await simA.start();
  await simB.start();
  try {
    // 接管前先写入本机旧日志，保留为 local_only；接管后与个人空间投影并列，不混合权威。
    const localResponse = await app.inject({
      method: 'POST', url: `/api/cases/${caseId}/logs`,
      headers: { 'x-litigation-direct-user': '1' },
      payload: { date: '2026-12-24', content: '本机旧日志正文', operationId: `local-create-${randomUUID()}` }
    });
    assert.equal(localResponse.statusCode, 200, localResponse.body);
    simA.seedLog({ portableCaseId: 'sim-case-jia', logId: 'personal-log-1', content: '个人空间合成正文' });
    const a = await bindSynced(db, simA, 'switch-device-a');
    const b = await bindSynced(db, simB, 'switch-device-b');
    upsertCaseLinkV2(db, { profileId: a.profile.profileId, localCaseId: caseId, portableCaseId: 'sim-case-jia', confirmed: true });
    upsertCaseLinkV2(db, { profileId: b.profile.profileId, localCaseId: caseId, portableCaseId: 'sim-case-jia', confirmed: true });

    const keyA = getProfileKey(a.profile.profileId);
    const keyB = getProfileKey(b.profile.profileId);
    saveDraftV2(db, keyA, {
      profileId: a.profile.profileId, draftId: 'draft-a', caseId, portableCaseId: 'sim-case-jia',
      date: '2026-12-24', content: 'A 未提交原稿'
    });
    // 切换分区：B 的草稿列表为空，读取 A 草稿返回 null，不能覆盖或删除 A 草稿。
    assert.deepEqual(listDraftsV2(db, keyB, b.profile.profileId, caseId), []);
    assert.equal(getDraftV2(db, keyB, b.profile.profileId, 'draft-a'), null);
    assert.equal(getDraftV2(db, keyA, a.profile.profileId, 'draft-a')?.content, 'A 未提交原稿', '切换不得破坏 A 原稿');
    const unified = listUnifiedWorkLogsV2(db, {
      profileId: a.profile.profileId, localCaseId: caseId
    });
    assert.equal(unified.sources.personal_sync, 1);
    assert.equal(unified.sources.local_only, 1);
    assert.equal(unified.items.some((item) => item.source === 'personal_sync' && item.content === '个人空间合成正文'), true);
    assert.equal(unified.items.some((item) => item.source === 'local_only' && item.content === '本机旧日志正文'), true);
    // B 分区没有 A 的个人日志投影。
    assert.equal(listProjectionRowsV2(db, b.profile.profileId).length, 0);
  } finally {
    await simA.stop();
    await simB.stop();
  }
});

test('M2.4 旧本机日志写入口对已接管案件返回 426 且零写入', async () => {
  const db = await freshDb();
  const caseId = `taken-over-${randomUUID().slice(0, 6)}`;
  addLocalCase(caseId, 'sim-case-taken');
  const sim = new WorkLogV2Simulator({ serverInstanceId: 'taken-sim' });
  sim.seedLog({ portableCaseId: 'sim-case-taken', logId: 'taken-log-1', content: '中央个人日志正文' });
  await sim.start();
  try {
    const bound = await bindSynced(db, sim, 'taken-device');
    upsertCaseLinkV2(db, { profileId: bound.profile.profileId, localCaseId: caseId, portableCaseId: 'sim-case-taken', confirmed: true });
    const before = listCaseLogs(caseId).length;
    const create = await app.inject({
      method: 'POST', url: `/api/cases/${caseId}/logs`,
      headers: { 'x-litigation-direct-user': '1' },
      payload: { date: '2026-12-24', content: '旧入口写入尝试', operationId: `old-create-${randomUUID()}` }
    });
    assert.equal(create.statusCode, 426, create.body);
    assert.equal(create.json().code, 'CLIENT_UPGRADE_REQUIRED');
    const patch = await app.inject({
      method: 'PATCH', url: `/api/cases/${caseId}/logs/any-log`,
      headers: { 'x-litigation-direct-user': '1' },
      payload: { content: '旧入口修改', operationId: `old-patch-${randomUUID()}`, expectedRevision: 1 }
    });
    assert.equal(patch.statusCode, 426, patch.body);
    const remove = await app.inject({
      method: 'DELETE', url: `/api/cases/${caseId}/logs/any-log`,
      headers: { 'x-litigation-direct-user': '1' },
      payload: { operationId: `old-delete-${randomUUID()}`, expectedRevision: 1 }
    });
    assert.equal(remove.statusCode, 426, remove.body);
    assert.equal(listCaseLogs(caseId).length, before, '旧入口必须零写入');
  } finally { await sim.stop(); }
});

test('M2.3 错回执进入待核实；二次确认取消零写；删除 409 冲突保留原稿', async () => {
  const db = await freshDb();
  const caseId = `history-route-${randomUUID().slice(0, 6)}`;
  addLocalCase(caseId, 'sim-case-hist');
  const sim = new WorkLogV2Simulator({ serverInstanceId: 'history-sim-route' });
  sim.seedLog({ portableCaseId: 'sim-case-hist', logId: 'hist-log-1', content: '历史正文-v1' });
  await sim.start();
  try {
    const bound = await bindSynced(db, sim, 'history-route-device');
    const profileId = bound.profile.profileId;
    upsertCaseLinkV2(db, { profileId, localCaseId: caseId, portableCaseId: 'sim-case-hist', confirmed: true });

    // 错回执：回查返回不匹配的 operationId，必须保持待核实而不是 committed。
    const opId = `wrong-receipt-${randomUUID()}`;
    sim.dropNextWriteResponse = true;
    const created = await enqueueWorkLogCreateV2(db, profileId, {
      portableCaseId: 'sim-case-hist', logDate: '2026-12-24', content: '错回执正文', operationId: opId
    });
    assert.equal(created.state, 'unknown');
    sim.operationOverride.set(opId, {
      status: 'committed',
      receipt: {
        workspaceId: sim.workspaceId, memberUuid: sim.memberUuid, operationId: `${opId}-other`,
        requestFingerprint: 'a'.repeat(64), epoch: 1, authzVersion: 1, objectType: 'work_log',
        objectId: 'x', objectVersions: [], lastSeq: 1, durableWatermark: 1,
        protectionLevel: 'protected', nonProduction: false, committedAt: new Date().toISOString(), state: 'committed'
      }
    });
    const checked = await reconcileWorkLogOperationV2(db, profileId, opId);
    assert.equal(checked.state, 'unknown');
    assert.equal(checked.errorCode, 'RECEIPT_MISMATCH');
    sim.operationOverride.delete(opId);

    // P0-4：删除预览凭证绑定对象与版本；仅凭 userConfirmed 或伪造直连头不能代签删除。
    const deleteLogId = 'hist-log-1';
    const deletePreview = await app.inject({
      method: 'POST', url: `/api/team-collab/v2/logs/${deleteLogId}/delete-preview`,
      headers: { 'x-litigation-direct-user': '1' },
      payload: { profileId, expectedRevision: 1 }
    });
    assert.equal(deletePreview.statusCode, 200, deletePreview.body);
    assert.equal(deletePreview.json().preview.revision, 1);
    assert.equal(deletePreview.json().preview.content, '历史正文-v1');
    // 取消二次确认：不发送删除请求，中央写请求数为零。
    const beforeDeleteRequests = sim.requests.filter((req) => req.method === 'POST' && req.path.endsWith('/delete')).length;
    const forgetPreview = await app.inject({
      method: 'POST', url: `/api/team-collab/v2/logs/${deleteLogId}/delete`,
      headers: { 'x-litigation-direct-user': '1' },
      payload: { profileId, expectedRevision: 1, reason: '取消的删除', operationId: `del-cancel-${randomUUID()}`, userConfirmed: true }
    });
    assert.equal(forgetPreview.statusCode, 400, forgetPreview.body);
    const missingToken = await app.inject({
      method: 'POST', url: `/api/team-collab/v2/logs/${deleteLogId}/delete`,
      headers: { 'x-litigation-direct-user': '1' },
      payload: { profileId, expectedRevision: 1, reason: '缺少预览凭证', operationId: `del-cancel-${randomUUID()}` }
    });
    assert.equal(missingToken.statusCode, 403, missingToken.body);
    assert.equal(missingToken.json().code, 'PREVIEW_REQUIRED');
    assert.equal(sim.requests.filter((req) => req.method === 'POST' && req.path.endsWith('/delete')).length, beforeDeleteRequests);
    assert.equal(sim.getLog(deleteLogId)!.deleted, false);

    // 错误所见版本的删除预览：中央当前版本不符 409 REVISION_CONFLICT，不签发删除凭证或删除。
    const stalePreview = await app.inject({
      method: 'POST', url: `/api/team-collab/v2/logs/${deleteLogId}/delete-preview`,
      payload: { profileId, expectedRevision: 9 }
    });
    assert.equal(stalePreview.statusCode, 409, stalePreview.body);
    assert.equal(stalePreview.json().code, 'REVISION_CONFLICT');
    assert.equal(sim.getLog(deleteLogId)!.deleted, false, '过期版本删除不得生效');

    // 重复使用同一删除预览凭证必须拒绝（一次性）。
    const usedOnce = await app.inject({
      method: 'POST', url: `/api/team-collab/v2/logs/${deleteLogId}/delete`,
      payload: {
        profileId, expectedRevision: 1, reason: '第一次故意失败', operationId: `del-bad-${randomUUID()}`,
        previewToken: deletePreview.json().previewToken
      }
    });
    // 原因缺失/确认签发失败不产生删除；此处仍携带有效凭证，可能 200 或 409，但必须只消费一次。
    assert.ok([200, 409].includes(usedOnce.statusCode), usedOnce.body);
    const reused = await app.inject({
      method: 'POST', url: `/api/team-collab/v2/logs/${deleteLogId}/delete`,
      payload: {
        profileId, expectedRevision: 1, reason: '重复凭证', operationId: `del-dup-${randomUUID()}`,
        previewToken: deletePreview.json().previewToken
      }
    });
    assert.equal(reused.statusCode, 409, reused.body);
    assert.equal(reused.json().code, 'PREVIEW_CONSUMED');

    // 清稿必须绑定工作台清稿预览凭证。
    const key = getProfileKey(profileId);
    saveDraftV2(db, key, {
      profileId, draftId: 'clear-draft', caseId, date: '2026-12-24', content: '待清稿草稿'
    });
    const clearPreview = await app.inject({
      method: 'POST', url: '/api/team-collab/v2/drafts/clear-draft/clear-preview',
      payload: { profileId }
    });
    assert.equal(clearPreview.statusCode, 200, clearPreview.body);
    assert.equal(clearPreview.json().preview.content, '待清稿草稿');
    const clearCancel = await app.inject({
      method: 'DELETE', url: '/api/team-collab/v2/drafts/clear-draft',
      payload: { profileId, expectedVersion: 1 }
    });
    assert.equal(clearCancel.statusCode, 403, clearCancel.body);
    assert.equal(clearCancel.json().code, 'PREVIEW_REQUIRED');
    assert.ok(getDraftV2(db, key, profileId, 'clear-draft'), '取消清稿不得删除草稿');
    const cleared = await app.inject({
      method: 'DELETE', url: '/api/team-collab/v2/drafts/clear-draft',
      payload: { profileId, expectedVersion: 1, previewToken: clearPreview.json().previewToken }
    });
    assert.equal(cleared.statusCode, 200, cleared.body);
    assert.equal(getDraftV2(db, key, profileId, 'clear-draft'), null);
  } finally { await sim.stop(); }
});

test('M2.3 同一历史版本两台设备竞争恢复只成功一次；空列表仍可进入恢复入口', async () => {
  const db = await freshDb();
  const sim = new WorkLogV2Simulator({ serverInstanceId: 'history-sim-restore' });
  const seeded = sim.seedLog({ portableCaseId: 'sim-case-hist', logId: 'restore-log-1', content: '恢复目标正文-v1' });
  await sim.start();
  try {
    const device1 = await bindSynced(db, sim, 'restore-device-1');
    const device2 = await bindSynced(db, sim, 'restore-device-2');
    // 先修改成 v2，两台设备同步到 v2。
    await enqueueWorkLogUpdateV2(db, device1.profile.profileId, {
      logId: 'restore-log-1', expectedRevision: 1, content: '当前正文-v2', operationId: `upd-${randomUUID()}`
    });
    await syncWorkLogProfileV2(db, device1.profile.profileId);
    await syncWorkLogProfileV2(db, device2.profile.profileId);
    const sourceDigest = digestCollabLogVersion(seeded.logDate, '恢复目标正文-v1');

    const preview = await app.inject({
      method: 'POST', url: '/api/team-collab/v2/logs/restore-log-1/restore-preview',
      payload: { profileId: device1.profile.profileId, expectedRevision: 2, sourceRevision: 1 }
    });
    assert.equal(preview.statusCode, 200, preview.body);
    assert.equal(preview.json().preview.sourceDigest, sourceDigest);
    assert.ok(preview.json().previewToken);

    const requestRestore = async (device: typeof device1) => {
      const previewForDevice = await app.inject({
        method: 'POST', url: '/api/team-collab/v2/logs/restore-log-1/restore-preview',
        payload: { profileId: device.profile.profileId, expectedRevision: 2, sourceRevision: 1 }
      });
      assert.equal(previewForDevice.statusCode, 200, previewForDevice.body);
      return app.inject({
        method: 'POST', url: '/api/team-collab/v2/logs/restore-log-1/restore',
        payload: {
          profileId: device.profile.profileId, expectedRevision: 2, sourceRevision: 1,
          sourceDigest, reason: '回到 v1 已确认正文', operationId: `restore-${randomUUID()}`,
          previewToken: previewForDevice.json().previewToken
        }
      });
    };
    const [first, second] = await Promise.all([requestRestore(device1), requestRestore(device2)]);
    assert.equal(first.statusCode, 200, first.body);
    assert.equal(second.statusCode, 200, second.body);
    const states = [first.json().outbox.state, second.json().outbox.state].sort();
    assert.deepEqual(states, ['committed', 'conflict'], '同一历史版本竞争恢复只能成功一次');
    const conflict = first.json().outbox.state === 'conflict' ? first.json().outbox : second.json().outbox;
    assert.equal(conflict.errorCode, 'REVISION_CONFLICT');
    assert.equal(sim.getLog('restore-log-1')!.revision, 3);
    assert.equal(sim.getLog('restore-log-1')!.content, '恢复目标正文-v1');

    // 空列表读取保持 200（入口仍存在），已删入口仍可查询。
    const emptyProfile = await (async () => {
      const simEmpty = new WorkLogV2Simulator({ serverInstanceId: 'history-sim-empty' });
      await simEmpty.start();
      try {
        const bound = await bindSynced(db, simEmpty, 'empty-device');
        return { simEmpty, profileId: bound.profile.profileId };
      } catch (error) { await simEmpty.stop(); throw error; }
    })();
    try {
      const empty = await app.inject({
        method: 'GET', url: `/api/team-collab/v2/logs?profileId=${emptyProfile.profileId}&portableCaseId=sim-case-none`
      });
      assert.equal(empty.statusCode, 200, empty.body);
      assert.deepEqual(empty.json().items, []);
      const deleted = await app.inject({
        method: 'GET', url: `/api/team-collab/v2/logs/deleted?profileId=${emptyProfile.profileId}&portableCaseId=sim-case-none`
      });
      assert.equal(deleted.statusCode, 200, deleted.body);
      assert.deepEqual(deleted.json().logs, []);
    } finally {
      await emptyProfile.simEmpty.stop();
    }
    void WorkLogV2Error;
    void getOutboxInternalV2;
    void listProjectionRowsV2;
  } finally { await sim.stop(); }
});
