import { bootstrapTestWorkbenchSession } from './helpers/approvalSession.js';
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-approval-targets-')));
process.env.CASE_STORAGE_ROOT = root;
const { createNewCase, closeAllCaseWatchers, caseEvents, computeSha256 } = await import('../caseManager.js');
const { closeDb, ensureWorkbenchUxSchema, getDb, getDocument, upsertDocument } = await import('../db.js');
const { createDeadline, getDeadline } = await import('../workflowService.js');
const { freezeApprovalTargets, getApprovalTargetReview, claimApprovalTargetExecution, completeApprovalTargetExecution } = await import('../modules/system/approvalTargets.js');
const { withAgentApproval, approveAgentApproval, registerAgentExecutor, listAgentApprovals } = await import('../agentApprovals.js');
const { createApp } = await import('../index.js');
const app = await createApp();
getDb();
ensureWorkbenchUxSchema();
after(async () => { await app.close(); await closeAllCaseWatchers(); closeDb(); fs.rmSync(root, { recursive: true, force: true }); });

test('审批快照逐项展示对象，凭证只能占用一次，已批无结果不得补执行', async () => {
  const caseId = createNewCase({ caseName: '审批目标隔离案' }).profile.caseId;
  const deadline = createDeadline({ caseId, eventType: '其他', title: '同名节点', eventDate: '2026-12-29' });
  const approvalId = 'appr-target-1';
  getDb().prepare(`INSERT INTO agent_approvals(id,fingerprint,tool,session_kind,session_key,args_json,risk,status,created_at)
    VALUES (?,?,?,?,?,?, 'high','pending',?)`).run(approvalId, 'fp1', 'delete_deadline', 'mcp', caseId, JSON.stringify({ deadlineId: deadline.id, expectedUpdatedAt: deadline.updatedAt }), new Date().toISOString());
  freezeApprovalTargets(approvalId, 'delete_deadline', caseId, { deadlineId: deadline.id, expectedUpdatedAt: deadline.updatedAt });
  const review = getApprovalTargetReview(approvalId, 'scope-a');
  assert.equal(review.canApprove, true);
  assert.equal(review.targets[0].caseName, '审批目标隔离案');
  assert.equal(review.targets[0].title, '同名节点');
  const claimed = claimApprovalTargetExecution(approvalId, 'scope-a', review.targetDigest, review.confirmationToken!);
  assert.equal(claimed.executionState, 'executing');
  assert.throws(() => claimApprovalTargetExecution(approvalId, 'scope-a', review.targetDigest, review.confirmationToken!), (error: any) => error.statusCode === 409);
  completeApprovalTargetExecution(approvalId, 'committed');
  getDb().prepare("UPDATE agent_approvals SET status='approved',result_json=NULL WHERE id=?").run(approvalId);
  await assert.rejects(() => approveAgentApproval(approvalId, '律师'), /结果待核实/);
});

test('同名目标版本变化后禁止批准且零执行', () => {
  const caseId = createNewCase({ caseName: '版本变化案' }).profile.caseId;
  const deadline = createDeadline({ caseId, eventType: '其他', title: '原节点', eventDate: '2026-12-29' });
  const approvalId = 'appr-target-2';
  getDb().prepare(`INSERT INTO agent_approvals(id,fingerprint,tool,session_kind,session_key,args_json,risk,status,created_at)
    VALUES (?,?,?,?,?,?, 'high','pending',?)`).run(approvalId, 'fp2', 'delete_deadline', 'mcp', caseId, JSON.stringify({ deadlineId: deadline.id, expectedUpdatedAt: deadline.updatedAt }), new Date().toISOString());
  freezeApprovalTargets(approvalId, 'delete_deadline', caseId, { deadlineId: deadline.id, expectedUpdatedAt: deadline.updatedAt });
  getDb().prepare('UPDATE deadlines SET title=?,updated_at=? WHERE id=?').run('已改名', 'v2', deadline.id);
  const review = getApprovalTargetReview(approvalId, 'scope-a');
  assert.equal(review.canApprove, false);
  assert.equal(review.confirmationToken, undefined);
});

