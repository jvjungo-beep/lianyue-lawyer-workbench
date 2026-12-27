import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const sandbox = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'worklog-v2-real-'));
process.env.CASE_STORAGE_ROOT = path.join(sandbox, 'private-db');
process.env.TEAM_COLLAB_DATA_ROOT = path.join(sandbox, 'private-collab');
process.env.TEAM_TODO_DATA_ROOT = path.join(sandbox, 'private-team-config');
process.env.COLLAB_MODE = 'local';

const {
  startRealV2Env, centralFetch, memberSessionConfirmationProof
} = await import('./helpers/realCollabV2Harness.js');
const { getDb, closeDb } = await import('../db.js');
const { findProjectedLogV2, listUnifiedWorkLogsV2 } = await import('../modules/teamCollab/logQuery.js');
const { listProjectionRowsV2, decryptProjectionRowV2, getSyncStateV2 } = await import('../modules/teamCollab/logLocalStoreV2.js');
const { getProfileKey } = await import('../modules/teamCollab/logProfiles.js');
const { removeTempDir } = await import('./helpers/winCompat.js');

let env: Awaited<ReturnType<typeof startRealV2Env>>;
let accountSeq = 0;

before(async () => { env = await startRealV2Env(); });
after(async () => {
  await env?.stop();
  closeDb();
  await removeTempDir(sandbox);
});

async function freshSpace(deviceIds: string[], prefix: string) {
  accountSeq += 1;
  const account = { subject: `real-account-${prefix}-${accountSeq}`, displayName: `真实联调律师${accountSeq}` };
  const sessions = [];
  for (const deviceId of deviceIds) {
    sessions.push(await env.exchange(account, `${prefix}-${deviceId}`));
  }
  const workspaceId = sessions[0]!.workspaceId;
  for (const session of sessions) assert.equal(session.workspaceId, workspaceId);
  await env.enablePersonalSync(workspaceId);
  const portableCaseId = `real-case-${prefix}-${randomUUID().slice(0, 6)}`;
  await env.seedCase(workspaceId, portableCaseId);
  return { account, sessions, workspaceId, portableCaseId };
}

async function bindProfile(session: Awaited<ReturnType<typeof env.exchange>>) {
  const profile = await env.startLocalProfile(session);
  await env.syncLocal(profile.profileId);
  return profile;
}

async function localCreate(profileId: string, portableCaseId: string, content: string, extra: Record<string, unknown> = {}) {
  const operationId = `real-create-${randomUUID()}`;
  const logId = typeof extra.logId === 'string' ? extra.logId : `real-log-${randomUUID().slice(0, 8)}`;
  const response = await env.localInject('POST', '/api/team-collab/v2/logs', {
    profileId, portableCaseId, logDate: '2026-12-24', content, operationId, logId, ...extra
  });
  assert.equal(response.statusCode, 200, response.body);
  const outbox = response.json().outbox;
  assert.equal(outbox.state, 'committed', response.body);
  return { logId, operationId };
}

async function localDelete(profileId: string, logId: string, expectedRevision: number) {
  const preview = await env.localInject('POST', `/api/team-collab/v2/logs/${logId}/delete-preview`, { profileId, expectedRevision });
  assert.equal(preview.statusCode, 200, preview.body);
  const deleted = await env.localInject('POST', `/api/team-collab/v2/logs/${logId}/delete`, {
    profileId, expectedRevision, reason: '真实联调合成删除', previewToken: preview.json().previewToken
  });
  assert.equal(deleted.statusCode, 200, deleted.body);
  return deleted.json().outbox;
}

async function localUpdate(profileId: string, logId: string, expectedRevision: number, content: string) {
  const operationId = `real-update-${randomUUID()}`;
  const response = await env.localInject('PATCH', `/api/team-collab/v2/logs/${logId}`, {
    profileId, expectedRevision, content, operationId
  });
  assert.equal(response.statusCode, 200, response.body);
  return response.json().outbox;
}

function projectedLogIds(profileId: string): string[] {
  const key = getProfileKey(profileId);
  return listProjectionRowsV2(getDb(), profileId)
    .filter((row) => row.deleted === 0)
    .map((row) => String(decryptProjectionRowV2(key, row).logId));
}

test('P0-1 真实中央：快照分页期间并发编辑既有日志，verify 仍按原 H 通过且不丢条目', async () => {
  const { sessions, portableCaseId } = await freshSpace(['dev1', 'dev2'], 'p01');
  const owner = sessions[0]!;
  const reader = sessions[1]!;
  const logA = `p01-a-${randomUUID().slice(0, 6)}`;
  const logB = `p01-b-${randomUUID().slice(0, 6)}`;
  for (const [logId, content] of [[logA, 'P0-1 第一条正文'], [logB, 'P0-1 第二条正文']] as const) {
    const operationId = `p01-create-${logId}`;
    const response = await centralFetch(env, owner, 'POST', `/v2/workspaces/${owner.workspaceId}/logs`, {
      protocolVersion: 2, operationId, epoch: owner.epoch, authzVersion: owner.authzVersion,
      logId, portableCaseId, logDate: '2026-12-24', content, audience: 'personal'
    }, operationId);
    assert.equal(response.status, 200, JSON.stringify(response.body));
  }
  const first = await centralFetch<any>(env, reader, 'GET',
    `/v2/workspaces/${reader.workspaceId}/snapshot?purpose=sync&pageSize=1`);
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.totalCount, 2);
  assert.equal(first.body.items.length, 1);
  assert.equal(first.body.items[0].objectId, logA);
  const snapshotWatermark = first.body.watermark;

  // 在第一页与第二页之间并发编辑已存在于快照中的 L1：可变 work_logs.last_seq 会超过 H。
  const patchOp = `p01-edit-${randomUUID()}`;
  const edited = await centralFetch(env, owner, 'PATCH',
    `/v2/workspaces/${owner.workspaceId}/logs/${logA}`, {
      protocolVersion: 2, operationId: patchOp, epoch: owner.epoch, authzVersion: owner.authzVersion,
      expectedRevision: 1, content: 'P0-1 第一条正文（并发编辑）'
    }, patchOp);
  assert.equal(edited.status, 200, JSON.stringify(edited.body));

  const second = await centralFetch<any>(env, reader, 'GET',
    `/v2/workspaces/${reader.workspaceId}/snapshot?purpose=sync&snapshotId=${first.body.snapshotId}&pageToken=${encodeURIComponent(first.body.nextPageToken)}&pageSize=1`);
  assert.equal(second.status, 200, JSON.stringify(second.body));
  assert.equal(second.body.watermark, snapshotWatermark, '续页仍使用原快照 H');
  assert.equal(second.body.items.length, 1);
  assert.equal(second.body.items[0].objectId, logB);

  const verify = await centralFetch<any>(env, reader, 'GET',
    `/v2/workspaces/${reader.workspaceId}/snapshot/${first.body.snapshotId}/verify`);
  assert.equal(verify.status, 200, JSON.stringify(verify.body));
  assert.equal(verify.body.valid, true);
  assert.equal(verify.body.totalCount, 2);
  assert.equal(verify.body.watermark, snapshotWatermark);

  // 从原 H 拉取增量：应得到对 L1 的 v2 编辑事件，前序版本 1 -> 2 连续。
  const cursor = encodeURIComponent(first.body.resumeCursor);
  const events = await centralFetch<any>(env, reader, 'GET',
    `/v2/workspaces/${reader.workspaceId}/events?after=${cursor}&limit=200`);
  assert.equal(events.status, 200, JSON.stringify(events.body));
  assert.equal(events.body.events.length, 1);
  assert.equal(events.body.events[0].objectId, logA);
  assert.equal(events.body.events[0].previousRevision, 1);
  assert.equal(events.body.events[0].newRevision, 2);
  assert.equal(events.body.events[0].payload.content, 'P0-1 第一条正文（并发编辑）');
});

