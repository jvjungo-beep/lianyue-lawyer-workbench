import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';

const sandbox = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'worklog-v2-partition-'));
process.env.CASE_STORAGE_ROOT = path.join(sandbox, 'private-db');
process.env.TEAM_COLLAB_DATA_ROOT = path.join(sandbox, 'private-collab');
process.env.COLLAB_MODE = 'local';

const { closeDb, getDb } = await import('../db.js');
const { WorkLogV2Error, ensureLogLocalSchemaV2 } = await import('../modules/teamCollab/logLocalStoreV2.js');
const {
  bindWorkLogProfileFromCentral, syncWorkLogProfileV2, getWorkLogProfileStatusV2
} = await import('../modules/teamCollab/logSyncV2.js');
const {
  saveDraftV2, getDraftV2, listDraftsV2, enqueueOutboxV2, listOutboxV2, getSyncStateV2
} = await import('../modules/teamCollab/logLocalStoreV2.js');
const { getProfileKey, workLogPartitionKey } = await import('../modules/teamCollab/logProfiles.js');
const { findProjectedLogV2, listUnifiedWorkLogsV2 } = await import('../modules/teamCollab/logQuery.js');
const { remoteInstanceKey } = await import('../modules/teamCollab/remoteConfig.js');
const { WorkLogV2Simulator } = await import('./helpers/workLogV2Simulator.js');
const { removeTempDir } = await import('./helpers/winCompat.js');

let sequence = 0;

before(() => {
  closeDb();
});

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

test('M1.2 同工作区/成员/事件 ID 但不同服务实例：两套 profile、投影、草稿、回执完全隔离', async () => {
  const db = await freshDb();
  const sharedMember = randomUUID();
  const workspaceId = `shared-ws-${randomUUID().slice(0, 8)}`;
  const simA = new WorkLogV2Simulator({ serverInstanceId: 'instance-A', workspaceId, memberUuid: sharedMember });
  const simB = new WorkLogV2Simulator({ serverInstanceId: 'instance-B', workspaceId, memberUuid: sharedMember });
  await simA.start();
  await simB.start();
  try {
    const sharedLogId = `shared-log-${randomUUID()}`;
    simA.seedLog({ logId: sharedLogId, content: '实例 A 的合成正文' });
    simB.seedLog({ logId: sharedLogId, content: '实例 B 的合成正文' });
    const a = await bind(db, simA, 'same-device');
    const b = await bind(db, simB, 'same-device');
    assert.notEqual(a.profile.profileId, b.profile.profileId, '不同服务实例必须建立不同 K 分区');
    assert.equal(a.profile.serverInstanceId, 'instance-A');
    assert.equal(b.profile.serverInstanceId, 'instance-B');
    assert.notEqual(
      workLogPartitionKey({ serverInstanceId: 'instance-A', workspaceId, memberUuid: sharedMember, deviceId: 'same-device' }),
      workLogPartitionKey({ serverInstanceId: 'instance-B', workspaceId, memberUuid: sharedMember, deviceId: 'same-device' })
    );
    // §3 差异 2 复现：旧 remoteInstanceKey 只看工作区与成员，不区分服务实例。
    const legacyKeyA = remoteInstanceKey({ baseUrl: simA.url, workspaceId, memberUuid: sharedMember, token: 'x'.repeat(40) });
    const legacyKeyB = remoteInstanceKey({ baseUrl: simB.url, workspaceId, memberUuid: sharedMember, token: 'y'.repeat(40) });
    assert.equal(legacyKeyA, legacyKeyB, '旧 V1 分区键缺少服务实例维度（新 V2 分区已隔离）');

    const syncA = await syncWorkLogProfileV2(db, a.profile.profileId);
    const syncB = await syncWorkLogProfileV2(db, b.profile.profileId);
    assert.equal(syncA.rebuilt, true);
    assert.equal(syncB.rebuilt, true);
    const logA = findProjectedLogV2(db, a.profile.profileId, sharedLogId);
    const logB = findProjectedLogV2(db, b.profile.profileId, sharedLogId);
    assert.equal(logA?.payload.content, '实例 A 的合成正文');
    assert.equal(logB?.payload.content, '实例 B 的合成正文');
    assert.equal(findProjectedLogV2(db, a.profile.profileId, sharedLogId)?.payload.content === logB?.payload.content, false);

    const keyA = getProfileKey(a.profile.profileId);
    const keyB = getProfileKey(b.profile.profileId);
    assert.notEqual(keyA.toString('base64'), keyB.toString('base64'), '不同分区独立密钥');
    saveDraftV2(db, keyA, {
      profileId: a.profile.profileId, draftId: 'shared-draft-id', date: '2026-12-24', content: 'A 的草稿正文'
    });
    assert.equal(listDraftsV2(db, keyB, b.profile.profileId).length, 0, 'B 分区看不到 A 草稿');
    assert.equal(getDraftV2(db, keyB, b.profile.profileId, 'shared-draft-id'), null);
  } finally {
    await simA.stop();
    await simB.stop();
  }
});

