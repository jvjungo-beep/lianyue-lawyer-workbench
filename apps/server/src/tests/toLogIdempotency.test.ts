/**
 * 改进项 04：待办转日志只记一次，日志与办结分别确认。
 * 覆盖 04-A（回包丢失后反复重试只增加一条日志、办结只执行一次）、
 * 04-B（两窗口默认转换只一条、同号异参拒绝、明确另记才新增不同作者保留）、
 * 04-C（本机同库全回滚、共享总控零写只提示人工核对、分步回执可回查）。
 */
import test, { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Fastify from 'fastify';
import { removeTempDir } from './helpers/winCompat.js';

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'to-log-idempotency-'));
process.env.CASE_STORAGE_ROOT = path.join(sandbox, 'storage');
process.env.COLLAB_MODE = 'local';

const { runtimeConfig } = await import('../config.js');
const { closeDb, getDb } = await import('../db.js');
const { createNewCase, closeAllCaseWatchers } = await import('../caseManager.js');
const { createLawyer } = await import('../lawyerService.js');
const { createDeadline, getDeadline } = await import('../workflowService.js');
const { convertDeadlineToLog, listCaseLogs } = await import('../caseLogService.js');
const { registerTeamCollabRoutes } = await import('../routes/teamCollab.js');

const app = Fastify();
registerTeamCollabRoutes(app);

let caseId = '';
let lawyerA = '';
let lawyerB = '';

beforeEach(async () => {
  await closeAllCaseWatchers();
  closeDb();
  runtimeConfig.caseStorageRoot = fs.mkdtempSync(path.join(sandbox, 'fixture-'));
  fs.mkdirSync(runtimeConfig.caseStorageRoot, { recursive: true });
  getDb();
  lawyerA = createLawyer({ name: '甲律师', phone: '', title: '律师', isDefault: true }).id;
  lawyerB = createLawyer({ name: '乙律师', phone: '', title: '律师', isDefault: false }).id;
  caseId = createNewCase({ caseName: '转日志合成案', caseNumber: '（2026）合成1001号', businessCategory: 'civil' }).profile.caseId;
});

after(async () => {
  await app.close();
  await closeAllCaseWatchers();
  closeDb();
  await removeTempDir(sandbox);
});

test('04-A 拦截回包后刷新、跨日并重复十次，只增加一个日志 ID 且办结只执行一次', () => {
  const deadline = createDeadline({ caseId, eventType: '开庭', title: '合成庭审', eventDate: '2026-12-26', eventTime: '09:30' });
  const input = {
    operationId: 'to-log-04a',
    expectedUpdatedAt: deadline.updatedAt,
    date: '2026-12-26',
    content: '合成庭审记录：核对证据原件。',
    authorId: lawyerA,
    completeDeadline: true
  };
  const first = convertDeadlineToLog(caseId, deadline.id, input);
  assert.equal(first.completed, true);
  assert.equal(first.steps?.log.state, 'committed');
  assert.equal(first.steps?.deadline.state, 'committed');
  const logId = first.log.id;
  const completedAt = first.deadline.completedAt;
  assert.ok(completedAt, '办结时间应写入一次');

  // 模拟回包丢失：重启数据库后再按原操作号重复十次。
  for (let i = 0; i < 10; i += 1) {
    closeDb();
    getDb();
    const replay = convertDeadlineToLog(caseId, deadline.id, input);
    assert.equal(replay.log.id, logId, '原号回放返回同一日志');
    assert.equal(replay.log.date, '2026-12-26');
    assert.equal(replay.log.content, input.content);
    assert.equal(replay.log.authorName, '甲律师');
    assert.equal(replay.completed, true);
    assert.equal(replay.deadline.completedAt, completedAt, '办结时间不得再次改写');
  }
  const logs = listCaseLogs(caseId).filter((log) => log.sourceDeadlineId === deadline.id);
  assert.equal(logs.length, 1, '只增加一个日志 ID');
  assert.equal(getDeadline(deadline.id)?.status, 'done');
});