test('P0-2 真实中央+本机联调：编辑/删除既有日志与新建后删除，增量 410 后锁定重建快照而非永久卡死', async () => {
  const { sessions, portableCaseId } = await freshSpace(['dev1', 'dev2'], 'p02');
  const owner = sessions[0]!;
  const peer = sessions[1]!;
  const ownerProfile = await bindProfile(owner);
  const peerProfile = await bindProfile(peer);
  await env.syncLocal(peerProfile.profileId);

  const first = await localCreate(ownerProfile.profileId, portableCaseId, 'P0-2 初始正文-v1');
  await env.syncLocal(peerProfile.profileId);
  assert.equal(findProjectedLogV2(getDb(), peerProfile.profileId, first.logId)?.payload.content, 'P0-2 初始正文-v1');

  // 设备 1 编辑 v2 后删除 v3；设备 2 的游标还停在 v1 之后。
  const updated = await localUpdate(ownerProfile.profileId, first.logId, 1, 'P0-2 编辑正文-v2');
  assert.equal(updated.state, 'committed');
  const deleted = await localDelete(ownerProfile.profileId, first.logId, 2);
  assert.equal(deleted.state, 'committed');

  const resynced = await env.syncLocal(peerProfile.profileId);
  assert.equal(resynced.rebuilt, true, '中央检测到删除导致历史事件跳过时必须 410 并重建快照');
  assert.equal(findProjectedLogV2(getDb(), peerProfile.profileId, first.logId), null, '重建后删除标记生效');
  const rows = listProjectionRowsV2(getDb(), peerProfile.profileId).filter((row) => row.log_id === first.logId);
  assert.equal(rows.length, 1);
  assert.equal(Number(rows[0]!.deleted), 1);
  assert.equal(Number(rows[0]!.revision), 3);

  // 新建后立即删除（游标在创建之前）：同样必须重建并看到删除标记，而不是版本链断裂。
  const transient = await localCreate(ownerProfile.profileId, portableCaseId, 'P0-2 新建后删除');
  const transientDeleted = await localDelete(ownerProfile.profileId, transient.logId, 1);
  assert.equal(transientDeleted.state, 'committed');
  const resynced2 = await env.syncLocal(peerProfile.profileId);
  assert.equal(resynced2.rebuilt, true);
  const transientRows = listProjectionRowsV2(getDb(), peerProfile.profileId).filter((row) => row.log_id === transient.logId);
  assert.equal(transientRows.length, 1);
  assert.equal(Number(transientRows[0]!.deleted), 1);
  assert.equal(Number(transientRows[0]!.revision), 2);
  // 后续同步恢复正常增量，不再卡死。
  const nextSync = await env.syncLocal(peerProfile.profileId);
  assert.equal(nextSync.rebuilt, false);
});

test('P0-3 真实客户端设备吊销：本机代理用工作台会话预览凭证+会话令牌签名吊销丢失设备，不依赖服务端 confirmationSecret', async () => {
  const { sessions } = await freshSpace(['lost-device', 'home-device'], 'p03');
  const lost = sessions[0]!;
  const home = sessions[1]!;
  const lostProfile = await bindProfile(lost);
  const homeProfile = await bindProfile(home);
  assert.equal(lostProfile.memberUuid, homeProfile.memberUuid);

  const preview = await env.localInject('POST',
    `/api/team-collab/v2/profiles/${homeProfile.profileId}/devices/${lostProfile.deviceId}/revoke-preview`, {});
  assert.equal(preview.statusCode, 200, preview.body);
  assert.equal(preview.json().preview.deviceId, lostProfile.deviceId);
  assert.equal(preview.json().preview.sessionRevision, 1);
  assert.ok(preview.json().previewToken);

  // 仅凭 JSON 或旧式确认头不能吊销。
  const withoutToken = await env.localInject('POST',
    `/api/team-collab/v2/profiles/${homeProfile.profileId}/devices/${lostProfile.deviceId}/revoke`, {
      expectedRevision: 1, reason: '丢机吊销'
    });
  assert.equal(withoutToken.statusCode, 403, withoutToken.body);
  assert.equal(withoutToken.json().code, 'PREVIEW_REQUIRED');

  const revoked = await env.localInject('POST',
    `/api/team-collab/v2/profiles/${homeProfile.profileId}/devices/${lostProfile.deviceId}/revoke`, {
      expectedRevision: 1, reason: '设备丢失，用户确认吊销', previewToken: preview.json().previewToken
    });
  assert.equal(revoked.statusCode, 200, revoked.body);
  assert.equal(revoked.json().revoked, true);

  const lostWho = await centralFetch(env, lost, 'GET', `/v2/workspaces/${lost.workspaceId}/whoami`);
  assert.equal(lostWho.status, 401, JSON.stringify(lostWho.body));
  assert.equal(lostWho.body.error.code, 'DEVICE_REVOKED');
  const homeWho = await centralFetch(env, home, 'GET', `/v2/workspaces/${home.workspaceId}/whoami`);
  assert.equal(homeWho.status, 200, JSON.stringify(homeWho.body));

  // 同一预览凭证不可复用。
  const reuse = await env.localInject('POST',
    `/api/team-collab/v2/profiles/${homeProfile.profileId}/devices/${lostProfile.deviceId}/revoke`, {
      expectedRevision: 1, reason: '重复吊销', previewToken: preview.json().previewToken
    });
  assert.equal(reuse.statusCode, 409, reuse.body);
  assert.equal(reuse.json().code, 'PREVIEW_CONSUMED');
});