test('M1.2 K 分区解析：刷新令牌不换设备身份，换设备/换实例/换人必须新建分区', async () => {
  const db = await freshDb();
  const sim = new WorkLogV2Simulator({ serverInstanceId: 'instance-k' });
  await sim.start();
  try {
    const first = await bind(db, sim, 'device-1');
    const token2 = sim.addDevice('device-1');
    const refreshed = await bindWorkLogProfileFromCentral(db, {
      baseUrl: sim.url, workspaceId: sim.workspaceId, token: token2, deviceId: 'device-1'
    });
    assert.equal(refreshed.profile.profileId, first.profile.profileId, '同 K 刷新令牌复用同一分区');
    const device2 = await bind(db, sim, 'device-2');
    assert.notEqual(device2.profile.profileId, first.profile.profileId, '同人不同设备必须是不同分区');
    const sim2 = new WorkLogV2Simulator({
      serverInstanceId: 'instance-k2', workspaceId: sim.workspaceId, memberUuid: sim.memberUuid
    });
    await sim2.start();
    try {
      const otherInstance = await bind(db, sim2, 'device-1');
      assert.notEqual(otherInstance.profile.profileId, first.profile.profileId, '换服务实例必须切分区');
    } finally { await sim2.stop(); }
  } finally { await sim.stop(); }
});

test('M1.2 错误密钥无法解密；SQLite 中草稿与未决请求不存明文且重开数据库可恢复', async () => {
  const db = await freshDb();
  const sim = new WorkLogV2Simulator({ serverInstanceId: 'instance-key' });
  await sim.start();
  try {
    const bound = await bind(db, sim, 'device-key');
    const profileId = bound.profile.profileId;
    const key = getProfileKey(profileId);
    const marker = '合成草稿绝密正文-不应明文落盘-9b1c';
    const draft = saveDraftV2(db, key, {
      profileId, draftId: 'draft-recover', date: '2026-12-24', content: marker, clientVisible: false
    });
    assert.equal(draft.version, 1);
    const rawDraft = db.prepare('SELECT content_ciphertext FROM log_drafts_v2 WHERE profile_id=? AND draft_id=?')
      .get(profileId, 'draft-recover') as { content_ciphertext: string };
    assert.equal(rawDraft.content_ciphertext.includes(marker), false, '草稿正文不得以明文存 SQLite');
    assert.ok(rawDraft.content_ciphertext.startsWith('v2gcm.'));

    const operationId = `outbox-${randomUUID()}`;
    const request = { protocolVersion: 2, operationId, epoch: 1, authzVersion: 1, content: marker };
    enqueueOutboxV2(db, key, {
      profileId, operationId, action: 'log.create', method: 'POST',
      path: `/v2/workspaces/${sim.workspaceId}/logs`, logId: 'log-1',
      request, requestFingerprint: 'f'.repeat(64)
    });
    const rawOutbox = db.prepare('SELECT request_ciphertext FROM log_outbox_v2 WHERE profile_id=? AND operation_id=?')
      .get(profileId, operationId) as { request_ciphertext: string };
    assert.equal(rawOutbox.request_ciphertext.includes(marker), false, '未决请求不得以明文存 SQLite');

    closeDb();
    const reopened = getDb();
    ensureLogLocalSchemaV2(reopened);
    const keyAgain = getProfileKey(profileId);
    const recovered = getDraftV2(reopened, keyAgain, profileId, 'draft-recover');
    assert.equal(recovered?.content, marker, '重开数据库草稿可恢复');
    assert.equal(listOutboxV2(reopened, keyAgain, profileId).length, 1);
    assert.equal(getSyncStateV2(reopened, profileId), null);

    // 篡改凭据分区密钥：必须报错而不是返回乱码。
    const credentialFile = path.join(process.env.TEAM_COLLAB_DATA_ROOT!, 'log-v2-credentials.json');
    const store = JSON.parse(fs.readFileSync(credentialFile, 'utf8')) as { profiles: Record<string, { key: string }> };
    store.profiles[profileId]!.key = randomBytes(32).toString('base64');
    fs.writeFileSync(credentialFile, JSON.stringify(store, null, 2), { mode: 0o600 });
    const wrongKey = getProfileKey(profileId);
    assert.throws(
      () => getDraftV2(reopened, wrongKey, profileId, 'draft-recover'),
      (error: any) => error instanceof WorkLogV2Error && error.code === 'KEY_MISMATCH'
    );
  } finally { await sim.stop(); }
});

