import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const sandbox = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'worklog-v2-outbox-'));
process.env.CASE_STORAGE_ROOT = path.join(sandbox, 'private-db');
process.env.TEAM_COLLAB_DATA_ROOT = path.join(sandbox, 'private-collab');
process.env.COLLAB_MODE = 'local';

const { closeDb, getDb } = await import('../db.js');
const {
  WorkLogV2Error, getOutboxInternalV2, getSyncStateV2, listProjectionRowsV2, updateOutboxV2
} = await import('../modules/teamCollab/logLocalStoreV2.js');
const {
  bindWorkLogProfileFromCentral, syncWorkLogProfileV2, getWorkLogProfileStatusV2
} = await import('../modules/teamCollab/logSyncV2.js');
const { getProfileKey } = await import('../modules/teamCollab/logProfiles.js');
const {
  enqueueWorkLogCreateV2, enqueueWorkLogUpdateV2, enqueueWorkLogDeleteV2,
  createWorkLogDeleteConfirmationV2, flushWorkLogOutboxV2, reconcileWorkLogOperationV2,
  listWorkLogOutboxV2
} = await import('../modules/teamCollab/logOutboxV2.js');
const { findProjectedLogV2 } = await import('../modules/teamCollab/logQuery.js');
const { WorkLogV2Simulator } = await import('./helpers/workLogV2Simulator.js');
const { removeTempDir } = await import('./helpers/winCompat.js');

let sequence = 0;
after(async () => {
  closeDb();
  await removeTempDir(sandbox);
});

async function freshDb() {
  closeDb();
  const root = path.join(sandbox, `db-${++sequence}`);
  process.env.CASE_STORAGE_ROOT = root;
  process.env.TEAM_COLLAB_DATA_ROOT = path.join(root, 'private-collab');
  const { runtimeConfig } = await import('../config.js');
  runtimeConfig.caseStorageRoot = root;
  return getDb();
}

async function bindSynced(db: ReturnType<typeof getDb>, sim: InstanceType<typeof WorkLogV2Simulator>, deviceId: string) {
  const token = sim.addDevice(deviceId);
  const bound = bindWorkLogProfileFromCentral(db, {
    baseUrl: sim.url, workspaceId: sim.workspaceId, token, deviceId
  });
  const { profile } = await bound;
  await syncWorkLogProfileV2(db, profile.profileId);
  return bound;
}

test('M2.2 同号同内容重试十次只产生一版一事件；同号异文本地直接拒绝', async () => {
  const db = await freshDb();
  const sim = new WorkLogV2Simulator({ serverInstanceId: 'outbox-sim-idem' });
  await sim.start();
  try {
    const bound = await bindSynced(db, sim, 'idem-device');
    const profileId = bound.profile.profileId;
    const operationId = `idem-op-${randomUUID()}`;
    const logId = `idem-log-${randomUUID()}`;
    const input = {
      portableCaseId: 'sim-case-jia', logDate: '2026-12-24', content: '同号重试合成正文',
      logId, operationId
    };
    // 前 9 次模拟响应丢失且中央未执行，第 10 次执行成功：每次都必须复用同一操作号。
    for (let attempt = 0; attempt < 10; attempt += 1) {
      sim.dropNextWriteBeforeApply = attempt < 9;
      let record;
      if (attempt === 0) {
        record = await enqueueWorkLogCreateV2(db, profileId, input);
      } else {
        record = await reconcileWorkLogOperationV2(db, profileId, operationId, { resend: true });
      }
      if (attempt < 9) {
        assert.equal(record.state, 'unknown', `第 ${attempt + 1} 次丢包应进入待核实`);
      } else {
        assert.equal(record.state, 'committed', '第 10 次应提交成功');
      }
    }
    const postRequests = sim.requests.filter((req) => req.method === 'POST' && req.path.endsWith('/logs'));
    assert.equal(postRequests.length, 10, '十次尝试全部复用同一操作号');
    assert.equal(postRequests.every((req) => req.body.operationId === operationId), true);
    assert.equal(sim.getLogs().length, 1, '中央只产生一条日志');
    const versions = await sim.getLog(logId)!.versions.length;
    assert.equal(versions, 1, '中央只产生一个正式版本');
    const key = getProfileKey(profileId);
    const stored = getOutboxInternalV2(db, key, profileId, operationId)!;
    assert.equal(stored.state, 'committed');
    assert.equal(stored.attempt_count, 10);
    await syncWorkLogProfileV2(db, profileId);
    assert.equal(findProjectedLogV2(db, profileId, logId)?.payload.content, '同号重试合成正文');

    // 同号异文：本地冻结指纹不同直接拒绝。
    await assert.rejects(
      () => enqueueWorkLogCreateV2(db, profileId, {
        ...input, content: '同号异文'
      }),
      (error: any) => error instanceof WorkLogV2Error && error.code === 'IDEMPOTENCY_MISMATCH'
    );
    assert.equal(sim.getLogs().length, 1);
  } finally { await sim.stop(); }
});

