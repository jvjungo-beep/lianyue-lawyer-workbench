import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { digestCollabContent } from '@litigation/shared';
import { dirLinkSkip, makeDirLink, makeFileLink, removeTempDir, symlinkSkip } from './helpers/winCompat.js';

const sandbox = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'collab-remote-review-'));
const caseId = 'remote-review-case';
const workspaceId = 'remote-review-workspace';
const memberUuid = 'remote-review-member';
const portableCaseId = 'remote-review-portable-case';
const configRoot = path.join(sandbox, 'private-config');
const caseRoot = path.join(sandbox, 'case-root');
const clientSnapshotId = randomUUID();
const backupSnapshotId = randomUUID();
const syncSnapshotId = randomUUID();
let baseUrl = '';
let omitBackupSequence = false;
let expireNextEventCursor = false;
let failNextSyncSnapshot = false;
const httpRequests: URL[] = [];

process.env.COLLAB_MODE = 'remote';
process.env.CASE_STORAGE_ROOT = path.join(sandbox, 'private-db');
process.env.TEAM_COLLAB_DATA_ROOT = configRoot;
process.env.TEAM_TODO_DATA_ROOT = path.join(sandbox, 'private-team-config');
process.env.TEAM_COLLAB_BACKUP_ROOT = path.join(sandbox, 'private-backups');

const { closeDb, getDb, saveCaseRow } = await import('../db.js');
const { bindCaseIdentity } = await import('../caseIdentity.js');
const { createLawyer } = await import('../lawyerService.js');
const { addCaseLog } = await import('../caseLogService.js');
const { updateTeamTodoConfig } = await import('../teamTodoService.js');
const { ensureCollabLocalSchema } = await import('../modules/teamCollab/localStore.js');
const { readRemoteCollabConfig, writeRemoteCollabConfig, remoteInstanceKey } = await import('../modules/teamCollab/remoteConfig.js');
const { applyRemoteEventPage, replaceRemoteSnapshot } = await import('../modules/teamCollab/remoteSync.js');
const { remoteTeamLogs } = await import('../modules/teamCollab/remoteTeamLogService.js');
const { workbenchBackupProvider } = await import('../modules/teamCollab/logBackupProvider.js');
const { createClientExportPlan } = await import('../modules/teamCollab/clientExportService.js');
const { monitorTeamLogs } = await import('../modules/teamCollab/watch.js');
const { queueChange, refreshTeamLogs, teamLogs } = await import('../modules/teamCollab/logSync.js');

const config = () => ({
  baseUrl,
  workspaceId,
  memberUuid,
  token: 'remote-review-token-1234567890-abcdefghij',
  tokenExpiresAt: new Date(Date.now() + 60 * 60_000).toISOString()
});

function projection(index: number, purpose: 'client_report' | 'log_backup') {
  const logId = `log-${String(index).padStart(3, '0')}`;
  const payload: Record<string, unknown> = {
    logId,
    portableCaseId,
    logDate: '2026-12-24',
    content: `合成团队正文 ${index}`
  };
  const result: Record<string, unknown> = {
    objectType: 'work_log', objectId: logId, revision: 1, lastSeq: index, deleted: false, payload
  };
  if (purpose === 'log_backup') {
    result.versions = [{
      revision: 1,
      logDate: '2026-12-24',
      content: `合成团队正文 ${index}`,
      deleted: false,
      authorMemberUuid: 'author-member',
      operatorMemberUuid: 'operator-member',
      sourceRevision: null,
      sourceDigest: null,
      reason: null,
      eventId: randomUUID(),
      createdAt: '2026-12-24T08:00:00.000Z',
      ...(omitBackupSequence ? {} : { sequence: String(index) })
    }];
  }
  return result;
}

