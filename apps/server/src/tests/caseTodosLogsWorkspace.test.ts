import test, { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DeepSeekHarness } from '@deepseek-ai/dsh-sdk-client';
import { approveWithReview, bootstrapTestWorkbenchSession } from './helpers/approvalSession.js';

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-todos-logs-'));
process.env.CASE_STORAGE_ROOT = path.join(sandbox, 'case-storage');
fs.mkdirSync(process.env.CASE_STORAGE_ROOT, { recursive: true });

const { runtimeConfig } = await import('../config.js');
const {
  closeDb,
  getDb,
  insertChatMessage,
  listChatMessages
} = await import('../db.js');
const { createNewCase, closeAllCaseWatchers } = await import('../caseManager.js');
const { createLawyer } = await import('../lawyerService.js');
const { createDeadline, listDeadlines } = await import('../workflowService.js');
const { listCaseLogs } = await import('../caseLogService.js');
const { listAgentApprovals } = await import('../agentApprovals.js');
const {
  __getDshHarnessPoolSizeForTests,
  __setDshHarnessFactoryForTests,
  buildTodosLogsPatchYaml,
  closeCaseRuntime,
  runAgentTurn
} = await import('../dshBridge.js');
const { createApp } = await import('../index.js');

const app = await createApp();
const UI_HEADERS = { 'Content-Type': 'application/json', 'X-Litigation-Workbench': '1', 'X-Litigation-Direct-User': '1' };
const UI_NO_BODY_HEADERS = { 'X-Litigation-Workbench': '1', 'X-Litigation-Direct-User': '1' };
const AGENT_HEADERS = { 'Content-Type': 'application/json', 'X-Litigation-Workbench': '1' };
const AGENT_NO_BODY_HEADERS = { 'X-Litigation-Workbench': '1' };

after(async () => {
  __setDshHarnessFactoryForTests(undefined);
  await app.close();
  await closeAllCaseWatchers();
  closeDb();
  fs.rmSync(sandbox, { recursive: true, force: true });
});

let caseAId = '';
let caseBId = '';
let lawyerId = '';

beforeEach(async () => {
  __setDshHarnessFactoryForTests(undefined);
  await closeAllCaseWatchers();
  closeDb();
  runtimeConfig.caseStorageRoot = fs.mkdtempSync(path.join(sandbox, 'fixture-'));
  fs.mkdirSync(runtimeConfig.caseStorageRoot, { recursive: true });
  getDb();
  const lawyer = createLawyer({ name: '居君', phone: '13800000000', title: '律师', isDefault: true });
  lawyerId = lawyer.id;
  const caseA = createNewCase({
    caseName: '甲方建设工程施工合同纠纷',
    caseNumber: '（2026）粤03民初1001号',
    court: '深圳中院',
    causeOfAction: '建设工程施工合同纠纷',
    stage: '一审',
    ourPosition: 'plaintiff',
    templateKey: 'civil_first',
    ourParties: [{ name: '甲方建设公司', aliases: [] }],
    opponentParties: [{ name: '乙方工程公司', aliases: [] }]
  });
  const caseB = createNewCase({
    caseName: '他案买卖合同纠纷',
    caseNumber: '（2026）粤03民初2002号',
    court: '福田法院',
    causeOfAction: '买卖合同纠纷',
    stage: '一审',
    ourPosition: 'defendant',
    templateKey: 'civil_first',
    ourParties: [{ name: '丙公司', aliases: [] }],
    opponentParties: [{ name: '丁公司', aliases: [] }]
  });
  caseAId = caseA.profile.caseId;
  caseBId = caseB.profile.caseId;
});