test('M2.2 两台设备独立新增同日同文均保留；同条并改一胜一败并保存冲突意图', async () => {
  const db = await freshDb();
  const sim = new WorkLogV2Simulator({ serverInstanceId: 'outbox-sim-devices' });
  await sim.start();
  try {
    const device1 = await bindSynced(db, sim, 'multi-device-1');
    const device2 = await bindSynced(db, sim, 'multi-device-2');
    assert.equal(device1.profile.memberUuid, device2.profile.memberUuid);
    const one = await enqueueWorkLogCreateV2(db, device1.profile.profileId, {
      portableCaseId: 'sim-case-jia', logDate: '2026-12-24', content: '同日同文正文',
      operationId: `create-1-${randomUUID()}`, logId: 'device1-log'
    });
    const two = await enqueueWorkLogCreateV2(db, device2.profile.profileId, {
      portableCaseId: 'sim-case-jia', logDate: '2026-12-24', content: '同日同文正文',
      operationId: `create-2-${randomUUID()}`, logId: 'device2-log'
    });
    assert.equal(one.state, 'committed');
    assert.equal(two.state, 'committed');
    assert.equal(sim.getLogs().length, 2, '双方独立新增均保留');

    const conflictOp1 = `patch-1-${randomUUID()}`;
    const conflictOp2 = `patch-2-${randomUUID()}`;
    const [left, right] = await Promise.all([
      enqueueWorkLogUpdateV2(db, device1.profile.profileId, {
        logId: 'device1-log', expectedRevision: 1, content: '设备 1 修改', operationId: conflictOp1
      }),
      enqueueWorkLogUpdateV2(db, device2.profile.profileId, {
        logId: 'device1-log', expectedRevision: 1, content: '设备 2 修改', operationId: conflictOp2
      })
    ]);
    const states = [left.state, right.state].sort();
    assert.deepEqual(states, ['committed', 'conflict']);
    const conflict = left.state === 'conflict' ? left : right;
    assert.equal(conflict.errorCode, 'REVISION_CONFLICT');
    assert.equal(conflict.receipt, undefined);
    // 冲突意图与原稿保留，不静默覆盖。
    const key = getProfileKey(conflict.profileId);
    const stored = getOutboxInternalV2(db, key, conflict.profileId, conflict.operationId)!;
    assert.equal(stored.state, 'conflict');
    assert.equal(typeof stored.request.content, 'string');
    await syncWorkLogProfileV2(db, device1.profile.profileId);
    await syncWorkLogProfileV2(db, device2.profile.profileId);
    const finalContent = findProjectedLogV2(db, device2.profile.profileId, 'device1-log')?.payload.content;
    const winner = left.state === 'committed' ? '设备 1 修改' : '设备 2 修改';
    assert.equal(finalContent, winner);
  } finally { await sim.stop(); }
});

