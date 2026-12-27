import test, { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { removeTempDir } from './helpers/winCompat.js';

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'team-collab-routes-'));
process.env.CASE_STORAGE_ROOT = path.join(sandbox, 'initial-db');
process.env.TEAM_TODO_DATA_ROOT = path.join(sandbox, 'initial-private');
process.env.TEAM_COLLAB_DATA_ROOT = path.join(sandbox, 'initial-collab');
const { runtimeConfig } = await import('../config.js');
const { closeDb, getDb, saveCaseRow } = await import('../db.js');
const { bindCaseIdentity } = await import('../caseIdentity.js');
const { createLawyer } = await import('../lawyerService.js');
const { updateTeamTodoConfig } = await import('../teamTodoService.js');
const { teamLogs } = await import('../modules/teamCollab/logSync.js');
const { registerTeamCollabRoutes } = await import('../routes/teamCollab.js');
const app = Fastify();
registerTeamCollabRoutes(app);

let sequence = 0;
let shared = '';
let operatorPersonKey = '';
const headers = { 'x-litigation-direct-user': '1' };

beforeEach(async () => {
  closeDb();
  const root = path.join(sandbox, `fixture-${++sequence}`);
  runtimeConfig.caseStorageRoot = path.join(root, 'private-db');
  process.env.TEAM_TODO_DATA_ROOT = path.join(root, 'private-config');
  process.env.TEAM_COLLAB_DATA_ROOT = path.join(root, 'private-collab');
  shared = path.join(root, 'shared');
  fs.mkdirSync(path.join(shared, '甲'), { recursive: true });
  createLawyer({ name: '甲', phone: '', title: '律师', isDefault: true });
  await updateTeamTodoConfig({ workLogRoot: shared, todoRoot: shared });
  const config = await updateTeamTodoConfig({});
  operatorPersonKey = config.members.find(member => member.name === '甲')!.personKey;
  await updateTeamTodoConfig({ currentOperatorPersonKey: operatorPersonKey });
});

after(async () => {
  await app.close();
  closeDb();
  await removeTempDir(sandbox);
});

function addCase(caseId: string, portableCaseId: string) {
  const rootPath = path.join(sandbox, 'case-roots', caseId);
  fs.mkdirSync(rootPath, { recursive: true });
  saveCaseRow({ caseId, caseName: caseId, caseNumber: '（2026）合成1号', court: '', causeOfAction: '',
    stage: '一审', ourPosition: 'plaintiff', ourParties: [], opponentParties: [], thirdParties: [],
    templateKey: 'civil_first', autoArchiveThreshold: 0.85, updatedAt: '' }, rootPath, true);
  bindCaseIdentity(caseId, portableCaseId);
}

test('团队待办目录 EACCES 返回 503，而不是统一 400', async () => {
  fs.mkdirSync(path.join(shared, 'items'), { mode: 0o555 });
  fs.mkdirSync(path.join(shared, 'events'), { mode: 0o555 });
  fs.chmodSync(path.join(shared, 'items'), 0o555);
  fs.chmodSync(path.join(shared, 'events'), 0o555);
  try {
    const response = await app.inject({ method: 'POST', url: '/api/team-todos', payload: {
      content: '离线目录写入', recordedByPersonKey: operatorPersonKey,
      operationId: 'route-eacces', source: 'workbench'
    } });
    assert.equal(response.statusCode, 503, response.body);
  } finally {
    fs.chmodSync(path.join(shared, 'items'), 0o755);
    fs.chmodSync(path.join(shared, 'events'), 0o755);
  }
});

