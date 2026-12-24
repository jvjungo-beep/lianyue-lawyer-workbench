import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import pg from 'pg';
import { createApp, type CollabApp } from '../../src/createApp.js';
import { loadConfig } from '../../src/config.js';
import { runMigrations, type DbPool } from '../../src/db.js';
import { createSyntheticFixture, insertGrant, type SyntheticFixture } from '../../src/fixtures.js';
import { logVersionDigest } from '../../src/fingerprint.js';
import { assertSuccess, confirm, createLog, injectRead, injectWrite, json, operation } from './helpers.js';
import { startEmbeddedTestPostgres } from './embeddedPostgres.js';

const embedded = process.env.COLLAB_TEST_DATABASE_URL ? undefined : await startEmbeddedTestPostgres();
const databaseUrl = process.env.COLLAB_TEST_DATABASE_URL || embedded?.databaseUrl;

describe('real PostgreSQL collaboration protocol (synthetic data only)', { timeout: 180_000 }, () => {
  let admin: DbPool;
  let poolA: DbPool;
  let poolB: DbPool;
  let appA: CollabApp;
  let appB: CollabApp;
  let schema: string;
  let fixtureCounter = 0;

  async function freshFixture(): Promise<SyntheticFixture> {
    fixtureCounter += 1;
    return createSyntheticFixture(poolA, `lianyue-pilot-t${fixtureCounter}-${schema.slice(-8)}`);
  }

  before(async () => {
    assert.ok(databaseUrl, 'COLLAB_TEST_DATABASE_URL is required; mocks are not accepted.');
    const url = new URL(databaseUrl);
    assert.match(url.pathname, /test/i, 'The integration database name must explicitly contain test.');
    process.env.COLLAB_ENV = 'test';
    schema = `collab_test_${process.pid}_${Date.now()}`;
    assert.match(schema, /^collab_test_[a-z0-9_]+$/i);
    admin = new pg.Pool({ connectionString: databaseUrl, max: 1 });
    await admin.query(`CREATE SCHEMA ${schema}`);
    const options = `-c search_path=${schema}`;
    // These are intentionally two separate pools, used by two separate Fastify instances.
    poolA = new pg.Pool({ connectionString: databaseUrl, options, max: 8, application_name: 'collab-test-a' });
    poolB = new pg.Pool({ connectionString: databaseUrl, options, max: 8, application_name: 'collab-test-b' });
    await runMigrations(poolA);
    const config = loadConfig({
      COLLAB_ENV: 'test', COLLAB_DATABASE_URL: databaseUrl,
      COLLAB_CURSOR_SECRET: 'synthetic-shared-test-cursor-secret-0123456789',
      COLLAB_CONFIRMATION_SECRET: 'synthetic-shared-test-confirmation-secret-0123456789',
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

  test('A1: independent creates and ten retries preserve two IDs, first versions, receipts, CRLF and Unicode', async () => {
    const fixture = await freshFixture();
    const [a, b] = fixture.members;
    const original = '  同日同文\r\n合成正文 e\u0301\r\n  ';
    const first = await createLog(appA, fixture.workspaceId, a!.token, {
      operationId: 'a1-op-a', logId: randomUUID(), portableCaseId: fixture.caseIds[0]!, content: original
    });
    const second = await createLog(appB, fixture.workspaceId, b!.token, {
      operationId: 'a1-op-b', logId: randomUUID(), portableCaseId: fixture.caseIds[0]!, content: original
    });
    assert.notEqual(first.result.log.logId, second.result.log.logId);
    for (let index = 0; index < 10; index += 1) {
      for (const [originalResponse, app, member] of [[first, appB, a!], [second, appA, b!]] as const) {
        const input = originalResponse.result.log;
        const operationId = originalResponse.receipt.operationId;
        const replay = await createLog(app, fixture.workspaceId, member.token, {
          operationId, logId: input.logId, portableCaseId: input.portableCaseId, content: original
        });
        assert.deepEqual(replay.receipt, originalResponse.receipt);
      }
    }
    const state = await poolA.query(`
      SELECT count(*)::int AS logs, count(DISTINCT log_id)::int AS ids FROM work_logs WHERE workspace_id = $1
    `, [fixture.workspaceId]);
    assert.equal(state.rows[0]!.logs, 2);
    assert.equal(state.rows[0]!.ids, 2);
    const versions = await poolA.query(
      'SELECT count(*)::int AS count, min(revision)::int AS min, max(revision)::int AS max FROM work_log_versions WHERE workspace_id = $1',
      [fixture.workspaceId]
    );
    assert.deepEqual(versions.rows[0], { count: 2, min: 1, max: 1 });
    assert.equal(first.result.log.content, original);
    const mismatch = await injectWrite(appA, 'POST', `/v1/workspaces/${fixture.workspaceId}/logs`, a!.token, {
      ...operation('a1-op-a'), logId: first.result.log.logId,
      portableCaseId: fixture.caseIds[0]!, logDate: '2026-12-24', content: `${original}x`
    });
    assert.equal(mismatch.statusCode, 409);
    assert.equal(json(mismatch).error.code, 'IDEMPOTENCY_MISMATCH');
  });

  test('C1: two instances using the same opened revision cannot silently overwrite', async () => {
    const fixture = await freshFixture();
    const member = fixture.members[0]!;
    const logId = randomUUID();
    await createLog(appA, fixture.workspaceId, member.token, {
      operationId: 'c1-create', logId, portableCaseId: fixture.caseIds[0]!, content: 'v1'
    });
    const patch = (operationId: string, content: string, app: CollabApp) => injectWrite(
      app, 'PATCH', `/v1/workspaces/${fixture.workspaceId}/logs/${logId}`, member.token,
      { ...operation(operationId), expectedRevision: 1, content }
    );
    const responses = await Promise.all([
      patch('c1-update-a', 'v2 from A', appA),
      patch('c1-update-b', 'v2 from B', appB)
    ]);
    assert.deepEqual(responses.map((response) => response.statusCode).sort(), [200, 409]);
    const conflict = responses.find((response) => response.statusCode === 409)!;
    assert.equal(json(conflict).error.code, 'REVISION_CONFLICT');
    assert.equal(json(conflict).error.details.current.revision, 2);
    const rejectedOperationId = responses[0]!.statusCode === 409 ? 'c1-update-a' : 'c1-update-b';
    const rejected = await injectRead(appA, `/v1/workspaces/${fixture.workspaceId}/operations/${rejectedOperationId}`, member.token);
    assertSuccess(rejected);
    assert.equal(json(rejected).status, 'rejected');
    assert.equal(json(rejected).code, 'REVISION_CONFLICT');
    const stored = await poolA.query(`
      SELECT revision, content FROM work_log_versions WHERE workspace_id = $1 AND log_id = $2 ORDER BY revision
    `, [fixture.workspaceId, logId]);
    assert.equal(stored.rowCount, 2);
    assert.equal(stored.rows[0]!.content, 'v1');
    assert.ok(['v2 from A', 'v2 from B'].includes(stored.rows[1]!.content));
  });

  test('C2: stale confirmations, deleted edits, replay and single-log authoritative restore', async () => {
    const fixture = await freshFixture();
    const member = fixture.members[0]!;
    const logId = randomUUID();
    await createLog(appA, fixture.workspaceId, member.token, {
      operationId: 'c2-create', logId, portableCaseId: fixture.caseIds[0]!, content: 'original\r\ntext'
    });
    const unconfirmed = await injectWrite(appA, 'POST', `/v1/workspaces/${fixture.workspaceId}/logs/${logId}/delete`, member.token,
      { ...operation('c2-unconfirmed-delete'), expectedRevision: 1, confirmationId: randomUUID(), reason: 'no double check' });
    assert.equal(unconfirmed.statusCode, 403);
    assert.equal(json(unconfirmed).error.code, 'CONFIRMATION_INVALID');
    const oldConfirmation = await confirm(appA, fixture.workspaceId, member.token, {
      operationId: 'c2-confirm-old', memberUuid: member.memberUuid, targetOperationId: 'c2-delete-old', action: 'delete_log', logId, expectedRevision: 1
    });
    const edit = await injectWrite(appA, 'PATCH', `/v1/workspaces/${fixture.workspaceId}/logs/${logId}`, member.token,
      { ...operation('c2-edit'), expectedRevision: 1, content: 'new authoritative v2' });
    assertSuccess(edit);
    const staleDelete = await injectWrite(appB, 'POST', `/v1/workspaces/${fixture.workspaceId}/logs/${logId}/delete`, member.token,
      { ...operation('c2-delete-old'), expectedRevision: 1, confirmationId: oldConfirmation, reason: 'stale synthetic delete' });
    assert.equal(staleDelete.statusCode, 409);
    assert.equal(json(staleDelete).error.code, 'REVISION_CONFLICT');
    const confirmationId = await confirm(appB, fixture.workspaceId, member.token, {
      operationId: 'c2-confirm-delete', memberUuid: member.memberUuid, targetOperationId: 'c2-delete', action: 'delete_log', logId, expectedRevision: 2
    });
    const deleted = await injectWrite(appB, 'POST', `/v1/workspaces/${fixture.workspaceId}/logs/${logId}/delete`, member.token,
      { ...operation('c2-delete'), expectedRevision: 2, confirmationId, reason: 'confirmed synthetic delete' });
    assertSuccess(deleted);
    const replay = await injectWrite(appA, 'POST', `/v1/workspaces/${fixture.workspaceId}/logs/${logId}/delete`, member.token,
      { ...operation('c2-delete'), expectedRevision: 2, confirmationId, reason: 'confirmed synthetic delete' });
    assertSuccess(replay);
    assert.deepEqual(json(replay).receipt, json(deleted).receipt);
    const editDeleted = await injectWrite(appA, 'PATCH', `/v1/workspaces/${fixture.workspaceId}/logs/${logId}`, member.token,
      { ...operation('c2-edit-deleted'), expectedRevision: 3, content: 'must not resurrect' });
    assert.equal(editDeleted.statusCode, 410);
    assert.equal(json(editDeleted).error.code, 'DELETED');
    const sourceDigest = logVersionDigest('2026-12-24', 'original\r\ntext');
    const restoreConfirmation = await confirm(appA, fixture.workspaceId, member.token, {
      operationId: 'c2-confirm-restore', memberUuid: member.memberUuid, targetOperationId: 'c2-restore', action: 'restore_log',
      logId, expectedRevision: 3, sourceRevision: 1, sourceDigest
    });
    const restored = await injectWrite(appB, 'POST', `/v1/workspaces/${fixture.workspaceId}/logs/${logId}/restore`, member.token, {
      ...operation('c2-restore'), sourceRevision: 1, sourceDigest, expectedRevision: 3,
      confirmationId: restoreConfirmation, reason: 'single synthetic restore'
    });
    assertSuccess(restored);
    assert.equal(json(restored).result.log.revision, 4);
    assert.equal(json(restored).result.log.content, 'original\r\ntext');
    const versions = await injectRead(appA, `/v1/workspaces/${fixture.workspaceId}/logs/${logId}/versions`, member.token);
    assertSuccess(versions);
    assert.deepEqual(json(versions).versions.map((v: any) => [v.revision, v.deleted]), [[4, false], [3, true], [2, false], [1, false]]);
  });

  test('C4: one state transition wins while both comments remain', async () => {
    const fixture = await freshFixture();
    const [a, b] = fixture.members;
    const todoId = randomUUID();
    const created = await injectWrite(appA, 'POST', `/v1/workspaces/${fixture.workspaceId}/todos`, a!.token, {
      ...operation('c4-create'), todoId, portableCaseId: fixture.caseIds[0]!,
      title: 'Synthetic todo', content: 'Initial', assigneeMemberUuid: a!.memberUuid
    });
    assertSuccess(created);
    const event = (type: string, operationId: string, member: typeof a, app: CollabApp, extra: Record<string, unknown> = {}) => injectWrite(
      app, 'POST', `/v1/workspaces/${fixture.workspaceId}/todos/${todoId}/events`, member!.token,
      { ...operation(operationId), eventId: randomUUID(), type,
        ...(type === 'comment' ? {} : { baseStatusEventId: null, expectedStatusVersion: 0 }), ...extra }
    );
    const transitions = await Promise.all([
      event('completed', 'c4-complete', a, appA),
      event('reassigned', 'c4-reassign', b, appB, { assigneeMemberUuid: b!.memberUuid })
    ]);
    assert.deepEqual(transitions.map((response) => response.statusCode).sort(), [200, 409]);
    const winner = transitions.find((response) => response.statusCode === 200)!;
    const current = json(winner).result.todo;
    const comments = await Promise.all([
      event('comment', 'c4-comment-a', a, appA, { comment: 'comment A' }),
      event('comment', 'c4-comment-b', b, appB, { comment: 'comment B' })
    ]);
    comments.forEach(assertSuccess);
    const missingBase = await injectWrite(appA, 'POST', `/v1/workspaces/${fixture.workspaceId}/todos/${todoId}/events`, a!.token, {
      ...operation('c4-missing-base'), eventId: randomUUID(), type: 'reopened', expectedStatusVersion: current.statusVersion
    });
    assert.equal(missingBase.statusCode, 400);
    const history = await poolA.query(`
      SELECT event_type, comment FROM team_todo_events WHERE workspace_id = $1 AND todo_id = $2 ORDER BY created_at, event_id
    `, [fixture.workspaceId, todoId]);
    assert.equal(history.rows.filter((row) => row.event_type === 'comment').length, 2);
    assert.deepEqual(new Set(history.rows.map((row) => row.comment).filter(Boolean)), new Set(['comment A', 'comment B']));
    assert.equal(history.rows.filter((row) => ['completed', 'reassigned'].includes(row.event_type)).length, 1);
  });

  test('S1: workspace head lock waits and a late batch failure rolls back all business writes without a committed receipt', async () => {
    const fixture = await freshFixture();
    const member = fixture.members[0]!;
    const headBefore = Number((await poolA.query('SELECT head_seq FROM workspace_heads WHERE workspace_id = $1', [fixture.workspaceId])).rows[0]!.head_seq);
    await poolA.query(`
      CREATE OR REPLACE FUNCTION synthetic_fail_log_version() RETURNS trigger AS $$
      BEGIN
        IF NEW.content = 'FAIL_ATOMIC' THEN RAISE EXCEPTION 'synthetic injected failure'; END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql;
      CREATE TRIGGER synthetic_fail_version BEFORE INSERT ON work_log_versions
      FOR EACH ROW EXECUTE FUNCTION synthetic_fail_log_version();
    `);
    const failed = await injectWrite(appB, 'POST', `/v1/workspaces/${fixture.workspaceId}/log-batches`, member.token, {
      ...operation('s1-atomic-fail'), logs: [
        { logId: randomUUID(), portableCaseId: fixture.caseIds[0]!, logDate: '2026-12-24', content: 'first must roll back' },
        { logId: randomUUID(), portableCaseId: fixture.caseIds[0]!, logDate: '2026-12-24', content: 'FAIL_ATOMIC' }
      ]
    });
    assert.equal(failed.statusCode, 500);
    const counts = await poolA.query(`
      SELECT (SELECT head_seq FROM workspace_heads WHERE workspace_id = $1) AS head,
        (SELECT count(*) FROM collab_operations WHERE workspace_id = $1) AS operations,
        (SELECT count(*) FROM collab_events WHERE workspace_id = $1) AS events,
        (SELECT count(*) FROM work_logs WHERE workspace_id = $1) AS logs
    `, [fixture.workspaceId]);
    assert.deepEqual(counts.rows[0], { head: String(headBefore), operations: '1', events: '0', logs: '0' });
    const unresolved = await injectRead(appA, `/v1/workspaces/${fixture.workspaceId}/operations/s1-atomic-fail`, member.token);
    assertSuccess(unresolved);
    assert.equal(json(unresolved).status, 'processing');
    assert.equal(json(unresolved).receipt, undefined);
    await poolA.query('DROP TRIGGER synthetic_fail_version ON work_log_versions; DROP FUNCTION synthetic_fail_log_version();');

    const locker = await poolA.connect();
    await locker.query('BEGIN');
    await locker.query('SELECT head_seq FROM workspace_heads WHERE workspace_id = $1 FOR UPDATE', [fixture.workspaceId]);
    let finished = false;
    const pending = createLog(appB, fixture.workspaceId, member.token, {
      operationId: 's1-waiting-write', logId: randomUUID(), portableCaseId: fixture.caseIds[0]!, content: 'wait for head'
    }).then((value) => { finished = true; return value; });
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(finished, false);
    await locker.query('COMMIT');
    locker.release();
    await pending;
    assert.equal(finished, true);
    const headAfter = Number((await poolA.query('SELECT head_seq FROM workspace_heads WHERE workspace_id = $1', [fixture.workspaceId])).rows[0]!.head_seq);
    assert.equal(headAfter, headBefore + 1);
  });

  test('S2: fixed-H snapshot pagination/verify and >200 increments never split a transaction', async () => {
    const fixture = await freshFixture();
    const member = fixture.members[0]!;
    const bootstrapResponse = await injectRead(appA, `/v1/workspaces/${fixture.workspaceId}/snapshot`, member.token);
    assertSuccess(bootstrapResponse);
    const bootstrapCursor = json(bootstrapResponse).resumeCursor as string;
    const makeBatch = async (batch: number, count: number) => {
      const response = await injectWrite(batch % 2 ? appA : appB, 'POST', `/v1/workspaces/${fixture.workspaceId}/log-batches`, member.token, {
        ...operation(`s2-batch-${batch}`), logs: Array.from({ length: count }, (_, index) => ({
          logId: randomUUID(), portableCaseId: fixture.caseIds[0]!, logDate: '2026-12-24', content: `s2-${batch}-${index}`
        }))
      });
      assertSuccess(response);
    };
    await makeBatch(1, 100);
    await makeBatch(2, 100);
    await makeBatch(3, 5);
    const firstSnapshot = await injectRead(appA, `/v1/workspaces/${fixture.workspaceId}/snapshot?pageSize=40`, member.token);
    assertSuccess(firstSnapshot);
    const snapshot = json(firstSnapshot);
    assert.equal(snapshot.total, 205);
    await makeBatch(4, 5);
    let token = snapshot.nextPageToken;
    let read = snapshot.items.length;
    while (token) {
      const page = await injectRead(appB, `/v1/workspaces/${fixture.workspaceId}/snapshot?snapshotId=${snapshot.snapshotId}&pageToken=${encodeURIComponent(token)}`, member.token);
      assertSuccess(page);
      read += json(page).items.length;
      token = json(page).nextPageToken;
    }
    assert.equal(read, 205);
    const verify = await injectRead(appB, `/v1/workspaces/${fixture.workspaceId}/snapshot/${snapshot.snapshotId}/verify`, member.token);
    assertSuccess(verify);
    assert.equal(json(verify).watermark, snapshot.watermark);
    const firstEvents = await injectRead(appB, `/v1/workspaces/${fixture.workspaceId}/events?after=${encodeURIComponent(bootstrapCursor)}`, member.token);
    assertSuccess(firstEvents);
    const eventPage = json(firstEvents);
    assert.equal(eventPage.events.length, 200);
    assert.equal(new Set(eventPage.events.map((event: any) => event.transactionId)).size, 2);
    const secondEvents = await injectRead(appA, `/v1/workspaces/${fixture.workspaceId}/events?after=${encodeURIComponent(eventPage.nextCursor)}`, member.token);
    assertSuccess(secondEvents);
    assert.equal(json(secondEvents).events.length, 10);
    assert.equal(json(secondEvents).hasMore, false);
    const smallPage = await injectRead(appA, `/v1/workspaces/${fixture.workspaceId}/events?after=${encodeURIComponent(bootstrapCursor)}&limit=50`, member.token);
    assert.equal(json(smallPage).events.length, 100, 'A 100-event transaction must not be split at limit=50.');
  });

  test('I1: filtering advances over invisible transactions; cross-workspace, receipt and revoked cursors fail closed', async () => {
    const fixture = await freshFixture();
    const [a, b] = fixture.members;
    const bootstrapResponse = await injectRead(appB, `/v1/workspaces/${fixture.workspaceId}/snapshot`, b!.token);
    assertSuccess(bootstrapResponse);
    const bootstrapCursor = json(bootstrapResponse).resumeCursor as string;
    const visible = await createLog(appA, fixture.workspaceId, a!.token, {
      operationId: 'i1-visible', logId: randomUUID(), portableCaseId: fixture.caseIds[0]!, content: 'A only shared case'
    });
    await createLog(appB, fixture.workspaceId, a!.token, {
      operationId: 'i1-hidden', logId: randomUUID(), portableCaseId: fixture.caseIds[1]!, content: 'B must not see this'
    });
    const snapshot = await injectRead(appB, `/v1/workspaces/${fixture.workspaceId}/snapshot`, b!.token);
    assertSuccess(snapshot);
    assert.equal(json(snapshot).total, 1);
    assert.equal(json(snapshot).items[0].payload.content, 'A only shared case');
    const events = await injectRead(appB, `/v1/workspaces/${fixture.workspaceId}/events?after=${encodeURIComponent(bootstrapCursor)}&limit=1`, b!.token);
    assertSuccess(events);
    assert.equal(json(events).events.length, 1);
    assert.equal(json(events).nextAfterSeq, json(events).watermark, 'Filtered transaction must still advance to H.');
    const receipt = await injectRead(appB, `/v1/workspaces/${fixture.workspaceId}/operations/i1-visible`, b!.token);
    assert.equal(receipt.statusCode, 403);
    assert.equal(json(receipt).receipt, undefined);
    const other = await freshFixture();
    const cross = await injectRead(appA, `/v1/workspaces/${other.workspaceId}/snapshot`, a!.token);
    assert.equal(cross.statusCode, 403);
    const exportDenied = await injectRead(appB, `/v1/workspaces/${fixture.workspaceId}/snapshot?purpose=client_report&caseIds=${fixture.caseIds[1]}`, b!.token);
    assert.equal(exportDenied.statusCode, 403);
    const oldCursor = json(events).nextCursor;
    const ownLogId = randomUUID();
    await createLog(appB, fixture.workspaceId, b!.token, {
      operationId: 'i1-b-own', logId: ownLogId, portableCaseId: fixture.caseIds[0]!, content: 'B own before revoke'
    });
    await poolA.query(`
      UPDATE resource_grants SET revoked_at = now(), revoke_reason = 'synthetic I1 revoke'
      WHERE workspace_id = $1 AND member_uuid = $2
    `, [fixture.workspaceId, b!.memberUuid]);
    await poolA.query('UPDATE workspaces SET authz_version = authz_version + 1 WHERE workspace_id = $1', [fixture.workspaceId]);
    const expired = await injectRead(appB, `/v1/workspaces/${fixture.workspaceId}/events?after=${encodeURIComponent(oldCursor)}`, b!.token);
    assert.equal(expired.statusCode, 410);
    assert.equal(json(expired).error.code, 'CURSOR_EXPIRED');
    const revokedReplay = await injectWrite(appB, 'POST', `/v1/workspaces/${fixture.workspaceId}/logs`, b!.token, {
      ...operation('i1-b-own', 2), logId: ownLogId,
      portableCaseId: fixture.caseIds[0]!, logDate: '2026-12-24', content: 'B own before revoke'
    });
    assert.equal(revokedReplay.statusCode, 409, 'The changed authzVersion is a different fingerprint and cannot replay the original request.');
    const exactRevokedReplay = await injectWrite(appB, 'POST', `/v1/workspaces/${fixture.workspaceId}/logs`, b!.token, {
      ...operation('i1-b-own', 1), logId: ownLogId,
      portableCaseId: fixture.caseIds[0]!, logDate: '2026-12-24', content: 'B own before revoke'
    });
    assert.equal(exactRevokedReplay.statusCode, 403);
    assert.equal(json(exactRevokedReplay).error.code, 'OPERATION_NOT_VISIBLE');
    const revokedSnapshot = await injectRead(appA, `/v1/workspaces/${fixture.workspaceId}/snapshot`, b!.token);
    assertSuccess(revokedSnapshot);
    assert.equal(json(revokedSnapshot).total, 0);
    assert.equal(visible.receipt.status, 'committed');
  });

  test('Daily reserve/complete/cancel preserve source uniqueness and unassigned log+todo atomicity', async () => {
    const fixture = await freshFixture();
    const member = fixture.members[0]!;
    for (const action of ['read', 'append', 'assign', 'history', 'view_deleted', 'log_backup'] as const) {
      await insertGrant(poolA, {
        workspaceId: fixture.workspaceId, memberUuid: member.memberUuid,
        scopeType: 'unassigned', scopeId: '*', action
      });
    }
    const batchId = randomUUID();
    const itemId = randomUUID();
    const reserved = await injectWrite(appA, 'POST', `/v1/workspaces/${fixture.workspaceId}/daily-batches`, member.token, {
      ...operation('daily-reserve'), batchId, batchDate: '2026-12-24', portableCaseId: null,
      leaseOwner: 'synthetic-worker-a', leaseDurationSeconds: 60,
      items: [{ itemId, sourceKey: 'synthetic-source-once', portableCaseId: null, content: 'unassigned\r\nshared fragment' }]
    });
    assertSuccess(reserved);
    const logId = randomUUID();
    const todoId = randomUUID();
    const completed = await injectWrite(appB, 'POST', `/v1/workspaces/${fixture.workspaceId}/daily-batches/${batchId}/complete`, member.token, {
      ...operation('daily-complete'), expectedRevision: 1, attempt: 1,
      items: [{ itemId, expectedRevision: 1, logId, logDate: '2026-12-24', todoId,
        assigneeMemberUuid: member.memberUuid }]
    });
    assertSuccess(completed);
    assert.equal(completed.body.includes(logId), true);
    assert.equal(completed.body.includes(todoId), true);
    const replay = await injectWrite(appA, 'POST', `/v1/workspaces/${fixture.workspaceId}/daily-batches/${batchId}/complete`, member.token, {
      ...operation('daily-complete'), expectedRevision: 1, attempt: 1,
      items: [{ itemId, expectedRevision: 1, logId, logDate: '2026-12-24', todoId,
        assigneeMemberUuid: member.memberUuid }]
    });
    assertSuccess(replay);
    assert.deepEqual(json(replay).receipt, json(completed).receipt);
    const links = await poolA.query(`
      SELECT result_log_id, result_todo_id FROM daily_log_items WHERE workspace_id = $1 AND item_id = $2
    `, [fixture.workspaceId, itemId]);
    assert.deepEqual(links.rows[0], { result_log_id: logId, result_todo_id: todoId });
    const duplicateSource = await injectWrite(appB, 'POST', `/v1/workspaces/${fixture.workspaceId}/daily-batches`, member.token, {
      ...operation('daily-duplicate-source'), batchId: randomUUID(), batchDate: '2026-12-24', portableCaseId: null,
      leaseOwner: null, leaseDurationSeconds: 60,
      items: [{ itemId: randomUUID(), sourceKey: 'synthetic-source-once', portableCaseId: null, content: 'duplicate must fail' }]
    });
    assert.equal(duplicateSource.statusCode, 409);
    assert.equal(json(duplicateSource).error.code, 'SOURCE_ALREADY_USED');

    const cancelBatchId = randomUUID();
    const cancelItemId = randomUUID();
    const cancelReserved = await injectWrite(appA, 'POST', `/v1/workspaces/${fixture.workspaceId}/daily-batches`, member.token, {
      ...operation('daily-cancel-reserve'), batchId: cancelBatchId, batchDate: '2026-12-24', portableCaseId: null,
      leaseOwner: null, leaseDurationSeconds: 60,
      items: [{ itemId: cancelItemId, sourceKey: 'synthetic-cancel-source', portableCaseId: null, content: 'cancel this fragment' }]
    });
    assertSuccess(cancelReserved);
    const cancelConfirmation = await confirm(appA, fixture.workspaceId, member.token, {
      operationId: 'daily-cancel-confirm', memberUuid: member.memberUuid, targetOperationId: 'daily-cancel', action: 'cancel_daily_item',
      batchId: cancelBatchId, itemId: cancelItemId, expectedRevision: 1
    });
    const cancelled = await injectWrite(appB, 'POST',
      `/v1/workspaces/${fixture.workspaceId}/daily-batches/${cancelBatchId}/items/${cancelItemId}/cancel`, member.token,
      { ...operation('daily-cancel'), expectedRevision: 1, confirmationId: cancelConfirmation, reason: 'confirmed synthetic cancel' });
    assertSuccess(cancelled);
    const cancelledSource = await injectWrite(appA, 'POST', `/v1/workspaces/${fixture.workspaceId}/daily-batches`, member.token, {
      ...operation('daily-cancelled-source-reuse'), batchId: randomUUID(), batchDate: '2026-12-24', portableCaseId: null,
      leaseOwner: null, leaseDurationSeconds: 60,
      items: [{ itemId: randomUUID(), sourceKey: 'synthetic-cancel-source', portableCaseId: null, content: 'must stay blocked' }]
    });
    assert.equal(cancelledSource.statusCode, 409);
    assert.equal(json(cancelledSource).error.code, 'SOURCE_ALREADY_USED');
  });
});