test('04-B 两窗口默认转换只一条，同号异参拒绝，另记一条与不同作者合法新增均保留', () => {
  const deadline = createDeadline({ caseId, eventType: '举证', title: '补充证据', eventDate: '2026-12-26' });
  const base = {
    expectedUpdatedAt: deadline.updatedAt,
    date: '2026-12-26',
    authorId: lawyerA,
    completeDeadline: true
  };
  const first = convertDeadlineToLog(caseId, deadline.id, { ...base, operationId: 'win-1' });
  // 另一个窗口使用不同操作号提交同一次默认转换（相同正文）。
  const second = convertDeadlineToLog(caseId, deadline.id, { ...base, operationId: 'win-2' });
  assert.equal(second.log.id, first.log.id, '默认转换并发只记一条');
  assert.equal(listCaseLogs(caseId).length, 1);
  assert.equal(second.completed, true);

  // 同号异参：拒绝且零新增。
  assert.throws(
    () => convertDeadlineToLog(caseId, deadline.id, { ...base, operationId: 'win-1', content: '不同正文' }),
    (error: { statusCode?: number; code?: string }) => error.statusCode === 409
  );
  // 默认转换同作者但正文不同：提示改用「另记一条」，不得静默新增。
  assert.throws(
    () => convertDeadlineToLog(caseId, deadline.id, { ...base, operationId: 'win-3', content: '不同正文' }),
    (error: { statusCode?: number; code?: string }) => error.statusCode === 409 && error.code === 'TO_LOG_DEFAULT_EXISTS'
  );
  // 明确「另记一条」：新建独立日志，即使正文相同（使用当前所见版本）。
  const latestForExtra = getDeadline(deadline.id)!;
  const extra = convertDeadlineToLog(caseId, deadline.id, {
    ...base, expectedUpdatedAt: latestForExtra.updatedAt, operationId: 'win-4', content: first.log.content, intent: 'new'
  });
  assert.notEqual(extra.log.id, first.log.id);
  assert.equal(listCaseLogs(caseId).length, 2);

  // 不同作者默认转换合法保留为独立记录。
  const latestDeadline = getDeadline(deadline.id)!;
  const otherAuthor = convertDeadlineToLog(caseId, deadline.id, {
    expectedUpdatedAt: latestDeadline.updatedAt,
    date: '2026-12-26',
    authorId: lawyerB,
    completeDeadline: false,
    operationId: 'win-5'
  });
  assert.notEqual(otherAuthor.log.id, first.log.id);
  assert.equal(otherAuthor.log.authorName, '乙律师');
  assert.equal(listCaseLogs(caseId).length, 3);
});

test('04-C 本机同库失败全回滚、共享总控零写只提示核对、分步回执可回查', async () => {
  const deadline = createDeadline({ caseId, eventType: '保全', title: '续封申请', eventDate: '2026-12-26' });
  // 所见版本过期：本机同库事务整体回滚，不留下日志。
  assert.throws(
    () => convertDeadlineToLog(caseId, deadline.id, {
      operationId: 'stale-version',
      expectedUpdatedAt: '2000-01-01T00:00:00.000Z',
      date: '2026-12-26',
      content: '不应保存的日志',
      authorId: lawyerA,
      completeDeadline: true
    }),
    (error: { statusCode?: number }) => error.statusCode === 409
  );
  assert.equal(listCaseLogs(caseId).length, 0, '失败不得留下日志');
  assert.equal(getDeadline(deadline.id)?.status, 'pending');

  // 共享总控待办：绝不写入总控，只返回人工核对提示。
  const sharedDeadline = { ...deadline, id: 'shared-100', caseId };
  const sharedResult = convertDeadlineToLog(caseId, 'shared-100', {
    operationId: 'shared-1',
    expectedUpdatedAt: sharedDeadline.updatedAt,
    date: '2026-12-26',
    content: '共享总控转日志',
    authorId: lawyerA,
    completeDeadline: true
  }, sharedDeadline);
  assert.equal(sharedResult.completed, false);
  assert.equal(sharedResult.state, 'partial');
  assert.equal(sharedResult.steps?.log.state, 'committed');
  assert.equal(sharedResult.steps?.deadline.state, 'manual');
  assert.match(sharedResult.completionWarning || '', /总控|人工核对/);
  assert.equal(listCaseLogs(caseId).length, 1);
  assert.equal(getDeadline(deadline.id)?.status, 'pending', '原本机待办不被共享流程改动');

  // 仅记日志：办结标记为跳过，不提示办结失败，也不改原待办。
  const logOnly = convertDeadlineToLog(caseId, deadline.id, {
    operationId: 'log-only-1',
    expectedUpdatedAt: deadline.updatedAt,
    date: '2026-12-26',
    content: '仅记录沟通情况',
    authorId: lawyerA,
    completeDeadline: false
  });
  assert.equal(logOnly.completed, false);
  assert.equal(logOnly.steps?.deadline.state, 'skipped');
  assert.equal(logOnly.completionWarning, undefined);
  assert.equal(getDeadline(deadline.id)?.status, 'pending');

  // 分步回执：通过操作号回查能同时看到日志与办结两步。
  const lookup = await app.inject({
    method: 'GET',
    headers: { 'x-litigation-workbench': '1' },
    url: '/api/team-collab/operations/log-only-1'
  });
  assert.equal(lookup.statusCode, 200);
  const body = lookup.json();
  assert.equal(body.state, 'committed');
  assert.equal(body.steps.log.state, 'committed');
  assert.equal(body.steps.deadline.state, 'skipped');
  assert.equal(body.log.id, logOnly.log.id);
});


