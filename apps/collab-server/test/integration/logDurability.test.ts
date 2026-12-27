import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { loadConfig } from '../../src/config.js';
import { assertContinuousDurability, assertDurability } from '../../src/durabilityFence.js';
import { createApp } from '../../src/createApp.js';
import { createSyntheticFixture } from '../../src/fixtures.js';
import { SYNTHETIC_ACCOUNTS, SYNTHETIC_CASES, seedSyntheticCases } from './logBoundaryFixtures.js';
import {
  assertOk, bindPersonalSession, createPersonalLog, parseJson, startV2TestEnv,
  v2Read, v2Write, type V2TestEnv
} from './logV2TestHarness.js';

describe('M1.3 持久化围栏、连续 H 与回执保护', { timeout: 180_000 }, () => {
  let env: V2TestEnv;
  before(async () => { env = await startV2TestEnv(); });
  after(async () => { await env.stop(); });

  test('隔离模式回执明确标记 isolated/nonProduction，不能证明生产持久化', async () => {
    const owner = await bindPersonalSession(env, env.appA, { account: SYNTHETIC_ACCOUNTS.A, deviceId: 'dur-device-1' });
    await seedSyntheticCases(env.poolA, owner.workspaceId);
    const { response, operationId, logId } = await createPersonalLog(env.appA, owner, {
      portableCaseId: SYNTHETIC_CASES.jia.portableCaseId, content: '隔离模式合成正文'
    });
    assertOk(response, 'isolated create');
    const body = parseJson(response);
    assert.equal(body.receipt.protectionLevel, 'isolated');
    assert.equal(body.receipt.nonProduction, true);
    assert.equal(body.receipt.lastSeq, body.receipt.durableWatermark);
    assert.equal(body.receipt.memberUuid, owner.memberUuid);
    assert.ok(typeof body.receipt.requestFingerprint === 'string' && body.receipt.requestFingerprint.length === 64);
    // 未升级回执：points replayed 仍返回同样隔离证据。
    const replay = await v2Write(env.appA, 'POST', `/v2/workspaces/${owner.workspaceId}/logs`, owner.token, {
      protocolVersion: 2, operationId, epoch: owner.epoch, authzVersion: owner.authzVersion,
      logId, portableCaseId: SYNTHETIC_CASES.jia.portableCaseId, logDate: '2026-12-24', content: '隔离模式合成正文', audience: 'personal'
    });
    assertOk(replay);
    assert.equal(parseJson(replay).replayed, true);
    assert.equal(parseJson(replay).receipt.protectionLevel, 'isolated');
  });

  test('持久化未达标时写入返回 503 DURABILITY_NOT_READY，健康检查不就绪', async () => {
    const config = loadConfig({
      COLLAB_ENV: 'test', COLLAB_DATABASE_URL: 'postgresql://unused/test',
      COLLAB_CURSOR_SECRET: 'synthetic-v2-cursor-secret-0123456789abcdef',
      COLLAB_CONFIRMATION_SECRET: 'synthetic-v2-confirmation-secret-0123456789abcdef',
      COLLAB_IDENTITY_SECRET: 'synthetic-v2-identity-secret-0123456789abcdef',
      COLLAB_DURABILITY_MODE: 'postgres-sync',
      COLLAB_DURABILITY_STANDBY_NAME: 'synthetic-missing-standby'
    });
    // 未配置异机备库时，围栏必须使用 pg_stat_replication 并返回 503，不得因旧视图名字报 500。
    await assert.rejects(
      () => assertDurability(env.poolA, config),
      (error: any) => error.statusCode === 503 && error.code === 'DURABILITY_NOT_READY'
    );
    const fixture = await createSyntheticFixture(env.poolA, `lianyue-pilot-dur-${Date.now()}`);
    const member = fixture.members[0]!;
    // 用 postgres-sync 配置创建独立 app 实例，验证未达标时写入返回 503 且零业务写入。
    const strictConfig = { ...config, databaseUrl: 'postgresql://unused/test' };
    const strictEnv = { ...process.env };
    const blockedApp = await createApp({ config: strictConfig, pool: env.poolA });
    try {
      const ready = await blockedApp.inject({ method: 'GET', url: '/ready' });
      assert.equal(ready.statusCode, 503, ready.body);
      const blocked = await blockedApp.inject({
        method: 'POST', url: `/v1/workspaces/${fixture.workspaceId}/logs`,
        headers: { authorization: `Bearer ${member.token}`, 'idempotency-key': 'dur-v1-op', 'content-type': 'application/json' },
        payload: JSON.stringify({
          operationId: 'dur-v1-op', epoch: 1, authzVersion: 1, logId: randomUUID(),
          portableCaseId: fixture.caseIds[0], logDate: '2026-12-24', content: '不应写入正文'
        })
      });
      assert.equal(blocked.statusCode, 503, blocked.body);
      assert.equal(parseJson(blocked).error.code, 'DURABILITY_NOT_READY');
    } finally {
      await blockedApp.close();
      void strictEnv;
    }
    const count = await env.poolA.query(
      'SELECT count(*)::int AS count FROM work_logs WHERE workspace_id = $1', [fixture.workspaceId]
    );
    assert.equal(count.rows[0]!.count, 0);
  });

  test('连续 H 缺口检查：postgres-sync 下 head 与 durable 不等必须停写', () => {
    const config = loadConfig({
      COLLAB_ENV: 'test', COLLAB_DATABASE_URL: 'postgresql://unused/test',
      COLLAB_CURSOR_SECRET: 'synthetic-v2-cursor-secret-0123456789abcdef',
      COLLAB_CONFIRMATION_SECRET: 'synthetic-v2-confirmation-secret-0123456789abcdef',
      COLLAB_IDENTITY_SECRET: 'synthetic-v2-identity-secret-0123456789abcdef',
      COLLAB_DURABILITY_MODE: 'postgres-sync',
      COLLAB_DURABILITY_STANDBY_NAME: 'synthetic-standby'
    });
    assert.doesNotThrow(() => assertContinuousDurability(config, 10, 10));
    assert.throws(() => assertContinuousDurability(config, 11, 10),
      (error: any) => error.statusCode === 503 && error.code === 'DURABILITY_NOT_READY'
        && error.details?.headSeq === 11 && error.details?.durableSeq === 10);
    assert.throws(() => assertContinuousDurability(config, 5, 6),
      (error: any) => error.code === 'DURABILITY_NOT_READY');
  });

  test('回执末序号超过保护水位时，操作回查返回待核实而不是 committed', async () => {
    const owner = await bindPersonalSession(env, env.appA, { account: SYNTHETIC_ACCOUNTS.B, deviceId: 'dur-device-2' });
    await seedSyntheticCases(env.poolA, owner.workspaceId);
    const { response, operationId } = await createPersonalLog(env.appA, owner, {
      portableCaseId: SYNTHETIC_CASES.yi.portableCaseId, content: '保护水位回查正文'
    });
    assertOk(response);
    const receipt = parseJson(response).receipt;
    const head = await env.poolA.query<{ head_seq: string }>(
      'SELECT head_seq FROM workspace_heads WHERE workspace_id = $1', [owner.workspaceId]
    );
    // 模拟异常中断：head_seq 已推进但 durable_seq 落后一条，回执不得被宣称为已确认。
    await env.poolA.query(
      'UPDATE workspace_heads SET durable_seq = $2 WHERE workspace_id = $1',
      [owner.workspaceId, Number(head.rows[0]!.head_seq) - 1]
    );
    const queried = await v2Read(env.appA,
      `/v2/workspaces/${owner.workspaceId}/operations/${operationId}`, owner.token);
    assertOk(queried);
    assert.equal(parseJson(queried).status, 'unknown');
    assert.equal(parseJson(queried).reason, 'DURABILITY_PENDING');
    assert.equal(parseJson(queried).reconciliationRequired, true);
    // 恢复连续水位后返回原回执。
    await env.poolA.query(
      'UPDATE workspace_heads SET durable_seq = head_seq WHERE workspace_id = $1', [owner.workspaceId]
    );
    const again = await v2Read(env.appA,
      `/v2/workspaces/${owner.workspaceId}/operations/${operationId}`, owner.token);
    assert.equal(parseJson(again).status, 'committed');
    assert.equal(parseJson(again).receipt.lastSeq, receipt.lastSeq);
  });

  test('P2-1 持久化围栏校验 SHOW fsync = on', async () => {
    const config = loadConfig({
      COLLAB_ENV: 'test', COLLAB_DATABASE_URL: 'postgresql://unused/test',
      COLLAB_CURSOR_SECRET: 'synthetic-v2-cursor-secret-0123456789abcdef',
      COLLAB_CONFIRMATION_SECRET: 'synthetic-v2-confirmation-secret-0123456789abcdef',
      COLLAB_IDENTITY_SECRET: 'synthetic-v2-identity-secret-0123456789abcdef',
      COLLAB_DURABILITY_MODE: 'postgres-sync',
      COLLAB_DURABILITY_STANDBY_NAME: 'synthetic-standby'
    });
    const fakeOff = {
      query: async (sql: string) => {
        if (sql.includes('synchronous_commit')) return { rows: [{ synchronous_commit: 'remote_apply' }] };
        if (sql.includes('SHOW fsync')) return { rows: [{ fsync: 'off' }] };
        return { rows: [] };
      }
    } as any;
    await assert.rejects(
      () => assertDurability(fakeOff, config),
      (error: any) => error.statusCode === 503 && error.code === 'DURABILITY_NOT_READY' && /fsync/.test(error.message)
    );
    const fakeOn = {
      query: async (sql: string) => {
        if (sql.includes('synchronous_commit')) return { rows: [{ synchronous_commit: 'remote_apply' }] };
        if (sql.includes('SHOW fsync')) return { rows: [{ fsync: 'on' }] };
        if (sql.includes('pg_stat_replication')) return { rows: [] };
        return { rows: [] };
      }
    } as any;
    await assert.rejects(
      () => assertDurability(fakeOn, config),
      (error: any) => error.statusCode === 503 && /replica/i.test(error.message)
    );
  });

});
