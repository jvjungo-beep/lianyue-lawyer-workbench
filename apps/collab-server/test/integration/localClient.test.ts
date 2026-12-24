import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import pg from 'pg';
import { createApp, type CollabApp } from '../../src/createApp.js';
import { loadConfig } from '../../src/config.js';
import { runMigrations } from '../../src/db.js';
import { createSyntheticFixture, type SyntheticFixture } from '../../src/fixtures.js';
import { startEmbeddedTestPostgres } from './embeddedPostgres.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const serverSrc = path.resolve(here, '../../../server/src');
const loadLocal = async (relative: string): Promise<any> => import(pathToFileURL(path.join(serverSrc, relative)).href);

describe('local 3090 client + HTTP + real central PostgreSQL + real SQLite', { timeout: 180_000 }, () => {
  let embedded: Awaited<ReturnType<typeof startEmbeddedTestPostgres>>;
  let admin: pg.Pool;
  let pool: pg.Pool;
  let app: CollabApp;
  let schema: string;
  let fixture: SyntheticFixture;
  let baseUrl: string;
  let sandbox: string;
  let local: Record<string, any>;
  let dbA: DatabaseSync;
  let dbB: DatabaseSync;

  before(async () => {
    sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'lianyue-local-client-'));
    process.env.COLLAB_ENV = 'test';
    process.env.COLLAB_MODE = 'remote';
    process.env.CASE_STORAGE_ROOT = path.join(sandbox, 'unused-private-db');
    process.env.TEAM_COLLAB_DATA_ROOT = path.join(sandbox, 'member-config');
    embedded = await startEmbeddedTestPostgres();
    schema = `collab_local_test_${process.pid}_${Date.now()}`;
    admin = new pg.Pool({ connectionString: embedded.databaseUrl, max: 1 });
    await admin.query(`CREATE SCHEMA ${schema}`);
    pool = new pg.Pool({ connectionString: embedded.databaseUrl, options: `-c search_path=${schema}`, max: 10 });
    await runMigrations(pool);
    fixture = await createSyntheticFixture(pool, `lianyue-pilot-local-${randomUUID()}`);
    app = await createApp({
      config: loadConfig({
        COLLAB_ENV: 'test', COLLAB_DATABASE_URL: embedded.databaseUrl,
        COLLAB_CURSOR_SECRET: 'synthetic-local-client-cursor-secret-0123456789',
        COLLAB_CONFIRMATION_SECRET: 'synthetic-local-client-confirmation-secret-0123456789',
        COLLAB_RATE_LIMIT_MAX: '100000'
      }), pool
    });
    await app.listen({ host: '127.0.0.1', port: 0 });
    const address = app.server.address();
    assert.ok(address && typeof address !== 'string');
    baseUrl = `http://127.0.0.1:${address.port}`;
    local = {
      config: await loadLocal('modules/teamCollab/remoteConfig.ts'),
      client: await loadLocal('modules/teamCollab/remoteClient.ts'),
      sync: await loadLocal('modules/teamCollab/remoteTeamLogService.ts'),
      cache: await loadLocal('modules/teamCollab/remoteSync.ts'),
      db: await loadLocal('db.ts'),
      identity: await loadLocal('caseIdentity.ts'),
      todo: await loadLocal('modules/teamCollab/remoteTodoService.ts'),
      daily: await loadLocal('modules/teamCollab/remoteDailyService.ts'),
      dailyLocal: await loadLocal('caseLogService.ts'),
      backup: await loadLocal('modules/teamCollab/logBackupRuntime.ts')
    };
    dbA = new DatabaseSync(':memory:');
    dbB = new DatabaseSync(':memory:');
  });

  after(async () => {
    dbA?.close();
    dbB?.close();
    local.db?.closeDb();
    await app?.close();
    await pool?.end();
    if (admin) {
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    }
    await embedded?.stop();
    fs.rmSync(sandbox, { recursive: true, force: true });
  });

  function configure(memberIndex: number): void {
    const member = fixture.members[memberIndex]!;
    local.config.writeRemoteCollabConfig({
      baseUrl, workspaceId: fixture.workspaceId, memberUuid: member.memberUuid, token: member.token
    });
  }

  function cachedLog(db: DatabaseSync, logId: string): any {
    const row = db.prepare('SELECT payload_json FROM remote_log_cache WHERE log_id=?').get(logId) as { payload_json: string } | undefined;
    return row ? JSON.parse(row.payload_json) : undefined;
  }

  test('two local clients preserve receipts, authorization, versions, retries and cache rebuild', async () => {
    configure(0);
    await local.sync.syncRemoteCollab(dbA);
    const member = fixture.members[0]!;
    const operationId = 'local-a-create';
    const logId = randomUUID();
    const original = '  本机到中央\r\n合成正文  ';
    const body = {
      operationId, epoch: 1, authzVersion: 1, logId, portableCaseId: fixture.caseIds[0],
      logDate: '2026-12-24', content: original
    };
    const request = {
      action: 'log.create', targetId: logId, method: 'POST',
      path: `/v1/workspaces/${fixture.workspaceId}/logs`, operationId, epoch: 1, body
    };
    const first = await local.client.submitRemoteOperation(dbA, request);
    assert.equal(first.state, 'committed');
    assert.equal(first.protectionLevel, 'isolated');
    assert.equal(first.nonProduction, true);
    for (let retry = 0; retry < 10; retry += 1) {
      const replay = await local.client.submitRemoteOperation(dbA, request);
      assert.deepEqual(replay, first);
    }
    const operation = await local.client.queryRemoteOperation(dbA, operationId);
    assert.equal(operation.state, 'committed');
    await local.sync.syncRemoteCollab(dbA);
    assert.equal(cachedLog(dbA, logId).content, original);
    assert.equal(cachedLog(dbA, logId).revision, 1);

    configure(1);
    await local.sync.syncRemoteCollab(dbB);
    assert.equal(cachedLog(dbB, logId).content, original, 'B must rebuild the same authorized log from central');
    assert.equal(dbB.prepare('SELECT COUNT(*) AS n FROM remote_log_cache').get()?.n, 1, 'B must not receive case B');

    configure(0);
    const patch = (operationId: string, content: string) => ({
      action: 'log.update', targetId: logId, method: 'PATCH',
      path: `/v1/workspaces/${fixture.workspaceId}/logs/${logId}`, operationId, epoch: 1,
      body: { operationId, epoch: 1, authzVersion: 1, portableCaseId: fixture.caseIds[0], expectedRevision: 1, content }
    });
    const races = await Promise.allSettled([
      local.client.submitRemoteOperation(dbA, patch('local-update-a', 'v2 A')),
      local.client.submitRemoteOperation(dbA, patch('local-update-b', 'v2 B'))
    ]);
    assert.deepEqual(races.map(result => result.status).sort(), ['fulfilled', 'rejected']);
    const loser = races[0].status === 'rejected' ? 'local-update-a' : 'local-update-b';
    const rejected = await local.client.queryRemoteOperation(dbA, loser);
    assert.equal(rejected.state, 'rejected');
    await local.sync.syncRemoteCollab(dbA);
    assert.equal(cachedLog(dbA, logId).revision, 2);
    const cursor = dbA.prepare('SELECT cursor FROM remote_sync_state').get()?.cursor;
    await assert.rejects(Promise.resolve().then(() => local.cache.applyRemoteEventPage(dbA, {
      workspaceId: fixture.workspaceId, epoch: 1, authzVersion: 1, fromCursor: 'forged', nextCursor: 'forged-2',
      watermark: 999, events: [], hasMore: false
    })), /游标/);
    assert.equal(dbA.prepare('SELECT cursor FROM remote_sync_state').get()?.cursor, cursor);

    const pendingBefore = dbA.prepare('SELECT COUNT(*) AS n FROM remote_pending_operations').get()?.n;
    dbA.exec('DELETE FROM remote_log_cache; DELETE FROM remote_todo_cache; DELETE FROM remote_sync_events; DELETE FROM remote_sync_state');
    await local.sync.syncRemoteCollab(dbA);
    assert.equal(cachedLog(dbA, logId).revision, 2);
    assert.equal(dbA.prepare('SELECT COUNT(*) AS n FROM remote_pending_operations').get()?.n, pendingBefore);
    assert.equal(member.token.length > 32, true);
  });

  test('remote todo metadata/comments/status and daily selected-fragment assignment persist across refresh', async () => {
    configure(0);
    const db = local.db.getDb();
    const localCaseId = 'local-domain-case';
    const rootPath = path.join(sandbox, 'synthetic-case-root');
    fs.mkdirSync(rootPath, { recursive: true });
    local.db.saveCaseRow({
      caseId: localCaseId, caseName: '本机合成案件', caseNumber: 'SYN-LOCAL-1', court: '', causeOfAction: '',
      stage: '一审', ourPosition: 'plaintiff', ourParties: [], opponentParties: [], thirdParties: [],
      templateKey: 'civil_first', autoArchiveThreshold: 0.85, updatedAt: ''
    }, rootPath, true);
    local.identity.bindCaseIdentity(localCaseId, fixture.caseIds[0]);
    await local.sync.syncRemoteCollab(db);
    const created = await local.todo.createRemoteTeamTodo({
      content: '合成团队待办', recordedByPersonKey: 'ignored-local-operator', operationId: 'domain-todo-create',
      source: 'workbench', caseId: localCaseId, caseNameSnapshot: '本机合成案件', dueAt: '2026-12-30T01:00:00.000Z'
    });
    await local.sync.syncRemoteCollab(db);
    let overview = await local.todo.getRemoteTeamTodoOverview();
    let cached = overview.activeItems.find((item: any) => item.todoId === created.todoId);
    assert.equal(cached.dueAt, '2026-12-30T01:00:00.000Z');
    assert.equal(cached.caseNameSnapshot, '本机合成案件');
    await local.todo.addRemoteTeamTodoEvent(created.todoId, {
      type: 'comment', operatorPersonKey: 'ignored', operationId: 'domain-comment-a', content: '评论甲'
    });
    await local.todo.addRemoteTeamTodoEvent(created.todoId, {
      type: 'comment', operatorPersonKey: 'ignored', operationId: 'domain-comment-b', content: '评论乙'
    });
    overview = await local.todo.getRemoteTeamTodoOverview();
    cached = overview.activeItems.find((item: any) => item.todoId === created.todoId);
    assert.deepEqual(new Set(cached.events.filter((event: any) => event.type === 'comment').map((event: any) => event.content)), new Set(['评论甲', '评论乙']));
    const completed = await local.todo.addRemoteTeamTodoEvent(created.todoId, {
      type: 'completed', operatorPersonKey: 'ignored', operationId: 'domain-complete',
      requireCurrentBase: true, baseStatusEventId: cached.currentStatusEventId ?? null
    });
    assert.equal(completed.status, 'completed');
    assert.equal(completed.active, false);

    const batchId = randomUUID();
    const itemId = randomUUID();
    const now = new Date().toISOString();
    db.prepare(`INSERT INTO daily_case_log_batches(id,operation_id,log_date,original_text,mode,created_at)
      VALUES (?,?,?,?, 'manual',?)`).run(batchId, 'domain-daily-original', '2026-12-24', '整批原文不上云', now);
    db.prepare('INSERT INTO daily_case_log_items(id,batch_id,position,content,candidates_json) VALUES (?,?,0,?,?)')
      .run(itemId, batchId, '获准共享的合成片段', '[]');
    const localLogsBefore = db.prepare('SELECT COUNT(*) AS n FROM case_logs').get()?.n;
    const assigned = await local.daily.assignRemoteDailyCaseLog({
      batchId, itemId, caseId: localCaseId, operationId: 'domain-daily-assign'
    });
    const assignedItem = assigned.items.find((item: any) => item.id === itemId);
    assert.equal(assignedItem.status, 'logged');
    assert.equal(assignedItem.log.content, '获准共享的合成片段');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM case_logs').get()?.n, localLogsBefore, 'Remote daily log must not become a private case_logs fact.');
    const refreshed = local.dailyLocal.getDailyCaseLogBatch(batchId);
    assert.equal(refreshed.items[0].status, 'logged');
    assert.equal(local.dailyLocal.listPendingDailyCaseLogs().some((batch: any) => batch.id === batchId), false);
    await local.sync.syncRemoteCollab(db);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM remote_log_cache WHERE json_extract(payload_json,'$.sourceDailyItemId') IS NOT NULL").get()?.n >= 1, true);
  });

  test('real central team backup returns sequence and produces a verified encrypted package', async () => {
    configure(0);
    const db = local.db.getDb();
    process.env.TEAM_COLLAB_BACKUP_ROOT = path.join(sandbox, 'central-team-backups');
    await local.sync.syncRemoteCollab(db);
    const plan = await local.backup.createLogBackupPlan({
      scope: 'team', caseIds: ['local-domain-case'], destinationId: 'central-real-team-backup'
    });
    assert.ok(plan.entryCount >= 1);
    const password = 'synthetic-central-backup-password';
    let job = await local.backup.startLogBackup({
      operationId: 'central-real-team-backup', planId: plan.planId, scope: 'team',
      caseIds: ['local-domain-case'], destinationId: plan.destinationId, password
    });
    for (let count = 0; count < 200 && !['verified', 'failed'].includes(job.state); count += 1) {
      await new Promise(resolve => setTimeout(resolve, 25));
      job = await local.backup.getLogBackupJob(job.jobId);
    }
    assert.equal(job.state, 'verified', job.error || job.failureReason);
    const filePath = job.result?.filePath || job.location;
    assert.equal(fs.existsSync(filePath), true);
    const verified = await local.backup.verifySelectedLogBackup({ filePath, password });
    assert.equal(verified.source, 'team');
    assert.ok(verified.counts.logCount >= 1);
    for (const log of verified.logs) {
      assert.equal(log.versions.length, log.currentRevision);
      for (const version of log.versions) assert.ok(Number(version.sequence) >= 1);
    }
    assert.equal(local.backup.listVerifiedBackupSources()[0].requiresReverify, false);
  });
});