const agent = { 'x-litigation-workbench': '1' };
async function openReview(id: string) {
  const headers = await bootstrapTestWorkbenchSession(app);
  const url = '/api/agent-approvals/' + id;
  const view = async () => (await app.inject({ url, headers })).json();
  const review = await view();
  const approve = (r = review) => app.inject({ method: 'POST', url: url + '/approve', headers,
    payload: { confirmed: true, targetDigest: r.targetDigest, confirmationToken: r.confirmationToken } });
  const reject = () => app.inject({ method: 'POST', url: url + '/reject', headers, payload: { reason: '人工保留' } });
  return { view, review, approve, reject, headers };
}
async function proposeDeadline() {
  const caseId = createNewCase({ caseName: '审批 ' + crypto.randomUUID() }).profile.caseId;
  const d = createDeadline({ caseId, title: '核对庭期', eventType: '开庭', eventTime: '09:00', eventDate: '2026-12-30' });
  const request = { method: 'DELETE' as const, url: '/api/deadlines/' + d.id, payload: { expectedUpdatedAt: d.updatedAt } };
  const direct = await app.inject({ ...request, headers: { ...agent, 'x-litigation-direct-user': '1' } });
  assert.equal(direct.statusCode, 403);
  assert.equal(direct.json().code, 'WORKBENCH_SESSION_REQUIRED');
  const send = () => app.inject({ ...request, headers: agent });
  const pending = await send();
  assert.equal(pending.statusCode, 409);
  assert.equal(pending.json().code, 'APPROVAL_REQUIRED');
  return { d, send, id: pending.json().approvalId as string };
}

test('同庭期规范化展开，新增第三条后批准整单阻止，静态头不可直接删除或批准', async () => {
  const caseId = createNewCase({ caseName: '同庭期回归案' }).profile.caseId;
  const create = (title: string) => {
    const d = createDeadline({ caseId, title, eventType: '其他', eventTime: '09:00', eventDate: '2026-12-30' });
    getDb().prepare('UPDATE deadlines SET event_type=? WHERE id=?').run(title, d.id);
    return d;
  };
  const d = create('开 庭');
  const second = create('开庭');
  const url = '/api/deadlines/' + d.id;
  const payload = { expectedUpdatedAt: d.updatedAt };
  const pending = await app.inject({ method: 'DELETE', url, headers: agent, payload });
  const { headers, review, approve } = await openReview(pending.json().approvalId);
  const preview = await app.inject({ method: 'POST', url: url + '/delete-preview', headers, payload });
  assert.deepEqual(review.targets.map((t: any) => t.id), [d.id, second.id]);
  assert.deepEqual(preview.json().targets.map((t: any) => t.id), [d.id, second.id]);
  const third = create('开·庭');
  const result = await approve();
  assert.equal(result.statusCode, 409);
  assert.equal(result.json().code, 'TARGET_CHANGED');
  assert.ok([d, second, third].every(t => getDeadline(t.id)));
});

test('审批列表只限本人，批准并发与通知抛错均不会重跑或改写已提交回执', async () => {
  assert.equal((await app.inject({ url: '/api/agent-approvals?status=pending', headers: agent })).statusCode, 403);
  const { id, d, send } = await proposeDeadline();
  const { approve, view, review } = await openReview(id);
  const other = await view();
  let calls = 0;
  const notify = () => { calls++; throw new Error('通知替身拒绝'); };
  caseEvents.on('case_update', notify);
  try {
    const responses = await Promise.all([approve(review), approve(other)]);
    assert.deepEqual(responses.map(r => r.statusCode).sort(), [200,409]);
    assert.equal(responses.find(r => r.statusCode === 200)!.json().executionState, 'committed');
    assert.equal(getDb().prepare('SELECT execution_state FROM ux_approval_targets WHERE approval_id=?').get(id)?.execution_state, 'committed');
    assert.equal(calls, 1);
    assert.equal(getDeadline(d.id), null);
    assert.equal((await send()).statusCode, 200);
    assert.equal(calls, 1);
    getDb().prepare('UPDATE agent_approvals SET result_json=NULL WHERE id=?').run(id);
    await assert.rejects(approveAgentApproval(id, '律师'), { code: 'APPROVAL_RESULT_UNKNOWN', statusCode: 409 });
    assert.equal((await send()).json().code, 'APPROVAL_RESULT_UNKNOWN');
    assert.equal((await send()).statusCode, 409);
  } finally { caseEvents.off('case_update', notify); }
});

test('拒绝和批准互斥，旧单、改动快照和异主体令牌不能执行', async () => {
  const { id, d } = await proposeDeadline();
  const { review, reject, approve, headers } = await openReview(id);
  const stolen = await app.inject({ method: 'POST', url: '/api/agent-approvals/' + id + '/approve',
    headers: { ...headers, 'x-litigation-work-author': 'other' },
    payload: { ...review, confirmed: true } });
  assert.equal(stolen.statusCode, 409);
  const result = await Promise.all([reject(), approve()]);
  assert.equal(result.filter(r => r.statusCode === 200).length, 1);
  const state = getDb().prepare('SELECT execution_state FROM ux_approval_targets WHERE approval_id=?').get(id)?.execution_state;
  assert.equal(state, result[0].statusCode === 200 ? 'blocked' : 'committed');
  assert.equal(!!getDeadline(d.id), state === 'blocked');
  const old = await proposeDeadline();
  const oldCard = await openReview(old.id);
  getDb().prepare("UPDATE ux_approval_targets SET snapshot_json='{}' WHERE approval_id=?").run(old.id);
  assert.equal((await oldCard.view()).canApprove, false);
  getDb().prepare("DELETE FROM ux_approval_targets WHERE approval_id=?").run(old.id);
  assert.equal((await oldCard.approve()).statusCode, 409);
  assert.equal((await oldCard.reject()).statusCode, 200);
  assert.ok(getDeadline(old.d.id));
});