test('P0-4 真实本机代理：工作台会话隔离覆盖 GET/写接口，删除/恢复/清稿必须绑定交互预览凭证', async () => {
  const { sessions, portableCaseId } = await freshSpace(['workbench-device'], 'p04');
  const session = sessions[0]!;
  const profile = await bindProfile(session);

  // 无会话令牌：GET 与写接口都拒绝；伪造静态工作台头也不能替代。
  const noSession = await env.localApp.inject({ method: 'GET', url: '/api/team-collab/v2/profiles' });
  assert.equal(noSession.statusCode, 403, noSession.body);
  assert.equal(JSON.parse(noSession.body).code, 'WORKBENCH_SESSION_REQUIRED');
  const staticHeaderOnly = await env.localApp.inject({
    method: 'GET', url: '/api/team-collab/v2/profiles',
    headers: { 'x-litigation-workbench': '1', 'x-litigation-direct-user': '1' }
  });
  assert.equal(staticHeaderOnly.statusCode, 403, staticHeaderOnly.body);
  const writeNoSession = await env.localApp.inject({
    method: 'POST', url: '/api/team-collab/v2/sync', headers: { 'content-type': 'application/json' },
    payload: JSON.stringify({ profileId: profile.profileId })
  });
  assert.equal(writeNoSession.statusCode, 403, writeNoSession.body);

  // P1-B：旧的无认证全局会话接口已移除；伪造 Origin/Referer/Sec-Fetch-Site 无法取得会话或 CSRF。
  const forgedOriginHeaders = {
    host: '127.0.0.1:3090', origin: 'http://127.0.0.1:3090',
    referer: 'http://127.0.0.1:3090/', 'sec-fetch-site': 'same-origin'
  };
  const legacySession = await env.localApp.inject({ method: 'GET', url: '/api/workbench/session', headers: forgedOriginHeaders });
  assert.equal(legacySession.statusCode, 404, legacySession.body);
  const forgedBootstrap = await env.localApp.inject({
    method: 'POST', url: '/api/workbench/session/bootstrap',
    headers: { ...forgedOriginHeaders, 'content-type': 'application/json' },
    payload: JSON.stringify({ ticket: 'forged-ticket-012345678901234567890123456789' })
  });
  assert.equal(forgedBootstrap.statusCode, 401, forgedBootstrap.body);
  assert.equal(forgedBootstrap.body.includes('csrfToken'), false);
  assert.equal(forgedBootstrap.headers['set-cookie'], undefined);
  const noTicketBootstrap = await env.localApp.inject({
    method: 'POST', url: '/api/workbench/session/bootstrap',
    headers: { ...forgedOriginHeaders, 'content-type': 'application/json' }, payload: '{}'
  });
  assert.equal(noTicketBootstrap.statusCode, 401, noTicketBootstrap.body);
  const replayBootstrap = await env.localApp.inject({
    method: 'POST', url: '/api/workbench/session/bootstrap',
    headers: { ...forgedOriginHeaders, 'content-type': 'application/json' },
    payload: JSON.stringify({ ticket: env.consumedBootstrapTicket })
  });
  assert.equal(replayBootstrap.statusCode, 401, replayBootstrap.body);
  assert.equal(replayBootstrap.body.includes('csrfToken'), false);
  const forgedCsrf = await env.localApp.inject({ method: 'GET', url: '/api/workbench/session/csrf', headers: forgedOriginHeaders });
  assert.equal(forgedCsrf.statusCode, 403, forgedCsrf.body);
  assert.equal(forgedCsrf.body.includes('csrfToken'), false);
  // 一次性票据换得的 Cookie 必须 HttpOnly + SameSite=Strict；CSRF 只存在内存/响应，不写入进程环境变量。
  assert.match(env.workbenchSetCookie, /HttpOnly/i);
  assert.match(env.workbenchSetCookie, /SameSite=Strict/i);
  assert.equal(Object.values(process.env).some((value) => typeof value === 'string'
    && (value === env.workbenchToken || value === env.consumedBootstrapTicket)), false,
  '工作台 CSRF 令牌与启动票据不得写入环境变量（MCP/dsh 子进程无法继承）');
  const cookieWithoutCsrf = await env.localApp.inject({
    method: 'GET', url: '/api/team-collab/v2/profiles', headers: { cookie: env.workbenchCookie }
  });
  assert.equal(cookieWithoutCsrf.statusCode, 403, cookieWithoutCsrf.body);
  assert.equal(cookieWithoutCsrf.json().code, 'WORKBENCH_SESSION_REQUIRED');
  const wrongCsrf = await env.localApp.inject({
    method: 'GET', url: '/api/team-collab/v2/profiles',
    headers: { cookie: env.workbenchCookie, 'x-litigation-csrf-token': 'wrong-csrf-token-01234567890123456789' }
  });
  assert.equal(wrongCsrf.statusCode, 403, wrongCsrf.body);
  const csrfRefresh = await env.localApp.inject({
    method: 'GET', url: '/api/workbench/session/csrf', headers: { cookie: env.workbenchCookie }
  });
  assert.equal(csrfRefresh.statusCode, 200, csrfRefresh.body);
  assert.equal(JSON.parse(csrfRefresh.body).csrfToken, env.workbenchCsrfToken);

  const created = await localCreate(profile.profileId, portableCaseId, 'P0-4 初始正文');
  // P1-B 回归：伪造 Origin/Referer 的本机进程/脚本拿不到会话，无法发起删除/吊销前甚至无法进入预览或确认。
  const forgedWriteHeaders = {
    ...forgedOriginHeaders, 'content-type': 'application/json',
    'x-litigation-workbench': '1', 'x-litigation-direct-user': '1'
  };
  const forgedNoSessionDeletePreview = await env.localApp.inject({
    method: 'POST', url: `/api/team-collab/v2/logs/${created.logId}/delete-preview`,
    headers: forgedWriteHeaders, payload: JSON.stringify({ profileId: profile.profileId, expectedRevision: 1 })
  });
  assert.equal(forgedNoSessionDeletePreview.statusCode, 403, forgedNoSessionDeletePreview.body);
  assert.equal(forgedNoSessionDeletePreview.json().code, 'WORKBENCH_SESSION_REQUIRED');
  const forgedNoSessionDelete = await env.localApp.inject({
    method: 'POST', url: `/api/team-collab/v2/logs/${created.logId}/delete`,
    headers: forgedWriteHeaders, payload: JSON.stringify({
      profileId: profile.profileId, expectedRevision: 1, reason: '伪造头代签删除', userConfirmed: true
    })
  });
  assert.equal(forgedNoSessionDelete.statusCode, 403, forgedNoSessionDelete.body);
  assert.equal(forgedNoSessionDelete.json().code, 'WORKBENCH_SESSION_REQUIRED');
  const forgedNoSessionRevokePreview = await env.localApp.inject({
    method: 'POST', url: `/api/team-collab/v2/profiles/${profile.profileId}/devices/${profile.deviceId}/revoke-preview`,
    headers: forgedWriteHeaders, payload: '{}'
  });
  assert.equal(forgedNoSessionRevokePreview.statusCode, 403, forgedNoSessionRevokePreview.body);
  assert.equal(forgedNoSessionRevokePreview.json().code, 'WORKBENCH_SESSION_REQUIRED');
  const forgedNoSessionRevoke = await env.localApp.inject({
    method: 'POST', url: `/api/team-collab/v2/profiles/${profile.profileId}/devices/${profile.deviceId}/revoke`,
    headers: forgedWriteHeaders, payload: JSON.stringify({ expectedRevision: 1, reason: '伪造头代签吊销', userConfirmed: true })
  });
  assert.equal(forgedNoSessionRevoke.statusCode, 403, forgedNoSessionRevoke.body);
  assert.equal(forgedNoSessionRevoke.json().code, 'WORKBENCH_SESSION_REQUIRED');
  const stillThereBefore = await centralFetch(env, session, 'GET', `/v2/workspaces/${session.workspaceId}/logs/${created.logId}`);
  assert.equal(stillThereBefore.status, 200, JSON.stringify(stillThereBefore.body));
  // 仅凭 userConfirmed: true 不再代签中央确认。
  const forgedDelete = await env.localInject('POST', `/api/team-collab/v2/logs/${created.logId}/delete`, {
    profileId: profile.profileId, expectedRevision: 1, reason: '尝试绕过预览', userConfirmed: true
  });
  assert.equal(forgedDelete.statusCode, 400, forgedDelete.body);
  const withoutPreview = await env.localInject('POST', `/api/team-collab/v2/logs/${created.logId}/delete`, {
    profileId: profile.profileId, expectedRevision: 1, reason: '缺少预览凭证'
  });
  assert.equal(withoutPreview.statusCode, 403, withoutPreview.body);
  assert.equal(withoutPreview.json().code, 'PREVIEW_REQUIRED');
  const stillThere = await centralFetch(env, session, 'GET', `/v2/workspaces/${session.workspaceId}/logs/${created.logId}`);
  assert.equal(stillThere.status, 200, JSON.stringify(stillThere.body));

  // 更新后恢复预览必须返回 previewToken；缺少 token 拒绝，带有效 token 成功。
  const updated = await localUpdate(profile.profileId, created.logId, 1, 'P0-4 编辑正文-v2');
  assert.equal(updated.state, 'committed');
  const restorePreview = await env.localInject('POST', `/api/team-collab/v2/logs/${created.logId}/restore-preview`, {
    profileId: profile.profileId, expectedRevision: 2, sourceRevision: 1
  });
  assert.equal(restorePreview.statusCode, 200, restorePreview.body);
  assert.ok(restorePreview.json().previewToken);
  const restoreNoToken = await env.localInject('POST', `/api/team-collab/v2/logs/${created.logId}/restore`, {
    profileId: profile.profileId, expectedRevision: 2, sourceRevision: 1,
    sourceDigest: restorePreview.json().preview.sourceDigest, reason: '尝试无凭证恢复', operationId: `restore-bad-${randomUUID()}`
  });
  assert.equal(restoreNoToken.statusCode, 403, restoreNoToken.body);
  const restored = await env.localInject('POST', `/api/team-collab/v2/logs/${created.logId}/restore`, {
    profileId: profile.profileId, expectedRevision: 2, sourceRevision: 1,
    sourceDigest: restorePreview.json().preview.sourceDigest, reason: '经预览确认恢复',
    operationId: `restore-ok-${randomUUID()}`, previewToken: restorePreview.json().previewToken
  });
  assert.equal(restored.statusCode, 200, restored.body);
  assert.equal(restored.json().outbox.state, 'committed');

  // 清稿同样必须绑定 clear-preview 凭证。
  const draft = await env.localInject('PUT', '/api/team-collab/v2/drafts/draft-p04', {
    profileId: profile.profileId, date: '2026-12-24', content: 'P0-4 草稿正文', clientVisible: false
  });
  assert.equal(draft.statusCode, 200, draft.body);
  const clearWithout = await env.localInject('DELETE', '/api/team-collab/v2/drafts/draft-p04', {
    profileId: profile.profileId, expectedVersion: 1
  });
  assert.equal(clearWithout.statusCode, 403, clearWithout.body);
  const clearPreview = await env.localInject('POST', '/api/team-collab/v2/drafts/draft-p04/clear-preview', {
    profileId: profile.profileId
  });
  assert.equal(clearPreview.statusCode, 200, clearPreview.body);
  const cleared = await env.localInject('DELETE', '/api/team-collab/v2/drafts/draft-p04', {
    profileId: profile.profileId, expectedVersion: 1, previewToken: clearPreview.json().previewToken
  });
  assert.equal(cleared.statusCode, 200, cleared.body);
});