test('待办转日志：默认自动办结、仅记日志保留原待办、明确另记一条才新增日志', async () => {
  const dlPending = createDeadline({
    caseId: caseAId,
    eventType: '开庭',
    title: '一审第一次庭审',
    eventDate: '2026-12-10',
    eventTime: '09:30',
    place: '第三法庭',
    notes: '携带全部原件'
  });
  const dlKeep = createDeadline({
    caseId: caseAId,
    eventType: '举证',
    title: '提交补充证据',
    eventDate: '2026-12-12'
  });

  // 1) 默认自动办结
  const res1 = await app.inject({
    method: 'POST',
    url: `/api/cases/${caseAId}/deadlines/${dlPending.id}/to-log`,
    headers: UI_HEADERS,
    payload: {
      authorId: lawyerId, date: '2026-12-10',
      operationId: 'to-log-test-1', expectedUpdatedAt: dlPending.updatedAt
    }
  });
  assert.equal(res1.statusCode, 200);
  const body1 = res1.json();
  assert.equal(body1.completed, true);
  assert.equal(body1.deadline.status, 'done');
  assert.equal(body1.log.sourceDeadlineId, dlPending.id);
  assert.equal(body1.log.authorName, '居君');
  assert.match(body1.log.content, /一审第一次庭审/);
  assert.match(body1.log.content, /第三法庭/);

  // 2) 关闭自动办结，保留 pending 状态
  const res2 = await app.inject({
    method: 'POST',
    url: `/api/cases/${caseAId}/deadlines/${dlKeep.id}/to-log`,
    headers: UI_HEADERS,
    payload: {
      authorId: lawyerId, date: '2026-12-11', completeDeadline: false,
      content: '已整理部分证据清单草稿',
      operationId: 'to-log-test-2', expectedUpdatedAt: dlKeep.updatedAt
    }
  });
  assert.equal(res2.statusCode, 200);
  const body2 = res2.json();
  assert.equal(body2.completed, false);
  assert.equal(body2.deadline.status, 'pending');
  assert.equal(body2.log.content, '已整理部分证据清单草稿');

  // 3) 已办结待办仍可再次补充转为日志
  const res3 = await app.inject({
    method: 'POST',
    url: `/api/cases/${caseAId}/deadlines/${dlPending.id}/to-log`,
    headers: UI_HEADERS,
    payload: {
      authorId: lawyerId, date: '2026-12-10', content: '庭审后与承办法官沟通补交代理词',
      operationId: 'to-log-test-3', intent: 'new', expectedUpdatedAt: body1.deadline.updatedAt
    }
  });
  assert.equal(res3.statusCode, 200);
  assert.equal(listCaseLogs(caseAId).length, 3);
});

test('工作日志支持原地编辑，删除遵循 UI 直连 vs Agent 二次确认审批闸门', async () => {
  const createdRes = await app.inject({
    method: 'POST',
    url: `/api/cases/${caseAId}/logs`,
    headers: UI_HEADERS,
    payload: { date: '2026-12-07', content: '初版记录', operationId: 'op-log-1', authorId: lawyerId }
  });
  assert.equal(createdRes.statusCode, 200);
  const log = createdRes.json();

  // 原地编辑
  const patchRes = await app.inject({
    method: 'PATCH',
    url: `/api/cases/${caseAId}/logs/${log.id}`,
    headers: UI_HEADERS,
    payload: { date: '2026-12-08', content: '修订后工作记录', expectedRevision: 1, operationId: 'workspace-edit-1' }
  });
  assert.equal(patchRes.statusCode, 200);
  assert.equal(patchRes.json().log.date, '2026-12-08');
  assert.equal(patchRes.json().log.content, '修订后工作记录');

  // Agent 通道删除：必须挂起待审批（409 APPROVAL_REQUIRED）且暂不删除
  const agentDelRes = await app.inject({
    method: 'DELETE',
    url: `/api/cases/${caseAId}/logs/${log.id}`,
    headers: AGENT_HEADERS,
    payload: { expectedRevision: 2, operationId: 'workspace-agent-delete-1' }
  });
  assert.equal(agentDelRes.statusCode, 409, agentDelRes.body);
  const approvalId = agentDelRes.json().approvalId;
  assert.ok(approvalId);
  assert.equal(listCaseLogs(caseAId).length, 1);

  // 批准后删除生效
  const approveRes = await approveWithReview(app, approvalId, '居君');
  assert.equal(approveRes.statusCode, 200);
  assert.equal(listCaseLogs(caseAId).length, 0);
});