test('团队日志案件绑定冲突返回 409', async () => {
  addCase('route-case-a', 'route-public');
  addCase('route-case-b', 'route-other');
  const initial = await teamLogs('route-case-b');
  await teamLogs('route-case-b', { scope: initial.status.scope, action: 'enable' });
  getDb().exec('CREATE TABLE IF NOT EXISTS team_case_alias (portable TEXT PRIMARY KEY, local_id TEXT NOT NULL)');
  getDb().prepare('INSERT INTO team_case_alias(portable,local_id) VALUES(?,?)').run('route-public', 'route-case-b');
  const operationId = randomUUID();
  const memberUuid = randomUUID();
  getDb().prepare('INSERT INTO team_log_cache(scope,op,payload) VALUES(?,?,?)').run(initial.status.scope, operationId, JSON.stringify({
    version: 1, operationId, logId: randomUUID(), memberUuid, portableCaseId: 'route-public',
    caseName: '冲突共享案', caseNumber: '', author: '乙', date: '2026-12-01', createdAt: new Date().toISOString(),
    kind: 'create', parent: null, content: '冲突共享内容'
  }));
  const response = await app.inject({ method: 'POST', url: '/api/cases/route-case-b/team-logs', headers, payload: {
    scope: initial.status.scope, action: 'link', portableCaseId: 'route-public'
  } });
  assert.equal(response.statusCode, 409, response.body);
});

test('未识别异常保留 500，不再统一包装为 400', async () => {
  addCase('route-case-error', 'route-error-public');
  const initial = await teamLogs('route-case-error');
  await teamLogs('route-case-error', { scope: initial.status.scope, action: 'enable' });
  getDb().prepare('INSERT INTO team_log_cache(scope,op,payload) VALUES(?,?,?)').run(initial.status.scope, randomUUID(), '{broken cache');
  const response = await app.inject({ method: 'POST', url: '/api/cases/route-case-error/team-logs', headers, payload: {
    scope: initial.status.scope, action: 'sync'
  } });
  assert.equal(response.statusCode, 500, response.body);
});

test('N05 本机直连日志删除必须版本+原号+对象版本绑定的确认，缺一不可', async () => {
  const { registerAllAgentExecutors } = await import('../agentApprovalExecutors.js');
  registerAllAgentExecutors();
  addCase('route-log-delete', 'route-log-delete-public');
  const created = await app.inject({
    method: 'POST', url: '/api/cases/route-log-delete/logs', headers,
    payload: { date: '2026-12-24', content: '本机日志删除固定版本', operationId: 'route-log-create-1' }
  });
  assert.equal(created.statusCode, 200, created.body);
  const logId = created.json().id as string;
  const logRevision = created.json().revision;
  assert.equal(logRevision, 1, '创建日志应返回所见版本');
  const list = await app.inject({ method: 'GET', url: '/api/cases/route-log-delete/logs' });
  assert.equal(list.json().logs[0]?.revision, 1, '列表必须带所见版本');

  const oldClient = await app.inject({
    method: 'DELETE', url: `/api/cases/route-log-delete/logs/${logId}`, headers,
    payload: { operationId: 'route-log-delete-old' }
  });
  assert.equal(oldClient.statusCode, 426, oldClient.body);
  assert.equal(oldClient.json().code, 'VERSION_AND_OPERATION_REQUIRED');

  const noConfirm = await app.inject({
    method: 'DELETE', url: `/api/cases/route-log-delete/logs/${logId}`, headers,
    payload: { expectedRevision: 1, operationId: 'route-log-delete-no-confirm' }
  });
  assert.equal(noConfirm.statusCode, 403, noConfirm.body);
  assert.equal(noConfirm.json().code, 'CONFIRMATION_REQUIRED');

  // 其他版本的确认不得套用；版本变化前确认返回 409 REVISION_CONFLICT
  const confirmOther = await app.inject({
    method: 'POST', url: '/api/team-collab/confirmations', headers,
    payload: { operationId: 'route-log-delete-v2', reason: '旧版确认', userConfirmed: true, action: 'delete', targetIds: [logId], expectedRevisions: [2] }
  });
  assert.equal(confirmOther.statusCode, 409, confirmOther.body);
  assert.equal(confirmOther.json().code, 'REVISION_CONFLICT');

  const confirm = await app.inject({
    method: 'POST', url: '/api/team-collab/confirmations', headers,
    payload: { operationId: 'route-log-delete-1', reason: '本机二次确认', userConfirmed: true, action: 'delete', targetIds: [logId], expectedRevisions: [1] }
  });
  assert.equal(confirm.statusCode, 200, confirm.body);
  const confirmationId = confirm.json().confirmation.confirmationId as string;
  const direct = await app.inject({
    method: 'DELETE', url: `/api/cases/route-log-delete/logs/${logId}`, headers,
    payload: { expectedRevision: 1, operationId: 'route-log-delete-1', confirmationId, reason: '本机二次确认' }
  });
  assert.equal(direct.statusCode, 200, direct.body);
  assert.equal(direct.json().deleted, true);
});