test('P1-1 真实中央+本机联调：同事务尾部隐藏事件不阻断增量同步', async () => {
  const { sessions, portableCaseId } = await freshSpace(['hidden-tail'], 'p11');
  const session = sessions[0]!;
  const profile = await bindProfile(session);
  const initial = await env.syncLocal(profile.profileId);
  const baseSeq = Number(initial.watermark);
  const tx = randomUUID();
  const visibleLogId = `p11-visible-${randomUUID().slice(0, 6)}`;
  const hiddenLogId = `p11-hidden-${randomUUID().slice(0, 6)}`;
  // index 1 可见（personal），index 2 隐藏（team）：全局事务末序号 > 可见事务末序号。
  await env.seedRawLog({
    workspaceId: session.workspaceId, memberUuid: session.memberUuid,
    portableCaseId, logId: visibleLogId, logDate: '2026-12-24', content: 'P1-1 可见正文',
    audience: 'personal', startSeq: baseSeq, transactionId: tx, transactionIndex: 1, transactionCount: 2
  });
  await env.seedRawLog({
    workspaceId: session.workspaceId, memberUuid: session.memberUuid,
    portableCaseId, logId: hiddenLogId, logDate: '2026-12-24', content: 'P1-1 隐藏团队正文',
    audience: 'team', startSeq: baseSeq, transactionId: tx, transactionIndex: 2, transactionCount: 2
  });
  const synced = await env.syncLocal(profile.profileId);
  assert.equal(synced.applied, 1, '隐藏尾事件不得导致 EVENT_TRANSACTION_INVALID 或整笔丢失');
  assert.equal(synced.rebuilt, false);
  assert.equal(findProjectedLogV2(getDb(), profile.profileId, visibleLogId)?.payload.content, 'P1-1 可见正文');
  assert.equal(findProjectedLogV2(getDb(), profile.profileId, hiddenLogId), null);
});