test('批量事务原子执行本案多项操作，并在混入他案 ID 时整批回滚返回 403 CASE_SCOPE_VIOLATION', async () => {
  const dlA = createDeadline({ caseId: caseAId, eventType: '开庭', title: '案A原待办', eventDate: '2026-12-15' });
  const dlB = createDeadline({ caseId: caseBId, eventType: '开庭', title: '案B保密待办', eventDate: '2026-12-20' });
  const logBRes = await app.inject({
    method: 'POST',
    url: `/api/cases/${caseBId}/logs`,
    headers: UI_HEADERS,
    payload: { date: '2026-12-07', content: '案B日志不应被跨案修改', operationId: 'op-b-1', authorId: lawyerId }
  });
  const logB = logBRes.json();

  // 1) 混入他案待办 ID 的批量请求：即使前面有合法的案A操作，也必须整批回滚！
  const badBatch = await app.inject({
    method: 'POST',
    url: `/api/cases/${caseAId}/todos-logs/batch`,
    headers: UI_HEADERS,
    payload: {
      defaultAuthorId: lawyerId,
      operations: [
        { op: 'create_deadline', eventType: '缴费', title: '不应该落库的案A新待办', eventDate: '2026-12-18' },
        { op: 'complete_deadline', deadlineId: dlB.id, result: '越权办结' }
      ]
    }
  });
  assert.equal(badBatch.statusCode, 403);
  assert.equal(badBatch.json().code, 'CASE_SCOPE_VIOLATION');
  assert.equal(listDeadlines(caseAId).length, 1, '事务回滚后案A不应留下新待办');
  assert.equal(listDeadlines(caseBId)[0].status, 'pending', '案B待办必须保持原状');

  // 2) 跨案转日志 / 改日志 / 删日志 / 批量删除预检均返回 403 且零审批单副作用
  const crossToLog = await app.inject({
    method: 'POST',
    url: `/api/cases/${caseAId}/deadlines/${dlB.id}/to-log`,
    headers: UI_HEADERS,
    payload: { authorId: lawyerId }
  });
  assert.equal(crossToLog.statusCode, 403);
  assert.equal(crossToLog.json().code, 'CASE_SCOPE_VIOLATION');

  const crossPatchLog = await app.inject({
    method: 'PATCH',
    url: `/api/cases/${caseAId}/logs/${logB.id}`,
    headers: UI_HEADERS,
    payload: { content: '越权篡改' }
  });
  assert.equal(crossPatchLog.statusCode, 403);

  const crossDelLog = await app.inject({
    method: 'DELETE',
    url: `/api/cases/${caseAId}/logs/${logB.id}`,
    headers: AGENT_NO_BODY_HEADERS
  });
  assert.equal(crossDelLog.statusCode, 403);

  const crossBatchDel = await app.inject({
    method: 'POST',
    url: `/api/cases/${caseAId}/todos-logs/delete`,
    headers: AGENT_HEADERS,
    payload: { deadlineIds: [dlA.id, dlB.id], logIds: [logB.id] }
  });
  assert.equal(crossBatchDel.statusCode, 403);
  assert.equal(crossBatchDel.json().code, 'CASE_SCOPE_VIOLATION');
  assert.equal(listAgentApprovals('pending').length, 0, '跨案删除拦截前不得创建任何审批单');

  // 3) 合法本案混合批量操作（创建待办 + 改期 + 新增日志 + 待办转日志）
  const dlC = createDeadline({ caseId: caseAId, eventType: '举证', title: '案A改期待办', eventDate: '2026-12-17' });
  const goodBatch = await app.inject({
    method: 'POST',
    url: `/api/cases/${caseAId}/todos-logs/batch`,
    headers: UI_HEADERS,
    payload: {
      defaultAuthorId: lawyerId,
      operations: [
        { op: 'create_deadline', eventType: '举证', title: '提交鉴定申请', eventDate: '2026-12-16' },
        { op: 'reschedule_deadline', deadlineId: dlC.id, eventDate: '2026-12-19', eventTime: '14:30', expectedUpdatedAt: dlC.updatedAt },
        { op: 'create_log', date: '2026-12-07', content: '与工程造价顾问核对工程量清单' },
        { op: 'convert_deadline_to_log', deadlineId: dlA.id, date: '2026-12-07', completeDeadline: true, expectedUpdatedAt: dlA.updatedAt }
      ]
    }
  });
  assert.equal(goodBatch.statusCode, 200);
  const body = goodBatch.json();
  assert.equal(body.applied.length, 4);
  assert.equal(body.deadlines.length, 3);
  assert.equal(body.logs.length, 2);
  const refreshedDlA = body.deadlines.find((item: { id: string }) => item.id === dlA.id);
  assert.equal(refreshedDlA.eventDate, '2026-12-15');
  assert.equal(refreshedDlA.status, 'done');
  const refreshedDlC = body.deadlines.find((item: { id: string }) => item.id === dlC.id);
  assert.equal(refreshedDlC.eventDate, '2026-12-19');

  // 4) Agent 发起本案批量删除：先挂起 409 并携带完整待删明细，批准后才删除
  const logAId = body.logs[0].id;
  const reqDel = await app.inject({
    method: 'POST',
    url: `/api/cases/${caseAId}/todos-logs/delete`,
    headers: AGENT_HEADERS,
    payload: { deadlineIds: [dlA.id], logIds: [logAId], reason: '测试清理已归档记录' }
  });
  assert.equal(reqDel.statusCode, 409, reqDel.body);
  const delBody = reqDel.json();
  assert.equal(delBody.code, 'APPROVAL_REQUIRED');
  assert.equal(delBody.items.length, 2);

  const approveBatch = await approveWithReview(app, delBody.approvalId, '居君');
  assert.equal(approveBatch.statusCode, 200);
  assert.equal(listDeadlines(caseAId).length, 2);
  assert.equal(listCaseLogs(caseAId).length, 1);
});

