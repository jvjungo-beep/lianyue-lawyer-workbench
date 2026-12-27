import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { authenticateV2, hashToken } from '../../src/auth.js';
import { authorizeLog } from '../../src/logPolicy.js';
import {
  SYNTHETIC_ACCOUNTS, SYNTHETIC_CASES, enableSyntheticFlags, seedSyntheticCases, seedSyntheticLog
} from './logBoundaryFixtures.js';
import {
  TEST_IDENTITY_SECRET, assertOk, bindPersonalSession, createPersonalLog, exchangeSession,
  parseJson, postConfirmation, startV2TestEnv, v2Read, v2Write, type V2Session, type V2TestEnv
} from './logV2TestHarness.js';

describe('M1.4 权限决策、拒绝优先、确认与访问审计', { timeout: 180_000 }, () => {
  let env: V2TestEnv;
  before(async () => { env = await startV2TestEnv(); });
  after(async () => { await env.stop(); });

  async function ownerWithCase(account = SYNTHETIC_ACCOUNTS.A, deviceId = `policy-${randomUUID()}`) {
    const owner = await bindPersonalSession(env, env.appA, { account, deviceId });
    await seedSyntheticCases(env.poolA, owner.workspaceId);
    return owner;
  }

  test('P 所有者默认动作矩阵：允许读写/历史/恢复/对客/备份/审计，拒绝外协与 AI 正文', async () => {
    const owner = await ownerWithCase();
    const { response, logId } = await createPersonalLog(env.appA, owner, {
      portableCaseId: SYNTHETIC_CASES.jia.portableCaseId, content: '权限矩阵合成正文'
    });
    assertOk(response);
    const created = parseJson(response).result.log;
    assert.equal(created.clientVisible, false, '新日志默认不对客');

    const detail = await v2Read(env.appA, `/v2/workspaces/${owner.workspaceId}/logs/${logId}`, owner.token);
    assertOk(detail);
    assert.ok(parseJson(detail).allowedActions.includes('read'));
    assert.equal(parseJson(detail).allowedActions.includes('share_external'), false);
    assert.equal(parseJson(detail).allowedActions.includes('ai_use'), false);

    const versions = await v2Read(env.appA,
      `/v2/workspaces/${owner.workspaceId}/logs/${logId}/versions`, owner.token);
    assertOk(versions, 'history allowed for owner');
    const preview = await v2Write(env.appA, 'POST',
      `/v2/workspaces/${owner.workspaceId}/logs/${logId}/restore-preview`, owner.token, {
        protocolVersion: 2, expectedRevision: 1, sourceRevision: 1
      });
    assert.equal(preview.statusCode, 409, preview.body);

    // 未标可对客前，客户版快照必须拒绝。
    const exportBlocked = await v2Read(env.appA,
      `/v2/workspaces/${owner.workspaceId}/snapshot?purpose=client_report&portableCaseId=${SYNTHETIC_CASES.jia.portableCaseId}`, owner.token);
    assert.equal(exportBlocked.statusCode, 403, exportBlocked.body);
    assert.equal(parseJson(exportBlocked).error.code, 'FORBIDDEN');
    assert.equal(parseJson(exportBlocked).error.details.reason, 'CLIENT_VISIBLE_REQUIRED');

    // 标可对客后，客户版快照才返回该条。
    const mark = await v2Write(env.appA, 'PATCH', `/v2/workspaces/${owner.workspaceId}/logs/${logId}`, owner.token, {
      protocolVersion: 2, operationId: `mark-${randomUUID()}`, epoch: owner.epoch, authzVersion: owner.authzVersion,
      expectedRevision: 1, clientVisible: true
    });
    assertOk(mark, 'mark_client');
    const exportAllowed = await v2Read(env.appA,
      `/v2/workspaces/${owner.workspaceId}/snapshot?purpose=client_report&portableCaseId=${SYNTHETIC_CASES.jia.portableCaseId}`, owner.token);
    assertOk(exportAllowed, 'client export snapshot');
    assert.equal(parseJson(exportAllowed).items.length, 1);

    const backup = await v2Read(env.appA,
      `/v2/workspaces/${owner.workspaceId}/snapshot?purpose=log_backup&portableCaseId=${SYNTHETIC_CASES.jia.portableCaseId}`, owner.token);
    assertOk(backup, 'log backup snapshot');
    assert.ok(Array.isArray(parseJson(backup).items[0].versions));
  });

  test('显式拒绝优先于作者和所有者资格，且立刻影响列表与详情', async () => {
    const owner = await ownerWithCase(SYNTHETIC_ACCOUNTS.B);
    const { response, logId } = await createPersonalLog(env.appA, owner, {
      portableCaseId: SYNTHETIC_CASES.jia.portableCaseId, content: '拒绝规则合成正文'
    });
    assertOk(response);
    const beforeList = parseJson(await v2Read(env.appA,
      `/v2/workspaces/${owner.workspaceId}/logs?portableCaseId=${SYNTHETIC_CASES.jia.portableCaseId}`, owner.token));
    assert.equal(beforeList.items.length, 1);

    const denyId = randomUUID();
    await env.poolA.query(`
      INSERT INTO log_denies(workspace_id, deny_id, subject_member_uuid, scope_type, scope_id, actions, reason, created_by)
      VALUES ($1,$2,$3,'log',$4,'{}'::text[],'合成拒绝', $3)
    `, [owner.workspaceId, denyId, owner.memberUuid, logId]);
    const detail = await v2Read(env.appA, `/v2/workspaces/${owner.workspaceId}/logs/${logId}`, owner.token);
    assert.equal(detail.statusCode, 404, detail.body);
    const afterList = parseJson(await v2Read(env.appA,
      `/v2/workspaces/${owner.workspaceId}/logs?portableCaseId=${SYNTHETIC_CASES.jia.portableCaseId}`, owner.token));
    assert.equal(afterList.items.length, 0, '列表与详情必须使用同一套权限规则');
    const patch = await v2Write(env.appA, 'PATCH', `/v2/workspaces/${owner.workspaceId}/logs/${logId}`, owner.token, {
      protocolVersion: 2, operationId: `deny-patch-${randomUUID()}`, epoch: owner.epoch, authzVersion: owner.authzVersion,
      expectedRevision: 1, content: '试图绕过拒绝'
    });
    assert.equal(patch.statusCode, 404, patch.body);

    await env.poolA.query('UPDATE log_denies SET revoked_at = now() WHERE workspace_id = $1 AND deny_id = $2', [owner.workspaceId, denyId]);
    const restored = await v2Read(env.appA, `/v2/workspaces/${owner.workspaceId}/logs/${logId}`, owner.token);
    assertOk(restored, '拒绝撤销后恢复');
  });

  test('团队空间与未实施协作组永远拒绝，即使开关开启', async () => {
    // 手工准备一个 strict_v2 团队工作区与已绑定成员。
    const workspaceId = `team-strict-${randomUUID().slice(0, 8)}`;
    const memberUuid = randomUUID();
    const userId = randomUUID();
    await env.poolA.query('INSERT INTO workspaces(workspace_id, name) VALUES ($1, $2)', [workspaceId, '合成团队空间']);
    await env.poolA.query('INSERT INTO workspace_heads(workspace_id) VALUES ($1)', [workspaceId]);
    await env.poolA.query(
      `INSERT INTO accounts(user_id, issuer, subject) VALUES ($1,$2,$3)`,
      [userId, SYNTHETIC_ACCOUNTS.C.issuer, `team-${userId}`]
    );
    await env.poolA.query(
      `INSERT INTO workspace_profiles(workspace_id, org_id, kind, owner_user_id, policy_mode, min_protocol)
       VALUES ($1,'synthetic-org','team',NULL,'strict_v2',2)`, [workspaceId]
    );
    await env.poolA.query(
      `INSERT INTO members(workspace_id, member_uuid, display_name, role) VALUES ($1,$2,'合成团队律师','lawyer')`,
      [workspaceId, memberUuid]
    );
    await env.poolA.query(
      `INSERT INTO member_bindings(workspace_id, member_uuid, user_id, kind) VALUES ($1,$2,$3,'staff')`,
      [workspaceId, memberUuid, userId]
    );
    await env.poolA.query(
      `INSERT INTO case_bindings(workspace_id, portable_case_id, case_name) VALUES ($1,'team-case','团队合成案')`,
      [workspaceId]
    );
    await enableSyntheticFlags(env.poolA, workspaceId, { personalSync: true, teamLogs: true, caseChannels: true });
    const account = { issuer: SYNTHETIC_ACCOUNTS.C.issuer, subject: `team-${userId}`, displayName: '合成团队律师' };
    const exchange = await exchangeSession(env.appA, TEST_IDENTITY_SECRET, {
      account, deviceId: 'team-device', space: { kind: 'team', workspaceId }
    });
    assertOk(exchange, 'team exchange');
    const teamSession = exchange.body as V2Session;
    const list = await v2Read(env.appA,
      `/v2/workspaces/${workspaceId}/logs?portableCaseId=team-case`, teamSession.token);
    assert.equal(list.statusCode, 403, list.body);
    assert.equal(parseJson(list).error.code, 'FORBIDDEN');
    assert.equal(parseJson(list).error.details.reason, 'TEAM_NOT_IMPLEMENTED');
    const create = await v2Write(env.appA, 'POST', `/v2/workspaces/${workspaceId}/logs`, teamSession.token, {
      protocolVersion: 2, operationId: `team-create-${randomUUID()}`, epoch: 1, authzVersion: 1,
      logId: randomUUID(), portableCaseId: 'team-case', logDate: '2026-12-24', content: '团队正文', audience: 'personal'
    });
    assert.equal(create.statusCode, 403, create.body);
    assert.equal(parseJson(create).error.details.reason, 'TEAM_NOT_IMPLEMENTED');
  });

  test('过期特权（client_export / mark_client）被拒绝，续期前不能绕过', async () => {
    const owner = await ownerWithCase(SYNTHETIC_ACCOUNTS.D);
    const { response, logId } = await createPersonalLog(env.appA, owner, {
      portableCaseId: SYNTHETIC_CASES.jia.portableCaseId, content: '特权过期合成正文', clientVisible: true
    });
    assertOk(response);
    await env.poolA.query(`
      UPDATE log_privileges SET valid_until = now() - interval '1 minute'
      WHERE workspace_id = $1 AND member_uuid = $2 AND action = 'client_export'
    `, [owner.workspaceId, owner.memberUuid]);
    const exportBlocked = await v2Read(env.appA,
      `/v2/workspaces/${owner.workspaceId}/snapshot?purpose=client_report&portableCaseId=${SYNTHETIC_CASES.jia.portableCaseId}`, owner.token);
    assert.equal(exportBlocked.statusCode, 410, exportBlocked.body);
    assert.equal(parseJson(exportBlocked).error.details.reason, 'ACTION_NOT_GRANTED');

    await env.poolA.query(`
      UPDATE log_privileges SET valid_until = now() - interval '1 minute'
      WHERE workspace_id = $1 AND member_uuid = $2 AND action = 'mark_client'
    `, [owner.workspaceId, owner.memberUuid]);
    const markBlocked = await v2Write(env.appA, 'PATCH', `/v2/workspaces/${owner.workspaceId}/logs/${logId}`, owner.token, {
      protocolVersion: 2, operationId: `mark-expired-${randomUUID()}`, epoch: owner.epoch, authzVersion: owner.authzVersion,
      expectedRevision: 1, content: '更新正文但需要 mark_client', clientVisible: true
    });
    assert.equal(markBlocked.statusCode, 403, markBlocked.body);
    assert.equal(parseJson(markBlocked).error.details.reason, 'ACTION_NOT_GRANTED');
  });

  test('他人确认凭据、过期凭据与修改后旧审批都被拒绝', async () => {
    const owner = await ownerWithCase(SYNTHETIC_ACCOUNTS.E);
    const other = await ownerWithCase(SYNTHETIC_ACCOUNTS.F);
    const { response, logId } = await createPersonalLog(env.appA, owner, {
      portableCaseId: SYNTHETIC_CASES.jia.portableCaseId, content: '确认凭据合成正文'
    });
    assertOk(response);
    const deleteOp = `delete-op-${randomUUID()}`;
    const otherLog = await createPersonalLog(env.appA, other, {
      portableCaseId: SYNTHETIC_CASES.jia.portableCaseId, content: '他人日志'
    });
    assertOk(otherLog.response);

    // 1) 另一成员签发的确认不能被当前成员使用。
    const otherConfirm = await postConfirmation(env.appA, other, {
      operationId: `other-confirm-${randomUUID()}`, targetOperationId: deleteOp,
      action: 'delete_log', logId: otherLog.logId, expectedRevision: 1, reason: '他人确认'
    });
    assertOk(otherConfirm, 'other confirmation');
    const crossUse = await v2Write(env.appA, 'POST',
      `/v2/workspaces/${owner.workspaceId}/logs/${logId}/delete`, owner.token, {
        protocolVersion: 2, operationId: deleteOp, epoch: owner.epoch, authzVersion: owner.authzVersion,
        expectedRevision: 1, confirmationId: otherConfirm.body.result.confirmationId, reason: '跨成员使用'
      });
    assert.equal(crossUse.statusCode, 403, crossUse.body);

    // 2) 修改后旧审批失效：先签发 confirm(expected 1)，再编辑为 v2，再删除必须拒绝。
    const staleOp = `stale-delete-${randomUUID()}`;
    const staleConfirm = await postConfirmation(env.appA, owner, {
      operationId: `stale-confirm-${randomUUID()}`, targetOperationId: staleOp,
      action: 'delete_log', logId, expectedRevision: 1, reason: '基于旧版本确认'
    });
    assertOk(staleConfirm, 'stale confirmation created');
    const patch = await v2Write(env.appA, 'PATCH', `/v2/workspaces/${owner.workspaceId}/logs/${logId}`, owner.token, {
      protocolVersion: 2, operationId: `stale-patch-${randomUUID()}`, epoch: owner.epoch, authzVersion: owner.authzVersion,
      expectedRevision: 1, content: '已被修改的新版正文'
    });
    assertOk(patch, 'patch after confirm');
    const staleDelete = await v2Write(env.appA, 'POST',
      `/v2/workspaces/${owner.workspaceId}/logs/${logId}/delete`, owner.token, {
        protocolVersion: 2, operationId: staleOp, epoch: owner.epoch, authzVersion: owner.authzVersion,
        expectedRevision: 1, confirmationId: staleConfirm.body.result.confirmationId, reason: '旧审批删除'
      });
    assert.equal(staleDelete.statusCode, 409, staleDelete.body);
    assert.equal(parseJson(staleDelete).error.code, 'REVISION_CONFLICT');

    // 3) 过期确认：签发后把过期时间改为过去，恢复/删除拒绝。
    const expiredOp = `expired-delete-${randomUUID()}`;
    const expiredConfirm = await postConfirmation(env.appA, owner, {
      operationId: `expired-confirm-${randomUUID()}`, targetOperationId: expiredOp,
      action: 'delete_log', logId, expectedRevision: 2, reason: '即将过期'
    });
    assertOk(expiredConfirm);
    await env.poolA.query(
      'UPDATE log_change_confirmations SET expires_at = now() - interval \'1 minute\' WHERE workspace_id = $1 AND confirmation_id = $2',
      [owner.workspaceId, expiredConfirm.body.result.confirmationId]
    );
    const expiredDelete = await v2Write(env.appA, 'POST',
      `/v2/workspaces/${owner.workspaceId}/logs/${logId}/delete`, owner.token, {
        protocolVersion: 2, operationId: expiredOp, epoch: owner.epoch, authzVersion: owner.authzVersion,
        expectedRevision: 2, confirmationId: expiredConfirm.body.result.confirmationId, reason: '过期确认'
      });
    assert.equal(expiredDelete.statusCode, 410, expiredDelete.body);
    assert.equal(parseJson(expiredDelete).error.code, 'CONFIRMATION_INVALID');
  });

  test('审计不可写时敏感写请求被拒绝且零业务写入；审计行不含正文或令牌', async () => {
    const owner = await ownerWithCase(SYNTHETIC_ACCOUNTS.A, `audit-device-${randomUUID()}`);
    const marker = '合成-审计不可写-绝密标记-7f3a';
    const countsBefore = await env.poolA.query<{ logs: number; versions: number; events: number }>(`
      SELECT
        (SELECT count(*)::int FROM work_logs WHERE workspace_id = $1) AS logs,
        (SELECT count(*)::int FROM work_log_versions WHERE workspace_id = $1) AS versions,
        (SELECT count(*)::int FROM collab_events WHERE workspace_id = $1) AS events
    `, [owner.workspaceId]);
    await env.poolA.query(`
      CREATE OR REPLACE FUNCTION synthetic_fail_audit() RETURNS trigger AS $$
      BEGIN
        RAISE EXCEPTION 'synthetic audit unavailable';
      END; $$ LANGUAGE plpgsql
    `);
    await env.poolA.query(`
      CREATE TRIGGER synthetic_fail_audit_trigger BEFORE INSERT ON access_audit
      FOR EACH ROW EXECUTE FUNCTION synthetic_fail_audit()
    `);
    try {
      const blocked = await createPersonalLog(env.appA, owner, {
        portableCaseId: SYNTHETIC_CASES.jia.portableCaseId, content: marker
      });
      assert.equal(blocked.response.statusCode, 503, blocked.response.body);
      assert.equal(parseJson(blocked.response).error.code, 'AUDIT_UNAVAILABLE');
      const counts = await env.poolA.query<{ logs: number; versions: number; events: number }>(`
        SELECT
          (SELECT count(*)::int FROM work_logs WHERE workspace_id = $1) AS logs,
          (SELECT count(*)::int FROM work_log_versions WHERE workspace_id = $1) AS versions,
          (SELECT count(*)::int FROM collab_events WHERE workspace_id = $1) AS events
      `, [owner.workspaceId]);
      assert.deepEqual(counts.rows[0], countsBefore.rows[0], '审计不可写必须回滚业务写入（零新增）');
    } finally {
      await env.poolA.query('DROP TRIGGER IF EXISTS synthetic_fail_audit_trigger ON access_audit');
      await env.poolA.query('DROP FUNCTION IF EXISTS synthetic_fail_audit()');
    }

    const created = await createPersonalLog(env.appA, owner, {
      portableCaseId: SYNTHETIC_CASES.jia.portableCaseId, content: marker, clientVisible: true
    });
    assertOk(created.response, 'audit restored create');
    const detail = await v2Read(env.appA, `/v2/workspaces/${owner.workspaceId}/logs/${created.logId}`, owner.token);
    assertOk(detail);
    const auditRows = await env.poolA.query(
      'SELECT row_to_json(a)::text AS row FROM access_audit a WHERE workspace_id = $1', [owner.workspaceId]
    );
    const serialized = auditRows.rows.map((row) => row.row).join('\n');
    assert.ok(auditRows.rows.length >= 2, '读写均应留下审计事件');
    assert.equal(serialized.includes(marker), false, '审计不得包含日志正文');
    assert.equal(serialized.includes(owner.token), false, '审计不得包含令牌');
    const outbox = await env.poolA.query(
      'SELECT count(*)::int AS count FROM security_outbox WHERE workspace_id = $1', [owner.workspaceId]
    );
    assert.ok(outbox.rows[0].count >= auditRows.rows.length, '每条审计事件同事务写入独立投递任务');

    const forbiddenUpdate = await env.poolA.query(
      'UPDATE access_audit SET reason_code = $2 WHERE workspace_id = $1', [owner.workspaceId, 'tampered']
    ).then(() => null).catch((error) => error);
    assert.ok(forbiddenUpdate, '审计表必须只追加，禁止更新');
    const auditQuery = await v2Read(env.appA, `/v2/workspaces/${owner.workspaceId}/audit`, owner.token);
    assertOk(auditQuery, 'audit query allowed for owner');
    assert.ok(parseJson(auditQuery).items.length >= 1);
    assert.equal(parseJson(auditQuery).items.some((item: any) => JSON.stringify(item).includes(marker)), false);
  });

  test('删除 → 410 → 恢复预览/确认/恢复链路，以及已删元数据不含正文', async () => {
    const owner = await ownerWithCase(SYNTHETIC_ACCOUNTS.C, `restore-device-${randomUUID()}`);
    const { response, logId } = await createPersonalLog(env.appA, owner, {
      portableCaseId: SYNTHETIC_CASES.bing.portableCaseId, content: '删除前正文-绝密-恢复测试'
    });
    assertOk(response);
    const opId = `delete-${randomUUID()}`;
    const confirmation = await postConfirmation(env.appA, owner, {
      operationId: `confirm-${randomUUID()}`, targetOperationId: opId,
      action: 'delete_log', logId, expectedRevision: 1, reason: '合成删除'
    });
    assertOk(confirmation);
    const deleted = await v2Write(env.appA, 'POST',
      `/v2/workspaces/${owner.workspaceId}/logs/${logId}/delete`, owner.token, {
        protocolVersion: 2, operationId: opId, epoch: owner.epoch, authzVersion: owner.authzVersion,
        expectedRevision: 1, confirmationId: confirmation.body.result.confirmationId, reason: '合成删除'
      });
    assertOk(deleted, 'delete');
    assert.equal(parseJson(deleted).result.log.deleted, true);
    assert.equal(parseJson(deleted).result.log.content, null);

    const detail = await v2Read(env.appA, `/v2/workspaces/${owner.workspaceId}/logs/${logId}`, owner.token);
    assert.equal(detail.statusCode, 410, detail.body);
    const deletedList = await v2Read(env.appA,
      `/v2/workspaces/${owner.workspaceId}/logs/deleted?portableCaseId=${SYNTHETIC_CASES.bing.portableCaseId}`, owner.token);
    assertOk(deletedList);
    assert.equal(JSON.stringify(parseJson(deletedList)).includes('绝密'), false, '已删列表不得返回正文');
    const versions = await v2Read(env.appA,
      `/v2/workspaces/${owner.workspaceId}/logs/${logId}/versions`, owner.token);
    assertOk(versions);

    const preview = await v2Write(env.appA, 'POST',
      `/v2/workspaces/${owner.workspaceId}/logs/${logId}/restore-preview`, owner.token, {
        protocolVersion: 2, expectedRevision: 2, sourceRevision: 1
      });
    assertOk(preview, 'restore preview');
    const previewBody = parseJson(preview).preview;
    assert.equal(previewBody.requiresDeletedConfirmation, true);

    const restoreOp = `restore-${randomUUID()}`;
    const noConfirm = await v2Write(env.appA, 'POST',
      `/v2/workspaces/${owner.workspaceId}/logs/${logId}/restore`, owner.token, {
        protocolVersion: 2, operationId: `restore-noconfirm-${randomUUID()}`, epoch: owner.epoch, authzVersion: owner.authzVersion,
        expectedRevision: 2, sourceRevision: 1, sourceDigest: previewBody.sourceDigest, reason: '恢复正文'
      });
    assert.equal(noConfirm.statusCode, 403, noConfirm.body);
    assert.equal(parseJson(noConfirm).error.code, 'CONFIRMATION_REQUIRED');

    const restoreConfirm = await postConfirmation(env.appA, owner, {
      operationId: `restore-confirm-${randomUUID()}`, targetOperationId: restoreOp,
      action: 'restore_log', logId, expectedRevision: 2,
      sourceRevision: 1, sourceDigest: previewBody.sourceDigest, reason: '恢复正文'
    });
    assertOk(restoreConfirm);
    const restored = await v2Write(env.appA, 'POST',
      `/v2/workspaces/${owner.workspaceId}/logs/${logId}/restore`, owner.token, {
        protocolVersion: 2, operationId: restoreOp, epoch: owner.epoch, authzVersion: owner.authzVersion,
        expectedRevision: 2, sourceRevision: 1, sourceDigest: previewBody.sourceDigest,
        reason: '恢复正文', confirmationId: restoreConfirm.body.result.confirmationId
      });
    assertOk(restored, 'restore');
    const restoredLog = parseJson(restored).result.log;
    assert.equal(restoredLog.deleted, false);
    assert.equal(restoredLog.content, '删除前正文-绝密-恢复测试');
    assert.equal(restoredLog.clientVisible, false, '恢复内容默认不对客');
  });

  test('P2-2 frozen/archived 案件仅拦截写类动作，只读/历史/备份仍可访问', async () => {
    const owner = await ownerWithCase(SYNTHETIC_ACCOUNTS.F, `frozen-${randomUUID()}`);
    const created = await createPersonalLog(env.appA, owner, {
      portableCaseId: SYNTHETIC_CASES.jia.portableCaseId, content: '冻结案只读正文', clientVisible: true
    });
    assertOk(created.response);
    await env.poolA.query(`
      INSERT INTO case_policies(workspace_id, portable_case_id, mode, status, revision)
      VALUES ($1,$2,'personal','frozen',1)
      ON CONFLICT (workspace_id, portable_case_id) DO UPDATE SET status='frozen', updated_at=now()
    `, [owner.workspaceId, SYNTHETIC_CASES.jia.portableCaseId]);
    const detail = await v2Read(env.appA, `/v2/workspaces/${owner.workspaceId}/logs/${created.logId}`, owner.token);
    assertOk(detail, 'frozen read allowed');
    const history = await v2Read(env.appA,
      `/v2/workspaces/${owner.workspaceId}/logs/${created.logId}/versions`, owner.token);
    assertOk(history, 'frozen history allowed');
    const backup = await v2Read(env.appA,
      `/v2/workspaces/${owner.workspaceId}/snapshot?purpose=log_backup&portableCaseId=${SYNTHETIC_CASES.jia.portableCaseId}`, owner.token);
    assertOk(backup, 'frozen backup allowed');
    const edit = await v2Write(env.appA, 'PATCH', `/v2/workspaces/${owner.workspaceId}/logs/${created.logId}`, owner.token, {
      protocolVersion: 2, operationId: `frozen-edit-${randomUUID()}`, epoch: owner.epoch, authzVersion: owner.authzVersion,
      expectedRevision: 1, content: '冻结案禁写'
    });
    assert.equal(edit.statusCode, 403, edit.body);
    assert.equal(parseJson(edit).error.details.reason, 'CASE_FROZEN');
    const append = await createPersonalLog(env.appA, owner, {
      portableCaseId: SYNTHETIC_CASES.jia.portableCaseId, content: '冻结案新增'
    });
    assert.equal(append.response.statusCode, 403, append.response.body);
    assert.equal(parseJson(append.response).error.details.reason, 'CASE_FROZEN');
    await env.poolA.query(`
      UPDATE case_policies SET status='archived', revision=2 WHERE workspace_id=$1 AND portable_case_id=$2
    `, [owner.workspaceId, SYNTHETIC_CASES.jia.portableCaseId]);
    const archivedRead = await v2Read(env.appA, `/v2/workspaces/${owner.workspaceId}/logs/${created.logId}`, owner.token);
    assertOk(archivedRead, 'archived read allowed');
    const archivedEdit = await v2Write(env.appA, 'PATCH', `/v2/workspaces/${owner.workspaceId}/logs/${created.logId}`, owner.token, {
      protocolVersion: 2, operationId: `archived-edit-${randomUUID()}`, epoch: owner.epoch, authzVersion: owner.authzVersion,
      expectedRevision: 1, content: '归档案禁写'
    });
    assert.equal(archivedEdit.statusCode, 403, archivedEdit.body);
    assert.equal(parseJson(archivedEdit).error.details.reason, 'CASE_ARCHIVED');
  });

  test('P2-B 已删列表逐行拒绝后继续扫描补齐 limit，下一页令牌绑定最后扫描行而非返回最后条目', async () => {
    const owner = await ownerWithCase({ issuer: 'synthetic-idp', subject: `p2b-${randomUUID()}`, displayName: 'P2-B 律师' });
    const base = await env.poolA.query<{ head_seq: string }>(
      'SELECT head_seq FROM workspace_heads WHERE workspace_id = $1', [owner.workspaceId]
    );
    let seq = Number(base.rows[0]?.head_seq ?? 0);
    const prefix = `p2b-${randomUUID().slice(0, 8)}`;
    const logIds = Array.from({ length: 6 }, (_, index) => `${prefix}-${index}`);
    for (const logId of logIds) {
      seq = await seedSyntheticLog(env.poolA, {
        workspaceId: owner.workspaceId, memberUuid: owner.memberUuid,
        portableCaseId: SYNTHETIC_CASES.jia.portableCaseId, logId, logDate: '2026-12-07',
        content: '', audience: 'personal', clientVisible: false, deleted: true, startSeq: seq
      });
    }
    for (const logId of logIds.slice(0, 3)) {
      await env.poolA.query(`
        INSERT INTO log_denies(workspace_id, deny_id, subject_member_uuid, scope_type, scope_id, actions, reason, created_by)
        VALUES ($1,$2,$3,'log',$4,ARRAY['view_deleted'],'已删列表逐行拒绝',$3)
      `, [owner.workspaceId, randomUUID(), owner.memberUuid, logId]);
    }
    const first = await v2Read(env.appA,
      `/v2/workspaces/${owner.workspaceId}/logs/deleted?portableCaseId=${SYNTHETIC_CASES.jia.portableCaseId}&limit=2`, owner.token);
    assertOk(first, 'deleted list first page');
    const firstBody = parseJson(first);
    assert.deepEqual(firstBody.logs.map((row: any) => row.logId), logIds.slice(3, 5));
    assert.ok(firstBody.nextPageToken, '被拒条目之后仍有可见条目，必须返回下一页令牌');
    assert.equal(first.body.includes(logIds[0]!), false);
    const second = await v2Read(env.appA,
      `/v2/workspaces/${owner.workspaceId}/logs/deleted?portableCaseId=${SYNTHETIC_CASES.jia.portableCaseId}&limit=2&pageToken=${encodeURIComponent(firstBody.nextPageToken)}`, owner.token);
    assertOk(second, 'deleted list second page');
    const secondBody = parseJson(second);
    assert.deepEqual(secondBody.logs.map((row: any) => row.logId), [logIds[5]]);
    assert.equal(secondBody.nextPageToken, null);
  });

  test('P1-1 案件级 log_denies 对仅传 logId 的详情/编辑/删除/历史/确认/回查/水印授权统一拒绝且零泄露', async () => {
    const owner = await ownerWithCase({ issuer: 'synthetic-idp', subject: `p1d-${randomUUID()}`, displayName: 'P1-1 律师' });
    const secret = 'CASE-DENY-SENSITIVE-BODY';
    const created = await createPersonalLog(env.appA, owner, {
      portableCaseId: SYNTHETIC_CASES.jia.portableCaseId, content: secret
    });
    assertOk(created.response);
    const logId = created.logId;
    const denyId = randomUUID();
    await env.poolA.query(`
      INSERT INTO log_denies(workspace_id, deny_id, subject_member_uuid, scope_type, scope_id, actions, reason, created_by)
      VALUES ($1,$2,$3,'case',$4,'{}'::text[],'案件级拒绝测试', $3)
    `, [owner.workspaceId, denyId, owner.memberUuid, SYNTHETIC_CASES.jia.portableCaseId]);

    // 列表/快照与单条详情必须共用同一口径。
    const list = await v2Read(env.appA,
      `/v2/workspaces/${owner.workspaceId}/logs?portableCaseId=${SYNTHETIC_CASES.jia.portableCaseId}`, owner.token);
    assert.equal(list.statusCode, 404, list.body);
    assert.equal(list.body.includes(secret), false, '列表不得泄露正文');
    const detail = await v2Read(env.appA, `/v2/workspaces/${owner.workspaceId}/logs/${logId}`, owner.token);
    assert.equal(detail.statusCode, 404, detail.body);
    assert.equal(detail.body.includes(secret), false, '详情不得泄露正文');
    const versions = await v2Read(env.appA,
      `/v2/workspaces/${owner.workspaceId}/logs/${logId}/versions`, owner.token);
    assert.equal(versions.statusCode, 404, versions.body);
    assert.equal(versions.body.includes(secret), false, '历史版本不得泄露正文');
    const patch = await v2Write(env.appA, 'PATCH', `/v2/workspaces/${owner.workspaceId}/logs/${logId}`, owner.token, {
      protocolVersion: 2, operationId: `p11-patch-${randomUUID()}`, epoch: owner.epoch, authzVersion: owner.authzVersion,
      expectedRevision: 1, content: '试图绕过案件拒绝改写'
    });
    assert.equal(patch.statusCode, 404, patch.body);
    assert.equal(patch.body.includes(secret), false);
    const stillOriginal = await env.poolA.query<{ content: string; current_revision: string }>(
      'SELECT content, current_revision FROM work_logs WHERE workspace_id = $1 AND log_id = $2', [owner.workspaceId, logId]
    );
    assert.equal(stillOriginal.rows[0]?.content, secret, '拒绝后不得改写正文');
    assert.equal(Number(stillOriginal.rows[0]?.current_revision), 1);

    const deleteOp = `p11-delete-${randomUUID()}`;
    const confirmation = await postConfirmation(env.appA, owner, {
      operationId: `p11-confirm-${randomUUID()}`, targetOperationId: deleteOp,
      action: 'delete_log', logId, expectedRevision: 1, reason: '试图绕过案件拒绝删除'
    });
    assert.equal(confirmation.statusCode, 403, confirmation.body);
    assert.equal(JSON.stringify(confirmation.body).includes(secret), false, '确认接口不得泄露正文');
    const deleteDirect = await v2Write(env.appA, 'POST', `/v2/workspaces/${owner.workspaceId}/logs/${logId}/delete`, owner.token, {
      protocolVersion: 2, operationId: deleteOp, epoch: owner.epoch, authzVersion: owner.authzVersion,
      expectedRevision: 1, confirmationId: randomUUID(), reason: '尝试直接删除'
    });
    assert.equal(deleteDirect.statusCode, 404, deleteDirect.body);
    const restorePreview = await v2Write(env.appA, 'POST',
      `/v2/workspaces/${owner.workspaceId}/logs/${logId}/restore-preview`, owner.token, {
        protocolVersion: 2, expectedRevision: 1, sourceRevision: 1
      });
    assert.equal(restorePreview.statusCode, 404, restorePreview.body);
    assert.equal(restorePreview.body.includes(secret), false);

    const operation = await v2Read(env.appA,
      `/v2/workspaces/${owner.workspaceId}/operations/${created.operationId}`, owner.token);
    assert.equal(operation.statusCode, 403, operation.body);
    assert.equal(parseJson(operation).error.code, 'OPERATION_NOT_VISIBLE');
    assert.equal(operation.body.includes(secret), false, '操作回查不得泄露正文');

    // watermarkPinned 且未传 resource.portableCaseId 时同样必须命中案件级拒绝。
    const auth = await authenticateV2(env.poolA, `Bearer ${owner.token}`, owner.workspaceId, env.configA.serverInstanceId);
    const pinnedLog = (await env.poolA.query('SELECT * FROM work_logs WHERE workspace_id = $1 AND log_id = $2', [owner.workspaceId, logId])).rows[0];
    const pinnedPolicy = (await env.poolA.query(
      'SELECT * FROM log_policy_versions WHERE workspace_id = $1 AND log_id = $2 ORDER BY revision DESC LIMIT 1', [owner.workspaceId, logId]
    )).rows[0];
    const pinned = await authorizeLog({
      client: env.poolA, auth, action: 'read', resource: { logId },
      watermarkPinned: { log: pinnedLog, policy: pinnedPolicy }
    });
    assert.equal(pinned.allow, false);
    assert.equal(pinned.reasonCode, 'DENY_RULE');
    assert.equal(pinned.log?.content, undefined, '拒绝结果不得带出正文');
  });

});