test('P1-4 真实中央：restore-preview/confirmations 补齐 history/view_deleted 与写锁内复验', async () => {
  const { sessions, portableCaseId } = await freshSpace(['p14'], 'p14');
  const session = sessions[0]!;
  const profile = await bindProfile(session);
  const created = await localCreate(profile.profileId, portableCaseId, 'P1-4 初始正文');
  await localUpdate(profile.profileId, created.logId, 1, 'P1-4 当前正文');

  // 拒绝 history：restore-preview 不得泄露历史来源正文。
  const denyHistory = randomUUID();
  await env.centralPool.query(`
    INSERT INTO log_denies(workspace_id, deny_id, subject_member_uuid, scope_type, scope_id, actions, reason, created_by)
    VALUES ($1,$2,$3,'log',$4,$5::text[],'拒绝历史',$3)
  `, [session.workspaceId, denyHistory, session.memberUuid, created.logId, ['history']]);
  const blockedPreview = await env.localInject('POST', `/api/team-collab/v2/logs/${created.logId}/restore-preview`, {
    profileId: profile.profileId, expectedRevision: 2, sourceRevision: 1
  });
  assert.ok([403, 404].includes(blockedPreview.statusCode), blockedPreview.body);
  assert.equal(blockedPreview.body.includes('P1-4 初始正文'), false, '拒绝时不得返回历史正文');
  await env.centralPool.query('UPDATE log_denies SET revoked_at = now() WHERE workspace_id=$1 AND deny_id=$2',
    [session.workspaceId, denyHistory]);

  // 删除后拒绝 view_deleted：恢复预览拒绝。
  const deleted = await localDelete(profile.profileId, created.logId, 2);
  assert.equal(deleted.state, 'committed');
  const denyDeleted = randomUUID();
  await env.centralPool.query(`
    INSERT INTO log_denies(workspace_id, deny_id, subject_member_uuid, scope_type, scope_id, actions, reason, created_by)
    VALUES ($1,$2,$3,'log',$4,$5::text[],'拒绝已删',$3)
  `, [session.workspaceId, denyDeleted, session.memberUuid, created.logId, ['view_deleted']]);
  const blockedDeleted = await env.localInject('POST', `/api/team-collab/v2/logs/${created.logId}/restore-preview`, {
    profileId: profile.profileId, expectedRevision: 3, sourceRevision: 1
  });
  assert.ok([403, 404].includes(blockedDeleted.statusCode), blockedDeleted.body);
  await env.centralPool.query('UPDATE log_denies SET revoked_at = now() WHERE workspace_id=$1 AND deny_id=$2',
    [session.workspaceId, denyDeleted]);

  // 未删除日志的 restore_log 确认必须 409；被拒绝 history 的确认必须 403。
  const active = await localCreate(profile.profileId, portableCaseId, 'P1-4 未删除日志');
  const confirmBody = (operationId: string, logId: string, expectedRevision: number) => {
    const confirmedAt = new Date().toISOString();
    const base = {
      protocolVersion: 2, operationId, epoch: session.epoch, authzVersion: session.authzVersion,
      targetOperationId: operationId, action: 'restore_log', logId, expectedRevision,
      sourceRevision: 1, sourceDigest: 'a'.repeat(64), reason: 'P1-4 确认校验',
      approval: { kind: 'member_session_double_check', acknowledgement: 'CONFIRM', confirmedAt, proof: '' }
    } as any;
    base.approval.proof = memberSessionConfirmationProof(session.token, {
      workspaceId: session.workspaceId, memberUuid: session.memberUuid, deviceId: session.deviceId
    }, base);
    return base;
  };
  const activeConfirm = confirmBody(`p14-active-${randomUUID()}`, active.logId, 1);
  const nonDeleted = await centralFetch(env, session, 'POST', `/v2/workspaces/${session.workspaceId}/confirmations`,
    activeConfirm, activeConfirm.operationId);
  assert.equal(nonDeleted.status, 409, JSON.stringify(nonDeleted.body));

  const denyHistory2 = randomUUID();
  await env.centralPool.query(`
    INSERT INTO log_denies(workspace_id, deny_id, subject_member_uuid, scope_type, scope_id, actions, reason, created_by)
    VALUES ($1,$2,$3,'log',$4,$5::text[],'拒绝历史2',$3)
  `, [session.workspaceId, denyHistory2, session.memberUuid, created.logId, ['history']]);
  const deletedConfirm = confirmBody(`p14-deleted-${randomUUID()}`, created.logId, 3);
  const deniedConfirm = await centralFetch(env, session, 'POST', `/v2/workspaces/${session.workspaceId}/confirmations`,
    deletedConfirm, deletedConfirm.operationId);
  assert.equal(deniedConfirm.status, 403, JSON.stringify(deniedConfirm.body));
  await env.centralPool.query('UPDATE log_denies SET revoked_at = now() WHERE workspace_id=$1 AND deny_id=$2',
    [session.workspaceId, denyHistory2]);
});