const server = http.createServer((request, response) => {
  try {
    const url = new URL(request.url || '/', 'http://127.0.0.1');
    httpRequests.push(url);
    response.setHeader('Content-Type', 'application/json');
    if (url.pathname.endsWith('/verify')) {
      response.end(JSON.stringify({ valid: true }));
      return;
    }
    if (url.pathname.endsWith('/events') && expireNextEventCursor) {
      expireNextEventCursor = false;
      response.statusCode = 410;
      response.end(JSON.stringify({ code: 'CURSOR_EXPIRED', error: '合成撤权导致游标失效' }));
      return;
    }
    if (!url.pathname.endsWith('/snapshot')) throw new Error(`unexpected path ${url.pathname}`);
    if (url.searchParams.get('purpose') === 'sync') {
      if (failNextSyncSnapshot) {
        failNextSyncSnapshot = false;
        response.statusCode = 503;
        response.end(JSON.stringify({ code: 'REMOTE_UNAVAILABLE', error: '合成新快照暂不可达' }));
        return;
      }
      response.end(JSON.stringify({
        workspaceId, snapshotId: syncSnapshotId, epoch: 3, authzVersion: 5, watermark: 101,
        purpose: 'sync', manifestDigest: digestCollabContent([]), total: 0, totalCount: 0,
        resumeCursor: 'new-central-cursor', items: [], nextPageToken: null
      }));
      return;
    }
    const snapshotId = url.searchParams.get('snapshotId');
    const purpose = snapshotId === backupSnapshotId || url.searchParams.get('purpose') === 'log_backup'
      ? 'log_backup' : 'client_report';
    const currentSnapshotId = purpose === 'log_backup' ? backupSnapshotId : clientSnapshotId;
    const pageToken = url.searchParams.get('pageToken');
    const offset = pageToken === 'page-2' ? 50 : 0;
    const pageEnd = offset === 0 ? 50 : 51;
    const items = Array.from({ length: pageEnd - offset }, (_, index) => projection(index + offset + 1, purpose));
    response.end(JSON.stringify({
      workspaceId,
      snapshotId: currentSnapshotId,
      epoch: 9,
      authzVersion: 4,
      watermark: 1000,
      purpose,
      manifestDigest: `manifest-${purpose}`,
      total: 51,
      totalCount: 51,
      resumeCursor: 'resume-cursor',
      items,
      nextPageToken: offset === 0 ? 'page-2' : null
    }));
  } catch (error) {
    response.statusCode = 500;
    response.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
  }
});

before(async () => {
  fs.mkdirSync(caseRoot, { recursive: true });
  saveCaseRow({
    caseId, caseName: '远程复核合成案件', caseNumber: 'SYN-REMOTE-REVIEW', court: '', causeOfAction: '',
    stage: '一审', ourPosition: 'plaintiff', ourParties: [], opponentParties: [], thirdParties: [],
    templateKey: 'civil_first', autoArchiveThreshold: 0.85, updatedAt: ''
  }, caseRoot, true);
  bindCaseIdentity(caseId, portableCaseId);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  writeRemoteCollabConfig(config());
  ensureCollabLocalSchema(getDb());
});

after(async () => {
  closeDb();
  await new Promise<void>(resolve => server.close(() => resolve()));
  await removeTempDir(sandbox);
});

function seedState(epoch: number, authzVersion: number, cursor: string) {
  getDb().prepare(`INSERT INTO remote_sync_state
    (instance_key,workspace_id,member_uuid,epoch,authz_version,cursor,watermark,last_authorized_at)
    VALUES (?,?,?,?,?,?,?,?)`).run(remoteInstanceKey(config()), workspaceId, memberUuid, epoch, authzVersion,
    cursor, 100, new Date().toISOString());
}

function seedCachedLog(epoch: number, authzVersion: number, logId: string, content: string) {
  const payload = {
    logId, portableCaseId, logDate: '2026-12-24', content, createdAt: '2026-12-24T08:00:00.000Z',
    revision: 1, deleted: false, lastSeq: 1
  };
  getDb().prepare(`INSERT INTO remote_log_cache
    (workspace_id,member_uuid,epoch,authz_version,log_id,revision,deleted,last_seq,payload_json,digest)
    VALUES (?,?,?,?,?,?,?,?,?,?)`).run(workspaceId, memberUuid, epoch, authzVersion, logId, 1, 0, 1,
    JSON.stringify(payload), digestCollabContent(payload));
}

