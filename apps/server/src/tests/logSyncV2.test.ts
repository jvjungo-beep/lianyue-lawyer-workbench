import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const sandbox = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'worklog-v2-sync-'));
process.env.CASE_STORAGE_ROOT = path.join(sandbox, 'private-db');
process.env.TEAM_COLLAB_DATA_ROOT = path.join(sandbox, 'private-collab');
process.env.COLLAB_MODE = 'local';

const { closeDb, getDb } = await import('../db.js');
const {
  bindWorkLogProfileFromCentral, syncWorkLogProfileV2, getWorkLogProfileStatusV2,
  computeProjectionDigestV2
} = await import('../modules/teamCollab/logSyncV2.js');
const {
  listProjectionRowsV2, decryptProjectionRowV2, getSyncStateV2, ensureLogLocalSchemaV2
} = await import('../modules/teamCollab/logLocalStoreV2.js');
const { getProfileKey } = await import('../modules/teamCollab/logProfiles.js');
const { enqueueWorkLogCreateV2 } = await import('../modules/teamCollab/logOutboxV2.js');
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

async function bind(db: ReturnType<typeof getDb>, sim: InstanceType<typeof WorkLogV2Simulator>, deviceId: string) {
  const token = sim.addDevice(deviceId);
  return bindWorkLogProfileFromCentral(db, {
    baseUrl: sim.url, workspaceId: sim.workspaceId, token, deviceId
  });
}

function projected(db: ReturnType<typeof getDb>, profileId: string) {
  const key = getProfileKey(profileId);
  return listProjectionRowsV2(db, profileId).map((row) => decryptProjectionRowV2(key, row))
    .sort((left, right) => String(left.logId).localeCompare(String(right.logId)));
}

test('M2.1 本机快照 51 条跨页、续页携带 snapshotId+pageToken、固定 H、第 52 条增量与 ack', async () => {
  const db = await freshDb();
  const sim = new WorkLogV2Simulator({ serverInstanceId: 'sync-sim-a' });
  for (let index = 0; index < 51; index += 1) {
    sim.seedLog({ logId: `sync-log-${String(index).padStart(3, '0')}`, content: `合成正文-${index + 1}` });
  }
  await sim.start();
  try {
    const bound = await bind(db, sim, 'sync-device-1');
    const profileId = bound.profile.profileId;
    const result = await syncWorkLogProfileV2(db, profileId);
    assert.equal(result.rebuilt, true);
    assert.equal(result.applied, 51);
    assert.equal(result.watermark, 51);
    assert.equal(result.acked, true);
    const snapshotRequests = sim.requests.filter((req) => req.path.endsWith('/snapshot'));
    assert.equal(snapshotRequests.length, 2, '51 条 + pageSize 50 必须跨 2 页');
    assert.equal(snapshotRequests[0]!.query.snapshotId, undefined);
    assert.ok(snapshotRequests[1]!.query.snapshotId, '续页必须携带 snapshotId');
    assert.ok(snapshotRequests[1]!.query.pageToken, '续页必须携带 pageToken');
    assert.equal(sim.requests.some((req) => req.path.endsWith('/verify')), true);
    const ack = sim.requests.find((req) => req.path.endsWith('/sync/ack'));
    assert.ok(ack, '本地提交后必须发送 ack');
    assert.equal(ack!.body.protocolVersion, 2);
    assert.match(ack!.body.cursor, /^[A-Za-z0-9_-]+\.[a-f0-9]{16}$/);
    assert.match(ack!.body.projectionDigest, /^[a-f0-9]{64}$/);
    const state = getSyncStateV2(db, profileId)!;
    assert.equal(state.applied_cursor !== null, true);
    assert.equal(state.snapshot_watermark, 51);
    assert.equal(Number(state.ack_watermark), 51);
    assert.equal(projected(db, profileId).length, 51);

    // 同一成员第二台设备，新增第 52 条后两台设备内容/版本/策略/删除标记一致。
    const second = await bind(db, sim, 'sync-device-2');
    await syncWorkLogProfileV2(db, second.profile.profileId);
    const created = await enqueueWorkLogCreateV2(db, profileId, {
      portableCaseId: 'sim-case-jia', logDate: '2026-12-25', logId: 'sync-log-052',
      content: '第 52 条新增正文', operationId: `op-52-${randomUUID()}`
    });
    assert.equal(created.state, 'committed');
    const afterDevice1 = await syncWorkLogProfileV2(db, profileId);
    assert.equal(afterDevice1.rebuilt, false);
    assert.equal(afterDevice1.applied, 1, '新增日志事件在增量里补齐');
    const afterDevice2 = await syncWorkLogProfileV2(db, second.profile.profileId);
    assert.equal(afterDevice2.applied, 1);
    const device1Logs = projected(db, profileId);
    const device2Logs = projected(db, second.profile.profileId);
    assert.equal(device1Logs.length, 52);
    assert.deepEqual(device2Logs, device1Logs, '两台设备投影内容、版本、策略与删除标记必须一致');
    assert.equal(findProjectedLogV2(db, second.profile.profileId, 'sync-log-052')?.payload.content, '第 52 条新增正文');
    assert.equal(findProjectedLogV2(db, second.profile.profileId, 'sync-log-052')?.payload.clientVisible, false);
  } finally { await sim.stop(); }
});

