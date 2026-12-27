import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { createSyntheticFixture } from '../../src/fixtures.js';
import { SYNTHETIC_ACCOUNTS, SYNTHETIC_CASES, seedSyntheticCases } from './logBoundaryFixtures.js';
import {
  assertOk, bindPersonalSession, createPersonalLog, parseJson, postConfirmation,
  startV2TestEnv, v2Read, v2Write, type V2TestEnv
} from './logV2TestHarness.js';

describe('M2.2 V2 个人写入、幂等、冲突、删除与来源去重', { timeout: 180_000 }, () => {
  let env: V2TestEnv;
  before(async () => { env = await startV2TestEnv(); });
  after(async () => { await env.stop(); });

  async function ownerWithCase(account = SYNTHETIC_ACCOUNTS.A, deviceId = `write-${randomUUID()}`) {
    const owner = await bindPersonalSession(env, env.appA, { account, deviceId });
    await seedSyntheticCases(env.poolA, owner.workspaceId);
    return owner;
  }

  test('同号同内容重试十次只产生一版一事件；同号异文 409 IDEMPOTENCY_MISMATCH', async () => {
    const owner = await ownerWithCase();
    const operationId = `idem-${randomUUID()}`;
    const logId = `idem-log-${randomUUID()}`;
    const body = {
      protocolVersion: 2, operationId, epoch: owner.epoch, authzVersion: owner.authzVersion,
      logId, portableCaseId: SYNTHETIC_CASES.jia.portableCaseId,
      logDate: '2026-12-24', content: '  同号重试合成正文\r\n保留空白  ', audience: 'personal'
    };
    const first = await v2Write(env.appA, 'POST', `/v2/workspaces/${owner.workspaceId}/logs`, owner.token, body);
    assertOk(first, 'first idempotent write');
    const original = parseJson(first);
    for (let index = 0; index < 10; index += 1) {
      const replay = await v2Write(env.appA, 'POST', `/v2/workspaces/${owner.workspaceId}/logs`, owner.token, body);
      assertOk(replay, `replay ${index}`);
      assert.equal(parseJson(replay).replayed, true);
      assert.deepEqual(parseJson(replay).receipt, original.receipt);
    }
    const state = await env.poolA.query<{ logs: number; versions: number; events: number }>(`
      SELECT
        (SELECT count(*)::int FROM work_logs WHERE workspace_id=$1 AND log_id=$2) AS logs,
        (SELECT count(*)::int FROM work_log_versions WHERE workspace_id=$1 AND log_id=$2) AS versions,
        (SELECT count(*)::int FROM collab_events WHERE workspace_id=$1 AND operation_id=$3) AS events
    `, [owner.workspaceId, logId, operationId]);
    assert.deepEqual(state.rows[0], { logs: 1, versions: 1, events: 1 });
    assert.equal(parseJson(first).result.log.content, '  同号重试合成正文\r\n保留空白  ');

    const mismatch = await v2Write(env.appA, 'POST', `/v2/workspaces/${owner.workspaceId}/logs`, owner.token, {
      ...body, content: '同号异文'
    });
    assert.equal(mismatch.statusCode, 409, mismatch.body);
    assert.equal(parseJson(mismatch).error.code, 'IDEMPOTENCY_MISMATCH');
  });

  test('两台设备独立新增同日同文均保留；同条并改一胜一败 409 REVISION_CONFLICT', async () => {
    const owner = await ownerWithCase(SYNTHETIC_ACCOUNTS.B);
    const second = await bindPersonalSession(env, env.appA, {
      account: SYNTHETIC_ACCOUNTS.B, deviceId: `write-second-${randomUUID()}`
    });
    assert.equal(second.memberUuid, owner.memberUuid);
    const one = await createPersonalLog(env.appA, owner, {
      portableCaseId: SYNTHETIC_CASES.jia.portableCaseId, content: '同日同文合成正文'
    });
    const two = await createPersonalLog(env.appA, second, {
      portableCaseId: SYNTHETIC_CASES.jia.portableCaseId, content: '同日同文合成正文'
    });
    assertOk(one.response, 'device1 create');
    assertOk(two.response, 'device2 create');
    assert.notEqual(one.logId, two.logId);
    const counts = await env.poolA.query(
      'SELECT count(*)::int AS count FROM work_logs WHERE workspace_id = $1', [owner.workspaceId]
    );
    assert.equal(counts.rows[0]!.count, 2);

    const patch = (session: typeof owner, op: string, content: string) => v2Write(
      env.appA, 'PATCH', `/v2/workspaces/${owner.workspaceId}/logs/${one.logId}`, session.token, {
        protocolVersion: 2, operationId: op, epoch: session.epoch, authzVersion: session.authzVersion,
        expectedRevision: 1, content
      }
    );
    const [left, right] = await Promise.all([
      patch(owner, `conflict-a-${randomUUID()}`, '设备 1 的修改'),
      patch(second, `conflict-b-${randomUUID()}`, '设备 2 的修改')
    ]);
    assert.deepEqual([left.statusCode, right.statusCode].sort(), [200, 409]);
    const conflict = left.statusCode === 409 ? left : right;
    assert.equal(parseJson(conflict).error.code, 'REVISION_CONFLICT');
    assert.equal(parseJson(conflict).error.details.current.revision, 2);
    const versions = await env.poolA.query(
      'SELECT revision, content FROM work_log_versions WHERE workspace_id=$1 AND log_id=$2 ORDER BY revision',
      [owner.workspaceId, one.logId]
    );
    assert.equal(versions.rowCount, 2);
  });

  test('编辑未改内容不增正式版；PATCH 禁止改案件/受众/作者；长度与字段校验', async () => {
    const owner = await ownerWithCase(SYNTHETIC_ACCOUNTS.C);
    const { response, logId } = await createPersonalLog(env.appA, owner, {
      portableCaseId: SYNTHETIC_CASES.yi.portableCaseId, content: '未改动正文', logDate: '2026-12-20'
    });
    assertOk(response);
    const same = await v2Write(env.appA, 'PATCH', `/v2/workspaces/${owner.workspaceId}/logs/${logId}`, owner.token, {
      protocolVersion: 2, operationId: `same-${randomUUID()}`, epoch: owner.epoch, authzVersion: owner.authzVersion,
      expectedRevision: 1, content: '未改动正文', logDate: '2026-12-20'
    });
    assertOk(same, 'unchanged patch');
    assert.equal(parseJson(same).result.changed, false);
    const versions = await env.poolA.query(
      'SELECT count(*)::int AS count FROM work_log_versions WHERE workspace_id=$1 AND log_id=$2',
      [owner.workspaceId, logId]
    );
    assert.equal(versions.rows[0]!.count, 1, '同内容保存不增正式版');

    const changeAudience = await v2Write(env.appA, 'PATCH', `/v2/workspaces/${owner.workspaceId}/logs/${logId}`, owner.token, {
      protocolVersion: 2, operationId: `aud-${randomUUID()}`, epoch: owner.epoch, authzVersion: owner.authzVersion,
      expectedRevision: 1, content: '改受众', audience: 'team'
    });
    assert.equal(changeAudience.statusCode, 400, changeAudience.body);
    const changeCase = await v2Write(env.appA, 'PATCH', `/v2/workspaces/${owner.workspaceId}/logs/${logId}`, owner.token, {
      protocolVersion: 2, operationId: `case-${randomUUID()}`, epoch: owner.epoch, authzVersion: owner.authzVersion,
      expectedRevision: 1, content: '改案件', portableCaseId: SYNTHETIC_CASES.bing.portableCaseId
    });
    assert.equal(changeCase.statusCode, 400, changeCase.body);
    const changeAuthor = await v2Write(env.appA, 'PATCH', `/v2/workspaces/${owner.workspaceId}/logs/${logId}`, owner.token, {
      protocolVersion: 2, operationId: `author-${randomUUID()}`, epoch: owner.epoch, authzVersion: owner.authzVersion,
      expectedRevision: 1, content: '改作者', authorMemberUuid: randomUUID()
    });
    assert.equal(changeAuthor.statusCode, 400, changeAuthor.body);

    const tooLong = await createPersonalLog(env.appA, owner, {
      portableCaseId: SYNTHETIC_CASES.yi.portableCaseId, content: '字'.repeat(20_001)
    });
    assert.equal(tooLong.response.statusCode, 413, tooLong.response.body);
    const blank = await createPersonalLog(env.appA, owner, {
      portableCaseId: SYNTHETIC_CASES.yi.portableCaseId, content: '   \r\n  '
    });
    assert.equal(blank.response.statusCode, 400, blank.response.body);
    const badDate = await v2Write(env.appA, 'POST', `/v2/workspaces/${owner.workspaceId}/logs`, owner.token, {
      protocolVersion: 2, operationId: `date-${randomUUID()}`, epoch: owner.epoch, authzVersion: owner.authzVersion,
      logId: randomUUID(), portableCaseId: SYNTHETIC_CASES.yi.portableCaseId,
      logDate: '2026-02-30', content: '无效日期', audience: 'personal'
    });
    assert.equal(badDate.statusCode, 400, badDate.body);
    const missingKey = await env.appA.inject({
      method: 'POST', url: `/v2/workspaces/${owner.workspaceId}/logs`,
      headers: { authorization: `Bearer ${owner.token}`, 'content-type': 'application/json' },
      payload: JSON.stringify({ protocolVersion: 2, operationId: 'no-key', epoch: owner.epoch, authzVersion: owner.authzVersion })
    });
    assert.equal(missingKey.statusCode, 400, missingKey.body);
  });

  test('离线旧稿撞删除：编辑返回 410 DELETED，删除标记保持最高版本，恢复需显式确认', async () => {
    const owner = await ownerWithCase(SYNTHETIC_ACCOUNTS.D);
    const { response, logId } = await createPersonalLog(env.appA, owner, {
      portableCaseId: SYNTHETIC_CASES.jia.portableCaseId, content: '将被删除的正文', clientVisible: true
    });
    assertOk(response);
    const deleteOp = `del-${randomUUID()}`;
    const confirm = await postConfirmation(env.appA, owner, {
      operationId: `confirm-${randomUUID()}`, targetOperationId: deleteOp,
      action: 'delete_log', logId, expectedRevision: 1, reason: '合成删除'
    });
    assertOk(confirm);
    const deleted = await v2Write(env.appA, 'POST', `/v2/workspaces/${owner.workspaceId}/logs/${logId}/delete`, owner.token, {
      protocolVersion: 2, operationId: deleteOp, epoch: owner.epoch, authzVersion: owner.authzVersion,
      expectedRevision: 1, confirmationId: confirm.body.result.confirmationId, reason: '合成删除'
    });
    assertOk(deleted);
    assert.equal(parseJson(deleted).result.log.deleted, true);
    assert.equal(parseJson(deleted).result.log.clientVisible, false);

    const offlineEdit = await v2Write(env.appA, 'PATCH', `/v2/workspaces/${owner.workspaceId}/logs/${logId}`, owner.token, {
      protocolVersion: 2, operationId: `offline-edit-${randomUUID()}`, epoch: owner.epoch, authzVersion: owner.authzVersion,
      expectedRevision: 1, content: '离线旧稿尝试复活'
    });
    assert.equal(offlineEdit.statusCode, 410, offlineEdit.body);
    assert.equal(parseJson(offlineEdit).error.code, 'DELETED');
    const stillDeleted = await env.poolA.query<{ current_revision: string; deleted: boolean }>(
      'SELECT current_revision, deleted FROM work_logs WHERE workspace_id=$1 AND log_id=$2', [owner.workspaceId, logId]
    );
    assert.equal(stillDeleted.rows[0]!.deleted, true);
    assert.equal(Number(stillDeleted.rows[0]!.current_revision), 2);

    // 恢复已删：必须新确认；恢复后默认不对客（原先 v1 是 clientVisible=true）。
    const restoreOp = `restore-${randomUUID()}`;
    const preview = await v2Write(env.appA, 'POST',
      `/v2/workspaces/${owner.workspaceId}/logs/${logId}/restore-preview`, owner.token, {
        protocolVersion: 2, expectedRevision: 2, sourceRevision: 1
      });
    assertOk(preview);
    const sourceDigest = parseJson(preview).preview.sourceDigest;
    const restoreConfirm = await postConfirmation(env.appA, owner, {
      operationId: `rconfirm-${randomUUID()}`, targetOperationId: restoreOp,
      action: 'restore_log', logId, expectedRevision: 2,
      sourceRevision: 1, sourceDigest, reason: '恢复'
    });
    assertOk(restoreConfirm);
    const restored = await v2Write(env.appA, 'POST',
      `/v2/workspaces/${owner.workspaceId}/logs/${logId}/restore`, owner.token, {
        protocolVersion: 2, operationId: restoreOp, epoch: owner.epoch, authzVersion: owner.authzVersion,
        expectedRevision: 2, sourceRevision: 1, sourceDigest, reason: '恢复',
        confirmationId: restoreConfirm.body.result.confirmationId
      });
    assertOk(restored);
    assert.equal(parseJson(restored).result.log.deleted, false);
    assert.equal(parseJson(restored).result.log.clientVisible, false, '恢复内容默认不对客');
  });

  test('来源去重：同 sourceReference 不同号拒绝；同号重放返回原回执；明确另记使用新来源', async () => {
    const owner = await ownerWithCase(SYNTHETIC_ACCOUNTS.E);
    const sourceReference = `source-${randomUUID()}`;
    const first = await createPersonalLog(env.appA, owner, {
      portableCaseId: SYNTHETIC_CASES.jia.portableCaseId, content: '待办转录正文',
      sourceReference, operationId: `src-op-1-${randomUUID()}`
    });
    assertOk(first.response, 'first source log');
    const replay = await createPersonalLog(env.appA, owner, {
      portableCaseId: SYNTHETIC_CASES.jia.portableCaseId, content: '待办转录正文',
      sourceReference, operationId: first.operationId, logId: first.logId
    });
    assertOk(replay.response, 'same op replay');
    assert.deepEqual(parseJson(replay.response).receipt, parseJson(first.response).receipt);

    const duplicate = await createPersonalLog(env.appA, owner, {
      portableCaseId: SYNTHETIC_CASES.jia.portableCaseId, content: '重复来源正文',
      sourceReference, operationId: `src-op-2-${randomUUID()}`
    });
    assert.equal(duplicate.response.statusCode, 409, duplicate.response.body);
    assert.equal(parseJson(duplicate.response).error.code, 'SOURCE_ALREADY_USED');

    const distinct = await createPersonalLog(env.appA, owner, {
      portableCaseId: SYNTHETIC_CASES.jia.portableCaseId, content: '明确另记正文',
      sourceReference: `source-new-${randomUUID()}`, operationId: `src-op-3-${randomUUID()}`
    });
    assertOk(distinct.response, 'new source reference allowed');
  });

  test('操作回查：原写主可回查回执；未知操作返回 200 not_found；他人操作不可见；V1 默认对客与 V2 默认不对客差异', async () => {
    const owner = await ownerWithCase(SYNTHETIC_ACCOUNTS.F);
    const created = await createPersonalLog(env.appA, owner, {
      portableCaseId: SYNTHETIC_CASES.jia.portableCaseId, content: '操作回查正文'
    });
    assertOk(created.response);
    const queried = await v2Read(env.appA,
      `/v2/workspaces/${owner.workspaceId}/operations/${created.operationId}`, owner.token);
    assertOk(queried);
    assert.equal(parseJson(queried).status, 'committed');
    assert.equal(parseJson(queried).receipt.operationId, created.operationId);

    const unknown = await v2Read(env.appA,
      `/v2/workspaces/${owner.workspaceId}/operations/never-existed-${randomUUID()}`, owner.token);
    assertOk(unknown);
    assert.equal(parseJson(unknown).status, 'not_found');
    assert.equal(parseJson(unknown).authoritative, true);

    const other = await ownerWithCase(SYNTHETIC_ACCOUNTS.A);
    const cross = await v2Read(env.appA,
      `/v2/workspaces/${owner.workspaceId}/operations/${created.operationId}`, other.token);
    assert.equal(cross.statusCode, 403, cross.body);

    // §3 差异 3：旧 V1 创建默认 clientVisible=true；V2 默认 false。
    const legacy = await createSyntheticFixture(env.poolA, `lianyue-pilot-visible-${Date.now()}`);
    const v1Create = await env.appA.inject({
      method: 'POST', url: `/v1/workspaces/${legacy.workspaceId}/logs`,
      headers: {
        authorization: `Bearer ${legacy.members[0]!.token}`,
        'idempotency-key': 'v1-visible-op', 'content-type': 'application/json'
      },
      payload: JSON.stringify({
        operationId: 'v1-visible-op', epoch: 1, authzVersion: 1, logId: randomUUID(),
        portableCaseId: legacy.caseIds[0], logDate: '2026-12-24', content: 'V1 默认可见正文'
      })
    });
    assertOk(v1Create, 'v1 create');
    assert.equal(parseJson(v1Create).result.log.clientVisible, true, 'V1 旧行为保持默认 true');
    const v2Default = await env.poolA.query<{ client_visible: boolean }>(
      'SELECT client_visible FROM work_logs WHERE workspace_id=$1 AND log_id=$2', [owner.workspaceId, created.logId]
    );
    assert.equal(v2Default.rows[0]!.client_visible, false, 'V2 新日志默认不对客');
  });
});
