import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-approval-targets-')));
process.env.CASE_STORAGE_ROOT = root;
const { createNewCase, closeAllCaseWatchers } = await import('../caseManager.js');
const { closeDb, ensureWorkbenchUxSchema, getDb } = await import('../db.js');
const { createDeadline } = await import('../workflowService.js');
const { freezeApprovalTargets, getApprovalTargetReview, claimApprovalTargetExecution, completeApprovalTargetExecution } = await import('../modules/system/approvalTargets.js');
const { withAgentApproval, approveAgentApproval } = await import('../agentApprovals.js');
getDb();
ensureWorkbenchUxSchema();
after(async () => { await closeAllCaseWatchers(); closeDb(); fs.rmSync(root, { recursive: true, force: true }); });

test('审批快照逐项展示对象，凭证只能占用一次，已批无结果不得补执行', async () => {
  const caseId = createNewCase({ caseName: '审批目标隔离案' }).profile.caseId;
  const deadline = createDeadline({ caseId, eventType: '其他', title: '同名节点', eventDate: '2026-12-29' });
  const approvalId = 'appr-target-1';
  getDb().prepare(`INSERT INTO agent_approvals(id,fingerprint,tool,session_kind,session_key,args_json,risk,status,created_at)
    VALUES (?,?,?,?,?,?, 'high','pending',?)`).run(approvalId, 'fp1', 'delete_deadline', 'mcp', caseId, JSON.stringify({ deadlineId: deadline.id }), new Date().toISOString());
  freezeApprovalTargets(approvalId, 'delete_deadline', caseId, { deadlineId: deadline.id });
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
    VALUES (?,?,?,?,?,?, 'high','pending',?)`).run(approvalId, 'fp2', 'delete_deadline', 'mcp', caseId, JSON.stringify({ deadlineId: deadline.id }), new Date().toISOString());
  freezeApprovalTargets(approvalId, 'delete_deadline', caseId, { deadlineId: deadline.id });
  getDb().prepare('UPDATE deadlines SET title=?,updated_at=? WHERE id=?').run('已改名', 'v2', deadline.id);
  const review = getApprovalTargetReview(approvalId, 'scope-a');
  assert.equal(review.canApprove, false);
  assert.equal(review.confirmationToken, undefined);
});