test('todos_logs 与 assistant 对话通道完全隔离，patch 禁用本地 shell/fs 并锁死本案', async () => {
  insertChatMessage({
    id: 'msg_asst_1',
    caseId: caseAId,
    channel: 'assistant',
    role: 'user',
    content: '主办案对话消息',
    createdAt: new Date().toISOString()
  });
  insertChatMessage({
    id: 'msg_tl_1',
    caseId: caseAId,
    channel: 'todos_logs',
    role: 'user',
    content: '待办与日志主控对话消息',
    createdAt: new Date().toISOString()
  });

  const asstRes = await app.inject({ method: 'GET', url: `/api/cases/${caseAId}/messages` });
  const tlRes = await app.inject({ method: 'GET', url: `/api/cases/${caseAId}/messages?channel=todos_logs` });
  assert.deepEqual(asstRes.json().messages.map((m: { content: string }) => m.content), ['主办案对话消息']);
  assert.deepEqual(tlRes.json().messages.map((m: { content: string }) => m.content), ['待办与日志主控对话消息']);

  // 清空 todos_logs 通道不影响 assistant 通道
  await app.inject({
    method: 'DELETE',
    url: `/api/cases/${caseAId}/messages?channel=todos_logs`,
    headers: UI_NO_BODY_HEADERS
  });
  assert.equal(listChatMessages(caseAId, 'todos_logs').length, 0);
  assert.equal(listChatMessages(caseAId, 'assistant').length, 1);

  const yaml = buildTodosLogsPatchYaml(caseAId, {
    provider: 'litigation-local',
    model: 'Qwen4-35B-A3B-uncensored-NVFP4',
    maxTokens: 65536,
    localRoute: {
      baseURL: 'http://127.0.0.1:8000/v1',
      api: 'openai-completions',
      input: ['text'],
      apiKeyEnv: 'LITIGATION_LOCAL_MODEL_API_KEY',
      contextWindow: 262144,
      maxTokens: 65536,
      reasoningEffort: 'low',
      qwenReasoning: true
    }
  });
  assert.match(yaml, /- id: persistent-bash\n\s+disabled: true/);
  assert.match(yaml, /- id: persistent-pwsh\n\s+disabled: true/);
  assert.match(yaml, /- id: tool-fs\n\s+disabled: true/);
  assert.match(yaml, /- id: tool-working-directory\n\s+disabled: true/);
  assert.match(yaml, /todos-logs-sessions/);
  assert.match(yaml, new RegExp(`LITIGATION_CASE_ID: "${caseAId}"`));

  // 验证 todos_logs 独立运行时与 closeCaseRuntime 清理
  const snapshot = { ...runtimeConfig };
  try {
    Object.assign(runtimeConfig, {
      allowCloudModels: true,
      agentEngine: 'dsh',
      chatProvider: 'openai-compatible',
      chatBaseUrl: 'http://127.0.0.1:8000/v1',
      chatApiKey: 'mock-key',
      chatModel: 'mock-model'
    });
    let capturedPrompt = '';
    __setDshHarnessFactoryForTests(() => ({
      start: async () => {},
      run: async (prompt: string) => {
        capturedPrompt = prompt;
        return { finalResponse: '已核对本案待办与日志，等待下一步指示。' };
      },
      close: async () => {},
      client: { request: async () => ({}) }
    }) as unknown as DeepSeekHarness);

    createDeadline({ caseId: caseAId, eventType: '开庭', title: '注入校验节点', eventDate: '2026-12-25' });
    const turn = await runAgentTurn({
      caseId: caseAId,
      channel: 'todos_logs',
      defaultAuthorId: lawyerId,
      requireDsh: true,
      dshStartupSettleMs: 0,
      userMessage: '总结本案当前待办',
      callbacks: {}
    });
    assert.equal(turn.engineUsed, 'dsh');
    assert.match(capturedPrompt, /注入校验节点/);
    assert.match(capturedPrompt, new RegExp(caseAId));
    assert.equal(__getDshHarnessPoolSizeForTests(), 1);
    await closeCaseRuntime(caseAId, '测试清理', { channel: 'todos_logs' });
    assert.equal(__getDshHarnessPoolSizeForTests(), 0);
  } finally {
    Object.assign(runtimeConfig, snapshot);
  }
});

