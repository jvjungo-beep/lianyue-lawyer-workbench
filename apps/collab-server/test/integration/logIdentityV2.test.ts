import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { hashToken } from '../../src/auth.js';
import { deviceRevokeProof } from '../../src/routes/logSessions.js';
import { createSyntheticFixture } from '../../src/fixtures.js';
import {
  SYNTHETIC_ACCOUNTS, SYNTHETIC_CASES, SYNTHETIC_SAME_NAME_ACCOUNTS,
  enableSyntheticFlags, seedSyntheticCases
} from './logBoundaryFixtures.js';
import {
  TEST_IDENTITY_SECRET, assertOk, bindPersonalSession,
  exchangeSession, parseJson, startV2TestEnv, v2Read, v2Write,
  type V2TestEnv
} from './logV2TestHarness.js';

describe('M1.1 V2 身份、设备、协议分流与严格空间封旧路径', { timeout: 180_000 }, () => {
  let env: V2TestEnv;

  before(async () => { env = await startV2TestEnv(); });
  after(async () => { await env.stop(); });

  test('同一人两台设备共用成员号但分持令牌；吊销单设备不影响另一台', async () => {
    const device1 = await bindPersonalSession(env, env.appA, { account: SYNTHETIC_ACCOUNTS.A, deviceId: 'device-1' });
    const device2 = await bindPersonalSession(env, env.appA, { account: SYNTHETIC_ACCOUNTS.A, deviceId: 'device-2' });
    assert.equal(device1.workspaceId, device2.workspaceId, '同一人两设备共用个人空间');
    assert.equal(device1.memberUuid, device2.memberUuid, '同一人两设备共用成员号');
    assert.notEqual(device1.token, device2.token, '两设备必须分持不同令牌');
    assert.notEqual(device1.sessionId, device2.sessionId);
    const who1 = await v2Read(env.appA, `/v2/workspaces/${device1.workspaceId}/whoami`, device1.token);
    assertOk(who1, 'whoami device1');
    assert.equal(parseJson(who1).deviceId, 'device-1');
    const devices = parseJson(await v2Read(env.appA, `/v2/workspaces/${device1.workspaceId}/devices`, device1.token));
    assert.equal(devices.devices.length, 2);

    const confirmedAt = new Date().toISOString();
    const badProof = await v2Write(env.appA, 'POST',
      `/v2/workspaces/${device1.workspaceId}/devices/device-1/revoke`, device1.token, {
        operationId: `revoke-bad-${randomUUID()}`, expectedRevision: 1,
        confirmation: { kind: 'user_double_check', acknowledgement: 'CONFIRM', confirmedAt, proof: 'a'.repeat(64) }
      });
    assert.equal(badProof.statusCode, 403, badProof.body);
    assert.equal(parseJson(badProof).error.code, 'CONFIRMATION_INVALID');

    const proof = deviceRevokeProof(hashToken(device2.token), {
      kind: 'member_session_double_check',
      workspaceId: device1.workspaceId, memberUuid: device1.memberUuid, deviceId: 'device-1',
      expectedRevision: 1, confirmedAt, acknowledgement: 'CONFIRM'
    });
    const revoked = await v2Write(env.appA, 'POST',
      `/v2/workspaces/${device1.workspaceId}/devices/device-1/revoke`, device2.token, {
        operationId: `revoke-1-${randomUUID()}`, expectedRevision: 1,
        confirmation: { kind: 'member_session_double_check', acknowledgement: 'CONFIRM', confirmedAt, proof }
      });
    assertOk(revoked, 'revoke device1');
    assert.equal(parseJson(revoked).revoked, true);

    const afterRevoke = await v2Read(env.appA, `/v2/workspaces/${device1.workspaceId}/whoami`, device1.token);
    assert.equal(afterRevoke.statusCode, 401, afterRevoke.body);
    assert.equal(parseJson(afterRevoke).error.code, 'DEVICE_REVOKED');
    const otherStillWorks = await v2Read(env.appA, `/v2/workspaces/${device1.workspaceId}/whoami`, device2.token);
    assertOk(otherStillWorks, 'device2 still works');

    const replayRevoke = await v2Write(env.appA, 'POST',
      `/v2/workspaces/${device1.workspaceId}/devices/device-1/revoke`, device2.token, {
        operationId: `revoke-again-${randomUUID()}`, expectedRevision: 2,
        confirmation: { kind: 'member_session_double_check', acknowledgement: 'CONFIRM', confirmedAt, proof }
      });
    assert.equal(replayRevoke.statusCode, 403, '旧确认凭据绑定版本，不能复用');
  });

  test('同名异人必须隔离到不同账号、成员与个人空间；不能读取他人空间', async () => {
    const [firstAccount, secondAccount] = SYNTHETIC_SAME_NAME_ACCOUNTS;
    const first = await bindPersonalSession(env, env.appA, { account: firstAccount!, deviceId: 'same-name-1' });
    const second = await bindPersonalSession(env, env.appA, { account: secondAccount!, deviceId: 'same-name-2' });
    assert.equal(first.workspaceId === second.workspaceId, false, '同名异人不得共用工作区');
    assert.notEqual(first.memberUuid, second.memberUuid);
    const cross = await v2Read(env.appA, `/v2/workspaces/${first.workspaceId}/whoami`, second.token);
    assert.equal(cross.statusCode, 403, cross.body);
    const crossCreate = await v2Write(env.appA, 'POST', `/v2/workspaces/${first.workspaceId}/logs`, second.token, {
      protocolVersion: 2, operationId: `cross-${randomUUID()}`, epoch: 1, authzVersion: 1,
      logId: randomUUID(), portableCaseId: 'case-x', logDate: '2026-12-24', content: '越权正文', audience: 'personal'
    });
    assert.equal(crossCreate.statusCode, 403, crossCreate.body);
  });

  test('P 个人空间拒绝第二位成员（成员管理也不能加入），且伪造署名与签名无效', async () => {
    const owner = await bindPersonalSession(env, env.appA, { account: SYNTHETIC_ACCOUNTS.B, deviceId: 'owner-b' });
    await seedSyntheticCases(env.poolA, owner.workspaceId);
    const outsider = await bindPersonalSession(env, env.appA, { account: SYNTHETIC_ACCOUNTS.E, deviceId: 'outsider-e' });

    const teamJoin = await exchangeSession(env.appA, TEST_IDENTITY_SECRET, {
      account: SYNTHETIC_ACCOUNTS.E, deviceId: 'outsider-e-2',
      space: { kind: 'team', workspaceId: owner.workspaceId }
    });
    assert.equal(teamJoin.statusCode, 403, teamJoin.body);

    // 即使有人直接往数据库写入第二位成员，该成员也不得读写 P 空间。
    const outsiderUser = await env.poolA.query<{ user_id: string }>(
      'SELECT user_id FROM accounts WHERE issuer=$1 AND subject=$2',
      [SYNTHETIC_ACCOUNTS.E.issuer, SYNTHETIC_ACCOUNTS.E.subject]
    );
    const staffMember = randomUUID();
    const tokenId = randomUUID();
    const rawToken = `wlv2_${randomUUID()}-aaaaaaaaaaaaaaaaaaaaaaaaaaaa`;
    const sessionId = randomUUID();
    await env.poolA.query(
      `INSERT INTO members(workspace_id, member_uuid, display_name, role) VALUES ($1,$2,'越权成员','assistant')`,
      [owner.workspaceId, staffMember]
    );
    await env.poolA.query(
      `INSERT INTO member_bindings(workspace_id, member_uuid, user_id, kind) VALUES ($1,$2,$3,'staff')`,
      [owner.workspaceId, staffMember, outsiderUser.rows[0]!.user_id]
    );
    await env.poolA.query(
      `INSERT INTO member_tokens(workspace_id, token_id, member_uuid, token_hash, expires_at)
       VALUES ($1,$2,$3,$4, now() + interval '1 hour')`,
      [owner.workspaceId, tokenId, staffMember, hashToken(rawToken)]
    );
    await env.poolA.query(
      `INSERT INTO device_sessions(workspace_id, session_id, member_uuid, token_id, device_id, expires_at)
       VALUES ($1,$2,$3,$4,'staff-device', now() + interval '1 hour')`,
      [owner.workspaceId, sessionId, staffMember, tokenId]
    );
    const staffList = await v2Read(env.appA,
      `/v2/workspaces/${owner.workspaceId}/logs?portableCaseId=${SYNTHETIC_CASES.jia.portableCaseId}`, rawToken);
    assert.equal(staffList.statusCode, 404, staffList.body);
    const staffWhoami = parseJson(await v2Read(env.appA, `/v2/workspaces/${owner.workspaceId}/whoami`, rawToken));
    assert.deepEqual(staffWhoami.allowedActions, []);
    void outsider;

    // 伪造署名：篡改断言里的 displayName 而不重签，验签失败。
    const forgedEnvelope = {
      issuer: SYNTHETIC_ACCOUNTS.B.issuer,
      subject: SYNTHETIC_ACCOUNTS.B.subject,
      displayName: '伪造的他人署名',
      audience: 'litigation-workbench',
      nonce: `nonce-${randomUUID()}-0123456789`,
      issuedAt: new Date(Date.now() - 1000).toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      space: { kind: 'personal', createPersonal: true },
      device: { deviceId: 'forged-device' },
      assertion: 'f'.repeat(64)
    };
    const forged = await env.appA.inject({
      method: 'POST', url: '/v2/session/exchange',
      headers: { 'content-type': 'application/json' }, payload: JSON.stringify(forgedEnvelope)
    });
    assert.equal(forged.statusCode, 401, forged.body);

    // V2 新增请求体不接受自报作者/成员字段。
    const selfClaimed = await v2Write(env.appA, 'POST', `/v2/workspaces/${owner.workspaceId}/logs`, owner.token, {
      protocolVersion: 2, operationId: `claim-${randomUUID()}`, epoch: owner.epoch, authzVersion: owner.authzVersion,
      logId: randomUUID(), portableCaseId: SYNTHETIC_CASES.jia.portableCaseId, logDate: '2026-12-24',
      content: '正文', audience: 'personal', memberUuid: staffMember, authorMemberUuid: staffMember
    });
    assert.equal(selfClaimed.statusCode, 400, selfClaimed.body);
    assert.equal(parseJson(selfClaimed).error.code, 'VALIDATION_ERROR');
  });

  test('登录断言一次性 nonce 防重放，过期断言被拒绝', async () => {
    const nonce = `nonce-${randomUUID()}-replay-check`;
    const first = await exchangeSession(env.appA, TEST_IDENTITY_SECRET, {
      account: SYNTHETIC_ACCOUNTS.C, deviceId: 'replay-device', nonce
    });
    assertOk(first, 'first exchange');
    const replay = await exchangeSession(env.appA, TEST_IDENTITY_SECRET, {
      account: SYNTHETIC_ACCOUNTS.C, deviceId: 'replay-device', nonce
    });
    assert.equal(replay.statusCode, 401, replay.body);
    const expired = await exchangeSession(env.appA, TEST_IDENTITY_SECRET, {
      account: SYNTHETIC_ACCOUNTS.C, deviceId: 'expired-device',
      issuedAt: new Date(Date.now() - 10 * 60_000), expiresAt: new Date(Date.now() - 60_000)
    });
    assert.equal(expired.statusCode, 401, expired.body);
  });

  test('严格空间全部 V1 路由返回 426 且无业务数据；legacy 空间继续 V1', async () => {
    const owner = await bindPersonalSession(env, env.appA, { account: SYNTHETIC_ACCOUNTS.F, deviceId: 'legacy-block' });
    const v1Paths = [
      `/v1/workspaces/${owner.workspaceId}/whoami`,
      `/v1/workspaces/${owner.workspaceId}/snapshot?purpose=sync`,
      `/v1/workspaces/${owner.workspaceId}/events`,
      `/v1/workspaces/${owner.workspaceId}/logs`,
      `/v1/workspaces/${owner.workspaceId}/operations/op-x`,
      `/v1/workspaces/${owner.workspaceId}/admin/members`
    ];
    for (const path of v1Paths) {
      const response = await v1Get(env, path, owner.token);
      assert.equal(response.statusCode, 426, `${path}: ${response.body}`);
      assert.equal(parseJson(response).error.code, 'CLIENT_UPGRADE_REQUIRED');
    }
    // legacy 空间（旧夹具）继续 V1；且 V2 不得在 legacy 空间启用。
    const legacy = await createSyntheticFixture(env.poolA, `lianyue-pilot-legacy-${Date.now()}`);
    const legacyWho = await v1Get(env, `/v1/workspaces/${legacy.workspaceId}/whoami`, legacy.members[0]!.token);
    assertOk(legacyWho, 'legacy whoami');
    const v2OnLegacy = await v2Read(env.appA, `/v2/workspaces/${legacy.workspaceId}/whoami`, legacy.members[0]!.token);
    assert.equal(v2OnLegacy.statusCode, 409, v2OnLegacy.body);
    assert.equal(parseJson(v2OnLegacy).error.code, 'PROTOCOL_NOT_ENABLED');
  });

  test('功能开关默认关闭、由服务端按工作区灰度，未实施入口始终拒绝', async () => {
    const owner = await bindPersonalSession(env, env.appA, {
      account: SYNTHETIC_ACCOUNTS.D, deviceId: 'flag-device', enablePersonalSync: false
    });
    await seedSyntheticCases(env.poolA, owner.workspaceId);
    const who = parseJson(await v2Read(env.appA, `/v2/workspaces/${owner.workspaceId}/whoami`, owner.token));
    for (const flag of ['personalSync', 'teamLogs', 'caseChannels', 'importEnabled']) {
      assert.equal(who.flags[flag], false, `${flag} 默认必须关闭`);
    }
    const beforeList = await v2Read(env.appA,
      `/v2/workspaces/${owner.workspaceId}/logs?portableCaseId=${SYNTHETIC_CASES.jia.portableCaseId}`, owner.token);
    assert.equal(beforeList.statusCode, 403, beforeList.body);
    assert.equal(parseJson(beforeList).error.code, 'FEATURE_DISABLED');
    const beforeTeam = await v2Read(env.appA, `/v2/workspaces/${owner.workspaceId}/team/members`, owner.token);
    assert.equal(beforeTeam.statusCode, 403, beforeTeam.body);
    assert.equal(parseJson(beforeTeam).error.code, 'FEATURE_DISABLED');

    await enableSyntheticFlags(env.poolA, owner.workspaceId, { personalSync: true });
    const afterList = await v2Read(env.appA,
      `/v2/workspaces/${owner.workspaceId}/logs?portableCaseId=${SYNTHETIC_CASES.jia.portableCaseId}`, owner.token);
    assertOk(afterList, 'personalSync enabled');
    const channelsStillOff = await v2Read(env.appA, `/v2/workspaces/${owner.workspaceId}/channels`, owner.token);
    assert.equal(channelsStillOff.statusCode, 403);
    assert.equal(parseJson(channelsStillOff).error.code, 'FEATURE_DISABLED');

    await enableSyntheticFlags(env.poolA, owner.workspaceId, { teamLogs: true, caseChannels: true, importEnabled: true });
    const teamImplemented = await v2Read(env.appA, `/v2/workspaces/${owner.workspaceId}/team/members`, owner.token);
    assert.equal(teamImplemented.statusCode, 403);
    assert.equal(parseJson(teamImplemented).error.code, 'FORBIDDEN');
    assert.equal(parseJson(teamImplemented).error.details.reason, 'TEAM_NOT_IMPLEMENTED');
    const channelsImplemented = await v2Read(env.appA, `/v2/workspaces/${owner.workspaceId}/channels`, owner.token);
    assert.equal(parseJson(channelsImplemented).error.details.reason, 'CHANNEL_NOT_IMPLEMENTED');
    const importsImplemented = await v2Write(env.appA, 'POST', `/v2/workspaces/${owner.workspaceId}/imports`, owner.token, {});
    assert.equal(parseJson(importsImplemented).error.details.reason, 'IMPORT_NOT_IMPLEMENTED');
  });

  test('P2-4 非法 URI 编码的 workspaceId 返回 400 而非 500', async () => {
    for (const url of ['/v1/workspaces/%E0%A4%A/whoami', '/v2/workspaces/%E0%A4%A/whoami']) {
      const response = await env.appA.inject({ method: 'GET', url });
      assert.equal(response.statusCode, 400, `${url}: ${response.body}`);
      assert.notEqual(response.statusCode, 500);
    }
    // 直接验证认证钩子的 decode 容错：构造已通过 Fastify URL 解析但仍无法解码的编码。
    const { registerAuthentication } = await import('../../src/auth.js');
    const { default: Fastify } = await import('fastify');
    const probe = Fastify({ logger: false });
    registerAuthentication(probe, env.poolA, env.configA.serverInstanceId);
    probe.get('/v1/workspaces/:workspaceId/whoami', async () => ({ ok: true }));
    await probe.ready();
    // 正常情况下 Fastify 会在更早阶段拒绝坏编码；这里确认钩子本身不把 URIError 泄露为 500。
    const direct = await probe.inject({ method: 'GET', url: '/v1/workspaces/%E0%A4%A/whoami' });
    assert.ok([400, 404].includes(direct.statusCode), direct.body);
    await probe.close();
  });

});

async function v1Get(env: V2TestEnv, path: string, token: string) {
  return env.appA.inject({ method: 'GET', url: path, headers: { authorization: `Bearer ${token}` } });
}
