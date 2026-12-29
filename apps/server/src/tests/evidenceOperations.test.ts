import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-evidence-operations-')));
process.env.CASE_STORAGE_ROOT = root;
const { createNewCase, closeAllCaseWatchers } = await import('../caseManager.js');
const { closeDb, ensureWorkbenchUxSchema, getDb } = await import('../db.js');
const { exportEvidenceList } = await import('../docxExporter.js');
const { evidenceRequestHash, executeEvidenceOperation, getEvidenceOperation } = await import('../modules/caseAnalysis/evidenceOperations.js');
getDb();
ensureWorkbenchUxSchema();
after(async () => { await closeAllCaseWatchers(); closeDb(); fs.rmSync(root, { recursive: true, force: true }); });

test('证据操作同号同载荷回放，异义拒绝，核实只读不写', async () => {
  const caseRow = createNewCase({ caseName: '证据操作隔离案' });
  let calls = 0;
  const executor: Parameters<typeof executeEvidenceOperation>[1] = async (entries, operationId, verifySources) => {
    calls += 1;
    return exportEvidenceList({ ...caseRow, caseId: caseRow.profile.caseId, entries, operationId, verifySources });
  };
  const input = { title: '证据清单', entries: [{ name: '证据一' }], operationId: 'op-evidence-1' };
  const first = await executeEvidenceOperation({ caseRow, input }, executor);
  assert.equal(first.state, 'committed');
  assert.equal(first.receipt.entryCount, 1);
  const replay = await executeEvidenceOperation({ caseRow, input }, executor);
  assert.equal(replay.replayed, true);
  assert.equal(calls, 1);
  await assert.rejects(() => executeEvidenceOperation({ caseRow, input: { ...input, title: '改名' } }, executor), /不同请求/);
  const lookup = getEvidenceOperation(caseRow.profile.caseId, 'op-evidence-1');
  assert.equal(lookup.state, 'committed');
  assert.equal(lookup.receipt?.documentId, first.document.id);
  assert.ok(fs.existsSync(path.join(caseRow.rootPath, first.document.relPath)));
  assert.deepEqual(lookup.receipt, first.receipt);
  assert.deepEqual(replay.receipt, first.receipt);
  assert.equal(calls, 1);
  assert.equal(getEvidenceOperation(caseRow.profile.caseId, 'op-other').state, 'not_found');
});

test('证据请求对象字段重排和重试标记不改变摘要，案件与条目顺序参与摘要', () => {
  const a = { entries: [{ name: '甲', pageCount: 1 }, { name: '乙' }] };
  const b = { entries: [{ pageCount: 1, name: '甲' }, { name: '乙' }], retryConfirmed: true };
  assert.equal(evidenceRequestHash('原案', a), evidenceRequestHash('原案', b));
  assert.notEqual(evidenceRequestHash('原案', a), evidenceRequestHash('他案', b));
  assert.notEqual(evidenceRequestHash('原案', a), evidenceRequestHash('原案', { entries: [...a.entries].reverse() }));
});