test('M2.2 断网显式离线保存重启不丢；重连先对账再按原号发送', async () => {
  const db = await freshDb();
  const sim = new WorkLogV2Simulator({ serverInstanceId: 'outbox-sim-offline' });
  await sim.start();
  try {
    const bound = await bindSynced(db, sim, 'offline-device');
    const profileId = bound.profile.profileId;
    sim.offline = true;
    const operationId = `offline-op-${randomUUID()}`;
    const record = await enqueueWorkLogCreateV2(db, profileId, {
      portableCaseId: 'sim-case-jia', logDate: '2026-12-24', content: '离线新建正文',
      logId: 'offline-log', operationId, offline: true
    });
    assert.equal(record.state, 'queued_local');
    assert.equal(sim.getLogs().length, 0);

    // 模拟进程重启：关闭并重开数据库后未决操作与密文仍在。
    closeDb();
    const reopened = getDb();
    const key = getProfileKey(profileId);
    const persisted = getOutboxInternalV2(reopened, key, profileId, operationId)!;
    assert.equal(persisted.state, 'queued_local');
    assert.equal(persisted.request.content, '离线新建正文');

    sim.offline = false;
    const flushed = await flushWorkLogOutboxV2(reopened, profileId);
    assert.equal(flushed.sent, 1);
    assert.equal(flushed.records.find((item) => item.operationId === operationId)?.state, 'committed');
    assert.equal(sim.getLogs().length, 1);
    await syncWorkLogProfileV2(reopened, profileId);
    assert.equal(findProjectedLogV2(reopened, profileId, 'offline-log')?.payload.content, '离线新建正文');
  } finally { await sim.stop(); }
});

test('M2.2 时钟回拨锁定旧数据与发送队列，不发起任何外发请求', async () => {
  const db = await freshDb();
  const sim = new WorkLogV2Simulator({ serverInstanceId: 'outbox-sim-clock' });
  await sim.start();
  try {
    const bound = await bindSynced(db, sim, 'clock-device');
    const profileId = bound.profile.profileId;
    const before = sim.requests.length;
    db.prepare('UPDATE log_sync_v2 SET clock_high_water=? WHERE profile_id=?')
      .run(Date.now() + 30 * 60_000, profileId);
    await assert.rejects(
      () => enqueueWorkLogCreateV2(db, profileId, {
        portableCaseId: 'sim-case-jia', logDate: '2026-12-24', content: '回拨后的正文'
      }),
      (error: any) => error instanceof WorkLogV2Error && error.code === 'CLOCK_ROLLBACK'
    );
    assert.equal(sim.requests.length, before, '时钟回拨不得发起请求');
    const status = getWorkLogProfileStatusV2(db, profileId);
    assert.equal(status.locked, true);
    assert.equal(status.clockTrusted, false);
  } finally { await sim.stop(); }
});

