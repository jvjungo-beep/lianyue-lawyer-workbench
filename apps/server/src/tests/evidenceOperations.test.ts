import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-evidence-operations-')));
process.env.CASE_STORAGE_ROOT = root;
const { createNewCase, closeAllCaseWatchers } = await import('../caseManager.js');
const { closeDb, ensureWorkbenchUxSchema, getDb } = await import('../db.js');
const { executeEvidenceOperation, getEvidenceOperation } = await import('../modules/caseAnalysis/evidenceOperations.js');
getDb();
ensureWorkbenchUxSchema();
after(async () => { await closeAllCaseWatchers(); closeDb(); fs.rmSync(root, { recursive: true, force: true }); });

test('证据操作同号同载荷回放，异义拒绝，核实只读不写', async () => {
  const caseRow = createNewCase({ caseName: '证据操作隔离案' });
  let calls = 0;
  const executor = async () => {
    calls += 1;
    return { document: { id: 'doc-evidence-1', caseId: caseRow.profile.caseId, fileName: '证据清单.docx', relPath: '05_办案工作底稿/01_证据目录与清单/证据清单.docx', sha256: 'a'.repeat(64), sizeBytes: 123 } as any, entries: [{ title: '证据一' }] };
  };
  const input = { title: '证据清单', documentIds: ['doc-source-1'], operationId: 'op-evidence-1' };
  const first = await executeEvidenceOperation({ caseRow, input, entries: [{ title: '证据一' } as any] }, executor);
  assert.equal(first.state, 'committed');
  assert.equal(first.receipt.entryCount, 1);
  const replay = await executeEvidenceOperation({ caseRow, input, entries: [{ title: '证据一' } as any] }, executor);
  assert.equal(replay.replayed, true);
  assert.equal(calls, 1);
  await assert.rejects(() => executeEvidenceOperation({ caseRow, input: { ...input, title: '改名' }, entries: [{ title: '证据一' } as any] }, executor), /不同请求/);
  const lookup = getEvidenceOperation(caseRow.profile.caseId, 'op-evidence-1');
  assert.equal(lookup.state, 'committed');
  assert.equal(lookup.receipt?.documentId, 'doc-evidence-1');
  assert.equal(calls, 1);
  assert.equal(getEvidenceOperation(caseRow.profile.caseId, 'op-other').state, 'not_found');
});
