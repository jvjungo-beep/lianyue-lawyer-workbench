import test, { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { approveWithReview, bootstrapTestWorkbenchSession } from './helpers/approvalSession.js';

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-agent-approvals-'));
process.env.CASE_STORAGE_ROOT = path.join(sandbox, 'case-storage');
fs.mkdirSync(process.env.CASE_STORAGE_ROOT, { recursive: true });

const { closeDb, getDb } = await import('../db.js');
const {
  AgentApprovalError,
  approveAgentApproval,
  countPendingAgentApprovals,
  listAgentApprovals,
  registerAgentExecutor,
  rejectAgentApproval,
  withAgentApproval
} = await import('../agentApprovals.js');
const { registerAllAgentExecutors } = await import('../agentApprovalExecutors.js');
const { createApp } = await import('../index.js');
const { createNewCase, closeAllCaseWatchers } = await import('../caseManager.js');

const app = await createApp();
after(async () => {
  await app.close();
  await closeAllCaseWatchers();
  closeDb();
  fs.rmSync(sandbox, { recursive: true, force: true });
});

let counter = 0;

beforeEach(() => {
  closeDb();
  process.env.CASE_STORAGE_ROOT = fs.mkdtempSync(path.join(sandbox, 'fixture-'));
  counter = 0;
  registerAgentExecutor('test_high_action', (args: { note?: string }) => {
    counter += 1;
    return { executed: true, note: args.note || '', count: counter };
  });
  registerAgentExecutor('test_medium_action', () => {
    counter += 1;
    return { executed: true };
  });
});

test('高危操作批准前只建单不执行，批准后执行且全链路幂等', async () => {
  const { createDeadline } = await import('../workflowService.js');
  const { getApprovalTargetReview } = await import('../modules/system/approvalTargets.js');
  const caseId = createNewCase({ caseName: '审批幂等测试' }).profile.caseId;
  const target = createDeadline({ caseId, eventType: '其他', title: '幂等测试', eventDate: '2026-12-30' });
  registerAgentExecutor('delete_deadline', (args: { note: string }) => ({ executed: true, note: args.note, count: ++counter }));
  const call = { tool: 'delete_deadline', risk: 'high' as const, sessionKind: 'mcp' as const, sessionKey: caseId,
    args: { note: '第一次', deadlineId: target.id, expectedUpdatedAt: target.updatedAt } };
  // 首次：创建 pending，不执行
  await assert.rejects(withAgentApproval(call), (err: unknown) => {
    assert.ok(err instanceof AgentApprovalError);
    assert.equal(err.code, 'APPROVAL_REQUIRED');
    assert.ok(err.approvalId);
    return true;
  });
  assert.equal(counter, 0);
  assert.equal(countPendingAgentApprovals(), 1);
  const [pending] = listAgentApprovals('pending');
  assert.equal(pending.tool, 'delete_deadline');

  // 同指纹重复发起：不重复建单、仍不执行
  await assert.rejects(withAgentApproval(call), (err: unknown) => (err as { code: string }).code === 'APPROVAL_REQUIRED');
  assert.equal(countPendingAgentApprovals(), 1);
  assert.equal(counter, 0);

  // 批准：执行一次并写回结果
  await assert.rejects(approveAgentApproval(pending.id, '测试律师'), { code: 'CONFIRMATION_REQUIRED' });
  const review = getApprovalTargetReview(pending.id, 'scope');
  const result = await approveAgentApproval(pending.id, '测试律师', {
    scopeId: 'scope', confirmationToken: review.confirmationToken!, targetDigest: review.targetDigest
  }) as { executed: boolean; note: string };
  assert.equal(result.executed, true);
  assert.equal(result.note, '第一次');
  assert.equal(counter, 1);
  assert.equal(countPendingAgentApprovals(), 0);

  // 重复批准：幂等返回结果，不重复执行
  const again = await approveAgentApproval(pending.id, '测试律师') as { executed: boolean };
  assert.equal(again.executed, true);
  assert.equal(counter, 1);

  // 已批准后同指纹再发起：幂等返回，不重复执行
  const resumed = await withAgentApproval(call) as { executed: boolean };
  assert.equal(resumed.executed, true);
  assert.equal(counter, 1);
});

test('拒绝后同指纹 403；critical 硬拒绝不建单；medium 与人工直连直接执行', async () => {
  const call = { tool: 'test_high_action', risk: 'high' as const, sessionKind: 'mcp' as const, sessionKey: 'case-b', args: { note: '拒绝场景' } };
  await assert.rejects(withAgentApproval(call), (err: unknown) => (err as { code: string }).code === 'APPROVAL_REQUIRED');
  const [pending] = listAgentApprovals('pending');
  rejectAgentApproval(pending.id, '测试律师', '不允许');
  await assert.rejects(withAgentApproval(call), (err: unknown) => (err as { code: string }).code === 'APPROVAL_REJECTED');
  assert.equal(counter, 0);

  // critical：硬拒绝，不建单不执行
  await assert.rejects(
    withAgentApproval({ tool: 'clear_all_cases', sessionKind: 'mcp', args: {} }),
    (err: unknown) => (err as { code: string }).code === 'APPROVAL_CRITICAL'
  );
  assert.equal(countPendingAgentApprovals(), 0);

  // medium：直接执行不建单
  const medium = await withAgentApproval({ tool: 'test_medium_action', sessionKind: 'mcp', args: {} }) as { executed: boolean };
  assert.equal(medium.executed, true);
  assert.equal(counter, 1);

  // 人工直连（UI 手动）：高危也直接执行，不建单
  const direct = await withAgentApproval({ ...call, userDirect: true }) as { executed: boolean };
  assert.equal(direct.executed, true);
  assert.equal(counter, 2);
  assert.equal(countPendingAgentApprovals(), 0);
});

test('路由集成：agent 通道删除案件需审批，批准后删除；人工直连直接删除', async () => {
  registerAllAgentExecutors();
  const created = createNewCase({ caseName: '审批路由测试案' });
  const caseId = created.profile.caseId;
  const headers = { host: '127.0.0.1:3090', 'x-litigation-workbench': '1' };

  const workbenchHeaders = { ...headers, 'x-litigation-workbench': '1' };
  const impactRes = await app.inject({ method: 'GET', url: `/api/cases/${caseId}/dismiss-impact`, headers: workbenchHeaders });
  const payload = { confirmed: true, impactDigest: impactRes.json().digest };

  // 无二次确认：409 且不产审批单/不写入
  const unconfirmed = await app.inject({ method: 'DELETE', url: `/api/cases/${caseId}`, headers: workbenchHeaders });
  assert.equal(unconfirmed.statusCode, 409);
  assert.equal(countPendingAgentApprovals(), 0);

  // agent 通道（无 Direct-User 头）：带确认后 409 APPROVAL_REQUIRED，案件仍在
  const blocked = await app.inject({ method: 'DELETE', url: `/api/cases/${caseId}`, headers: workbenchHeaders, payload });
  assert.equal(blocked.statusCode, 409);
  const blockedBody = blocked.json();
  assert.equal(blockedBody.code, 'APPROVAL_REQUIRED');
  assert.ok(blockedBody.approvalId);
  const [pending] = listAgentApprovals('pending');
  assert.equal(pending.tool, 'delete_case');
  assert.equal(pending.session_key, caseId);

  // 批准：执行删除，案件消失
  const approved = await approveWithReview(app, pending.id, '测试律师');
  assert.equal(approved.statusCode, 200);
  const again = await app.inject({ method: 'DELETE', url: `/api/cases/${caseId}`, headers: workbenchHeaders, payload });
  // 已批准且已执行：同指纹幂等返回结果，不再重复删除
  assert.equal(again.statusCode, 200);

  // 人工直连：同样必须带确认 + 影响清单摘要
  const second = createNewCase({ caseName: '人工直连删除案' });
  const secondImpact = await app.inject({ method: 'GET', url: `/api/cases/${second.profile.caseId}/dismiss-impact`, headers: workbenchHeaders });
  const staticOnly = await app.inject({ method: 'DELETE', url: `/api/cases/${second.profile.caseId}`,
    headers: { ...workbenchHeaders, 'x-litigation-direct-user': '1' },
    payload: { confirmed: true, impactDigest: secondImpact.json().digest } });
  assert.equal(staticOnly.statusCode, 403);
  assert.equal(staticOnly.json().code, 'WORKBENCH_SESSION_REQUIRED');
  const directHeaders = { ...await bootstrapTestWorkbenchSession(app), 'x-litigation-direct-user': '1' };
  const directUnconfirmed = await app.inject({
    method: 'DELETE',
    url: `/api/cases/${second.profile.caseId}`,
    headers: directHeaders
  });
  assert.equal(directUnconfirmed.statusCode, 409);
  const direct = await app.inject({
    method: 'DELETE',
    url: `/api/cases/${second.profile.caseId}`,
    headers: directHeaders,
    payload: { confirmed: true, impactDigest: secondImpact.json().digest }
  });
  assert.equal(direct.statusCode, 200);
  assert.equal(countPendingAgentApprovals(), 0);
});