test('M2.2 未知状态只回查零盲重发；权威 not_found 才允许同号同内容重发', async () => {
  const db = await freshDb();
  const sim = new WorkLogV2Simulator({ serverInstanceId: 'outbox-sim-unknown' });
  await sim.start();
  try {
    const bound = await bindSynced(db, sim, 'unknown-device');
    const profileId = bound.profile.profileId;
    const operationId = `unknown-op-${randomUUID()}`;
    const logId = `unknown-log-${randomUUID()}`;
    sim.dropNextWriteResponse = true;
    const record = await enqueueWorkLogCreateV2(db, profileId, {
      portableCaseId: 'sim-case-jia', logDate: '2026-12-24', content: '丢失回执正文', operationId, logId
    });
    assert.equal(record.state, 'unknown');
    assert.equal(record.errorCode, 'REMOTE_UNAVAILABLE');
    const postCountAfterDrop = sim.requests.filter((req) => req.method === 'POST' && req.path.endsWith('/logs')).length;
    assert.equal(postCountAfterDrop, 1);
    assert.equal(sim.getLogs().length, 1, '中央已受理但本地回执未知');

    // 覆写回查结果为 unknown：只能回查，绝不重发新请求。
    sim.operationOverride.set(operationId, {
      status: 'unknown', operationId, reason: 'RECONCILIATION_REQUIRED', reconciliationRequired: true
    });
    const stillUnknown = await reconcileWorkLogOperationV2(db, profileId, operationId);
    assert.equal(stillUnknown.state, 'unknown');
    assert.equal(sim.requests.filter((req) => req.method === 'POST' && req.path.endsWith('/logs')).length, postCountAfterDrop,
      '未知状态零盲重发');

    // 恢复正常权威回查：获得原回执，不新增写入。
    sim.operationOverride.delete(operationId);
    const reconciled = await reconcileWorkLogOperationV2(db, profileId, operationId);
    assert.equal(reconciled.state, 'committed');
    assert.equal(reconciled.receipt?.operationId, operationId);
    assert.equal(sim.requests.filter((req) => req.method === 'POST' && req.path.endsWith('/logs')).length, postCountAfterDrop);
  } finally { await sim.stop(); }
});

test('M2.2 离线旧稿撞删除不复活：冲突保留原稿、删除标记保持最高版本', async () => {
  const db = await freshDb();
  const sim = new WorkLogV2Simulator({ serverInstanceId: 'outbox-sim-delete' });
  sim.seedLog({ logId: 'deleted-log', content: '删除前正文' });
  await sim.start();
  try {
    const bound = await bindSynced(db, sim, 'delete-device');
    const profileId = bound.profile.profileId;
    const deleteOp = `delete-op-${randomUUID()}`;
    const confirmation = await createWorkLogDeleteConfirmationV2(db, profileId, {
      targetOperationId: deleteOp, logId: 'deleted-log', expectedRevision: 1, reason: '合成删除'
    });
    const deleted = await enqueueWorkLogDeleteV2(db, profileId, {
      logId: 'deleted-log', expectedRevision: 1, confirmationId: confirmation.confirmationId,
      operationId: deleteOp, reason: '合成删除'
    });
    assert.equal(deleted.state, 'committed');
    await syncWorkLogProfileV2(db, profileId);
    assert.equal(findProjectedLogV2(db, profileId, 'deleted-log'), null, '已删对象普通读取不可见');
    const deletedRow = listProjectionRowsV2(db, profileId).find((row) => row.log_id === 'deleted-log');
    assert.equal(deletedRow?.deleted, 1);
    assert.equal(Number(deletedRow?.revision), 2);

    // 离线期间基于旧版本的编辑稿重连后撞删除。
    sim.offline = true;
    const editOp = `offline-edit-${randomUUID()}`;
    const queued = await enqueueWorkLogUpdateV2(db, profileId, {
      logId: 'deleted-log', expectedRevision: 1, content: '离线旧稿尝试复活', operationId: editOp, offline: true
    });
    assert.equal(queued.state, 'queued_local');
    sim.offline = false;
    await flushWorkLogOutboxV2(db, profileId);
    const key = getProfileKey(profileId);
    const stored = getOutboxInternalV2(db, key, profileId, editOp)!;
    assert.equal(stored.state, 'conflict');
    assert.equal(stored.error_code, 'DELETED');
    assert.equal(stored.request.content, '离线旧稿尝试复活', '冲突原稿保留');
    const centralLog = sim.getLog('deleted-log')!;
    assert.equal(centralLog.deleted, true, '离线旧稿不得复活删除');
    assert.equal(centralLog.revision, 2, '删除标记保持最高版本');
    assert.equal(sim.getLogs().length, 1);
    assert.equal(listWorkLogOutboxV2(db, profileId).some((item) => item.state === 'conflict'), true);
    void updateOutboxV2;
    void getSyncStateV2;
  } finally { await sim.stop(); }
});