function remoteEvent(input: {
  seq: number; transactionId: string; transactionIndex: number; logId: string;
  visibleTransactionCount?: number; visible?: boolean;
}) {
  return {
    workspaceId,
    eventId: `event-${input.seq}`,
    seq: input.seq,
    transactionId: input.transactionId,
    transactionIndex: input.transactionIndex,
    transactionCount: 3,
    ...(input.visibleTransactionCount !== undefined ? { visibleTransactionCount: input.visibleTransactionCount } : {}),
    ...(input.visible !== undefined ? { visible: input.visible } : {}),
    operationId: `operation-${input.seq}`,
    objectType: 'log' as const,
    objectId: input.logId,
    kind: 'log.created' as const,
    previousRevision: null,
    revision: 1,
    actorMemberUuid: memberUuid,
    createdAt: '2026-12-24T08:00:00.000Z',
    payload: { logId: input.logId, portableCaseId, logDate: '2026-12-24', content: `正文-${input.logId}` }
  };
}

function eventPage(events: Array<ReturnType<typeof remoteEvent>>, fromCursor: string, nextCursor: string) {
  return {
    workspaceId, epoch: 7, authzVersion: 2, fromCursor, nextCursor,
    watermark: 100, events, hasMore: false
  };
}

test('A: remoteTeamLogs 只读当前 instance epoch+authzVersion，撤权空快照后零旧正文', async () => {
  seedState(3, 4, 'old-cursor');
  seedCachedLog(3, 3, 'revoked-log', '撤权旧授权正文-绝不可见');
  seedCachedLog(3, 4, 'current-log', '当前授权正文');
  const beforeRevoke = await remoteTeamLogs(caseId);
  assert.deepEqual(beforeRevoke.logs.map(log => log.content), ['当前授权正文']);
  replaceRemoteSnapshot(getDb(), [{
    snapshotId: randomUUID(), workspaceId, epoch: 3, authzVersion: 5, watermark: 101,
    purpose: 'sync', resumeCursor: 'new-cursor', totalCount: 0, items: [], manifestDigest: digestCollabContent([])
  }], () => 'log', { totalCount: 0, digest: digestCollabContent([]), resumeCursor: 'new-cursor' });
  const afterRevoke = await remoteTeamLogs(caseId);
  assert.deepEqual(afterRevoke.logs, []);
  assert.equal(afterRevoke.shared.size, 0);
  assert.doesNotMatch(JSON.stringify(afterRevoke), /撤权旧授权正文/);
  const isolated = getDb().prepare('SELECT payload_json FROM remote_log_cache WHERE log_id=?').get('revoked-log');
  assert.ok(isolated, '旧缓存可保留作隔离诊断，但不能重新进入当前读模型');
  getDb().prepare('DELETE FROM remote_sync_state').run();
  assert.deepEqual((await remoteTeamLogs(caseId)).logs, [], '没有当前授权状态时旧缓存同样不可见');
});

test('A: 增量撤权 410 自动切换空授权快照，普通 UI 读取零旧正文', async () => {
  seedState(3, 4, 'revoked-central-cursor');
  seedCachedLog(3, 4, 'central-revoked-log', '中央撤权后绝不可见正文');
  expireNextEventCursor = true;
  const result = await remoteTeamLogs(caseId, { action: 'sync' } as any);
  assert.deepEqual(result.logs, []);
  assert.equal(expireNextEventCursor, false);
  assert.doesNotMatch(JSON.stringify(result), /中央撤权后绝不可见正文/);
  assert.equal(getDb().prepare('SELECT authz_version FROM remote_sync_state').get()?.authz_version, 5);
});

test('A: 撤权 410 后新快照网络失败也不恢复旧授权正文', async () => {
  const db = getDb();
  db.prepare('DELETE FROM remote_sync_state').run();
  db.prepare('DELETE FROM remote_log_cache').run();
  seedState(3, 4, 'revoked-before-offline');
  seedCachedLog(3, 4, 'offline-revoked-log', '重建失败后仍不可见正文');
  expireNextEventCursor = true;
  failNextSyncSnapshot = true;
  await assert.rejects(remoteTeamLogs(caseId, { action: 'sync' } as any), /新快照暂不可达/);
  assert.equal(db.prepare('SELECT 1 FROM remote_sync_state').get(), undefined);
  const ordinaryRead = await remoteTeamLogs(caseId);
  assert.deepEqual(ordinaryRead.logs, []);
  assert.doesNotMatch(JSON.stringify(ordinaryRead), /重建失败后仍不可见正文/);
});