test('M2.1 首次快照第 2 页失败不得启用半套投影或游标；游标与旧投影保持原样', async () => {
  const db = await freshDb();
  const sim = new WorkLogV2Simulator({ serverInstanceId: 'sync-sim-fail' });
  for (let index = 0; index < 51; index += 1) {
    sim.seedLog({ logId: `page-fail-${index}`, content: `分页失败正文-${index}` });
  }
  await sim.start();
  try {
    const bound = await bind(db, sim, 'fail-device');
    const profileId = bound.profile.profileId;
    sim.nextSnapshotPageErrorOnce = true;
    await assert.rejects(() => syncWorkLogProfileV2(db, profileId), (error: any) => error.code === 'DURABILITY_NOT_READY');
    const state = getSyncStateV2(db, profileId);
    assert.equal(state?.active_snapshot_id ?? null, null, '失败时不得启用活动快照');
    assert.equal(state?.applied_cursor ?? null, null);
    assert.equal(listProjectionRowsV2(db, profileId).length, 0, '不得启用半套投影');
    // 重试完整同步即可恢复。
    const retried = await syncWorkLogProfileV2(db, profileId);
    assert.equal(retried.rebuilt, true);
    assert.equal(projected(db, profileId).length, 51);
  } finally { await sim.stop(); }
});

