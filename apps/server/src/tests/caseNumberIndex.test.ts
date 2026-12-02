import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { CaseProfile } from '@litigation/shared';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-cnindex-'));
process.env.CASE_STORAGE_ROOT = root;
process.env.DEEPSEEK_API_KEY = '';
process.env.LAW_FIRM_QWEN_API_KEY = '';

const {
  caseNamePartyTokens,
  extractNormalizedCaseNumbers,
  normalizeCaseNumber,
  verifyCaseNumbersOnDisk
} = await import('../caseNumberIndex.js');
const { createNewCase, closeAllCaseWatchers } = await import('../caseManager.js');
const { analyzeIntakeFiles } = await import('../intakeEngine.js');

after(async () => {
  await closeAllCaseWatchers();
  fs.rmSync(root, { recursive: true, force: true });
});

// Text materials keep real Chinese case numbers (pdf-lib's standard fonts
// cannot embed CJK; the PDF path itself is covered by smsIntake.test.ts).
function seedTextFile(dir: string, name: string, text: string): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), text, 'utf-8');
}

function fakeProfile(caseId: string, caseName: string): CaseProfile {
  return {
    caseId,
    caseName,
    caseNumber: '',
    court: '',
    causeOfAction: '',
    stage: '一审',
    ourPosition: 'plaintiff',
    ourParties: [],
    opponentParties: [],
    thirdParties: [],
    templateKey: 'civil_first',
    autoArchiveThreshold: 0.85,
    updatedAt: new Date().toISOString()
  };
}

test('normalization strips inner spaces and unifies brackets', () => {
  assert.equal(normalizeCaseNumber('（2025）粤 0307 民初 50070 号'), '(2025)粤0307民初50070号');
});

test('extract finds case numbers despite spacing in the PDF text layer', () => {
  const text = '传票 案号 （2025）粤 0307 民初 50070 号 被传唤人 黄伟俊';
  assert.deepEqual(extractNormalizedCaseNumbers(text), ['(2025)粤0307民初50070号']);
});

test('extract deduplicates and collects multiple distinct numbers', () => {
  const nums = extractNormalizedCaseNumbers('(2025)粤0307民初50070号 与 (2025)粤0307民初50070号 及 （2024）沪0115民初1号');
  assert.equal(nums.length, 2);
  assert.ok(nums.includes('(2025)粤0307民初50070号'));
  assert.ok(nums.includes('(2024)沪0115民初1号'));
});

test('case title tokens split adversarial names', () => {
  const tokens = caseNamePartyTokens('黄伟俊诉王路民间借贷纠纷', '/x/黄伟俊vs王路 民间借贷纠纷');
  assert.ok(tokens.includes('黄伟俊'));
  assert.ok(tokens.includes('王路'), 'short prefix recovers the second party glued to the cause of action');
  assert.deepEqual(caseNamePartyTokens('张三与李四合同纠纷'), ['张三', '李四合同', '李四', '李四合']);
  assert.deepEqual(caseNamePartyTokens('某行政诉讼案件'), []);
  const companyTokens = caseNamePartyTokens('甲公司诉乙公司买卖合同纠纷');
  assert.ok(companyTokens.includes('甲公司'));
  assert.ok(companyTokens.includes('乙公司'));
});

test('disk verification hits the unique matter with the same case number', async () => {
  const caseDir = path.join(root, 'verify-hit');
  seedTextFile(caseDir, '开庭传票.txt', '传票 案号 （2025）粤0307民初50070号 被传唤人 黄伟俊');
  const hit = await verifyCaseNumbersOnDisk({
    fullText: '新传票 案号 （2025）粤 0307 民初 50070 号 黄伟俊',
    candidates: [{ profile: fakeProfile('case_hit', '黄伟俊诉王路民间借贷纠纷'), rootPath: caseDir }]
  });
  assert.ok(hit);
  assert.equal(hit.caseId, 'case_hit');
  assert.equal(hit.caseNumber, '(2025)粤0307民初50070号');
  assert.equal(hit.evidenceFile, '开庭传票.txt');
});

test('different case number on disk does not verify', async () => {
  const caseDir = path.join(root, 'verify-miss');
  seedTextFile(caseDir, '开庭传票.txt', '传票 案号 （2025）粤0307民初50070号 黄伟俊');
  const hit = await verifyCaseNumbersOnDisk({
    fullText: '新传票 案号 （2025）粤0307民初99999号 黄伟俊',
    candidates: [{ profile: fakeProfile('case_miss', '黄伟俊诉王路民间借贷纠纷'), rootPath: caseDir }]
  });
  assert.equal(hit, null);
});

test('two verified matters fail closed', async () => {
  const dirA = path.join(root, 'verify-amb-a');
  const dirB = path.join(root, 'verify-amb-b');
  seedTextFile(dirA, '开庭传票.txt', '传票 案号 （2025）粤0307民初50070号 甲');
  seedTextFile(dirB, '开庭传票.txt', '传票 案号 （2025）粤0307民初50070号 乙');
  const hit = await verifyCaseNumbersOnDisk({
    fullText: '新传票 案号 （2025）粤0307民初50070号',
    candidates: [
      { profile: fakeProfile('case_amb_a', '甲诉丙借贷纠纷'), rootPath: dirA },
      { profile: fakeProfile('case_amb_b', '乙诉丁借贷纠纷'), rootPath: dirB }
    ]
  });
  assert.equal(hit, null);
});

test('end-to-end: disk-only matter matches by folder verification in analyze', async () => {
  const created = createNewCase({ caseName: '黄伟俊诉王路民间借贷纠纷' });
  // Matter profile has no case number and no parties; the number only exists
  // inside the case folder's own summons, exactly like the reported bug.
  seedTextFile(created.rootPath, '开庭传票-黄伟俊.txt', '传票 案号 （2025）粤0307民初50070号 被传唤人 黄伟俊');
  const items = await analyzeIntakeFiles({
    files: [
      {
        filename: '新传票.txt',
        mimetype: 'text/plain',
        buffer: Buffer.from('传票 案号 （2025）粤 0307 民初 50070 号 被传唤人 黄伟俊', 'utf-8')
      }
    ],
    mode: 'auto'
  });
  assert.equal(items.length, 1);
  assert.equal(items[0].matchedCaseId, created.profile.caseId);
  assert.equal(items[0].matchMethod, 'case_number');
  assert.ok(items[0].matchReason.includes('卷内'));
});

test('end-to-end: unknown number with recalled candidate stays unmatched', async () => {
  createNewCase({ caseName: '没谱甲诉没谱乙借贷纠纷' });
  const items = await analyzeIntakeFiles({
    files: [
      {
        filename: '无对应案号传票.txt',
        mimetype: 'text/plain',
        buffer: Buffer.from('传票 案号 （2025）粤0307民初88888号 被传唤人 没谱甲', 'utf-8')
      }
    ],
    mode: 'auto'
  });
  assert.equal(items[0].matchedCaseId, null);
  assert.equal(items[0].matchMethod, 'none');
});