test('B: 部分可见混合事务按可见子集推进，缺新字段时兼容且不要求可见数=全局数', () => {
  const db = getDb();
  db.prepare('DELETE FROM remote_log_cache').run();
  db.prepare('DELETE FROM remote_sync_events').run();
  db.prepare('DELETE FROM remote_sync_state').run();
  seedState(7, 2, 'from-0');
  const mixed = [
    remoteEvent({ seq: 1, transactionId: 'mixed-1', transactionIndex: 1, logId: 'visible-1', visibleTransactionCount: 2 }),
    remoteEvent({ seq: 2, transactionId: 'mixed-1', transactionIndex: 2, logId: 'invisible-placeholder', visibleTransactionCount: 2, visible: false }),
    remoteEvent({ seq: 3, transactionId: 'mixed-1', transactionIndex: 3, logId: 'visible-3', visibleTransactionCount: 2 })
  ];
  Object.assign(mixed[0], {
    visibleTransactionIndex: 1, visibleTransactionFirstSeq: 1, visibleTransactionLastSeq: 3, visibleTransactionComplete: true
  });
  Object.assign(mixed[2], {
    visibleTransactionIndex: 2, visibleTransactionFirstSeq: 1, visibleTransactionLastSeq: 3, visibleTransactionComplete: true
  });
  assert.deepEqual(applyRemoteEventPage(db, eventPage(mixed, 'from-0', 'next-1')), { applied: 2, nextCursor: 'next-1' });
  assert.equal(db.prepare('SELECT 1 FROM remote_log_cache WHERE log_id=?').get('invisible-placeholder'), undefined);
  assert.equal(db.prepare('SELECT 1 FROM remote_sync_events WHERE event_id=?').get('event-2'), undefined);
  assert.equal(db.prepare('SELECT cursor FROM remote_sync_state').get()?.cursor, 'next-1');

  const legacy = [
    remoteEvent({ seq: 4, transactionId: 'legacy-mixed', transactionIndex: 1, logId: 'legacy-visible-1' }),
    remoteEvent({ seq: 5, transactionId: 'legacy-mixed', transactionIndex: 3, logId: 'legacy-visible-3' })
  ];
  assert.deepEqual(applyRemoteEventPage(db, eventPage(legacy, 'next-1', 'next-2')), { applied: 2, nextCursor: 'next-2' });
  const incomplete = [remoteEvent({ seq: 6, transactionId: 'broken-visible', transactionIndex: 1, logId: 'must-not-apply', visibleTransactionCount: 2 })];
  assert.throws(() => applyRemoteEventPage(db, eventPage(incomplete, 'next-2', 'must-not-advance')), /可见事件不完整/);
  assert.equal(db.prepare('SELECT cursor FROM remote_sync_state').get()?.cursor, 'next-2');
  assert.equal(db.prepare('SELECT 1 FROM remote_log_cache WHERE log_id=?').get('must-not-apply'), undefined);
  const openBoundary = remoteEvent({
    seq: 7, transactionId: 'open-boundary', transactionIndex: 2, logId: 'open-boundary-log', visibleTransactionCount: 1
  });
  Object.assign(openBoundary, {
    visibleTransactionIndex: 1, visibleTransactionFirstSeq: 7, visibleTransactionLastSeq: 7, visibleTransactionComplete: false
  });
  assert.throws(() => applyRemoteEventPage(db, eventPage([openBoundary], 'next-2', 'must-not-advance-2')), /边界不完整/);
  assert.equal(db.prepare('SELECT cursor FROM remote_sync_state').get()?.cursor, 'next-2');
  assert.equal(db.prepare('SELECT 1 FROM remote_log_cache WHERE log_id=?').get('open-boundary-log'), undefined);
});

function snapshotRequests() {
  return httpRequests.filter(url => url.pathname.endsWith('/snapshot'));
}