test('R04 转日志未决意图按主体隔离、同号异参 409、跨窗可查且仅原主体可清理', async () => {
  addCase('route-pending-case', 'route-pending-public');
  const request = {
    date: '2026-12-24', content: '合成待办转日志', completeDeadline: true,
    authorId: null, expectedUpdatedAt: '2026-12-24T00:00:00.000Z', intent: 'default'
  };
  const saved = await app.inject({
    method: 'POST', url: '/api/team-collab/pending-intents', headers,
    payload: {
      operationId: 'route-pending-op-1', ownerKey: 'lawyer-a-id', scope: 'private',
      workspaceId: 'local', epoch: 0, caseId: 'route-pending-case',
      sourceKind: 'deadline', sourceId: 'dl-1', intent: 'default', request, state: 'processing'
    }
  });
  assert.equal(saved.statusCode, 200, saved.body);
  assert.equal(saved.json().intent.operationId, 'route-pending-op-1');
  const listA = await app.inject({
    method: 'GET', url: '/api/team-collab/pending-intents?ownerKey=lawyer-a-id&caseId=route-pending-case&sourceKind=deadline&sourceId=dl-1'
  });
  assert.equal(listA.json().intents.length, 1);
  const listB = await app.inject({
    method: 'GET', url: '/api/team-collab/pending-intents?ownerKey=lawyer-b-id&caseId=route-pending-case'
  });
  assert.equal(listB.json().intents.length, 0, '另一主体看不到他人未决');

  const conflict = await app.inject({
    method: 'POST', url: '/api/team-collab/pending-intents', headers,
    payload: {
      operationId: 'route-pending-op-1', ownerKey: 'lawyer-a-id', scope: 'private',
      workspaceId: 'local', epoch: 0, caseId: 'route-pending-case',
      sourceKind: 'deadline', sourceId: 'dl-1', intent: 'new', request: { ...request, content: '异参' }
    }
  });
  assert.equal(conflict.statusCode, 409, conflict.body);
  assert.equal(conflict.json().code, 'PENDING_OPERATION_CONFLICT');

  const updated = await app.inject({
    method: 'POST', url: '/api/team-collab/pending-intents', headers,
    payload: {
      operationId: 'route-pending-op-1', ownerKey: 'lawyer-a-id', scope: 'private',
      workspaceId: 'local', epoch: 0, caseId: 'route-pending-case',
      sourceKind: 'deadline', sourceId: 'dl-1', intent: 'default', request, state: 'unknown'
    }
  });
  assert.equal(updated.json().intent.state, 'unknown');

  const wrongClear = await app.inject({
    method: 'DELETE', url: '/api/team-collab/pending-intents/route-pending-op-1', headers: {},
    payload: { ownerKey: 'lawyer-b-id' }
  });
  assert.equal(wrongClear.statusCode, 404, wrongClear.body);
  assert.equal((await app.inject({ method: 'GET', url: '/api/team-collab/pending-intents?ownerKey=lawyer-a-id' })).json().intents.length, 1);
  const clear = await app.inject({
    method: 'DELETE', url: '/api/team-collab/pending-intents/route-pending-op-1', headers,
    payload: { ownerKey: 'lawyer-a-id' }
  });
  assert.equal(clear.statusCode, 200, clear.body);
  assert.equal((await app.inject({ method: 'GET', url: '/api/team-collab/pending-intents?ownerKey=lawyer-a-id' })).json().intents.length, 0);
});


