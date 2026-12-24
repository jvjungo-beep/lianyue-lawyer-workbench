import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import pg from 'pg';
import type { AuthContext } from '../../src/auth.js';
import { loadConfig } from '../../src/config.js';
import { createApp, type CollabApp } from '../../src/createApp.js';
import { runMigrations, type DbPool } from '../../src/db.js';
import { logVersionDigest, requestFingerprint } from '../../src/fingerprint.js';
import {
  createSyntheticFixture, insertGrant, insertMember, type SyntheticFixture
} from '../../src/fixtures.js';
import {
  assertSuccess, confirm, createLog, injectRead, injectWrite, json, operation
} from './helpers.js';
import { startEmbeddedTestPostgres } from './embeddedPostgres.js';

const embedded = process.env.COLLAB_TEST_DATABASE_URL ? undefined : await startEmbeddedTestPostgres();
const databaseUrl = process.env.COLLAB_TEST_DATABASE_URL || embedded?.databaseUrl;

describe('independent review security and recovery fixes on real PostgreSQL', { timeout: 180_000 }, () => {
  let admin: DbPool;
  let poolA: DbPool;
  let poolB: DbPool;
  let appA: CollabApp;
  let appB: CollabApp;
  let schema: string;
  let fixtureCounter = 0;

  async function freshFixture(): Promise<SyntheticFixture> {
    fixtureCounter += 1;
    return createSyntheticFixture(poolA, `lianyue-pilot-review-${fixtureCounter}-${schema.slice(-8)}`);
  }

  async function revokeActions(
    fixture: SyntheticFixture,
    memberUuid: string,
    actions: Array<'edit' | 'delete'> | null
  ): Promise<void> {
    if (actions) {
      await poolA.query(`
        UPDATE resource_grants SET revoked_at = now(), revoke_reason = 'review action revocation'
        WHERE workspace_id = $1 AND member_uuid = $2 AND action = ANY($3::text[])
      `, [fixture.workspaceId, memberUuid, actions]);
      return;
    }
    await poolA.query(`
      UPDATE resource_grants SET revoked_at = now(), revoke_reason = 'review leaves read only'
      WHERE workspace_id = $1 AND member_uuid = $2 AND action <> 'read'
    `, [fixture.workspaceId, memberUuid]);
  }

  before(async () => {
    assert.ok(databaseUrl, 'COLLAB_TEST_DATABASE_URL is required; mocks are not accepted.');
    assert.match(new URL(databaseUrl).pathname, /test/i);
    process.env.COLLAB_ENV = 'test';
    schema = `collab_review_${process.pid}_${Date.now()}`;
    admin = new pg.Pool({ connectionString: databaseUrl, max: 1 });
    await admin.query(`CREATE SCHEMA ${schema}`);
    const options = `-c search_path=${schema}`;
    poolA = new pg.Pool({ connectionString: databaseUrl, options, max: 8 });
    poolB = new pg.Pool({ connectionString: databaseUrl, options, max: 8 });
    await runMigrations(poolA);
    const config = loadConfig({
      COLLAB_ENV: 'test', COLLAB_DATABASE_URL: databaseUrl,
      COLLAB_CURSOR_SECRET: 'review-shared-cursor-secret-01234567890123456789',
      COLLAB_CONFIRMATION_SECRET: 'synthetic-shared-test-confirmation-secret-0123456789',
      COLLAB_OPERATION_LEASE_MS: '1000',
      COLLAB_RATE_LIMIT_MAX: '100000'
    });
    appA = await createApp({ config, pool: poolA });
    appB = await createApp({ config, pool: poolB });
  });

  after(async () => {
    await appA?.close();
    await appB?.close();
    await poolA?.end();
    await poolB?.end();
    if (admin) {
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    }
    await embedded?.stop();
  });

  test('authors require separate read, edit and delete grants; revoked actions return 403', async (context) => {
    await context.test('read-only author can neither edit nor delete', async () => {
      const fixture = await freshFixture();
      const member = fixture.members[0]!;
      const logId = randomUUID();
      await createLog(appA, fixture.workspaceId, member.token, {
        operationId: 'permission-read-create', logId, portableCaseId: fixture.caseIds[0]!, content: 'author original'
      });
      const confirmationId = await confirm(appA, fixture.workspaceId, member.token, {
        operationId: 'permission-read-confirm', memberUuid: member.memberUuid,
        targetOperationId: 'permission-read-delete', action: 'delete_log', logId, expectedRevision: 1
      });
      await revokeActions(fixture, member.memberUuid, null);
      const edited = await injectWrite(appA, 'PATCH', `/v1/workspaces/${fixture.workspaceId}/logs/${logId}`, member.token, {
        ...operation('permission-read-edit'), expectedRevision: 1, content: 'read must not edit'
      });
      assert.equal(edited.statusCode, 403);
      const deleted = await injectWrite(appA, 'POST', `/v1/workspaces/${fixture.workspaceId}/logs/${logId}/delete`, member.token, {
        ...operation('permission-read-delete'), expectedRevision: 1, confirmationId, reason: 'read must not delete'
      });
      assert.equal(deleted.statusCode, 403);
    });

    await context.test('revoking edit alone blocks the author', async () => {
      const fixture = await freshFixture();
      const member = fixture.members[0]!;
      const logId = randomUUID();
      await createLog(appA, fixture.workspaceId, member.token, {
        operationId: 'permission-edit-create', logId, portableCaseId: fixture.caseIds[0]!, content: 'v1'
      });
      await revokeActions(fixture, member.memberUuid, ['edit']);
      const edited = await injectWrite(appB, 'PATCH', `/v1/workspaces/${fixture.workspaceId}/logs/${logId}`, member.token, {
        ...operation('permission-edit-revoked'), expectedRevision: 1, content: 'must fail'
      });
      assert.equal(edited.statusCode, 403);
      assert.equal(json(edited).error.code, 'FORBIDDEN');
    });

    await context.test('revoking delete alone blocks the author even with a prior confirmation', async () => {
      const fixture = await freshFixture();
      const member = fixture.members[0]!;
      const logId = randomUUID();
      await createLog(appA, fixture.workspaceId, member.token, {
        operationId: 'permission-delete-create', logId, portableCaseId: fixture.caseIds[0]!, content: 'v1'
      });
      const confirmationId = await confirm(appA, fixture.workspaceId, member.token, {
        operationId: 'permission-delete-confirm', memberUuid: member.memberUuid,
        targetOperationId: 'permission-delete-revoked', action: 'delete_log', logId, expectedRevision: 1
      });
      await revokeActions(fixture, member.memberUuid, ['delete']);
      const deleted = await injectWrite(appB, 'POST', `/v1/workspaces/${fixture.workspaceId}/logs/${logId}/delete`, member.token, {
        ...operation('permission-delete-revoked'), expectedRevision: 1, confirmationId, reason: 'revoked delete must fail'
      });
      assert.equal(deleted.statusCode, 403);
      assert.equal(json(deleted).error.code, 'FORBIDDEN');
    });
  });

  test('events require a snapshot cursor and a new read-only grant cannot replay old contents', async () => {
    const fixture = await freshFixture();
    const [a, b] = fixture.members;
    const reader = await insertMember(poolA, fixture.workspaceId, 'Read only reviewer', 'read_only');
    await insertGrant(poolA, {
      workspaceId: fixture.workspaceId, memberUuid: reader.memberUuid,
      scopeType: 'case', scopeId: fixture.caseIds[0]!, action: 'read'
    });
    const secret = 'read-only must not replay this old body';
    await createLog(appA, fixture.workspaceId, a!.token, {
      operationId: 'history-read-only-create', logId: randomUUID(), portableCaseId: fixture.caseIds[0]!, content: secret
    });
    const fromZero = await injectRead(appB, `/v1/workspaces/${fixture.workspaceId}/events`, reader.token);
    assert.equal(fromZero.statusCode, 400);
    assert.equal(json(fromZero).error.code, 'CURSOR_REQUIRED');
    assert.equal(fromZero.body.includes(secret), false);

    const hidden = await createLog(appA, fixture.workspaceId, a!.token, {
      operationId: 'history-new-grant-create', logId: randomUUID(), portableCaseId: fixture.caseIds[1]!, content: 'case B old secret'
    });
    const beforeGrant = await injectRead(appB, `/v1/workspaces/${fixture.workspaceId}/snapshot`, b!.token);
    assertSuccess(beforeGrant);
    const oldCursor = json(beforeGrant).resumeCursor as string;
    await insertGrant(poolA, {
      workspaceId: fixture.workspaceId, memberUuid: b!.memberUuid,
      scopeType: 'case', scopeId: fixture.caseIds[1]!, action: 'read'
    });
    await poolA.query('UPDATE workspaces SET authz_version = authz_version + 1 WHERE workspace_id = $1', [fixture.workspaceId]);
    const stale = await injectRead(appB, `/v1/workspaces/${fixture.workspaceId}/events?after=${encodeURIComponent(oldCursor)}`, b!.token);
    assert.equal(stale.statusCode, 410);
    assert.equal(stale.body.includes('case B old secret'), false);

    const rebuilt = await injectRead(appA, `/v1/workspaces/${fixture.workspaceId}/snapshot`, b!.token);
    assertSuccess(rebuilt);
    const current = json(rebuilt);
    assert.equal(current.items.some((item: any) => item.objectId === hidden.result.log.logId), true);
    const increments = await injectRead(appB,
      `/v1/workspaces/${fixture.workspaceId}/events?after=${encodeURIComponent(current.resumeCursor)}`, b!.token);
    assertSuccess(increments);
    assert.deepEqual(json(increments).events, []);
    assert.equal(increments.body.includes('history-new-grant-create'), false);
    const versions = await injectRead(appA,
      `/v1/workspaces/${fixture.workspaceId}/logs/${hidden.result.log.logId}/versions`, b!.token);
    assert.equal(versions.statusCode, 403);
  });

  test('log_backup excludes each incompletely authorized log and never emits a partial version chain', async () => {
    const fixture = await freshFixture();
    const member = fixture.members[0]!;
    const logId = randomUUID();
    const oldSecret = 'complete backup old version secret';
    await createLog(appA, fixture.workspaceId, member.token, {
      operationId: 'backup-create', logId, portableCaseId: fixture.caseIds[0]!, content: oldSecret
    });
    const edited = await injectWrite(appB, 'PATCH', `/v1/workspaces/${fixture.workspaceId}/logs/${logId}`, member.token, {
      ...operation('backup-edit'), expectedRevision: 1, content: 'complete backup current version'
    });
    assertSuccess(edited);
    const allowed = await injectRead(appA,
      `/v1/workspaces/${fixture.workspaceId}/snapshot?purpose=log_backup&caseIds=${fixture.caseIds[0]}`, member.token);
    assertSuccess(allowed);
    assert.equal(json(allowed).total, 1);
    assert.deepEqual(json(allowed).items[0].versions.map((version: any) => Number(version.revision)), [1, 2]);
    assert.equal(json(allowed).items[0].versions[0].content, oldSecret);

    for (const missing of ['history', 'view_deleted'] as const) {
      const restricted = await insertMember(poolA, fixture.workspaceId, `Backup missing ${missing}`, 'lawyer');
      for (const action of (['read', 'log_backup', 'history', 'view_deleted'] as const).filter(action => action !== missing)) {
        await insertGrant(poolA, {
          workspaceId: fixture.workspaceId, memberUuid: restricted.memberUuid,
          scopeType: 'case', scopeId: fixture.caseIds[0]!, action
        });
      }
      const denied = await injectRead(appB,
        `/v1/workspaces/${fixture.workspaceId}/snapshot?purpose=log_backup&caseIds=${fixture.caseIds[0]}`, restricted.token);
      assertSuccess(denied);
      assert.equal(json(denied).total, 0, `missing ${missing} must exclude the whole log`);
      assert.deepEqual(json(denied).items, []);
      assert.equal(denied.body.includes(oldSecret), false);
    }
    const noBackup = await insertMember(poolA, fixture.workspaceId, 'Backup action missing', 'lawyer');
    for (const action of ['read', 'history', 'view_deleted'] as const) {
      await insertGrant(poolA, {
        workspaceId: fixture.workspaceId, memberUuid: noBackup.memberUuid,
        scopeType: 'case', scopeId: fixture.caseIds[0]!, action
      });
    }
    const denied = await injectRead(appA,
      `/v1/workspaces/${fixture.workspaceId}/snapshot?purpose=log_backup&caseIds=${fixture.caseIds[0]}`, noBackup.token);
    assert.equal(denied.statusCode, 403);
    assert.equal(denied.body.includes(oldSecret), false);
  });

  test('mixed-case log transactions expose visible boundaries and invisible pages still advance', async () => {
    const fixture = await freshFixture();
    const [a, b] = fixture.members;
    const bootstrap = await injectRead(appB, `/v1/workspaces/${fixture.workspaceId}/snapshot`, b!.token);
    assertSuccess(bootstrap);
    const batch = await injectWrite(appA, 'POST', `/v1/workspaces/${fixture.workspaceId}/log-batches`, a!.token, {
      ...operation('mixed-log-transaction'), logs: [
        { logId: randomUUID(), portableCaseId: fixture.caseIds[0]!, logDate: '2026-12-24', content: 'mixed visible one' },
        { logId: randomUUID(), portableCaseId: fixture.caseIds[1]!, logDate: '2026-12-24', content: 'mixed hidden body' },
        { logId: randomUUID(), portableCaseId: fixture.caseIds[0]!, logDate: '2026-12-24', content: 'mixed visible two' }
      ]
    });
    assertSuccess(batch);
    const pageResponse = await injectRead(appB,
      `/v1/workspaces/${fixture.workspaceId}/events?after=${encodeURIComponent(json(bootstrap).resumeCursor)}`, b!.token);
    assertSuccess(pageResponse);
    const page = json(pageResponse);
    assert.equal(page.events.length, 2);
    assert.deepEqual(page.events.map((event: any) => event.transactionIndex), [1, 3]);
    assert.deepEqual(page.events.map((event: any) => event.visibleTransactionIndex), [1, 2]);
    for (const event of page.events) {
      assert.equal(event.transactionCount, 3);
      assert.equal(event.visibleTransactionCount, 2);
      assert.equal(event.visibleTransactionComplete, true);
      assert.equal(event.transactionLastSeq, page.events[1].seq);
      assert.equal(event.visibleTransactionFirstSeq, page.events[0].seq);
      assert.equal(event.visibleTransactionLastSeq, page.events[1].seq);
    }
    assert.equal(page.nextAfterSeq, page.watermark);
    assert.equal(page.hasMore, false);
    assert.equal(pageResponse.body.includes('mixed hidden body'), false);

    await createLog(appA, fixture.workspaceId, a!.token, {
      operationId: 'mixed-entirely-hidden', logId: randomUUID(), portableCaseId: fixture.caseIds[1]!, content: 'entire hidden page'
    });
    const invisible = await injectRead(appA,
      `/v1/workspaces/${fixture.workspaceId}/events?after=${encodeURIComponent(page.nextCursor)}`, b!.token);
    assertSuccess(invisible);
    assert.deepEqual(json(invisible).events, []);
    assert.equal(json(invisible).nextAfterSeq, json(invisible).watermark);
    assert.equal(json(invisible).hasMore, false);
    assert.equal(invisible.body.includes('entire hidden page'), false);
  });

  test('mixed-case daily transactions retain global lastSeq with a complete visible subtransaction', async () => {
    const fixture = await freshFixture();
    const [a, b] = fixture.members;
    const bootstrap = await injectRead(appA, `/v1/workspaces/${fixture.workspaceId}/snapshot`, b!.token);
    assertSuccess(bootstrap);
    const reserved = await injectWrite(appA, 'POST', `/v1/workspaces/${fixture.workspaceId}/daily-batches`, a!.token, {
      ...operation('mixed-daily-transaction'), batchId: randomUUID(), batchDate: '2026-12-24',
      portableCaseId: fixture.caseIds[0]!, leaseOwner: null, leaseDurationSeconds: 60,
      items: [
        { itemId: randomUUID(), sourceKey: `mixed-daily-visible-${randomUUID()}`, portableCaseId: fixture.caseIds[0]!, content: 'daily visible' },
        { itemId: randomUUID(), sourceKey: `mixed-daily-hidden-${randomUUID()}`, portableCaseId: fixture.caseIds[1]!, content: 'daily hidden body' }
      ]
    });
    assertSuccess(reserved);
    const response = await injectRead(appB,
      `/v1/workspaces/${fixture.workspaceId}/events?after=${encodeURIComponent(json(bootstrap).resumeCursor)}`, b!.token);
    assertSuccess(response);
    const page = json(response);
    assert.equal(page.events.length, 2);
    assert.deepEqual(page.events.map((event: any) => event.objectType), ['daily_batch', 'daily_item']);
    assert.deepEqual(page.events.map((event: any) => event.transactionIndex), [1, 2]);
    assert.deepEqual(page.events.map((event: any) => event.visibleTransactionIndex), [1, 2]);
    for (const event of page.events) {
      assert.equal(event.transactionCount, 3);
      assert.equal(event.visibleTransactionCount, 2);
      assert.equal(event.transactionLastSeq, page.nextAfterSeq);
      assert.equal(event.visibleTransactionLastSeq, page.events[1].seq);
      assert.ok(event.visibleTransactionLastSeq < event.transactionLastSeq);
    }
    assert.equal(page.nextAfterSeq, page.watermark);
    assert.equal(response.body.includes('daily hidden body'), false);
  });

  test('an expired processing execution with no committed events resumes the same request successfully', async () => {
    const fixture = await freshFixture();
    const member = fixture.members[0]!;
    await poolA.query(`
      CREATE OR REPLACE FUNCTION synthetic_fail_recovery() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'synthetic crash before commit'; END;
      $$ LANGUAGE plpgsql;
      CREATE TRIGGER synthetic_fail_recovery BEFORE INSERT ON work_log_versions
      FOR EACH ROW EXECUTE FUNCTION synthetic_fail_recovery();
    `);
    const body = {
      ...operation('recovery-stale-no-events'), logs: [{
        logId: randomUUID(), portableCaseId: fixture.caseIds[0]!, logDate: '2026-12-24', content: 'event rolls back before projection'
      }]
    };
    const crashed = await injectWrite(appA, 'POST', `/v1/workspaces/${fixture.workspaceId}/log-batches`, member.token, body);
    assert.equal(crashed.statusCode, 500);
    const before = await poolA.query(`
      SELECT o.status, o.attempt_count,
        (SELECT count(*)::int FROM collab_events e WHERE e.workspace_id = o.workspace_id AND e.operation_id = o.operation_id) AS events,
        (SELECT count(*)::int FROM work_logs l WHERE l.workspace_id = o.workspace_id) AS logs
      FROM collab_operations o WHERE o.workspace_id = $1 AND o.operation_id = $2
    `, [fixture.workspaceId, body.operationId]);
    assert.deepEqual(before.rows[0], { status: 'processing', attempt_count: 1, events: 0, logs: 0 });
    await poolA.query(`
      UPDATE collab_operations SET lease_expires_at = now() - interval '1 second'
      WHERE workspace_id = $1 AND operation_id = $2
    `, [fixture.workspaceId, body.operationId]);
    await poolA.query('DROP TRIGGER synthetic_fail_recovery ON work_log_versions; DROP FUNCTION synthetic_fail_recovery();');

    const recovered = await injectWrite(appB, 'POST', `/v1/workspaces/${fixture.workspaceId}/log-batches`, member.token, body);
    assertSuccess(recovered);
    assert.equal(json(recovered).replayed, false);
    assert.equal(json(recovered).result.logs.length, 1);
    const after = await poolA.query(`
      SELECT status, attempt_count, receipt IS NOT NULL AS has_receipt FROM collab_operations
      WHERE workspace_id = $1 AND operation_id = $2
    `, [fixture.workspaceId, body.operationId]);
    assert.deepEqual(after.rows[0], { status: 'committed', attempt_count: 2, has_receipt: true });
    const replay = await injectWrite(appA, 'POST', `/v1/workspaces/${fixture.workspaceId}/log-batches`, member.token, body);
    assertSuccess(replay);
    assert.deepEqual(json(replay).receipt, json(recovered).receipt);
  });

  test('committed events without a receipt become unknown and can never be replayed', async () => {
    const fixture = await freshFixture();
    const member = fixture.members[0]!;
    const logId = randomUUID();
    const body = {
      ...operation('recovery-existing-event-unknown'), logId,
      portableCaseId: fixture.caseIds[0]!, logDate: '2026-12-24', content: 'uncertain committed body'
    };
    const auth = { workspaceId: fixture.workspaceId, memberUuid: member.memberUuid } as AuthContext;
    const route = `/v1/workspaces/${fixture.workspaceId}/logs`;
    const fingerprint = requestFingerprint({
      auth, method: 'POST', route, params: { workspaceId: fixture.workspaceId }, action: 'create_log', body
    });
    const client = await poolA.connect();
    try {
      await client.query('BEGIN');
      const head = await client.query<{ head_seq: string }>(
        'SELECT head_seq FROM workspace_heads WHERE workspace_id = $1 FOR UPDATE', [fixture.workspaceId]);
      const seq = Number(head.rows[0]!.head_seq) + 1;
      const eventId = randomUUID();
      await client.query(`
        INSERT INTO collab_operations(
          workspace_id, operation_id, actor_member_uuid, operation_type, target_type, target_id,
          original_epoch, request_authz_version, request_fingerprint, execution_id, status,
          lease_expires_at, attempt_count, last_attempt_at
        ) VALUES ($1,$2,$3,'work_log','work_log',$4,1,1,$5,$6,'processing',now() - interval '1 second',1,now())
      `, [fixture.workspaceId, body.operationId, member.memberUuid, logId, fingerprint, randomUUID()]);
      await client.query(`
        INSERT INTO collab_events(
          workspace_id, seq, event_id, transaction_id, transaction_index, transaction_count,
          operation_id, object_type, object_id, previous_revision, new_revision,
          action, actor_member_uuid, payload
        ) VALUES ($1,$2,$3,$4,1,1,$5,'work_log',$6,NULL,1,'created',$7,$8::jsonb)
      `, [fixture.workspaceId, seq, eventId, randomUUID(), body.operationId, logId, member.memberUuid, JSON.stringify({
        logId, portableCaseId: fixture.caseIds[0], logDate: body.logDate,
        content: body.content, authorMemberUuid: member.memberUuid, revision: 1, deleted: false
      })]);
      await client.query(`
        INSERT INTO work_logs(
          workspace_id, log_id, portable_case_id, case_name, case_number, log_date, content,
          author_member_uuid, current_revision, deleted, last_seq
        ) VALUES ($1,$2,$3,'Synthetic Case A','SYN-A-001',$4,$5,$6,1,false,$7)
      `, [fixture.workspaceId, logId, fixture.caseIds[0], body.logDate, body.content, member.memberUuid, seq]);
      await client.query(`
        INSERT INTO work_log_versions(
          workspace_id, log_id, revision, event_id, portable_case_id, case_name, case_number,
          log_date, content, author_member_uuid, operator_member_uuid, deleted, source_digest
        ) VALUES ($1,$2,1,$3,$4,'Synthetic Case A','SYN-A-001',$5,$6,$7,$7,false,$8)
      `, [fixture.workspaceId, logId, eventId, fixture.caseIds[0], body.logDate, body.content,
        member.memberUuid, logVersionDigest(body.logDate, body.content)]);
      await client.query('UPDATE workspace_heads SET head_seq = $2, durable_seq = $2 WHERE workspace_id = $1',
        [fixture.workspaceId, seq]);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }

    const first = await injectWrite(appA, 'POST', route, member.token, body);
    assert.equal(first.statusCode, 409);
    assert.equal(json(first).error.code, 'OPERATION_UNKNOWN');
    assert.equal(json(first).error.details.eventCount, 1);
    assert.equal(json(first).error.details.projectionCount, 1);
    const second = await injectWrite(appB, 'POST', route, member.token, body);
    assert.equal(second.statusCode, 409);
    assert.equal(json(second).error.code, 'OPERATION_UNKNOWN');
    const state = await poolA.query(`
      SELECT o.status, o.receipt, o.attempt_count, h.head_seq,
        (SELECT count(*)::int FROM collab_events e WHERE e.workspace_id = o.workspace_id AND e.operation_id = o.operation_id) AS events,
        (SELECT count(*)::int FROM work_logs l WHERE l.workspace_id = o.workspace_id AND l.log_id = $3) AS logs
      FROM collab_operations o JOIN workspace_heads h ON h.workspace_id = o.workspace_id
      WHERE o.workspace_id = $1 AND o.operation_id = $2
    `, [fixture.workspaceId, body.operationId, logId]);
    assert.equal(state.rows[0].status, 'unknown');
    assert.equal(state.rows[0].receipt, null);
    assert.equal(state.rows[0].attempt_count, 1);
    assert.equal(state.rows[0].events, 1);
    assert.equal(state.rows[0].logs, 1);
    assert.equal(state.rows[0].head_seq, '1');
    const polled = await injectRead(appA, `/v1/workspaces/${fixture.workspaceId}/operations/${body.operationId}`, member.token);
    assertSuccess(polled);
    assert.equal(json(polled).status, 'unknown');
    assert.equal(json(polled).reconciliationRequired, true);
  });
});