test('todos_logs 对话不凭正文编号猜测审批关联，全局审批按明确记录核对', async () => {
  const dl = createDeadline({ caseId: caseAId, eventType: '开庭', title: '待内联确认删除的待办', eventDate: '2026-12-28' });
  const snapshot = { ...runtimeConfig };
  try {
    Object.assign(runtimeConfig, {
      allowCloudModels: true,
      agentEngine: 'dsh',
      chatProvider: 'openai-compatible',
      chatBaseUrl: 'http://127.0.0.1:8000/v1',
      chatApiKey: 'mock-key',
      chatModel: 'mock-model'
    });
    __setDshHarnessFactoryForTests(() => ({
      start: async () => {},
      run: async () => {
        // 模拟 MCP 工具调用 /api/cases/:caseId/todos-logs/delete（无 Direct-User 头）
        const delResp = await app.inject({
          method: 'POST',
          url: `/api/cases/${caseAId}/todos-logs/delete`,
          headers: AGENT_HEADERS,
          payload: { deadlineIds: [dl.id], reason: '用户要求删除冗余待办' }
        });
        const delJson = delResp.json();
        return { finalResponse: `已为您创建删除确认单（${delJson.approvalId}），请在下方点击确认删除。` };
      },
      close: async () => {},
      client: { request: async () => ({}) }
    }) as unknown as DeepSeekHarness);

    const chatRes = await app.inject({
      method: 'POST',
      url: `/api/cases/${caseAId}/chat`,
      headers: UI_HEADERS,
      payload: { message: '删掉那个开庭待办', channel: 'todos_logs', defaultAuthorId: lawyerId }
    });
    assert.equal(chatRes.statusCode, 200, chatRes.body);
    assert.match(chatRes.body, /event: done/);

    const tlMsgs = listChatMessages(caseAId, 'todos_logs');
    assert.equal(tlMsgs.length, 2);
    const assistantMsg = tlMsgs[1];
    assert.equal(assistantMsg.channel, 'todos_logs');
    assert.equal(assistantMsg.metadata?.pendingApprovals?.length || 0, 0, '正文提到审批号不构成结构化关联');
    const approval = listAgentApprovals('pending').find((item) => item.session_key === caseAId && item.tool === 'delete_case_todos_logs');
    assert.ok(approval, '全局审批中心仍可核对原审批');
    assert.equal(listDeadlines(caseAId).length, 1, '二次确认前不得删除');

    const approveRes = await approveWithReview(app, approval.id, '居君');
    assert.equal(approveRes.statusCode, 200);
    assert.equal(listDeadlines(caseAId).length, 0);
  } finally {
    await closeCaseRuntime(caseAId, '测试清理', { channel: 'todos_logs' });
    Object.assign(runtimeConfig, snapshot);
  }
});