test('M2.1 版本链缺失时游标不推进，修复后增量继续；重复事件幂等且异内容拒绝', async () => {
  const db = await freshDb();
  const sim = new WorkLogV2Simulator({ serverInstanceId: 'sync-sim-chain' });
  await sim.start();
  try {
    const bound = await bind(db, sim, 'chain-device');
    const profileId = bound.profile.profileId;
    // 空快照建立游标 0。
    const initial = await syncWorkLogProfileV2(db, profileId);
    assert.equal(initial.applied, 0);
    const cursorZero = getSyncStateV2(db, profileId)!.applied_cursor!;
    const seeded = sim.seedLog({ logId: 'chain-log-1', content: '版本链正文' });
    const originalEvent = sim.getEvents()[0]!;
    // 破坏前序版本，模拟漏版：游标必须停在 0。
    originalEvent.previousRevision = 7;
    await assert.rejects(
      () => syncWorkLogProfileV2(db, profileId),
      (error: any) => error.code === 'REVISION_CHAIN_BROKEN'
    );
    const blockedState = getSyncStateV2(db, profileId)!;
    assert.equal(blockedState.applied_cursor, cursorZero, '版本链缺失时活动游标不动');
    assert.equal(listProjectionRowsV2(db, profileId).length, 0);
    assert.equal(blockedState.degraded, 1);
    // 修复事件后继续增量。
    originalEvent.previousRevision = null;
    const resumed = await syncWorkLogProfileV2(db, profileId);
    assert.equal(resumed.applied, 1);
    assert.equal(findProjectedLogV2(db, profileId, seeded.logId)?.payload.content, '版本链正文');

    // 重复事件（同一 snapshot 代号下同一 eventId 同内容）幂等跳过。
    const cursorAfterFirst = getSyncStateV2(db, profileId)!.applied_cursor!;
    db.prepare('UPDATE log_sync_v2 SET applied_cursor=?, degraded=0 WHERE profile_id=?').run(cursorZero, profileId);
    const replay = await syncWorkLogProfileV2(db, profileId);
    assert.equal(replay.applied, 0, '重复事件不得重复计数或重复写入');
    assert.equal(listProjectionRowsV2(db, profileId).length, 1);
    assert.equal(getSyncStateV2(db, profileId)!.applied_cursor, cursorAfterFirst);

    // 同一事件 ID 异内容必须拒绝并保持游标。
    db.prepare('UPDATE log_sync_v2 SET applied_cursor=? WHERE profile_id=?').run(cursorZero, profileId);
    const event = sim.getEvents()[0]!;
    (event.payload as Record<string, unknown>).content = '被篡改的事件内容';
    await assert.rejects(
      () => syncWorkLogProfileV2(db, profileId),
      (error: any) => error.code === 'EVENT_DIGEST_CONFLICT'
    );
    assert.equal(getSyncStateV2(db, profileId)!.applied_cursor, cursorZero);
    assert.equal(findProjectedLogV2(db, profileId, seeded.logId)?.payload.content, '版本链正文');
  } finally { await sim.stop(); }
});

test('M2.1 续页 410 过期、游标 410 换代与 ack 410：先锁定再重建授权快照并恢复', async () => {
  const db = await freshDb();
  const sim = new WorkLogV2Simulator({ serverInstanceId: 'sync-sim-rebuild' });
  for (let index = 0; index < 51; index += 1) {
    sim.seedLog({ logId: `rebuild-${index}`, content: `重建正文-${index}` });
  }
  await sim.start();
  try {
    const bound = await bind(db, sim, 'rebuild-device');
    const profileId = bound.profile.profileId;
    // 初次快照第 2 页过期：触发锁定后重建快照。
    sim.expireSnapshotOnContinuation = true;
    const first = await syncWorkLogProfileV2(db, profileId);
    assert.equal(first.rebuilt, true);
    assert.equal(projected(db, profileId).length, 51);
    assert.equal(getWorkLogProfileStatusV2(db, profileId).locked, false);

    // 换代导致游标 410：同样锁定旧内容后重建，epoch 更新。
    sim.bumpEpoch();
    const rebuilt = await syncWorkLogProfileV2(db, profileId);
    assert.equal(rebuilt.rebuilt, true);
    const state = getSyncStateV2(db, profileId)!;
    assert.equal(Number(state.epoch), 2);
    assert.equal(state.locked, 0);
    assert.equal(projected(db, profileId).length, 51);

    // ack 返回 410：不得让同步假成功，必须锁定并重建后重新确认。
    sim.ackFailure = '410';
    const ackRecovered = await syncWorkLogProfileV2(db, profileId);
    assert.equal(ackRecovered.rebuilt, true);
    assert.equal(getSyncStateV2(db, profileId)!.locked, 0);
    assert.ok(sim.acks.length >= 2, '重建后重新发送 ack');
  } finally { await sim.stop(); }
});