test('同名异案文件按案与磁盘 SHA 区分，替换、失踪均零删除，审批投影不含私有参数', async () => {
  const make = (name: string) => {
    const { profile, rootPath } = createNewCase({ caseName: name });
    const fileName = '送达回证.txt';
    const file = path.join(rootPath, fileName);
    fs.writeFileSync(file, '原稿');
    const now = new Date().toISOString();
    const id = 'doc_' + crypto.randomUUID().slice(0, 8);
    upsertDocument({ id, caseId: profile.caseId, folderPath: '', fileName, relPath: fileName, originalFileName: fileName,
      sizeBytes: fs.statSync(file).size, sha256: computeSha256(fs.readFileSync(file)), ext: '.txt', mimeType: 'text/plain', pageCount: 1,
      parseStatus: 'ready', createdAt: now, updatedAt: now, isArchived: true, needsReview: false });
    return { id, file, rootPath };
  };
  const a = make('甲案'), b = make('乙案');
  for (const [item, title] of [[a,'甲案'],[b,'乙案']] as const) {
    const pending = await app.inject({ method: 'DELETE', url: '/api/documents/' + item.id, headers: agent });
    const card = await openReview(pending.json().approvalId);
    assert.equal(card.review.targets[0].caseName, title);
    assert.equal(card.review.canApprove, true);
    assert.equal(JSON.stringify(card.review).includes(item.rootPath), false);
    if (item === a) fs.writeFileSync(item.file, '新稿');
    else fs.unlinkSync(item.file);
    assert.equal((await card.approve()).statusCode, 409);
    assert.ok(getDocument(item.id));
    assert.equal((await card.view()).canApprove, false);
  }
  assert.equal(fs.readFileSync(a.file, 'utf8'), '新稿');

  const moved = make('原件被同内容副本替换');
  const proposed = await app.inject({ method: 'DELETE', url: '/api/documents/' + moved.id, headers: agent });
  const original = await openReview(proposed.json().approvalId);
  fs.renameSync(moved.file, moved.file + '.old');
  fs.copyFileSync(moved.file + '.old', moved.file);
  assert.equal((await original.approve()).statusCode, 409);
  assert.ok(getDocument(moved.id));
  assert.equal(fs.readFileSync(moved.file, 'utf8'), '原稿');

  const kept = make('文件移至本案回收站');
  const request = await app.inject({ method: 'DELETE', url: '/api/documents/' + kept.id, headers: agent });
  const card = await openReview(request.json().approvalId);
  assert.equal((await card.approve()).statusCode, 200);
  assert.equal(getDocument(kept.id), null);
  assert.equal(fs.existsSync(kept.file), false);
  const trash = path.join(kept.rootPath, '.litigation_index/trash');
  assert.deepEqual(fs.readdirSync(trash), [kept.id + '_送达回证.txt']);
  assert.equal(fs.readFileSync(path.join(trash, kept.id + '_送达回证.txt'), 'utf8'), '原稿');
  assert.equal((await card.approve()).statusCode, 409);
  assert.equal(fs.readdirSync(trash).length, 1);
});

test('并发同指纹只建一单，无法解析的工具不签发凭证，详情和列表不泄露会话与原参数', async () => {
  const args = { tool: 'delete_unknown', sessionKind: 'wechat' as const, sessionKey: 'private-sender-id',
    args: { targetPath: root, message: '模拟私有原文' }, precheck: async () => { await Promise.resolve(); } };
  const replies = await Promise.allSettled([withAgentApproval(args), withAgentApproval(args)]);
  const [first, second] = replies.map(r => r.status === 'rejected' ? r.reason : null);
  assert.equal(first.code, 'APPROVAL_REQUIRED');
  assert.equal(first.approvalId, second.approvalId);
  assert.equal(listAgentApprovals().filter(row => row.tool === args.tool).length, 1);
  const { headers, review } = await openReview(first.approvalId);
  assert.equal(review.canApprove, false);
  assert.equal(review.confirmationToken, undefined);
  const listed = await app.inject({ url: '/api/agent-approvals', headers });
  for (const secret of [root, args.sessionKey, args.args.message]) {
    assert.ok(!listed.body.includes(secret));
    assert.ok(!JSON.stringify(review).includes(secret));
  }
});

