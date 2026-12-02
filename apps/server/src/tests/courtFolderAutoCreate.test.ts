import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_COURT_FOLDER, type IntakeStagedItem } from '@litigation/shared';

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-court-folder-')));
process.env.CASE_STORAGE_ROOT = root;

const { createNewCase, closeAllCaseWatchers } = await import('../caseManager.js');
const { commitIntakeAssignments, discardIntakeItem } = await import('../intakeEngine.js');
const { closeDb } = await import('../db.js');

after(async () => {
  await closeAllCaseWatchers();
  closeDb();
  fs.rmSync(root, { recursive: true, force: true });
});

test('确认归档到默认「法院文件」时自动创建目录并落盘', async () => {
  const created = createNewCase({ caseName: '虚构法院文件自动创建案' });
  const caseId = created.profile.caseId;
  const intakeId = `intake_${crypto.randomUUID().slice(0, 8)}`;
  const itemDir = path.join(root, '.intake_staging', intakeId);
  fs.mkdirSync(itemDir, { recursive: true });

  const content = Buffer.from('虚构开庭传票正文', 'utf-8');
  const rawFileName = '虚构传票.txt';
  fs.writeFileSync(path.join(itemDir, rawFileName), content);
  const sha256 = crypto.createHash('sha256').update(content).digest('hex');
  const suggestedFileName = '20261202_开庭传票_虚构法院.txt';
  const item: IntakeStagedItem = {
    intakeId,
    originalFileName: rawFileName,
    ext: '.txt',
    sizeBytes: content.length,
    pageCount: 1,
    parseMethod: 'plain_text',
    parseStatus: 'ready',
    extractedCaseNumber: '（2026）虚构0001号',
    extractedCourt: '虚构人民法院',
    extractedParties: ['虚构原告', '虚构被告'],
    extractedCauseOfAction: '虚构纠纷',
    docType: '开庭传票',
    docDate: '20261202',
    summary: '虚构开庭传票',
    suggestedFileName,
    matchedCaseId: caseId,
    matchedCaseName: created.profile.caseName,
    matchConfidence: 1,
    matchReason: '虚构案号一致',
    matchMethod: 'case_number',
    targetFolderPath: '04_法院程序文件/01_立案与传票通知',
    status: 'staged'
  };
  fs.writeFileSync(
    path.join(itemDir, 'bundle.json'),
    JSON.stringify(
      {
        item,
        rawFileName,
        mimeType: 'text/plain',
        sha256,
        pages: [{ pageNumber: 1, text: '虚构开庭传票正文' }]
      },
      null,
      2
    ),
    'utf-8'
  );

  const result = await commitIntakeAssignments([
    {
      intakeId,
      caseId,
      targetFolderPath: DEFAULT_COURT_FOLDER,
      fileName: suggestedFileName
    }
  ]);
  assert.equal(result.results[0]?.ok, true, result.results[0]?.error);
  assert.ok(fs.statSync(path.join(created.rootPath, DEFAULT_COURT_FOLDER)).isDirectory());
  assert.ok(fs.existsSync(path.join(created.rootPath, DEFAULT_COURT_FOLDER, suggestedFileName)));
  discardIntakeItem(intakeId);
});