test('批量删除静态头零执行，代理有号与无号申请分别稳定去重，冻结后任一变动整批拒绝', async () => {
  const dl = (title: string) => createDeadline({ caseId: caseAId, eventType: '其他', title, eventDate: '2026-12-28' });
  const a = dl('甲待办');
  const b = dl('乙待办');
  const log = (await app.inject({ method: 'POST', url: `/api/cases/${caseAId}/logs`, headers: UI_HEADERS,
    payload: { date: '2026-12-28', content: '模拟批量日志', operationId: 'fake-log-test', authorId: lawyerId } })).json();
  const url = `/api/cases/${caseAId}/todos-logs/delete`;
  const send = (headers: Record<string,string>, operationId?: string, reverse = false) =>
    app.inject({ method: 'POST', url, headers, payload: { deadlineIds: reverse ? [b.id, a.id] : [a.id,b.id], logIds: [log.id], operationId } });
  const denied = await send(UI_HEADERS);
  assert.equal(denied.statusCode, 403);
  assert.equal(denied.json().code, 'WORKBENCH_SESSION_REQUIRED');
  const session = await bootstrapTestWorkbenchSession(app);
  for (const op of [undefined, 'batch-op']) {
    const [one, two] = await Promise.all([send(AGENT_HEADERS, op), send(AGENT_HEADERS, op, true)]);
    assert.equal(one.json().code, 'APPROVAL_REQUIRED', one.body);
    assert.equal(two.json().approvalId, one.json().approvalId);
    assert.equal(listAgentApprovals('pending').length, op ? 2 : 1);
  }
  const id = listAgentApprovals('pending')[0].id;
  const details = (await app.inject({ url: '/api/agent-approvals/' + id, headers: session })).json();
  assert.equal(details.targets.length, 3);
  getDb().prepare("UPDATE deadlines SET updated_at='next' WHERE id=?").run(b.id);
  const result = await app.inject({ method: 'POST', url: '/api/agent-approvals/' + id + '/approve', headers: session,
    payload: { confirmed: true, targetDigest: details.targetDigest, confirmationToken: details.confirmationToken } });
  assert.equal(result.statusCode, 409);
  assert.equal(result.json().code, 'TARGET_CHANGED');
  assert.equal(listCaseLogs(caseAId).length, 1);
  assert.equal(listDeadlines(caseAId).length, 2);
});

test('人工逐项确认，同一庭期两行重叠目标只删一次，缺少一项确认整批不动', async () => {
  const ids = ['庭期甲','庭期乙'].map(title => createDeadline({ caseId: caseAId, title, eventType: '其他', eventDate: '2026-12-28', eventTime: '09:00' }));
  ids.forEach((item, i) => getDb().prepare('UPDATE deadlines SET event_type=? WHERE id=?').run(i ? '开 庭' : '开庭', item.id));
  const headers = { ...await bootstrapTestWorkbenchSession(app), 'x-litigation-direct-user': '1' };
  const targets = await Promise.all(ids.map(async item => {
    const p = (await app.inject({ method: 'POST', url: '/api/deadlines/' + item.id + '/delete-preview', headers, payload: { expectedUpdatedAt: item.updatedAt } })).json();
    assert.equal(p.targets.length, 2);
    return { deadlineId: item.id, expectedUpdatedAt: item.updatedAt, targetDigest: p.targetDigest, confirmationToken: p.confirmationToken };
  }));
  const remove = (count: number) => app.inject({ method: 'POST', url: `/api/cases/${caseAId}/todos-logs/delete`, headers,
    payload: { deadlineIds: ids.map(t => t.id), deadlineTargets: targets.slice(0, count), confirmed: true } });
  assert.equal((await remove(1)).json().code, 'CONFIRMATION_REQUIRED');
  assert.equal(getDb().prepare("SELECT COUNT(*) AS count FROM deadlines WHERE case_id=? AND deleted_at IS NULL").get(caseAId)?.count, 2);
  const ok = await remove(2);
  assert.equal(ok.statusCode, 200, ok.body);
  assert.deepEqual(ok.json().deletedDeadlineIds.sort(), ids.map(t => t.id).sort());
  assert.equal(listDeadlines(caseAId).length, 0);
});