function insertBackupPlan() {
  const planId = randomUUID();
  const scope = { caseIds: [portableCaseId], unassignedLogIds: [] };
  const now = new Date().toISOString();
  const plan = {
    planId, source: 'team', subjectId: memberUuid, scope,
    snapshotDigest: 'pending', expiresAt: new Date(Date.now() + 60_000).toISOString()
  };
  getDb().prepare(`INSERT INTO collab_jobs
    (job_id,operation_id,owner_key,kind,plan_json,request_fingerprint,state,created_at,updated_at)
    VALUES (?,?,?,?,?,?, 'queued',?,?)`).run(planId, `plan:${planId}`, memberUuid, 'log-backup-plan',
    JSON.stringify(plan), digestCollabContent(plan), now, now);
  return { planId, scope };
}

test('C: 团队备份显式转换 51 条 Projection，续页仅 snapshotId+pageToken', async () => {
  httpRequests.length = 0;
  const { planId, scope } = insertBackupPlan();
  const snapshot = await workbenchBackupProvider.acquire({ planId, source: 'team', subjectId: memberUuid, scope });
  assert.equal(snapshot.logs.length, 51);
  assert.equal(snapshot.logs[0].logId, 'log-001');
  assert.equal(snapshot.logs[0].caseId, portableCaseId);
  assert.deepEqual(Object.keys(snapshot.logs[0]).sort(), ['caseId', 'logId', 'sourceRef', 'versions']);
  assert.deepEqual(snapshot.logs[0].sourceRef, { kind: 'central-work-log', id: 'log-001' });
  const version = snapshot.logs[0].versions[0];
  assert.equal(version.date, '2026-12-24');
  assert.equal(version.author, 'author-member');
  assert.equal(version.operator, 'operator-member');
  assert.equal(version.sequence, 1);
  assert.equal(version.sourceRef.kind, 'central-work-log-version');
  assert.ok(version.sourceRef.eventId);
  const requests = snapshotRequests();
  assert.equal(requests.length, 2);
  assert.equal(requests[0].searchParams.get('purpose'), 'log_backup');
  assert.deepEqual([...requests[1].searchParams.keys()].sort(), ['pageToken', 'snapshotId']);
  assert.equal(requests[1].searchParams.has('caseIds'), false);
  assert.equal(requests[1].searchParams.has('unassignedLogIds'), false);
  assert.equal(requests[1].searchParams.has('scope'), false);
});

test('C: 客户导出 51 条分页续页不重复案件范围或 scope', async () => {
  httpRequests.length = 0;
  const plan = await createClientExportPlan({ caseId, scope: 'team', destinationId: 'remote-review-client' });
  assert.equal(plan.entryCount, 51);
  const requests = snapshotRequests();
  assert.equal(requests.length, 2);
  assert.equal(requests[0].searchParams.get('caseIds'), portableCaseId);
  assert.deepEqual([...requests[1].searchParams.keys()].sort(), ['pageToken', 'snapshotId']);
  assert.equal(requests[1].searchParams.has('purpose'), false);
  assert.equal(requests[1].searchParams.has('caseIds'), false);
  assert.equal(requests[1].searchParams.has('unassignedLogIds'), false);
  assert.equal(requests[1].searchParams.has('scope'), false);
});

test('C: 中央版本缺 sequence 明确失败，不用 lastSeq 或行号伪造', async () => {
  omitBackupSequence = true;
  try {
    const { planId, scope } = insertBackupPlan();
    await assert.rejects(
      async () => workbenchBackupProvider.acquire({ planId, source: 'team', subjectId: memberUuid, scope }),
      /缺少 sequence，拒绝伪造团队备份/
    );
  } finally {
    omitBackupSequence = false;
  }
});

test('D: 私有目录的父目录链接到坚果云同步位置时逐级拒绝', dirLinkSkip(), () => {
  const previous = process.env.TEAM_COLLAB_DATA_ROOT;
  const syncTarget = path.join(sandbox, 'Nutstore Files', 'stolen-config');
  const linkedParent = path.join(sandbox, 'linked-private-parent');
  fs.mkdirSync(syncTarget, { recursive: true });
  makeDirLink(syncTarget, linkedParent);
  process.env.TEAM_COLLAB_DATA_ROOT = path.join(linkedParent, 'nested-private');
  try {
    assert.throws(() => writeRemoteCollabConfig(config()), /符号链接|坚果云/);
    assert.equal(fs.existsSync(path.join(syncTarget, 'nested-private', 'remote.json')), false);
  } finally {
    process.env.TEAM_COLLAB_DATA_ROOT = previous;
  }
});