test('待归口日志显示作者与日期，旧批次内容变化或已归口均不能执行', async () => {
  const db = getDb();
  const secret = '甲'.repeat(200);
  db.prepare(`INSERT INTO daily_case_log_batches (id,operation_id,log_date,original_text,mode,author_name,created_at)
    VALUES ('daily-review','op-daily','2026-12-29',?,'manual','合成作者','today')`).run(secret);
  const add = db.prepare(`INSERT INTO daily_case_log_items (id,batch_id,position,content,candidates_json)
    VALUES (?,'daily-review',?,?,'[]')`);
  for (const [index, id] of ['daily-a','daily-b','daily-c'].entries()) {
    add.run(id, index, '核实记录' + secret);
    const url = '/api/case-logs/daily/daily-review/items/' + id;
    const staticOnly = await app.inject({ method: 'DELETE', url, headers: { ...agent, 'x-litigation-direct-user': '1' } });
    assert.equal(staticOnly.statusCode, 403);
    const request = await app.inject({ method: 'DELETE', url, headers: agent });
    assert.equal(request.json().code, 'APPROVAL_REQUIRED');
    const card = await openReview(request.json().approvalId);
    assert.equal(card.review.canApprove, true);
    assert.equal(card.review.targets[0].date, '2026-12-29');
    assert.match(card.review.targets[0].impact, /合成作者/);
    assert.ok(!JSON.stringify(card.review).includes(secret));
    if (index === 0) db.prepare("UPDATE daily_case_log_items SET content='已改稿' WHERE id=?").run(id);
    if (index === 1) db.prepare(`INSERT INTO case_logs(id,case_name,log_date,content,source,daily_item_id,created_at)
      VALUES ('assigned','已归口案','2026-12-29','已分配','daily',?,'today')`).run(id);
    const result = await card.approve();
    assert.equal(result.statusCode, index === 2 ? 200 : 409, result.body);
    assert.equal(!!db.prepare('SELECT id FROM daily_case_log_items WHERE id=?').get(id), index !== 2);
  }
});

test('受限审批在列表、详情、决定和任务概览按同一分区隔离', async () => {
  const { id, d } = await proposeDeadline();
  const { headers, review, approve } = await openReview(id);
  const { privateScopeForRequest } = await import('../modules/system/privateScope.js');
  const scope = privateScopeForRequest({ headers })!;
  const db = getDb();
  db.prepare(`INSERT INTO ux_task_context(task_id,scope_id,case_id,channel,request_hash,phase)
    VALUES ('restricted',?,?,'assistant','hash','done')`).run(scope.scopeId, d.caseId);
  db.prepare("INSERT INTO ux_task_approvals VALUES('restricted',?)").run(id);
  const other = { ...headers, 'x-litigation-work-author': 'other' };
  for (const auth of [headers, other]) {
    const allowed = auth === headers;
    const list = await app.inject({ url: '/api/agent-approvals?status=pending', headers: auth });
    const overview = await app.inject({ url: '/api/tasks/overview?bucket=pendingApprovals', headers: auth });
    assert.equal(overview.statusCode, 200, overview.body);
    assert.equal(overview.json().counts.pendingApprovals, list.json().pendingCount);
    assert.equal(list.json().approvals.some((item: any) => item.id === id), allowed);
    assert.equal(overview.json().approvals.some((item: any) => item.approvalId === id), allowed);
  }
  const url = '/api/agent-approvals/' + id;
  assert.equal((await app.inject({ url, headers: other })).statusCode, 404);
  for (const action of ['approve', 'reject']) {
    const denied = await app.inject({ method: 'POST', url: url + '/' + action, headers: other,
      payload: { confirmed: true, targetDigest: review.targetDigest, confirmationToken: review.confirmationToken } });
    assert.equal(denied.statusCode, 404);
  }
  assert.ok(getDeadline(d.id));
  assert.equal((await approve()).statusCode, 200);
});

test('过期核对凭证零副作用，重新核对后方可执行', async t => {
  const { id, d } = await proposeDeadline();
  const card = await openReview(id);
  const now = Date.now();
  const clock = t.mock.method(Date, 'now', () => now + 121_000);
  const expired = await card.approve();
  assert.equal(expired.statusCode, 409);
  assert.equal(expired.json().code, 'APPROVAL_EXPIRED');
  assert.ok(getDeadline(d.id));
  clock.mock.restore();
  assert.equal((await card.approve(await card.view())).statusCode, 200);
});