test('P1-5/P1-6 真实中央：操作回查 not_found 带 epoch/实例/审计并受连续 H 保护；已删列表分页真实游标', async () => {
  const { sessions, portableCaseId } = await freshSpace(['p156'], 'p15');
  const session = sessions[0]!;
  const profile = await bindProfile(session);

  const unknownOp = `p15-never-${randomUUID()}`;
  const unknown = await centralFetch<any>(env, session, 'GET',
    `/v2/workspaces/${session.workspaceId}/operations/${unknownOp}`);
  assert.equal(unknown.status, 200, JSON.stringify(unknown.body));
  assert.equal(unknown.body.status, 'not_found');
  assert.equal(unknown.body.epoch, session.epoch);
  assert.equal(unknown.body.serverInstanceId, 'real-central-instance');
  const audit = await env.centralPool.query(
    "SELECT count(*)::int AS count FROM access_audit WHERE workspace_id=$1 AND action='worklog.operation.query' AND object_id=$2",
    [session.workspaceId, unknownOp]
  );
  assert.equal(audit.rows[0]!.count, 1);

  // 人工制造连续水位缺口：not_found 不得被宣称为权威未执行。
  const head = await env.centralPool.query('SELECT head_seq FROM workspace_heads WHERE workspace_id=$1', [session.workspaceId]);
  const headSeq = Number(head.rows[0]!.head_seq);
  if (headSeq > 0) {
    await env.centralPool.query('UPDATE workspace_heads SET durable_seq = $2 WHERE workspace_id=$1',
      [session.workspaceId, headSeq - 1]);
    const gap = await centralFetch<any>(env, session, 'GET',
      `/v2/workspaces/${session.workspaceId}/operations/${unknownOp}`);
    assert.equal(gap.status, 503, JSON.stringify(gap.body));
    assert.equal(gap.body.error.code, 'DURABILITY_NOT_READY');
    await env.centralPool.query('UPDATE workspace_heads SET durable_seq = head_seq WHERE workspace_id=$1', [session.workspaceId]);
  }

  // 3 条已删日志分页：每页真实游标，不重复第一页；篡改游标 410。
  const deletedIds: string[] = [];
  for (let index = 0; index < 3; index += 1) {
    const created = await localCreate(profile.profileId, portableCaseId, `P1-6 待删正文-${index}`);
    const deleted = await localDelete(profile.profileId, created.logId, 1);
    assert.equal(deleted.state, 'committed');
    deletedIds.push(created.logId);
  }
  const page1 = await centralFetch<any>(env, session, 'GET',
    `/v2/workspaces/${session.workspaceId}/logs/deleted?portableCaseId=${encodeURIComponent(portableCaseId)}&limit=2`);
  assert.equal(page1.status, 200, JSON.stringify(page1.body));
  assert.equal(page1.body.logs.length, 2);
  assert.ok(page1.body.nextPageToken);
  const page2 = await centralFetch<any>(env, session, 'GET',
    `/v2/workspaces/${session.workspaceId}/logs/deleted?portableCaseId=${encodeURIComponent(portableCaseId)}&limit=2&pageToken=${encodeURIComponent(page1.body.nextPageToken)}`);
  assert.equal(page2.status, 200, JSON.stringify(page2.body));
  assert.equal(page2.body.logs.length, 1);
  assert.equal(page2.body.nextPageToken, null);
  const allPageIds = [...page1.body.logs, ...page2.body.logs].map((item: any) => item.logId);
  assert.deepEqual([...allPageIds].sort(), [...deletedIds].sort(), '分页合并必须覆盖全部已删且不重复');
  const tampered = await centralFetch<any>(env, session, 'GET',
    `/v2/workspaces/${session.workspaceId}/logs/deleted?portableCaseId=${encodeURIComponent(portableCaseId)}&limit=2&pageToken=${encodeURIComponent(`${page1.body.nextPageToken}x`)}`);
  assert.equal(tampered.status, 410, JSON.stringify(tampered.body));
  assert.equal(tampered.body.error.code, 'CURSOR_EXPIRED');
});

