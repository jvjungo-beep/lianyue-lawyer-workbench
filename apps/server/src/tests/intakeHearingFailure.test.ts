import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const storage = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-intake-hearing-')));
process.env.CASE_STORAGE_ROOT = storage;
const { createNewCase, closeAllCaseWatchers, computeSha256 } = await import('../caseManager.js');
const { commitIntakeAssignments } = await import('../intakeEngine.js');
const { getDocument } = await import('../db.js');

after(async () => {
  await closeAllCaseWatchers();
  fs.rmSync(storage, { recursive: true, force: true });
});

test('收材料已提交后 hearing 写入失败仍返回 ok=true+hearingError，不把已入卷材料伪装为失败', async () => {
  const { rootPath, profile } = createNewCase({ caseName: '虚拟收材料hearing补偿' });
  const intakeId = 'intake_virtual_hearing_failure';
  const itemDir = path.join(storage, '.intake_staging', intakeId);
  fs.mkdirSync(itemDir, { recursive: true });
  const rawFileName = '虚拟传票.txt';
  const raw = Buffer.from('虚构传票内容；本院定于2030年1月2日09:30开庭。');
  fs.writeFileSync(path.join(itemDir, rawFileName), raw);
  const folderPath = '06_待确认收件箱/待人工复核归档';
  const bundle = {
    rawFileName,
    mimeType: 'text/plain',
    sha256: computeSha256(raw),
    pages: [{ pageNumber: 1, startLine: 1, endLine: 1, text: raw.toString(), locatorType: 'line_range' }],
    item: {
      intakeId, originalFileName: rawFileName, ext: '.txt', sizeBytes: raw.length,
      pageCount: 1, parseStatus: 'ready', parseMethod: 'plain_text',
      extractedCaseNumber: '', extractedCourt: '虚拟法院', extractedParties: [], extractedCauseOfAction: '',
      docType: '开庭传票', docDate: '', summary: '虚拟传票', suggestedFileName: '虚拟传票.txt',
      matchedCaseId: profile.caseId, matchedCaseName: profile.caseName, matchConfidence: 1,
      matchReason: '虚拟测试', matchMethod: 'manual', targetFolderPath: folderPath, status: 'staged',
      hearing: { eventType: '开庭', title: '开庭', eventDate: '2030-01-02', eventTime: '09:30', sourcePage: 1, sourceLabel: '第1页', quote: raw.toString() }
    }
  };
  fs.writeFileSync(path.join(itemDir, 'bundle.json'), JSON.stringify(bundle));

  const result = await commitIntakeAssignments([{ intakeId, caseId: profile.caseId, targetFolderPath: folderPath, confirmHearing: true }], async () => {
    throw new Error('mock hearing database failure');
  });
  assert.equal(result.results.length, 1);
  const committed = result.results[0];
  assert.equal(committed.ok, true);
  assert.equal(committed.caseId, profile.caseId);
  assert.ok(committed.docId);
  assert.match(committed.hearingError || '', /mock hearing database failure/);
  assert.ok(getDocument(committed.docId!));
  assert.equal(fs.existsSync(path.join(rootPath, folderPath, '虚拟传票.txt')), true);
  assert.equal(fs.existsSync(itemDir), false, '提交成功后清理暂存，避免用户重试造成重复材料');
});