test('代理批量删除同号异参拒绝，获准后同号及原载荷只回放已核实的 ID', async () => {
  const first = createDeadline({ caseId: caseAId, eventType: '其他', title: '第一项', eventDate: '2026-12-28' });
  const other = createDeadline({ caseId: caseAId, eventType: '其他', title: '保留', eventDate: '2026-12-29' });
  const post = (target = first) => app.inject({ method: 'POST', url: `/api/cases/${caseAId}/todos-logs/delete`, headers: AGENT_HEADERS,
    payload: { operationId: 'stable-batch', deadlineTargets: [{ deadlineId: target.id, expectedUpdatedAt: target.updatedAt }] } });
  const pending = await post();
  assert.equal(pending.json().code, 'APPROVAL_REQUIRED');
  assert.equal((await post(other)).json().code, 'OPERATION_CONFLICT');
  const approved = await approveWithReview(app, pending.json().approvalId);
  assert.equal(approved.statusCode, 200, approved.body);
  const replay = await post();
  assert.equal(replay.statusCode, 200, replay.body);
  assert.deepEqual(replay.json(), approved.json().result);
  assert.deepEqual(replay.json().deletedDeadlineIds, [first.id]);
  assert.deepEqual(listDeadlines(caseAId).map(d => d.id), [other.id]);
  assert.equal(listAgentApprovals().length, 1);
});

test('代理批量审批冻结后新增同庭期、缺失、跨案的目标均整批阻止', async () => {
  const db = getDb();
  for (const [i, change] of ['new','missing','moved'].entries()) {
    const create = (title: string) => createDeadline({ caseId: caseAId, eventType: '其他', title, eventDate: '2026-12-2' + i, eventTime: '10:00' });
    const a = create('受保护项'), b = create('另一项');
    db.prepare("UPDATE deadlines SET event_type='开 庭' WHERE id=?").run(b.id);
    const proposal = await app.inject({ method: 'POST', url: `/api/cases/${caseAId}/todos-logs/delete`, headers: AGENT_HEADERS,
      payload: { deadlineIds: [a.id, b.id] } });
    const headers = await bootstrapTestWorkbenchSession(app);
    const url = '/api/agent-approvals/' + proposal.json().approvalId;
    const card = (await app.inject({ url, headers })).json();
    assert.equal(card.canApprove, true);
    if (change === 'new') db.prepare("UPDATE deadlines SET event_type='开庭' WHERE id=?").run(create('新增同庭期').id);
    if (change === 'missing') db.prepare("UPDATE deadlines SET deleted_at='gone' WHERE id=?").run(b.id);
    if (change === 'moved') db.prepare('UPDATE deadlines SET case_id=? WHERE id=?').run(caseBId,b.id);
    const approve = await app.inject({ method: 'POST', url: url + '/approve', headers,
      payload: { confirmed: true, targetDigest: card.targetDigest, confirmationToken: card.confirmationToken } });
    assert.equal(approve.statusCode, 409);
    assert.equal(approve.json().code, 'TARGET_CHANGED');
    assert.equal(db.prepare('SELECT deleted_at FROM deadlines WHERE id=?').get(a.id)?.deleted_at, null);
  }
});

test('删除服务拒绝伪造或仅待审批的审批号，即使提供完整所见版本也不得删除', async () => {
  const { executeDeleteCaseTodosLogs } = await import('../caseTodosLogsBatchService.js');
  const d = createDeadline({ caseId: caseAId, eventType: '举证', title: '核对版本', eventDate: '2026-12-25' });
  const pending = await app.inject({
    method: 'POST', url: '/api/cases/' + caseAId + '/todos-logs/delete', headers: AGENT_HEADERS, payload: { deadlineIds: [d.id] }
  });
  assert.equal(pending.statusCode, 409);
  const args = JSON.parse(listAgentApprovals('pending')[0].args_json);
  for (const agentApprovalId of ['fake-approval', pending.json().approvalId]) {
    assert.throws(() => executeDeleteCaseTodosLogs({ ...args, agentApprovalId }), { code: 'CONFIRMATION_REQUIRED' });
    assert.equal(listDeadlines(caseAId).filter(item => item.id === d.id).length, 1);
  }
});