test('M0.1 旧本机日志入口行为冻结：来源、授权、版本断言且零外发请求', async () => {
  addCase('route-m0-local', 'route-m0-local-portable');
  const originalFetch = globalThis.fetch;
  let externalFetchCount = 0;
  globalThis.fetch = (async () => {
    externalFetchCount += 1;
    throw new Error('旧本机入口不得外发网络请求');
  }) as typeof fetch;
  try {
    const created = await app.inject({
      method: 'POST', url: '/api/cases/route-m0-local/logs', headers,
      payload: { date: '2026-12-24', content: 'M0.1 本机合成正文', operationId: `m0-local-create-${randomUUID()}`, authorId: null }
    });
    assert.equal(created.statusCode, 200, created.body);
    const log = created.json();
    assert.equal(log.source, 'manual');
    assert.equal(log.revision, 1);
    assert.equal(log.caseId, 'route-m0-local');
    const list = await app.inject({ method: 'GET', url: '/api/cases/route-m0-local/logs' });
    assert.equal(list.statusCode, 200, list.body);
    assert.equal(list.json().logs[0].id, log.id);
    assert.equal(list.json().logs[0].revision, 1);
    const versions = await app.inject({ method: 'GET', url: `/api/cases/route-m0-local/logs/${log.id}/versions` });
    assert.equal(versions.statusCode, 200, versions.body);
    assert.equal(versions.json().scope, 'private');
    // 旧删除必须同时具备所见版本、操作号与一次性确认；仅有直连头不够。
    const deleteWithoutConfirm = await app.inject({
      method: 'DELETE', url: `/api/cases/route-m0-local/logs/${log.id}`, headers,
      payload: { operationId: `m0-delete-${randomUUID()}`, expectedRevision: 1 }
    });
    assert.ok([403, 409, 426].includes(deleteWithoutConfirm.statusCode), deleteWithoutConfirm.body);
    assert.equal(externalFetchCount, 0, '本机模式旧入口不得产生任何外发请求');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('v0.189 团队任务配置接口返回候选成员文件夹并校验排除列表 400', async () => {
  const initial = await app.inject({ method: 'GET', url: '/api/team-todos/config' });
  assert.equal(initial.statusCode, 200, initial.body);
  const body = initial.json();
  assert.deepEqual(body.excludedMemberFolders, []);
  assert.ok(Array.isArray(body.memberFolderCandidates));
  assert.ok(body.memberFolderCandidates.some((candidate: { name: string; excluded: boolean; available: boolean }) =>
    candidate.name === '甲' && candidate.excluded === false && candidate.available === true));
  assert.ok(!JSON.stringify(body.memberFolderCandidates).includes(shared), '候选文件夹不得返回绝对路径');

  const invalid = await app.inject({ method: 'PATCH', url: '/api/team-todos/config', payload: { excludedMemberFolders: ['../越界'] } });
  assert.equal(invalid.statusCode, 400, invalid.body);

  const updated = await app.inject({ method: 'PATCH', url: '/api/team-todos/config', payload: { excludedMemberFolders: ['甲'] } });
  assert.equal(updated.statusCode, 200, updated.body);
  const config = updated.json();
  assert.deepEqual(config.excludedMemberFolders, ['甲']);
  assert.ok(!config.members.some((member: { name: string }) => member.name === '甲'));
  assert.equal(config.memberFolderCandidates.find((candidate: { name: string }) => candidate.name === '甲')?.excluded, true);
  assert.equal(config.currentOperatorPersonKey, null, '排除当前操作人文件夹后清空当前操作人');
});
