import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import pg from 'pg';
import { createApp, type CollabApp } from '../../src/createApp.js';
import { loadConfig } from '../../src/config.js';
import { runMigrations, type DbPool } from '../../src/db.js';
import { insertMember, insertWorkspace } from '../../src/fixtures.js';
import { startEmbeddedTestPostgres } from './embeddedPostgres.js';

const embedded = process.env.COLLAB_TEST_DATABASE_URL ? undefined : await startEmbeddedTestPostgres();
const databaseUrl = process.env.COLLAB_TEST_DATABASE_URL || embedded?.databaseUrl;

function shareKey(): string {
  return randomBytes(32).toString('base64url');
}

describe('folder capability auth, multi-device sync, rotation & admin API (real PostgreSQL)', { timeout: 180_000 }, () => {
  let adminPool: DbPool;
  let pool: DbPool;
  let app: CollabApp;
  let schema: string;

  before(async () => {
    assert.ok(databaseUrl, 'Database URL is required.');
    process.env.COLLAB_ENV = 'test';
    schema = `collab_cap_${process.pid}_${Date.now()}`;
    adminPool = new pg.Pool({ connectionString: databaseUrl, max: 1 });
    await adminPool.query(`CREATE SCHEMA ${schema}`);
    pool = new pg.Pool({ connectionString: databaseUrl, options: `-c search_path=${schema}`, max: 8 });
    await runMigrations(pool);
    const config = loadConfig({
      COLLAB_ENV: 'test',
      COLLAB_DATABASE_URL: databaseUrl,
      COLLAB_CURSOR_SECRET: 'synthetic-cap-test-cursor-secret-0123456789',
      COLLAB_CONFIRMATION_SECRET: 'synthetic-cap-test-confirmation-secret-0123456789',
      COLLAB_RATE_LIMIT_MAX: '100000'
    });
    app = await createApp({ config, pool });
  });

  after(async () => {
    await app?.close();
    await pool?.end();
    if (adminPool) {
      await adminPool.query(`DROP SCHEMA ${schema} CASCADE`);
      await adminPool.end();
    }
    await embedded?.stop();
  });

  test('T13–T17: whoami、文件夹能力码零 SQL 协作、单人双机私密同步、轮换踢人、离职吊销与管理接口', async () => {
    const ws = `lianyue-pilot-cap-${schema.slice(-6)}`;
    await insertWorkspace(pool, ws, 'Synthetic Cap Workspace');
    const admin = await insertMember(pool, ws, '管理员', 'admin');
    const lawyerA = await insertMember(pool, ws, '律师A', 'lawyer');

    // 1. whoami 验活
    const who = await app.inject({
      method: 'GET',
      url: `/v1/workspaces/${ws}/whoami`,
      headers: { Authorization: `Bearer ${lawyerA.token}` }
    });
    assert.equal(who.statusCode, 200);
    assert.equal(who.json().memberUuid, lawyerA.memberUuid);

    // 2. 非管理员调 admin 接口被拒 403
    const deniedAdmin = await app.inject({
      method: 'POST',
      url: `/v1/workspaces/${ws}/admin/members`,
      headers: { Authorization: `Bearer ${lawyerA.token}`, 'Content-Type': 'application/json' },
      payload: { displayName: '越权成员', role: 'lawyer' }
    });
    assert.equal(deniedAdmin.statusCode, 403);

    // 3. 管理员新增同事 B、只读助理 C，并为律师 A 签发第二台电脑 Token（单人双机）
    const createB = await app.inject({
      method: 'POST',
      url: `/v1/workspaces/${ws}/admin/members`,
      headers: { Authorization: `Bearer ${admin.token}`, 'Content-Type': 'application/json' },
      payload: { displayName: '同事B', role: 'lawyer', issueToken: true }
    });
    assert.equal(createB.statusCode, 200);
    const memberB = createB.json() as { member: { memberUuid: string }; token: string };

    const tokenA2Res = await app.inject({
      method: 'POST',
      url: `/v1/workspaces/${ws}/admin/members/${lawyerA.memberUuid}/tokens`,
      headers: { Authorization: `Bearer ${admin.token}`, 'Content-Type': 'application/json' },
      payload: { expiresDays: 30 }
    });
    assert.equal(tokenA2Res.statusCode, 200);
    const tokenA2 = (tokenA2Res.json() as { token: string }).token;

    // 启用未委托日常待办工作区共享
    const settingsRes = await app.inject({
      method: 'PATCH',
      url: `/v1/workspaces/${ws}/admin/settings`,
      headers: { Authorization: `Bearer ${admin.token}`, 'Content-Type': 'application/json' },
      payload: { capabilityEditPolicy: 'author_only', unassignedAccessMode: 'active_workspace_members' }
    });
    assert.equal(settingsRes.statusCode, 200);

    // 列出成员绝不返回 token 或 hash
    const listMembersRes = await app.inject({
      method: 'GET',
      url: `/v1/workspaces/${ws}/admin/members`,
      headers: { Authorization: `Bearer ${admin.token}` }
    });
    assert.equal(listMembersRes.statusCode, 200);
    assert.ok(!JSON.stringify(listMembersRes.json()).includes('clb_'));
    assert.ok(!JSON.stringify(listMembersRes.json()).includes('token_hash'));

    // 4. 律师 A 用 _案件标识.md 的随机协作码首次登记案件（零 SQL resource_grants!）
    const caseId = 'case_aaaaaaaa';
    const keyV1 = shareKey();
    const regA = await app.inject({
      method: 'POST',
      url: `/v1/workspaces/${ws}/cases/register-by-folder`,
      headers: {
        Authorization: `Bearer ${lawyerA.token}`,
        'X-Case-Share-Key': keyV1,
        'Content-Type': 'application/json'
      },
      payload: { portableCaseId: caseId, caseName: '【民事】合成协作案', businessCategory: 'civil' }
    });
    assert.equal(regA.statusCode, 200);
    assert.equal(regA.json().status, 'registered');

    // 错误协作码必须被 403 拒绝
    const badKeyReg = await app.inject({
      method: 'POST',
      url: `/v1/workspaces/${ws}/cases/register-by-folder`,
      headers: {
        Authorization: `Bearer ${memberB.token}`,
        'X-Case-Share-Key': shareKey(),
        'Content-Type': 'application/json'
      },
      payload: { portableCaseId: caseId, caseName: '猜错钥匙' }
    });
    assert.equal(badKeyReg.statusCode, 403);
    assert.equal(badKeyReg.json().error.code, 'CASE_KEY_MISMATCH');

    // 5. 律师 A 写入一条日志（零 SQL grant）
    const opA1 = `op-a-${randomUUID()}`;
    const logIdA = `log-a-${randomUUID()}`;
    const writeA = await app.inject({
      method: 'POST',
      url: `/v1/workspaces/${ws}/logs`,
      headers: {
        Authorization: `Bearer ${lawyerA.token}`,
        'X-Case-Share-Key': keyV1,
        'Idempotency-Key': opA1,
        'Content-Type': 'application/json'
      },
      payload: {
        operationId: opA1, epoch: 1, authzVersion: 1,
        logId: logIdA, portableCaseId: caseId,
        logDate: '2026-12-24', content: 'A 律师在办公室记录'
      }
    });
    assert.equal(writeA.statusCode, 200, writeA.body);

    // 6. T13：同事 B 没有该案文件夹能力码 → sync/pull 看不到该案，直接拉日志 404/403
    const pullNoKey = await app.inject({
      method: 'POST',
      url: `/v1/workspaces/${ws}/sync/pull`,
      headers: { Authorization: `Bearer ${memberB.token}`, 'Content-Type': 'application/json' },
      payload: { caseProofs: [{ portableCaseId: caseId, shareKey: shareKey() }] }
    });
    assert.equal(pullNoKey.statusCode, 200);
    assert.equal(pullNoKey.json().events.length, 0);
    assert.equal(pullNoKey.json().rejectedCases[0].reason, 'CASE_KEY_REVOKED');

    // 7. T14：律师 A 在家里电脑（第二把 Token）携带相同 folder shareKey → 自动同步到自己私密日志
    const pullA2 = await app.inject({
      method: 'POST',
      url: `/v1/workspaces/${ws}/sync/pull`,
      headers: { Authorization: `Bearer ${tokenA2}`, 'Content-Type': 'application/json' },
      payload: { caseProofs: [{ portableCaseId: caseId, shareKey: keyV1 }], knownCaseIds: [] }
    });
    assert.equal(pullA2.statusCode, 200);
    assert.deepEqual(pullA2.json().snapshotRequiredCaseIds, [caseId]);
    assert.equal(pullA2.json().events.length, 1);

    // 8. T15：同事 B 通过坚果云收到同一个 _案件标识.md（拿到 keyV1）→ 无需 SQL 授权即可读取和追加，但不可修改律师 A 的日志（author_only）
    const opB1 = `op-b-${randomUUID()}`;
    const writeB = await app.inject({
      method: 'POST',
      url: `/v1/workspaces/${ws}/logs`,
      headers: {
        Authorization: `Bearer ${memberB.token}`,
        'X-Case-Share-Key': keyV1,
        'Idempotency-Key': opB1,
        'Content-Type': 'application/json'
      },
      payload: {
        operationId: opB1, epoch: 1, authzVersion: 1,
        logId: `log-b-${randomUUID()}`, portableCaseId: caseId,
        logDate: '2026-12-24', content: 'B 同事追加协作日志'
      }
    });
    assert.equal(writeB.statusCode, 200, writeB.body);

    const editAFromB = await app.inject({
      method: 'PATCH',
      url: `/v1/workspaces/${ws}/logs/${logIdA}`,
      headers: {
        Authorization: `Bearer ${memberB.token}`,
        'X-Case-Share-Key': keyV1,
        'Idempotency-Key': `op-bad-edit-${randomUUID()}`,
        'Content-Type': 'application/json'
      },
      payload: {
        operationId: 'ignored', epoch: 1, authzVersion: 1,
        portableCaseId: caseId, expectedRevision: 1, content: '越权篡改'
      }
    });
    // idempotency header check comes before domain edit or 403; use matching op id below
    const opBadEdit = `op-bad-edit-${randomUUID()}`;
    const editAFromB2 = await app.inject({
      method: 'PATCH',
      url: `/v1/workspaces/${ws}/logs/${logIdA}`,
      headers: {
        Authorization: `Bearer ${memberB.token}`,
        'X-Case-Share-Key': keyV1,
        'Idempotency-Key': opBadEdit,
        'Content-Type': 'application/json'
      },
      payload: {
        operationId: opBadEdit, epoch: 1, authzVersion: 1,
        portableCaseId: caseId, expectedRevision: 1, content: '越权篡改'
      }
    });
    assert.ok(editAFromB.statusCode >= 400);
    assert.equal(editAFromB2.statusCode, 403);

    // 律师 A 可以编辑自己的日志
    const opAEdit = `op-a-edit-${randomUUID()}`;
    const editAFromA = await app.inject({
      method: 'PATCH',
      url: `/v1/workspaces/${ws}/logs/${logIdA}`,
      headers: {
        Authorization: `Bearer ${lawyerA.token}`,
        'X-Case-Share-Key': keyV1,
        'Idempotency-Key': opAEdit,
        'Content-Type': 'application/json'
      },
      payload: {
        operationId: opAEdit, epoch: 1, authzVersion: 1,
        portableCaseId: caseId, expectedRevision: 1, content: 'A 律师自己修订'
      }
    });
    assert.equal(editAFromA.statusCode, 200, editAFromA.body);

    // 9. T16：重置协作码踢人 → 旧 keyV1 立即失效，新 keyV2 正常，历史不断链
    const keyV2 = shareKey();
    const rotateRes = await app.inject({
      method: 'POST',
      url: `/v1/workspaces/${ws}/cases/${caseId}/rotate-key`,
      headers: {
        Authorization: `Bearer ${lawyerA.token}`,
        'X-Case-Share-Key': keyV1,
        'Content-Type': 'application/json'
      },
      payload: { expectedKeyVersion: 1, newShareKey: keyV2 }
    });
    assert.equal(rotateRes.statusCode, 200);
    assert.equal(rotateRes.json().keyVersion, 2);

    const pullOldKey = await app.inject({
      method: 'POST',
      url: `/v1/workspaces/${ws}/sync/pull`,
      headers: { Authorization: `Bearer ${memberB.token}`, 'Content-Type': 'application/json' },
      payload: { caseProofs: [{ portableCaseId: caseId, shareKey: keyV1 }] }
    });
    assert.equal(pullOldKey.json().events.length, 0);
    assert.equal(pullOldKey.json().rejectedCases[0].reason, 'CASE_KEY_REVOKED');

    const pullNewKey = await app.inject({
      method: 'POST',
      url: `/v1/workspaces/${ws}/sync/pull`,
      headers: { Authorization: `Bearer ${lawyerA.token}`, 'Content-Type': 'application/json' },
      payload: { caseProofs: [{ portableCaseId: caseId, shareKey: keyV2 }] }
    });
    assert.equal(pullNewKey.json().events.length, 3);

    // 10. 未委托日常待办：active_workspace_members 模式下同事可直接协作
    const opTodo = `op-todo-${randomUUID()}`;
    const todoRes = await app.inject({
      method: 'POST',
      url: `/v1/workspaces/${ws}/todos`,
      headers: {
        Authorization: `Bearer ${memberB.token}`,
        'Idempotency-Key': opTodo,
        'Content-Type': 'application/json'
      },
      payload: {
        operationId: opTodo, epoch: 1, authzVersion: 1,
        todoId: `todo-${randomUUID()}`, portableCaseId: null,
        title: '日常杂活', content: '全团队可见的未委托待办', assigneeMemberUuid: lawyerA.memberUuid
      }
    });
    assert.equal(todoRes.statusCode, 200, todoRes.body);

    // 11. T17：管理员将同事 B 标记离职 → 即使持有最新 keyV2 也立即 401
    const leaveRes = await app.inject({
      method: 'PATCH',
      url: `/v1/workspaces/${ws}/admin/members/${memberB.member.memberUuid}`,
      headers: { Authorization: `Bearer ${admin.token}`, 'Content-Type': 'application/json' },
      payload: { status: 'left' }
    });
    assert.equal(leaveRes.statusCode, 200);
    const afterLeave = await app.inject({
      method: 'POST',
      url: `/v1/workspaces/${ws}/sync/pull`,
      headers: { Authorization: `Bearer ${memberB.token}`, 'Content-Type': 'application/json' },
      payload: { caseProofs: [{ portableCaseId: caseId, shareKey: keyV2 }] }
    });
    assert.equal(afterLeave.statusCode, 401);
  });
});
