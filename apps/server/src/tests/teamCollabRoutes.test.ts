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

test('本机直连日志删除一次二次确认即可（无需一次性确认令牌），非直连仍进入审批', async () => {
  const { registerAllAgentExecutors } = await import('../agentApprovalExecutors.js');
  registerAllAgentExecutors();
  addCase('route-log-delete', 'route-log-delete-public');
  const created = await app.inject({
    method: 'POST', url: '/api/cases/route-log-delete/logs', headers,
    payload: { date: '2026-12-24', content: '本机日志直删', operationId: 'route-log-create-1' }
  });
  assert.equal(created.statusCode, 200, created.body);
  const logId = created.json().id as string;
  const direct = await app.inject({
    method: 'DELETE', url: `/api/cases/route-log-delete/logs/${logId}`, headers,
    payload: { operationId: 'route-log-delete-1' }
  });
  assert.equal(direct.statusCode, 200, direct.body);
  assert.equal(direct.json().deleted, true);

  const createdSecond = await app.inject({
    method: 'POST', url: '/api/cases/route-log-delete/logs', headers,
    payload: { date: '2026-12-24', content: '非直连审批', operationId: 'route-log-create-2' }
  });
  assert.equal(createdSecond.statusCode, 200, createdSecond.body);
  const agentApp = Fastify();
  agentApp.setErrorHandler((error, _request, reply) => {
    const detail = error as Error & { statusCode?: number; code?: string; approvalId?: string; risk?: string };
    const status = detail.code === 'APPROVAL_REQUIRED' ? 409 : (detail.statusCode || 500);
    return reply.code(status).send({
      error: detail.message,
      ...(detail.code ? { code: detail.code } : {}),
      ...(detail.approvalId ? { approvalId: detail.approvalId } : {}),
      ...(detail.risk ? { risk: detail.risk } : {})
    });
  });
  registerTeamCollabRoutes(agentApp);
  try {
    const agentDelete = await agentApp.inject({
      method: 'DELETE', url: `/api/cases/route-log-delete/logs/${createdSecond.json().id}`, headers: {},
      payload: { operationId: 'route-log-delete-2' }
    });
    assert.equal(agentDelete.statusCode, 409, agentDelete.body);
    assert.equal(agentDelete.json().code, 'APPROVAL_REQUIRED');
  } finally {
    await agentApp.close();
  }
});