test('P1-7 真实中央：同步探针使用工作区 read 而非 audit_read；拒绝 read 即失效，禁用 audit_read 不影响同步', async () => {
  const { sessions, portableCaseId } = await freshSpace(['p17'], 'p17');
  const session = sessions[0]!;
  const profile = await bindProfile(session);
  const created = await localCreate(profile.profileId, portableCaseId, 'P1-7 正文');

  // 撤销 audit_read 特权不应影响同步探针。
  await env.centralPool.query(`
    UPDATE log_privileges SET revoked_at = now()
    WHERE workspace_id=$1 AND member_uuid=$2 AND action='audit_read' AND revoked_at IS NULL
  `, [session.workspaceId, session.memberUuid]);
  const stillOk = await centralFetch<any>(env, session, 'GET',
    `/v2/workspaces/${session.workspaceId}/snapshot?purpose=sync`);
  assert.equal(stillOk.status, 200, JSON.stringify(stillOk.body));
  assert.equal(stillOk.body.totalCount, 1);
  const auditDenied = await centralFetch<any>(env, session, 'GET', `/v2/workspaces/${session.workspaceId}/audit`);
  assert.equal(auditDenied.status, 403, JSON.stringify(auditDenied.body));

  // 工作区级 read 拒绝必须阻断快照与增量探针，不能返回 200 空快照。
  const denyId = randomUUID();
  await env.centralPool.query(`
    INSERT INTO log_denies(workspace_id, deny_id, subject_member_uuid, scope_type, scope_id, actions, reason, created_by)
    VALUES ($1,$2,$3,'workspace','*',$4::text[],'拒绝读取',$3)
  `, [session.workspaceId, denyId, session.memberUuid, ['read']]);
  const blockedSnapshot = await centralFetch<any>(env, session, 'GET',
    `/v2/workspaces/${session.workspaceId}/snapshot?purpose=sync`);
  assert.equal(blockedSnapshot.status, 410, JSON.stringify(blockedSnapshot.body));
  const cursorRes = await centralFetch<any>(env, session, 'GET',
    `/v2/workspaces/${session.workspaceId}/snapshot?purpose=sync`);
  // 先撤销拒绝后重新走正常增量探针
  await env.centralPool.query('UPDATE log_denies SET revoked_at = now() WHERE workspace_id=$1 AND deny_id=$2',
    [session.workspaceId, denyId]);
  const okSnapshot = await centralFetch<any>(env, session, 'GET',
    `/v2/workspaces/${session.workspaceId}/snapshot?purpose=sync`);
  assert.equal(okSnapshot.status, 200, JSON.stringify(okSnapshot.body));
  const blockedCursor = encodeURIComponent(okSnapshot.body.resumeCursor);
  const denyId2 = randomUUID();
  await env.centralPool.query(`
    INSERT INTO log_denies(workspace_id, deny_id, subject_member_uuid, scope_type, scope_id, actions, reason, created_by)
    VALUES ($1,$2,$3,'workspace','*',$4::text[],'拒绝读取2',$3)
  `, [session.workspaceId, denyId2, session.memberUuid, ['read']]);
  const blockedEvents = await centralFetch<any>(env, session, 'GET',
    `/v2/workspaces/${session.workspaceId}/events?after=${blockedCursor}`);
  assert.equal(blockedEvents.status, 410, JSON.stringify(blockedEvents.body));
  await env.centralPool.query('UPDATE log_denies SET revoked_at = now() WHERE workspace_id=$1 AND deny_id=$2',
    [session.workspaceId, denyId2]);
  void cursorRes;
  void created;
});

test('P0-4/P1-8 本机读取响应统一 WorkLogV2ClientLog 字段：logDate 映射为 date 且返回 deleted/revision', async () => {
  const { sessions, portableCaseId } = await freshSpace(['fields'], 'p18');
  const session = sessions[0]!;
  const profile = await bindProfile(session);
  const created = await localCreate(profile.profileId, portableCaseId, 'P1-8 字段映射正文');
  await env.syncLocal(profile.profileId);
  const detail = await env.localInject('GET',
    `/api/team-collab/v2/logs/${created.logId}?profileId=${encodeURIComponent(profile.profileId)}`);
  assert.equal(detail.statusCode, 200, detail.body);
  const log = detail.json().log;
  assert.equal(log.id, created.logId);
  assert.equal(log.date, '2026-12-24');
  assert.equal(log.content, 'P1-8 字段映射正文');
  assert.equal(log.revision, 1);
  assert.equal(log.deleted, false);
  assert.equal(log.source, 'personal_sync');
  assert.equal(log.clientVisible, false);
  const unified = listUnifiedWorkLogsV2(getDb(), { profileId: profile.profileId, portableCaseId });
  assert.equal(unified.sources.personal_sync, 1);
  // P1-C：历史版本本机路由必须把中央 logDate 映射为 date（同时保留 logDate 兼容）。
  const versions = await env.localInject('GET',
    `/api/team-collab/v2/logs/${created.logId}/versions?profileId=${encodeURIComponent(profile.profileId)}`);
  assert.equal(versions.statusCode, 200, versions.body);
  const versionRows = versions.json().versions;
  assert.ok(Array.isArray(versionRows) && versionRows.length >= 1);
  assert.equal(versionRows[0].date, '2026-12-24');
  assert.equal(versionRows[0].logDate, '2026-12-24');
});

test('P2-C 本机代理吊销当前设备后立即锁定分区并清空游标，旧凭据无法继续同步', async () => {
  const { sessions, portableCaseId } = await freshSpace(['self-device'], 'p2c');
  const session = sessions[0]!;
  const profile = await bindProfile(session);
  await localCreate(profile.profileId, portableCaseId, 'P2-C 自吊销前正文');
  await env.syncLocal(profile.profileId);
  const before = await env.localInject('GET', `/api/team-collab/v2/status?profileId=${encodeURIComponent(profile.profileId)}`);
  assert.equal(before.statusCode, 200, before.body);
  assert.equal(before.json().status.locked, false);

  const preview = await env.localInject('POST',
    `/api/team-collab/v2/profiles/${profile.profileId}/devices/${profile.deviceId}/revoke-preview`, {});
  assert.equal(preview.statusCode, 200, preview.body);
  const revoked = await env.localInject('POST',
    `/api/team-collab/v2/profiles/${profile.profileId}/devices/${profile.deviceId}/revoke`, {
      expectedRevision: preview.json().preview.sessionRevision,
      reason: '用户确认注销当前设备', previewToken: preview.json().previewToken,
      operationId: `revoke-self-${randomUUID()}`
    });
  assert.equal(revoked.statusCode, 200, revoked.body);
  assert.equal(revoked.json().revoked, true);

  const status = await env.localInject('GET', `/api/team-collab/v2/status?profileId=${encodeURIComponent(profile.profileId)}`);
  assert.equal(status.statusCode, 200, status.body);
  assert.equal(status.json().status.locked, true, 'P2-C：自吊销后本机分区必须立即锁定');
  const lockedState = getSyncStateV2(getDb(), profile.profileId)!;
  assert.equal(lockedState.locked, 1);
  assert.equal(lockedState.applied_cursor, null, 'P2-C：自吊销后必须清空旧游标');
  assert.equal(lockedState.active_snapshot_id, null, 'P2-C：自吊销后必须清空旧快照绑定');
  const syncAfter = await env.localInject('POST', '/api/team-collab/v2/sync', { profileId: profile.profileId });
  assert.notEqual(syncAfter.statusCode, 200, syncAfter.body);
  assert.ok(['PROFILE_LOCKED', 'DEVICE_REVOKED'].includes(syncAfter.json().code), syncAfter.body);
});