test('D: 最终配置文件使用 O_NOFOLLOW 打开，文件软链不可读', symlinkSkip(), () => {
  const previous = process.env.TEAM_COLLAB_DATA_ROOT;
  const root = path.join(sandbox, 'file-link-private');
  const outside = path.join(sandbox, 'outside-remote.json');
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  fs.writeFileSync(outside, JSON.stringify(config()), { mode: 0o600 });
  makeFileLink(outside, path.join(root, 'remote.json'));
  process.env.TEAM_COLLAB_DATA_ROOT = root;
  try {
    assert.throws(() => readRemoteCollabConfig());
  } finally {
    process.env.TEAM_COLLAB_DATA_ROOT = previous;
  }
});

function filesUnder(root: string): string[] {
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root, { withFileTypes: true }).flatMap(entry => {
    const absolute = path.join(root, entry.name);
    return entry.isDirectory() ? filesUnder(absolute) : [absolute];
  }).sort();
}

test('E: 已有真实待发布日志时 remote 刷新和 watch 均零坚果云发布，queueChange fail-closed', async () => {
  process.env.COLLAB_MODE = 'local';
  const sharedRoot = path.join(sandbox, 'shared-watch-root');
  fs.mkdirSync(path.join(sharedRoot, '远程守卫律师'), { recursive: true });
  const lawyer = createLawyer({ name: '远程守卫律师', phone: '', title: '律师', isDefault: false });
  const teamConfig = await updateTeamTodoConfig({ workLogRoot: sharedRoot, todoRoot: sharedRoot });
  const personKey = teamConfig.members.find(member => member.name === '远程守卫律师')!.personKey;
  await updateTeamTodoConfig({ currentOperatorPersonKey: personKey });
  const initial = await teamLogs(caseId);
  await teamLogs(caseId, { action: 'enable', scope: initial.status.scope });
  addCaseLog(caseId, {
    date: '2026-12-24', content: '远程模式绝不能发布的正文', operationId: 'remote-publish-guard', authorId: lawyer.id
  });
  const beforeFiles = filesUnder(sharedRoot);
  process.env.COLLAB_MODE = 'remote';
  assert.equal(await refreshTeamLogs(), false);
  let closeHooks = 0;
  monitorTeamLogs({ addHook: () => { closeHooks += 1; }, log: { warn: () => undefined } } as any);
  assert.equal(closeHooks, 0, 'remote watch 不得注册本地坚果云监听生命周期');
  assert.throws(() => queueChange(getDb(), 'any-log', 'create'), /中央协作模式禁止/);
  assert.deepEqual(filesUnder(sharedRoot), beforeFiles);
  assert.equal(filesUnder(sharedRoot).some(file => file.includes('remote-publish-guard')), false);
  assert.doesNotMatch(filesUnder(sharedRoot).map(file => fs.readFileSync(file, 'utf8')).join('\n'), /远程模式绝不能发布的正文/);
});


test('M0.1 旧远程入口行为冻结：缺少所见版本/操作号时拒绝且零外发；状态来源可核对', async () => {
  const { updateRemoteCaseLog } = await import('../modules/teamCollab/remoteTeamLogService.js');
  getDb().prepare('DELETE FROM remote_sync_state WHERE instance_key=?').run(remoteInstanceKey(config()));
  seedState(3, 4, 'm0-cursor');
  const beforeCount = httpRequests.length;
  await assert.rejects(
    () => updateRemoteCaseLog(caseId, 'log-any', {} as any),
    (error: { statusCode?: number; code?: string }) => error.statusCode === 400 && error.code === 'VERSION_REQUIRED'
  );
  assert.equal(httpRequests.length, beforeCount, '缺少版本与操作号的旧远程修改不得外发请求');
  await assert.rejects(
    () => updateRemoteCaseLog(caseId, 'log-any', { operationId: 'm0-op' } as any),
    (error: { statusCode?: number; code?: string }) => error.statusCode === 400 && error.code === 'VERSION_REQUIRED'
  );
  assert.equal(httpRequests.length, beforeCount, '缺少所见版本的旧远程修改不得外发请求');
});
