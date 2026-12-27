import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { sha256Text } from '../../src/fingerprint.js';
import { signToken } from '../../src/cursor.js';
import {
  SYNTHETIC_ACCOUNTS, SYNTHETIC_CASES, enableSyntheticFlags, seedBulkSyntheticLogs,
  seedSyntheticCases, seedSyntheticLog
} from './logBoundaryFixtures.js';
import {
  TEST_CURSOR_SECRET, assertOk, bindPersonalSession, createPersonalLog, parseJson,
  startV2TestEnv, v2Read, v2Write, type V2Session, type V2TestEnv
} from './logV2TestHarness.js';

describe('M2.1 V2 快照、增量、跨页一致性、撤权与确认', { timeout: 240_000 }, () => {
  let env: V2TestEnv;
  before(async () => { env = await startV2TestEnv(); });
  after(async () => { await env.stop(); });

  async function seededOwner(account = SYNTHETIC_ACCOUNTS.A) {
    const owner = await bindPersonalSession(env, env.appA, { account, deviceId: `sync-${randomUUID()}` });
    await seedSyntheticCases(env.poolA, owner.workspaceId);
    return owner;
  }

  test('51 条跨页：第 1 页后新增第 52 条，第 2 页仍固定原 H；续页必须同时带 snapshotId 与 pageToken', async () => {
    const owner = await seededOwner();
    await seedBulkSyntheticLogs(env.poolA, {
      workspaceId: owner.workspaceId, memberUuid: owner.memberUuid,
      portableCaseId: SYNTHETIC_CASES.jia.portableCaseId, count: 51
    });
    const first = await v2Read(env.appA,
      `/v2/workspaces/${owner.workspaceId}/snapshot?purpose=sync&pageSize=50`, owner.token);
    assertOk(first, 'snapshot page 1');
    const firstBody = parseJson(first);
    assert.equal(firstBody.totalCount, 51);
    assert.equal(firstBody.items.length, 50);
    assert.equal(firstBody.watermark, 51);
    assert.equal(firstBody.protocolVersion, 2);
    assert.equal(firstBody.serverInstanceId, env.configA.serverInstanceId);
    assert.ok(firstBody.nextPageToken);
    assert.ok(firstBody.resumeCursor);
    const openedLog = firstBody.items[0];
    assert.equal(openedLog.objectType, 'work_log');
    assert.equal(openedLog.payload.clientVisible, false, '新日志默认不对客');
    assert.equal(openedLog.payload.audience, 'personal');

    // 第 1 页之后第 52 条提交（另一台设备/同一成员）。
    const created = await createPersonalLog(env.appA, owner, {
      portableCaseId: SYNTHETIC_CASES.yi.portableCaseId, content: '第 52 条新增合成正文'
    });
    assertOk(created.response, '52nd log');

    // 旧行为门禁：只有 pageToken 没有 snapshotId 必须拒绝。
    const missingSnapshotId = await v2Read(env.appA,
      `/v2/workspaces/${owner.workspaceId}/snapshot?purpose=sync&pageToken=${encodeURIComponent(firstBody.nextPageToken)}`, owner.token);
    assert.equal(missingSnapshotId.statusCode, 400, missingSnapshotId.body);

    // 续页携带 snapshotId + pageToken；返回原快照 H=51 下的最后 1 条，而不是读取当前 head=52。
    const second = await v2Read(env.appA,
      `/v2/workspaces/${owner.workspaceId}/snapshot?purpose=sync&snapshotId=${firstBody.snapshotId}&pageToken=${encodeURIComponent(firstBody.nextPageToken)}`, owner.token);
    assertOk(second, 'snapshot page 2');
    const secondBody = parseJson(second);
    assert.equal(secondBody.watermark, 51, '续页必须使用快照创建时的 H');
    assert.equal(secondBody.totalCount, 51);
    assert.equal(secondBody.items.length, 1);
    assert.equal(secondBody.nextPageToken, null);
    assert.equal(secondBody.resumeCursor, firstBody.resumeCursor, '续页 resumeCursor 必须保持原快照游标');
    assert.notEqual(secondBody.items[0].objectId, created.logId);

    // 从原 H 之后增量拉取，得到第 52 条。
    const events = await v2Read(env.appA,
      `/v2/workspaces/${owner.workspaceId}/events?after=${encodeURIComponent(firstBody.resumeCursor)}&limit=200`, owner.token);
    assertOk(events, 'events after snapshot');
    const eventBody = parseJson(events);
    assert.equal(eventBody.watermark, 52);
    assert.equal(eventBody.events.length, 1);
    assert.equal(eventBody.events[0].objectId, created.logId);
    assert.equal(eventBody.events[0].payload.content, '第 52 条新增合成正文');
    assert.equal(eventBody.events[0].payload.clientVisible, false);
    assert.equal(eventBody.hasMore, false);
    assert.equal(eventBody.scannedThrough, 52);

    // verify 在原 H 上验证通过。
    const verify = await v2Read(env.appA,
      `/v2/workspaces/${owner.workspaceId}/snapshot/${firstBody.snapshotId}/verify`, owner.token);
    assertOk(verify, 'verify snapshot');
    assert.equal(parseJson(verify).valid, true);
    assert.equal(parseJson(verify).watermark, 51);
    assert.equal(parseJson(verify).totalCount, 51);
  });

  test('隐藏对象与可见对象同事务：快照排除隐藏；增量事务保持完整可见边界且推进 scannedThrough', async () => {
    const owner = await seededOwner(SYNTHETIC_ACCOUNTS.B);
    const hiddenTx = randomUUID();
    const txBase = await env.poolA.query<{ durable_seq: string }>(
      'SELECT durable_seq FROM workspace_heads WHERE workspace_id = $1', [owner.workspaceId]
    );
    const baseSeq = Number(txBase.rows[0]?.durable_seq ?? 0);
    // 同一事务：1 个隐藏（audience=team）+ 1 个可见（personal）
    await seedSyntheticLog(env.poolA, {
      workspaceId: owner.workspaceId, memberUuid: owner.memberUuid,
      portableCaseId: SYNTHETIC_CASES.jia.portableCaseId, logId: `hidden-${randomUUID()}`,
      logDate: '2026-12-01', content: '隐藏团队正文-不许下发', audience: 'team',
      startSeq: baseSeq, transactionId: hiddenTx, transactionIndex: 1, transactionCount: 2
    });
    const visibleLogId = `visible-${randomUUID()}`;
    await seedSyntheticLog(env.poolA, {
      workspaceId: owner.workspaceId, memberUuid: owner.memberUuid,
      portableCaseId: SYNTHETIC_CASES.jia.portableCaseId, logId: visibleLogId,
      logDate: '2026-12-02', content: '可见个人正文', audience: 'personal',
      startSeq: baseSeq, transactionId: hiddenTx, transactionIndex: 2, transactionCount: 2
    });
    const seq = baseSeq + 2;

    const snapshot = await v2Read(env.appA,
      `/v2/workspaces/${owner.workspaceId}/snapshot?purpose=sync&pageSize=50`, owner.token);
    assertOk(snapshot, 'snapshot hidden tx');
    const snapshotBody = parseJson(snapshot);
    assert.equal(snapshotBody.totalCount, 1, '快照只包含获准的当前投影');
    assert.equal(snapshotBody.items[0].objectId, visibleLogId);
    assert.equal(JSON.stringify(snapshotBody).includes('隐藏团队正文'), false);

    // 先回拨快照水位到事务前，再从该游标增量拉取。
    const beforeTxCursor = signToken(TEST_CURSOR_SECRET, {
      kind: 'event_cursor', workspaceId: owner.workspaceId, memberUuid: owner.memberUuid,
      deviceId: owner.deviceId, serverInstanceId: env.configA.serverInstanceId,
      epoch: owner.epoch, authzVersion: owner.authzVersion, afterSeq: baseSeq, protocolVersion: 2
    });
    const events = await v2Read(env.appA,
      `/v2/workspaces/${owner.workspaceId}/events?after=${encodeURIComponent(beforeTxCursor)}&limit=200`, owner.token);
    assertOk(events, 'events mixed transaction');
    const eventBody = parseJson(events);
    assert.equal(eventBody.events.length, 1);
    assert.equal(eventBody.events[0].objectId, visibleLogId);
    assert.equal(eventBody.events[0].transactionCount, 2);
    assert.equal(eventBody.events[0].visibleTransactionCount, 1);
    assert.equal(eventBody.events[0].visibleTransactionComplete, true);
    assert.equal(JSON.stringify(eventBody).includes('隐藏团队正文'), false);
    assert.equal(eventBody.scannedThrough, seq);
  });

  test('同事务多可见事件不拆半笔；limit 小于事务大小时整笔返回；跨页事件连续', async () => {
    const owner = await seededOwner(SYNTHETIC_ACCOUNTS.C);
    const tx = randomUUID();
    const base = await env.poolA.query<{ durable_seq: string }>(
      'SELECT durable_seq FROM workspace_heads WHERE workspace_id = $1', [owner.workspaceId]
    );
    const baseSeq = Number(base.rows[0]?.durable_seq ?? 0);
    const ids: string[] = [];
    for (let index = 1; index <= 3; index += 1) {
      const logId = `tx-log-${index}-${randomUUID()}`;
      ids.push(logId);
      await seedSyntheticLog(env.poolA, {
        workspaceId: owner.workspaceId, memberUuid: owner.memberUuid,
        portableCaseId: SYNTHETIC_CASES.jia.portableCaseId, logId,
        logDate: '2026-12-03', content: `同事务正文-${index}`, audience: 'personal',
        startSeq: baseSeq, transactionId: tx, transactionIndex: index, transactionCount: 3
      });
    }
    const seq = baseSeq + 3;
    const cursor = signToken(TEST_CURSOR_SECRET, {
      kind: 'event_cursor', workspaceId: owner.workspaceId, memberUuid: owner.memberUuid,
      deviceId: owner.deviceId, serverInstanceId: env.configA.serverInstanceId,
      epoch: owner.epoch, authzVersion: owner.authzVersion, afterSeq: baseSeq, protocolVersion: 2
    });
    const page = await v2Read(env.appA,
      `/v2/workspaces/${owner.workspaceId}/events?after=${encodeURIComponent(cursor)}&limit=1`, owner.token);
    assertOk(page, 'oversized transaction');
    const body = parseJson(page);
    assert.equal(body.events.length, 3, '单笔事务不得拆半返回');
    assert.equal(body.events.every((event: any) => event.visibleTransactionComplete === true), true);
    assert.deepEqual(body.events.map((event: any) => event.objectId), ids);
    assert.equal(body.scannedThrough, seq);
    assert.equal(body.hasMore, false);
  });

  test('过期快照、篡改清单、撤权/关开关立即中止续页且不返回残余条目', async () => {
    const owner = await seededOwner(SYNTHETIC_ACCOUNTS.D);
    await seedBulkSyntheticLogs(env.poolA, {
      workspaceId: owner.workspaceId, memberUuid: owner.memberUuid,
      portableCaseId: SYNTHETIC_CASES.jia.portableCaseId, count: 3
    });
    const first = await v2Read(env.appA,
      `/v2/workspaces/${owner.workspaceId}/snapshot?purpose=sync&pageSize=2`, owner.token);
    assertOk(first);
    const firstBody = parseJson(first);

    // 篡改数据库里的清单：verify 必须报完整性错误。
    const tampered = JSON.parse(JSON.stringify(firstBody));
    void tampered;
    await env.poolA.query(
      `UPDATE sync_snapshots SET manifest = '[]'::jsonb WHERE workspace_id = $1 AND snapshot_id = $2`,
      [owner.workspaceId, firstBody.snapshotId]
    );
    const verify = await v2Read(env.appA,
      `/v2/workspaces/${owner.workspaceId}/snapshot/${firstBody.snapshotId}/verify`, owner.token);
    assert.equal(verify.statusCode, 409, verify.body);
    assert.equal(parseJson(verify).error.code, 'SNAPSHOT_INTEGRITY_ERROR');
    await env.poolA.query(
      `UPDATE sync_snapshots SET manifest = $3::jsonb WHERE workspace_id = $1 AND snapshot_id = $2`,
      [owner.workspaceId, firstBody.snapshotId, JSON.stringify(firstBody.items)]
    );

    // 第 2 页前插入显式拒绝：续页必须 410 中止，不返回残余条目。
    await env.poolA.query(`
      INSERT INTO log_denies(workspace_id, deny_id, subject_member_uuid, scope_type, scope_id, actions, reason, created_by)
      VALUES ($1,$2,$3,'workspace','*','{}'::text[],'续页撤权',$3)
    `, [owner.workspaceId, randomUUID(), owner.memberUuid]);
    const revoked = await v2Read(env.appA,
      `/v2/workspaces/${owner.workspaceId}/snapshot?purpose=sync&snapshotId=${firstBody.snapshotId}&pageToken=${encodeURIComponent(firstBody.nextPageToken)}`, owner.token);
    assert.equal(revoked.statusCode, 410, revoked.body);
    assert.equal(JSON.stringify(parseJson(revoked)).includes('items'), false);

    // 清除拒绝但把快照置为过期：续页同样 410。
    await env.poolA.query('UPDATE log_denies SET revoked_at = now() WHERE workspace_id = $1', [owner.workspaceId]);
    await env.poolA.query(
      `UPDATE sync_snapshots SET expires_at = now() - interval '1 minute' WHERE workspace_id = $1 AND snapshot_id = $2`,
      [owner.workspaceId, firstBody.snapshotId]
    );
    const expired = await v2Read(env.appA,
      `/v2/workspaces/${owner.workspaceId}/snapshot?purpose=sync&snapshotId=${firstBody.snapshotId}&pageToken=${encodeURIComponent(firstBody.nextPageToken)}`, owner.token);
    assert.equal(expired.statusCode, 410, expired.body);
    assert.equal(parseJson(expired).error.code, 'SNAPSHOT_EXPIRED');
  });

  test('游标过期、换代、其他设备游标与伪造确认均拒绝；ack 单调幂等', async () => {
    const owner = await seededOwner(SYNTHETIC_ACCOUNTS.E);
    await seedBulkSyntheticLogs(env.poolA, {
      workspaceId: owner.workspaceId, memberUuid: owner.memberUuid,
      portableCaseId: SYNTHETIC_CASES.jia.portableCaseId, count: 2
    });
    const snapshot = parseJson(await v2Read(env.appA,
      `/v2/workspaces/${owner.workspaceId}/snapshot?purpose=sync`, owner.token));
    const badCursor = await v2Read(env.appA,
      `/v2/workspaces/${owner.workspaceId}/events?after=${encodeURIComponent(snapshot.resumeCursor)}x`, owner.token);
    assert.equal(badCursor.statusCode, 410, badCursor.body);

    const otherDevice = await bindPersonalSession(env, env.appA, { account: SYNTHETIC_ACCOUNTS.E, deviceId: `sync-other-${randomUUID()}` });
    const forgedAck = await v2Write(env.appA, 'POST',
      `/v2/workspaces/${owner.workspaceId}/sync/ack`, otherDevice.token, {
        protocolVersion: 2, cursor: snapshot.resumeCursor, projectionDigest: sha256Text('projection')
      });
    assert.equal(forgedAck.statusCode, 410, forgedAck.body);

    const ack = await v2Write(env.appA, 'POST',
      `/v2/workspaces/${owner.workspaceId}/sync/ack`, owner.token, {
        protocolVersion: 2, cursor: snapshot.resumeCursor, projectionDigest: sha256Text('projection-1')
      });
    assertOk(ack, 'ack');
    const ackBody = parseJson(ack);
    assert.equal(ackBody.acknowledged, true);
    assert.equal(ackBody.watermark, 2);
    const again = await v2Write(env.appA, 'POST',
      `/v2/workspaces/${owner.workspaceId}/sync/ack`, owner.token, {
        protocolVersion: 2, cursor: snapshot.resumeCursor, projectionDigest: sha256Text('projection-1')
      });
    assertOk(again, 'ack idempotent');
    // 用旧游标（更低水位）不得让检查点倒退。
    const lowerCursor = signToken(TEST_CURSOR_SECRET, {
      kind: 'event_cursor', workspaceId: owner.workspaceId, memberUuid: owner.memberUuid,
      deviceId: owner.deviceId, serverInstanceId: env.configA.serverInstanceId,
      epoch: owner.epoch, authzVersion: owner.authzVersion, afterSeq: 1, protocolVersion: 2
    });
    const lowerAck = await v2Write(env.appA, 'POST',
      `/v2/workspaces/${owner.workspaceId}/sync/ack`, owner.token, {
        protocolVersion: 2, cursor: lowerCursor, projectionDigest: sha256Text('projection-0')
      });
    assertOk(lowerAck);
    assert.equal(parseJson(lowerAck).watermark, 2, 'ack 只能单调推进');

    // 换代后旧游标失效。
    await env.poolA.query('UPDATE workspaces SET epoch = epoch + 1 WHERE workspace_id = $1', [owner.workspaceId]);
    const expiredEpoch = await v2Read(env.appA,
      `/v2/workspaces/${owner.workspaceId}/events?after=${encodeURIComponent(snapshot.resumeCursor)}`, owner.token);
    assert.equal(expiredEpoch.statusCode, 410, expiredEpoch.body);
    assert.equal(parseJson(expiredEpoch).error.code, 'CURSOR_EXPIRED');
  });

  test('空授权页与开关关闭：无可见事件仍推进到完整事务末端；关闭开关拒绝同步', async () => {
    const owner = await seededOwner(SYNTHETIC_ACCOUNTS.F);
    const base = await env.poolA.query<{ durable_seq: string }>(
      'SELECT durable_seq FROM workspace_heads WHERE workspace_id = $1', [owner.workspaceId]
    );
    const baseSeq = Number(base.rows[0]?.durable_seq ?? 0);
    const tx = randomUUID();
    for (let index = 1; index <= 2; index += 1) {
      await seedSyntheticLog(env.poolA, {
        workspaceId: owner.workspaceId, memberUuid: owner.memberUuid,
        portableCaseId: SYNTHETIC_CASES.jia.portableCaseId, logId: `hidden-only-${randomUUID()}`,
        logDate: '2026-12-04', content: '全隐藏正文', audience: 'team',
        startSeq: baseSeq, transactionId: tx, transactionIndex: index, transactionCount: 2
      });
    }
    const seq = baseSeq + 2;
    const snapshot = parseJson(await v2Read(env.appA,
      `/v2/workspaces/${owner.workspaceId}/snapshot?purpose=sync`, owner.token));
    assert.equal(snapshot.totalCount, 0);
    const cursor = signToken(TEST_CURSOR_SECRET, {
      kind: 'event_cursor', workspaceId: owner.workspaceId, memberUuid: owner.memberUuid,
      deviceId: owner.deviceId, serverInstanceId: env.configA.serverInstanceId,
      epoch: owner.epoch, authzVersion: owner.authzVersion, afterSeq: baseSeq, protocolVersion: 2
    });
    const empty = await v2Read(env.appA,
      `/v2/workspaces/${owner.workspaceId}/events?after=${encodeURIComponent(cursor)}`, owner.token);
    assertOk(empty, 'hidden-only page');
    const emptyBody = parseJson(empty);
    assert.equal(emptyBody.events.length, 0);
    assert.equal(emptyBody.scannedThrough, seq, '过滤后空页仍推进到完整事务末端');
    assert.equal(emptyBody.hasMore, false);

    await enableSyntheticFlags(env.poolA, owner.workspaceId, { personalSync: false });
    const disabled = await v2Read(env.appA,
      `/v2/workspaces/${owner.workspaceId}/events?after=${encodeURIComponent(snapshot.resumeCursor)}`, owner.token);
    assert.equal(disabled.statusCode, 403, disabled.body);
    assert.equal(parseJson(disabled).error.code, 'FEATURE_DISABLED');
  });

  test('P1-7 events 1000 行分块边界自动补齐跨边界多事件事务，不截断且完整标记', async () => {
    const owner = await seededOwner(SYNTHETIC_ACCOUNTS.F);
    const snapshot = parseJson(await v2Read(env.appA,
      `/v2/workspaces/${owner.workspaceId}/snapshot?purpose=sync`, owner.token));
    const baseSeq = Number(snapshot.watermark);
    const tx = randomUUID();
    const opId = `bigtx-${randomUUID()}`;
    const logId = `bigtx-log-${randomUUID()}`;
    const eventId = randomUUID();
    const transactionCount = 1001;
    const seq1 = baseSeq + 1;
    const lastSeq = baseSeq + transactionCount;
    const client = await env.poolA.connect();
    try {
      await client.query('BEGIN');
      await client.query(`
        INSERT INTO collab_operations(
          workspace_id, operation_id, actor_member_uuid, operation_type, target_type, target_id,
          original_epoch, request_authz_version, request_fingerprint, execution_id, status,
          receipt, last_seq, completed_at
        ) VALUES ($1,$2,$3,'work_log','work_log',$4,1,1,$5,$6,'committed','{}'::jsonb,$7,now())
      `, [owner.workspaceId, opId, owner.memberUuid, logId, '0'.repeat(64), randomUUID(), lastSeq]);
      const payload = {
        logId, portableCaseId: SYNTHETIC_CASES.jia.portableCaseId, caseName: '合成甲案', caseNumber: 'SYN-JIA-001',
        logDate: '2026-12-24', content: '大事务唯一可见正文', authorMemberUuid: owner.memberUuid,
        revision: 1, deleted: false, audience: 'personal', clientVisible: false, lastSeq: seq1
      };
      await client.query(`
        INSERT INTO collab_events(
          workspace_id, seq, event_id, transaction_id, transaction_index, transaction_count,
          operation_id, object_type, object_id, previous_revision, new_revision, action,
          actor_member_uuid, payload
        ) VALUES ($1,$2,$3,$4,1,$5,$6,'work_log',$7,NULL,1,'created',$8,$9::jsonb)
      `, [owner.workspaceId, seq1, eventId, tx, transactionCount, opId, logId, owner.memberUuid, JSON.stringify(payload)]);
      // 同一事务 2..1001 为隐藏事务事件（非 work_log）。
      await client.query(`
        INSERT INTO collab_events(
          workspace_id, seq, event_id, transaction_id, transaction_index, transaction_count,
          operation_id, object_type, object_id, action, actor_member_uuid, payload
        )
        SELECT $1, $2 + g + 1, gen_random_uuid(), $3, g + 1, $4, $5, 'team_todo', 'hidden-' || g, 'hidden',
          $6, '{}'::jsonb
        FROM generate_series(1, $7) g
      `, [owner.workspaceId, baseSeq, tx, transactionCount, opId, owner.memberUuid, transactionCount - 1]);
      await client.query(`
        INSERT INTO work_logs(
          workspace_id, log_id, portable_case_id, case_name, case_number, log_date, content,
          author_member_uuid, current_revision, deleted, last_seq, client_visible, audience
        ) VALUES ($1,$2,$3,'合成甲案','SYN-JIA-001','2026-12-24','大事务唯一可见正文',$4,1,false,$5,false,'personal')
      `, [owner.workspaceId, logId, SYNTHETIC_CASES.jia.portableCaseId, owner.memberUuid, seq1]);
      await client.query(`
        INSERT INTO work_log_versions(
          workspace_id, log_id, revision, event_id, portable_case_id, case_name, case_number,
          log_date, content, author_member_uuid, operator_member_uuid, deleted
        ) VALUES ($1,$2,1,$3,$4,'合成甲案','SYN-JIA-001','2026-12-24','大事务唯一可见正文',$5,$5,false)
      `, [owner.workspaceId, logId, eventId, SYNTHETIC_CASES.jia.portableCaseId, owner.memberUuid]);
      await client.query(`
        INSERT INTO log_policy_versions(
          workspace_id, log_id, revision, event_id, audience, client_visible, classification,
          policy_revision, writer_member_uuid, actor_member_uuid
        ) VALUES ($1,$2,1,$3,'personal',false,'internal',1,$4,$4)
      `, [owner.workspaceId, logId, eventId, owner.memberUuid]);
      await client.query(`
        UPDATE workspace_heads SET head_seq = $2, durable_seq = $2, updated_at = now() WHERE workspace_id = $1
      `, [owner.workspaceId, lastSeq]);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally { client.release(); }
    const events = await v2Read(env.appA,
      `/v2/workspaces/${owner.workspaceId}/events?after=${encodeURIComponent(snapshot.resumeCursor)}&limit=200`, owner.token);
    assertOk(events, 'boundary transaction events');
    const body = parseJson(events);
    assert.equal(body.events.length, 1);
    assert.equal(body.events[0].objectId, logId);
    assert.equal(body.events[0].transactionCount, transactionCount);
    assert.equal(body.events[0].transactionLastSeq, lastSeq, '跨 1000 行边界的事务必须补齐全部事件');
    assert.equal(body.events[0].visibleTransactionLastSeq, seq1);
    assert.equal(body.events[0].visibleTransactionComplete, true);
    assert.equal(body.scannedThrough, lastSeq);
    assert.equal(body.hasMore, false);
  });

  test('P0-A REPRO_1A 水位落后：v1 内部策略在 v2 可对客后绝不泄入 client_report 快照，最新策略撤回后旧快照不可 verify', async () => {
    const owner = await seededOwner({ issuer: 'synthetic-idp', subject: `p0a-${randomUUID()}`, displayName: 'P0-A 律师' });
    const logId = `p0a-secret-${randomUUID()}`;
    const base = await env.poolA.query<{ head_seq: string; durable_seq: string }>(
      'SELECT head_seq, durable_seq FROM workspace_heads WHERE workspace_id = $1', [owner.workspaceId]
    );
    const baseSeq = Number(base.rows[0]?.head_seq ?? 0);
    const seq1 = await seedSyntheticLog(env.poolA, {
      workspaceId: owner.workspaceId, memberUuid: owner.memberUuid,
      portableCaseId: SYNTHETIC_CASES.jia.portableCaseId, logId, logDate: '2026-12-05',
      content: 'SECRET-INTERNAL-ONLY-V1', audience: 'personal', clientVisible: false,
      startSeq: baseSeq, revision: 1
    });
    await seedSyntheticLog(env.poolA, {
      workspaceId: owner.workspaceId, memberUuid: owner.memberUuid,
      portableCaseId: SYNTHETIC_CASES.jia.portableCaseId, logId, logDate: '2026-12-05',
      content: '客户可见-v2', audience: 'personal', clientVisible: true,
      startSeq: seq1, revision: 2
    });
    // 模拟持久水位落后于 head：v2 已写入可变表，但快照只能看到水位 H=seq1（v1 内部策略）。
    await env.poolA.query(
      'UPDATE workspace_heads SET durable_seq = $2 WHERE workspace_id = $1', [owner.workspaceId, seq1]
    );
    const blocked = await v2Read(env.appA,
      `/v2/workspaces/${owner.workspaceId}/snapshot?purpose=client_report&portableCaseId=${SYNTHETIC_CASES.jia.portableCaseId}`, owner.token);
    assert.equal(blocked.statusCode, 403, blocked.body);
    assert.equal(parseJson(blocked).error.details.reason, 'CLIENT_VISIBLE_REQUIRED');
    assert.equal(blocked.body.includes('SECRET-INTERNAL-ONLY-V1'), false, 'v1 内部正文不得泄密');

    // 水位追上后，client_report 只包含 v2 及正确的 clientVisible 策略。
    await env.poolA.query(
      'UPDATE workspace_heads SET durable_seq = head_seq WHERE workspace_id = $1', [owner.workspaceId]
    );
    const allowed = await v2Read(env.appA,
      `/v2/workspaces/${owner.workspaceId}/snapshot?purpose=client_report&portableCaseId=${SYNTHETIC_CASES.jia.portableCaseId}`, owner.token);
    assertOk(allowed, 'client report v2');
    const allowedBody = parseJson(allowed);
    assert.equal(allowedBody.items.length, 1);
    assert.equal(allowedBody.items[0].payload.content, '客户可见-v2');
    assert.equal(allowedBody.items[0].payload.clientVisible, true);
    assert.equal(allowed.body.includes('SECRET-INTERNAL-ONLY-V1'), false);

    // 最新策略撤回 client_visible：旧快照 verify 必须失败（不可继续按历史可对客状态放行）。
    const latest = await env.poolA.query<{ head_seq: string }>(
      'SELECT head_seq FROM workspace_heads WHERE workspace_id = $1', [owner.workspaceId]
    );
    await seedSyntheticLog(env.poolA, {
      workspaceId: owner.workspaceId, memberUuid: owner.memberUuid,
      portableCaseId: SYNTHETIC_CASES.jia.portableCaseId, logId, logDate: '2026-12-05',
      content: '撤回对客-v3', audience: 'personal', clientVisible: false,
      startSeq: Number(latest.rows[0]!.head_seq), revision: 3
    });
    const verify = await v2Read(env.appA,
      `/v2/workspaces/${owner.workspaceId}/snapshot/${allowedBody.snapshotId}/verify`, owner.token);
    assert.notEqual(verify.statusCode, 200, verify.body);
    assert.equal(verify.body.includes('SECRET-INTERNAL-ONLY-V1'), false);
    assert.equal(verify.body.includes('客户可见-v2'), false);
  });

  test('P0-A REPRO_1B sync 快照分页并发删除：续页与 verify 仍按原 H 通过，增量遇已删历史 410 触发重建', async () => {
    const owner = await seededOwner({ issuer: 'synthetic-idp', subject: `p0b-${randomUUID()}`, displayName: 'P0-B 律师' });
    const base = await env.poolA.query<{ head_seq: string }>(
      'SELECT head_seq FROM workspace_heads WHERE workspace_id = $1', [owner.workspaceId]
    );
    const baseSeq = Number(base.rows[0]?.head_seq ?? 0);
    const logA = `p0b-a-${randomUUID()}`;
    const logB = `p0b-b-${randomUUID()}`;
    const seqA = await seedSyntheticLog(env.poolA, {
      workspaceId: owner.workspaceId, memberUuid: owner.memberUuid,
      portableCaseId: SYNTHETIC_CASES.jia.portableCaseId, logId: logA, logDate: '2026-12-06',
      content: 'P0-B A 正文', audience: 'personal', clientVisible: false, startSeq: baseSeq
    });
    const seqB = await seedSyntheticLog(env.poolA, {
      workspaceId: owner.workspaceId, memberUuid: owner.memberUuid,
      portableCaseId: SYNTHETIC_CASES.jia.portableCaseId, logId: logB, logDate: '2026-12-06',
      content: 'P0-B B 正文-v1', audience: 'personal', clientVisible: false, startSeq: seqA
    });
    const first = await v2Read(env.appA,
      `/v2/workspaces/${owner.workspaceId}/snapshot?purpose=sync&pageSize=1`, owner.token);
    assertOk(first, 'snapshot first page');
    const firstBody = parseJson(first);
    assert.equal(firstBody.watermark, seqB);
    assert.ok(firstBody.nextPageToken);
    assert.equal(firstBody.items[0].objectId, logA, 'first page should return logA');

    // 分页期间删除 B（已在原快照 H 内）。
    await seedSyntheticLog(env.poolA, {
      workspaceId: owner.workspaceId, memberUuid: owner.memberUuid,
      portableCaseId: SYNTHETIC_CASES.jia.portableCaseId, logId: logB, logDate: '2026-12-06',
      content: '', audience: 'personal', clientVisible: false, deleted: true,
      startSeq: seqB, revision: 2, action: 'deleted'
    });
    // 续页仍在原 H 下返回 B 的 v1。
    const second = await v2Read(env.appA,
      `/v2/workspaces/${owner.workspaceId}/snapshot?purpose=sync&pageSize=1&snapshotId=${firstBody.snapshotId}&pageToken=${encodeURIComponent(firstBody.nextPageToken)}`, owner.token);
    assertOk(second, 'snapshot second page after delete');
    const secondBody = parseJson(second);
    assert.equal(secondBody.watermark, seqB);
    assert.equal(secondBody.items.length, 1);
    assert.equal(secondBody.items[0].objectId, logB);
    assert.equal(secondBody.items[0].deleted, false);
    assert.equal(secondBody.items[0].payload.content, 'P0-B B 正文-v1');

    // verify 必须按水位固定的 v1 对象态重建，不能因当前 B 已删而少条失败。
    const verify = await v2Read(env.appA,
      `/v2/workspaces/${owner.workspaceId}/snapshot/${firstBody.snapshotId}/verify`, owner.token);
    assertOk(verify, 'verify after concurrent delete');
    assert.equal(parseJson(verify).valid, true);
    assert.equal(parseJson(verify).totalCount, 2);

    // 赛跑窗口内又新建并立即删除 C：增量从原 H 扫到已删对象的创建事件必须 410 重建。
    const logC = `p0b-c-${randomUUID()}`;
    const headAfterDeleteB = await env.poolA.query<{ head_seq: string }>(
      'SELECT head_seq FROM workspace_heads WHERE workspace_id = $1', [owner.workspaceId]
    );
    const seqC = await seedSyntheticLog(env.poolA, {
      workspaceId: owner.workspaceId, memberUuid: owner.memberUuid,
      portableCaseId: SYNTHETIC_CASES.jia.portableCaseId, logId: logC, logDate: '2026-12-06',
      content: 'P0-B C 瞬时正文', audience: 'personal', clientVisible: false,
      startSeq: Number(headAfterDeleteB.rows[0]!.head_seq)
    });
    await seedSyntheticLog(env.poolA, {
      workspaceId: owner.workspaceId, memberUuid: owner.memberUuid,
      portableCaseId: SYNTHETIC_CASES.jia.portableCaseId, logId: logC, logDate: '2026-12-06',
      content: '', audience: 'personal', clientVisible: false, deleted: true,
      startSeq: seqC, revision: 2, action: 'deleted'
    });
    const events = await v2Read(env.appA,
      `/v2/workspaces/${owner.workspaceId}/events?after=${encodeURIComponent(firstBody.resumeCursor)}&limit=200`, owner.token);
    assert.equal(events.statusCode, 410, events.body);
    assert.equal(parseJson(events).error.code, 'CURSOR_EXPIRED');
    assert.equal(parseJson(events).error.details.reason, 'HISTORY_HIDDEN_BY_DELETION');
  });

  test('P1-A 首个完整事务即 2,001 行超过 maxScan 必须 410 OVERSIZED_TRANSACTION_REBUILD_SNAPSHOT 而非卡死', async () => {
    const owner = await seededOwner({ issuer: 'synthetic-idp', subject: `p1a-${randomUUID()}`, displayName: 'P1-A 律师' });
    const snapshot = parseJson(await v2Read(env.appA,
      `/v2/workspaces/${owner.workspaceId}/snapshot?purpose=sync`, owner.token));
    const baseSeq = Number(snapshot.watermark);
    const tx = randomUUID();
    const opId = `oversized-${randomUUID()}`;
    const logId = `oversized-log-${randomUUID()}`;
    const eventId = randomUUID();
    const transactionCount = 2001;
    const seq1 = baseSeq + 1;
    const lastSeq = baseSeq + transactionCount;
    const client = await env.poolA.connect();
    try {
      await client.query('BEGIN');
      await client.query(`
        INSERT INTO collab_operations(
          workspace_id, operation_id, actor_member_uuid, operation_type, target_type, target_id,
          original_epoch, request_authz_version, request_fingerprint, execution_id, status,
          receipt, last_seq, completed_at
        ) VALUES ($1,$2,$3,'work_log','work_log',$4,1,1,$5,$6,'committed','{}'::jsonb,$7,now())
      `, [owner.workspaceId, opId, owner.memberUuid, logId, '0'.repeat(64), randomUUID(), lastSeq]);
      const payload = {
        logId, portableCaseId: SYNTHETIC_CASES.jia.portableCaseId, caseName: '合成甲案', caseNumber: 'SYN-JIA-001',
        logDate: '2026-12-24', content: '2001 行事务正文', authorMemberUuid: owner.memberUuid,
        revision: 1, deleted: false, audience: 'personal', clientVisible: false, lastSeq: seq1
      };
      await client.query(`
        INSERT INTO collab_events(
          workspace_id, seq, event_id, transaction_id, transaction_index, transaction_count,
          operation_id, object_type, object_id, previous_revision, new_revision, action,
          actor_member_uuid, payload
        ) VALUES ($1,$2,$3,$4,1,$5,$6,'work_log',$7,NULL,1,'created',$8,$9::jsonb)
      `, [owner.workspaceId, seq1, eventId, tx, transactionCount, opId, logId, owner.memberUuid, JSON.stringify(payload)]);
      await client.query(`
        INSERT INTO collab_events(
          workspace_id, seq, event_id, transaction_id, transaction_index, transaction_count,
          operation_id, object_type, object_id, action, actor_member_uuid, payload
        )
        SELECT $1, $2 + g + 1, gen_random_uuid(), $3, g + 1, $4, $5, 'team_todo', 'hidden-' || g, 'hidden',
          $6, '{}'::jsonb
        FROM generate_series(1, $7) g
      `, [owner.workspaceId, baseSeq, tx, transactionCount, opId, owner.memberUuid, transactionCount - 1]);
      await client.query(`
        INSERT INTO work_logs(
          workspace_id, log_id, portable_case_id, case_name, case_number, log_date, content,
          author_member_uuid, current_revision, deleted, last_seq, client_visible, audience
        ) VALUES ($1,$2,$3,'合成甲案','SYN-JIA-001','2026-12-24','2001 行事务正文',$4,1,false,$5,false,'personal')
      `, [owner.workspaceId, logId, SYNTHETIC_CASES.jia.portableCaseId, owner.memberUuid, seq1]);
      await client.query(`
        INSERT INTO work_log_versions(
          workspace_id, log_id, revision, event_id, portable_case_id, case_name, case_number,
          log_date, content, author_member_uuid, operator_member_uuid, deleted
        ) VALUES ($1,$2,1,$3,$4,'合成甲案','SYN-JIA-001','2026-12-24','2001 行事务正文',$5,$5,false)
      `, [owner.workspaceId, logId, eventId, SYNTHETIC_CASES.jia.portableCaseId, owner.memberUuid]);
      await client.query(`
        INSERT INTO log_policy_versions(
          workspace_id, log_id, revision, event_id, audience, client_visible, classification,
          policy_revision, writer_member_uuid, actor_member_uuid
        ) VALUES ($1,$2,1,$3,'personal',false,'internal',1,$4,$4)
      `, [owner.workspaceId, logId, eventId, owner.memberUuid]);
      await client.query(`
        UPDATE workspace_heads SET head_seq = $2, durable_seq = $2, updated_at = now() WHERE workspace_id = $1
      `, [owner.workspaceId, lastSeq]);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally { client.release(); }
    // limit=200 => maxScan=2000；首笔完整事务 2,001 行超出限制必须 410，不得 hasMore=true 且 scannedThrough 不前进。
    const events = await v2Read(env.appA,
      `/v2/workspaces/${owner.workspaceId}/events?after=${encodeURIComponent(snapshot.resumeCursor)}&limit=200`, owner.token);
    assert.equal(events.statusCode, 410, events.body);
    assert.equal(parseJson(events).error.code, 'CURSOR_EXPIRED');
    assert.equal(parseJson(events).error.details.reason, 'OVERSIZED_TRANSACTION_REBUILD_SNAPSHOT');
  });

  test('P1-1 /events 不得绕过案件级 log_denies：显式拒绝返回 410 且正文零出现', async () => {
    const owner = await seededOwner({ issuer: 'synthetic-idp', subject: `p1e-${randomUUID()}`, displayName: 'P1-1 增量律师' });
    const snapshot = parseJson(await v2Read(env.appA,
      `/v2/workspaces/${owner.workspaceId}/snapshot?purpose=sync`, owner.token));
    const baseSeq = Number(snapshot.watermark);
    const logId = `p1e-secret-${randomUUID()}`;
    const secret = 'CASE-DENY-EVENTS-SECRET';
    const seq1 = await seedSyntheticLog(env.poolA, {
      workspaceId: owner.workspaceId, memberUuid: owner.memberUuid,
      portableCaseId: SYNTHETIC_CASES.jia.portableCaseId, logId, logDate: '2026-12-08',
      content: secret, audience: 'personal', clientVisible: false, startSeq: baseSeq, revision: 1
    });
    await seedSyntheticLog(env.poolA, {
      workspaceId: owner.workspaceId, memberUuid: owner.memberUuid,
      portableCaseId: SYNTHETIC_CASES.jia.portableCaseId, logId, logDate: '2026-12-08',
      content: `${secret}-UPDATED`, audience: 'personal', clientVisible: false, startSeq: seq1, revision: 2
    });
    await env.poolA.query(`
      INSERT INTO log_denies(workspace_id, deny_id, subject_member_uuid, scope_type, scope_id, actions, reason, created_by)
      VALUES ($1,$2,$3,'case',$4,'{}'::text[],'增量案件级拒绝',$3)
    `, [owner.workspaceId, randomUUID(), owner.memberUuid, SYNTHETIC_CASES.jia.portableCaseId]);
    const events = await v2Read(env.appA,
      `/v2/workspaces/${owner.workspaceId}/events?after=${encodeURIComponent(snapshot.resumeCursor)}&limit=200`, owner.token);
    assert.equal(events.statusCode, 410, events.body);
    assert.equal(parseJson(events).error.code, 'CURSOR_EXPIRED');
    assert.equal(parseJson(events).error.details.reason, 'HISTORY_HIDDEN_BY_DENY');
    assert.equal(events.body.includes(secret), false, '增量不得泄露案件级拒绝正文');
  });

  test('P2-1 client_report 续页期间条目撤回 client_visible 必须 410 SNAPSHOT_EXPIRED 且不返回旧切片', async () => {
    const owner = await seededOwner({ issuer: 'synthetic-idp', subject: `p21-${randomUUID()}`, displayName: 'P2-1 律师' });
    const base = await env.poolA.query<{ head_seq: string }>(
      'SELECT head_seq FROM workspace_heads WHERE workspace_id = $1', [owner.workspaceId]
    );
    const baseSeq = Number(base.rows[0]?.head_seq ?? 0);
    const logA = `p21-a-${randomUUID()}`;
    const logB = `p21-b-${randomUUID()}`;
    const secretA = 'CONT-A-VISIBLE-SECRET';
    const secretB = 'CONT-B-RETRACTED-SECRET';
    const seqA = await seedSyntheticLog(env.poolA, {
      workspaceId: owner.workspaceId, memberUuid: owner.memberUuid,
      portableCaseId: SYNTHETIC_CASES.jia.portableCaseId, logId: logA, logDate: '2026-12-09',
      content: secretA, audience: 'personal', clientVisible: true, startSeq: baseSeq
    });
    await seedSyntheticLog(env.poolA, {
      workspaceId: owner.workspaceId, memberUuid: owner.memberUuid,
      portableCaseId: SYNTHETIC_CASES.jia.portableCaseId, logId: logB, logDate: '2026-12-09',
      content: secretB, audience: 'personal', clientVisible: true, startSeq: seqA
    });
    const first = await v2Read(env.appA,
      `/v2/workspaces/${owner.workspaceId}/snapshot?purpose=client_report&portableCaseId=${SYNTHETIC_CASES.jia.portableCaseId}&pageSize=1`, owner.token);
    assertOk(first, 'client report first page');
    const firstBody = parseJson(first);
    assert.equal(firstBody.items.length, 1);
    assert.equal(firstBody.items[0].objectId, logA);
    assert.ok(firstBody.nextPageToken);
    // 第 1 页后把第 2 条撤回 client_visible。
    await seedSyntheticLog(env.poolA, {
      workspaceId: owner.workspaceId, memberUuid: owner.memberUuid,
      portableCaseId: SYNTHETIC_CASES.jia.portableCaseId, logId: logB, logDate: '2026-12-09',
      content: secretB, audience: 'personal', clientVisible: false, startSeq: seqA + 1, revision: 2
    });
    const second = await v2Read(env.appA,
      `/v2/workspaces/${owner.workspaceId}/snapshot?purpose=client_report&portableCaseId=${SYNTHETIC_CASES.jia.portableCaseId}&pageSize=1&snapshotId=${firstBody.snapshotId}&pageToken=${encodeURIComponent(firstBody.nextPageToken)}`, owner.token);
    assert.equal(second.statusCode, 410, second.body);
    assert.equal(parseJson(second).error.code, 'SNAPSHOT_EXPIRED');
    assert.equal(second.body.includes(secretB), false, '撤回正文不得通过续页泄露');
    assert.equal(second.body.includes(secretA), false);
  });

});