test('P1-A 真实中央+本机：2,001 行单事务超限返回 410，本机锁定旧游标后重建快照恢复', async () => {
  const { sessions, portableCaseId, workspaceId } = await freshSpace(['bigtx-device'], 'p1a-real');
  const session = sessions[0]!;
  const profile = await bindProfile(session);
  const initial = await env.syncLocal(profile.profileId);
  const baseSeq = Number(initial.watermark);
  const tx = randomUUID();
  const opId = `real-bigtx-${randomUUID()}`;
  const logId = `real-bigtx-log-${randomUUID().slice(0, 8)}`;
  const eventId = randomUUID();
  const transactionCount = 2001;
  const seq1 = baseSeq + 1;
  const lastSeq = baseSeq + transactionCount;
  const client = await env.centralPool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`
      INSERT INTO collab_operations(
        workspace_id, operation_id, actor_member_uuid, operation_type, target_type, target_id,
        original_epoch, request_authz_version, request_fingerprint, execution_id, status,
        receipt, last_seq, completed_at
      ) VALUES ($1,$2,$3,'work_log','work_log',$4,$5,$6,$7,$8,'committed','{}'::jsonb,$9,now())
    `, [workspaceId, opId, session.memberUuid, logId, session.epoch, session.authzVersion,
      '0'.repeat(64), randomUUID(), lastSeq]);
    const payload = {
      logId, portableCaseId, caseName: '真实联调合成案', caseNumber: 'REAL-SYN-001',
      logDate: '2026-12-24', content: 'P1-A 真实 2001 行事务正文', authorMemberUuid: session.memberUuid,
      revision: 1, deleted: false, audience: 'personal', clientVisible: false, lastSeq: seq1
    };
    await client.query(`
      INSERT INTO collab_events(
        workspace_id, seq, event_id, transaction_id, transaction_index, transaction_count,
        operation_id, object_type, object_id, previous_revision, new_revision, action,
        actor_member_uuid, payload
      ) VALUES ($1,$2,$3,$4,1,$5,$6,'work_log',$7,NULL,1,'created',$8,$9::jsonb)
    `, [workspaceId, seq1, eventId, tx, transactionCount, opId, logId, session.memberUuid, JSON.stringify(payload)]);
    await client.query(`
      INSERT INTO collab_events(
        workspace_id, seq, event_id, transaction_id, transaction_index, transaction_count,
        operation_id, object_type, object_id, action, actor_member_uuid, payload
      )
      SELECT $1, $2 + g + 1, gen_random_uuid(), $3, g + 1, $4, $5, 'team_todo', 'hidden-' || g, 'hidden',
        $6, '{}'::jsonb
      FROM generate_series(1, $7) g
    `, [workspaceId, baseSeq, tx, transactionCount, opId, session.memberUuid, transactionCount - 1]);
    await client.query(`
      INSERT INTO work_logs(
        workspace_id, log_id, portable_case_id, case_name, case_number, log_date, content,
        author_member_uuid, current_revision, deleted, last_seq, client_visible, audience
      ) VALUES ($1,$2,$3,'真实联调合成案','REAL-SYN-001','2026-12-24','P1-A 真实 2001 行事务正文',$4,1,false,$5,false,'personal')
    `, [workspaceId, logId, portableCaseId, session.memberUuid, seq1]);
    await client.query(`
      INSERT INTO work_log_versions(
        workspace_id, log_id, revision, event_id, portable_case_id, case_name, case_number,
        log_date, content, author_member_uuid, operator_member_uuid, deleted
      ) VALUES ($1,$2,1,$3,$4,'真实联调合成案','REAL-SYN-001','2026-12-24','P1-A 真实 2001 行事务正文',$5,$5,false)
    `, [workspaceId, logId, eventId, portableCaseId, session.memberUuid]);
    await client.query(`
      INSERT INTO log_policy_versions(
        workspace_id, log_id, revision, event_id, audience, client_visible, classification,
        policy_revision, writer_member_uuid, actor_member_uuid
      ) VALUES ($1,$2,1,$3,'personal',false,'internal',1,$4,$4)
    `, [workspaceId, logId, eventId, session.memberUuid]);
    await client.query(`
      UPDATE workspace_heads SET head_seq = $2, durable_seq = $2, updated_at = now() WHERE workspace_id = $1
    `, [workspaceId, lastSeq]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally { client.release(); }

  const resynced = await env.syncLocal(profile.profileId);
  assert.equal(resynced.rebuilt, true, '中央 410 OVERSIZED_TRANSACTION_REBUILD_SNAPSHOT 必须触发本机重建快照');
  assert.equal(findProjectedLogV2(getDb(), profile.profileId, logId)?.payload.content, 'P1-A 真实 2001 行事务正文');
  const status = await env.localInject('GET', `/api/team-collab/v2/status?profileId=${encodeURIComponent(profile.profileId)}`);
  assert.equal(status.statusCode, 200, status.body);
  assert.equal(status.json().status.locked, false);
});

test('P2-2 真实现场：从未同步分区吊销当前设备后立即写入锁定态', async () => {
  const { sessions } = await freshSpace(['p22-never-synced'], 'p22');
  const session = sessions[0]!;
  // 只绑定分区，不执行首次同步。
  const profile = await env.startLocalProfile(session);
  assert.equal(getSyncStateV2(getDb(), profile.profileId), null);
  const preview = await env.localInject('POST',
    `/api/team-collab/v2/profiles/${profile.profileId}/devices/${profile.deviceId}/revoke-preview`, {});
  assert.equal(preview.statusCode, 200, preview.body);
  const revoked = await env.localInject('POST',
    `/api/team-collab/v2/profiles/${profile.profileId}/devices/${profile.deviceId}/revoke`, {
      expectedRevision: preview.json().preview.sessionRevision,
      reason: '用户确认注销未曾同步设备', previewToken: preview.json().previewToken,
      operationId: `revoke-never-synced-${randomUUID()}`
    });
  assert.equal(revoked.statusCode, 200, revoked.body);
  const status = await env.localInject('GET', `/api/team-collab/v2/status?profileId=${encodeURIComponent(profile.profileId)}`);
  assert.equal(status.statusCode, 200, status.body);
  assert.equal(status.json().status.locked, true, '从未同步分区自吊销后 locked 必须为 true');
  const state = getSyncStateV2(getDb(), profile.profileId);
  assert.ok(state, '必须补建 log_sync_v2 行');
  assert.equal(state.locked, 1);
  assert.equal(state.applied_cursor, null);
  assert.equal(state.snapshot_watermark, 0);
});