test('M2.1 断网保留投影与游标、离线可读；关闭开关或关服务后状态可观察', async () => {
  const db = await freshDb();
  const sim = new WorkLogV2Simulator({ serverInstanceId: 'sync-sim-offline' });
  sim.seedLog({ logId: 'offline-log-1', content: '离线可读正文' });
  await sim.start();
  try {
    const bound = await bind(db, sim, 'offline-device');
    const profileId = bound.profile.profileId;
    await syncWorkLogProfileV2(db, profileId);
    const before = getSyncStateV2(db, profileId)!;
    sim.offline = true;
    await assert.rejects(() => syncWorkLogProfileV2(db, profileId), (error: any) => error.code === 'REMOTE_UNAVAILABLE');
    const afterState = getSyncStateV2(db, profileId)!;
    assert.equal(afterState.applied_cursor, before.applied_cursor, '断网不得丢失游标');
    assert.equal(afterState.locked, 0, '普通网络故障不立即锁定');
    const status = getWorkLogProfileStatusV2(db, profileId);
    assert.equal(status.degraded, true);
    assert.equal(status.locked, false);
    assert.equal(findProjectedLogV2(db, profileId, 'offline-log-1')?.payload.content, '离线可读正文', '离线期限内投影仍可读');
    const digest = computeProjectionDigestV2(db, getProfileKey(profileId), profileId);
    assert.match(digest, /^[a-f0-9]{64}$/);
    void ensureLogLocalSchemaV2;
  } finally { await sim.stop(); }
});

test('P1-A 本机拒绝 hasMore=true 但 scannedThrough 未推进的增量页并立即停止循环', async () => {
  const db = await freshDb();
  const sim = new WorkLogV2Simulator({ serverInstanceId: 'sync-sim-p1a' });
  sim.seedLog({ logId: 'p1a-log', content: 'P1-A 初始正文' });
  await sim.start();
  try {
    const bound = await bind(db, sim, 'p1a-device');
    const profileId = bound.profile.profileId;
    await syncWorkLogProfileV2(db, profileId);
    sim.seedLog({ logId: 'p1a-new', content: 'P1-A 后续新增' });
    sim.eventsNoProgressOnce = true;
    const before = sim.requests.filter((req) => req.path.endsWith('/events')).length;
    await assert.rejects(
      () => syncWorkLogProfileV2(db, profileId),
      (error: any) => error.code === 'EVENT_PAGE_NO_PROGRESS' && error.statusCode === 409
    );
    const after = sim.requests.filter((req) => req.path.endsWith('/events')).length;
    assert.equal(after - before, 1, '不得继续循环空转请求 /events');
    assert.equal(getWorkLogProfileStatusV2(db, profileId).degraded, true);
  } finally { await sim.stop(); }
});

test('P2-2 从未同步分区首轮 401 后锁定必须写入 log_sync_v2 且 locked=true', async () => {
  const db = await freshDb();
  const sim = new WorkLogV2Simulator({ serverInstanceId: 'sync-sim-p22' });
  sim.seedLog({ logId: 'p22-log', content: 'P2-2 正文' });
  await sim.start();
  try {
    const token = sim.addDevice('p22-never-synced');
    const bound = await bindWorkLogProfileFromCentral(db, {
      baseUrl: sim.url, workspaceId: sim.workspaceId, token, deviceId: 'p22-never-synced'
    });
    const profileId = bound.profile.profileId;
    assert.equal(getSyncStateV2(db, profileId), null, '绑定后尚未同步时不应有同步状态行');
    sim.removeToken(token);
    await assert.rejects(() => syncWorkLogProfileV2(db, profileId));
    const status = getWorkLogProfileStatusV2(db, profileId);
    assert.equal(status.locked, true, '首轮 401 后锁定状态必须为 true');
    const state = getSyncStateV2(db, profileId);
    assert.ok(state, '锁定必须写入 log_sync_v2 行');
    assert.equal(state.locked, 1);
    assert.equal(state.applied_cursor, null);
    assert.equal(state.active_snapshot_id, null);
    assert.equal(state.snapshot_watermark, 0);
  } finally { await sim.stop(); }
});
