import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-deadline-receipt-')));
process.env.CASE_STORAGE_ROOT = root;
const { createNewCase, closeAllCaseWatchers } = await import('../caseManager.js');
const { closeDb, ensureWorkbenchUxSchema, getDb } = await import('../db.js');
const { createDeadline, completeDeadlineWithNext, getDeadline } = await import('../workflowService.js');
const { completeDeadlineWithReceipt, getDeadlineCompletionReceipt } = await import('../modules/caseManagement/deadlineCompletion.js');
getDb();
ensureWorkbenchUxSchema();
after(async () => { await closeAllCaseWatchers(); closeDb(); fs.rmSync(root, { recursive: true, force: true }); });

test('办结与下一节点同事务同号回放，非法下一节点零办结', async () => {
  const caseId = createNewCase({ caseName: '办结回执隔离案' }).profile.caseId;
  const item = createDeadline({ caseId, eventType: '其他', title: '当前事项', eventDate: '2026-12-29' });
  assert.throws(() => completeDeadlineWithNext(item.id, '', { eventType: '其他', title: '只有标题', eventDate: '2026-02-30' }, item.updatedAt), (error: any) => error.code === 'INVALID_NEXT_DEADLINE');
  assert.equal(getDeadline(item.id)?.status, 'pending');
  const input = { expectedUpdatedAt: item.updatedAt, result: '已交原件', next: { eventType: '其他', title: '联系书记员', eventDate: '2027-01-05' }, operationId: 'op-complete-1' };
  const first = completeDeadlineWithReceipt(item.id, input);
  assert.equal(first.state, 'committed');
  const replay = completeDeadlineWithReceipt(item.id, input);
  assert.equal(replay.replayed, true);
  assert.equal(replay.next?.id, first.next?.id);
  assert.equal(getDeadlineCompletionReceipt(item.id, 'op-complete-1')?.state, 'committed');
  assert.throws(() => completeDeadlineWithReceipt(item.id, { ...input, result: '不同载荷' }), (error: any) => error.code === 'OPERATION_CONFLICT');
});