test('P0-04 已删除的默认转换日志不被静默复用；提供历史核对提示，另记一条可新建', async () => {
  const deadline = createDeadline({ caseId, eventType: '开庭', title: '已删除日志合成', eventDate: '2026-12-26' });
  const base = {
    expectedUpdatedAt: deadline.updatedAt,
    date: '2026-12-26',
    authorId: lawyerA,
    completeDeadline: true
  };
  const first = convertDeadlineToLog(caseId, deadline.id, { ...base, operationId: 'deleted-log-1' });
  getDb().prepare('UPDATE case_logs SET local_deleted_revision=1 WHERE id=?').run(first.log.id);
  const afterDelete = getDeadline(deadline.id)!;
  assert.throws(
    () => convertDeadlineToLog(caseId, deadline.id, { ...base, expectedUpdatedAt: afterDelete.updatedAt, operationId: 'deleted-log-2' }),
    (error: { statusCode?: number; code?: string }) => error.statusCode === 409 && error.code === 'TO_LOG_DELETED_EXISTS'
  );
  const extra = convertDeadlineToLog(caseId, deadline.id, {
    ...base, expectedUpdatedAt: afterDelete.updatedAt, content: '另记一条新工作', operationId: 'deleted-log-3', intent: 'new'
  });
  assert.notEqual(extra.log.id, first.log.id);
});

test('P0-05 转日志父操作回执按索引精确查询并按主体/模式隔离', async () => {
  const deadline = createDeadline({ caseId, eventType: '举证', title: '回执隔离合成', eventDate: '2026-12-26' });
  convertDeadlineToLog(caseId, deadline.id, {
    operationId: 'auth-op-1', expectedUpdatedAt: deadline.updatedAt,
    date: '2026-12-26', content: '回执隔离日志', authorId: lawyerA, completeDeadline: true
  });
  const row = getDb().prepare(`SELECT case_id, deadline_id, author_id, intent, workspace_key, owner_key
    FROM collab_cross_system_operations WHERE batch_operation_id=?`).get('auth-op-1') as Record<string, unknown>;
  assert.equal(row.case_id, caseId);
  assert.equal(row.deadline_id, deadline.id);
  assert.equal(row.author_id, lawyerA);
  assert.equal(row.intent, 'default');
  assert.equal(row.workspace_key, 'local');
  assert.equal(row.owner_key, `local:${lawyerA}`);
  // 本地模式可回查；伪造远端归属的记录不得返回业务内容。
  const ok = await app.inject({ method: 'GET', headers: { 'x-litigation-workbench': '1' }, url: '/api/team-collab/operations/auth-op-1' });
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.json().steps.log.state, 'committed');
  getDb().prepare('UPDATE collab_cross_system_operations SET owner_key=? WHERE batch_operation_id=?').run('remote:other-workspace:other-member', 'auth-op-1');
  const denied = await app.inject({ method: 'GET', headers: { 'x-litigation-workbench': '1' }, url: '/api/team-collab/operations/auth-op-1' });
  assert.equal(denied.statusCode, 200);
  assert.equal(denied.json().state, 'not_found');
  assert.equal(denied.json().log, undefined);
  assert.equal(denied.json().steps, undefined);
});