test('M1.2 坚果云父路径/符号链接拒绝写入；冲突副本文件不被触碰', async () => {
  const db = await freshDb();
  const sim = new WorkLogV2Simulator({ serverInstanceId: 'instance-nutstore' });
  await sim.start();
  const originalRoot = process.env.TEAM_COLLAB_DATA_ROOT;
  try {
    const nutstoreRoot = path.join(sandbox, 'Nutstore Files', 'private-collab');
    process.env.TEAM_COLLAB_DATA_ROOT = nutstoreRoot;
    await assert.rejects(
      () => bind(db, sim, 'nutstore-device'),
      (error: any) => error instanceof WorkLogV2Error && error.code === 'NUTSTORE_FORBIDDEN'
    );
    assert.equal(fs.existsSync(path.join(nutstoreRoot, 'log-v2-credentials.json')), false);

    const realRoot = path.join(sandbox, `private-real-${++sequence}`);
    process.env.TEAM_COLLAB_DATA_ROOT = realRoot;
    fs.mkdirSync(realRoot, { recursive: true, mode: 0o700 });
    const conflictCopy = path.join(realRoot, '工作日志(冲突副本 2026-12-27).md');
    fs.writeFileSync(conflictCopy, '冲突副本原始内容', 'utf8');
    const linkedRootParent = path.join(sandbox, `link-parent-${++sequence}`);
    fs.mkdirSync(linkedRootParent, { recursive: true, mode: 0o700 });
    const linkTarget = path.join(sandbox, `private-target-${++sequence}`);
    fs.mkdirSync(linkTarget, { recursive: true, mode: 0o700 });
    const linkedRoot = path.join(linkedRootParent, 'linked-collab');
    fs.symlinkSync(linkTarget, linkedRoot);
    await bind(db, sim, 'real-device');
    assert.equal(fs.readFileSync(conflictCopy, 'utf8'), '冲突副本原始内容', '冲突副本不得被修改或删除');
    process.env.TEAM_COLLAB_DATA_ROOT = linkedRoot;
    await assert.rejects(
      () => bind(db, sim, 'symlink-device'),
      (error: any) => error instanceof WorkLogV2Error && error.code === 'UNSAFE_PRIVATE_PATH'
    );
  } finally {
    process.env.TEAM_COLLAB_DATA_ROOT = originalRoot;
    await sim.stop();
  }
});

test('M1.2 换号迟到响应：A/B 两个账号的草稿与投影互不串读串写', async () => {
  const db = await freshDb();
  const simA = new WorkLogV2Simulator({ serverInstanceId: 'instance-account', displayName: '账号甲' });
  const simB = new WorkLogV2Simulator({ serverInstanceId: 'instance-account', displayName: '账号乙' });
  await simA.start();
  await simB.start();
  try {
    const logA = simA.seedLog({ content: '账号甲日志' });
    const logB = simB.seedLog({ content: '账号乙日志' });
    const a = await bind(db, simA, 'account-device');
    const b = await bind(db, simB, 'account-device');
    assert.notEqual(a.profile.profileId, b.profile.profileId, '不同账号即使同设备号也必须是不同分区');
    await syncWorkLogProfileV2(db, a.profile.profileId);
    await syncWorkLogProfileV2(db, b.profile.profileId);
    const keyA = getProfileKey(a.profile.profileId);
    const keyB = getProfileKey(b.profile.profileId);
    saveDraftV2(db, keyA, {
      profileId: a.profile.profileId, draftId: 'draft-a', date: '2026-12-24', content: '甲未提交草稿'
    });
    assert.equal(getDraftV2(db, keyB, b.profile.profileId, 'draft-a'), null);
    assert.equal(findProjectedLogV2(db, a.profile.profileId, logB.logId), null);
    assert.equal(findProjectedLogV2(db, b.profile.profileId, logA.logId), null);
    const statusA = getWorkLogProfileStatusV2(db, a.profile.profileId);
    const statusB = getWorkLogProfileStatusV2(db, b.profile.profileId);
    assert.equal(statusA.watermark, 1);
    assert.equal(statusB.watermark, 1);
  } finally {
    await simA.stop();
    await simB.stop();
  }
});
