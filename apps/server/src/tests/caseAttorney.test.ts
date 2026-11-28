import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-attorney-'));
process.env.CASE_STORAGE_ROOT = root;

const { readConfirmedAttorney } = await import('../caseAttorney.js');
const { createNewCase, closeAllCaseWatchers } = await import('../caseManager.js');
const { listCases } = await import('../db.js');

after(async () => {
  await closeAllCaseWatchers();
  fs.rmSync(root, { recursive: true, force: true });
});

test('只读取摘要 frontmatter 中明确的承办律师，不采信正文或占位值', () => {
  const caseDir = path.join(root, 'summary-only');
  fs.mkdirSync(caseDir, { recursive: true });
  const summary = path.join(caseDir, '_案件摘要.md');
  fs.writeFileSync(summary, '---\n承办律师: 张律师、李律师\n---\n正文提及：王律师是普通成员，不得作为承办人。', 'utf-8');
  assert.equal(readConfirmedAttorney(caseDir), '张律师、李律师');
  fs.writeFileSync(summary, '---\n承办律师: 待确认\n---\n正文：赵律师', 'utf-8');
  assert.equal(readConfirmedAttorney(caseDir), '');
  fs.writeFileSync(summary, '正文直接写承办律师: 王律师，但没有 canonical frontmatter。', 'utf-8');
  assert.equal(readConfirmedAttorney(caseDir), '');
});

test('案件列表复用摘要承办人，人工案件画像优先', () => {
  const fromSummary = createNewCase({ caseName: '摘要承办人测试案' });
  fs.writeFileSync(path.join(fromSummary.rootPath, '_案件摘要.md'), '---\n承办律师: 张律师\n---\n', 'utf-8');
  const manual = createNewCase({ caseName: '人工承办人测试案', attorney: '李律师' });
  fs.writeFileSync(path.join(manual.rootPath, '_案件摘要.md'), '---\n承办律师: 不应覆盖律师\n---\n', 'utf-8');
  const cases = listCases();
  assert.equal(cases.find((item) => item.id === fromSummary.profile.caseId)?.attorney, '张律师');
  assert.equal(cases.find((item) => item.id === manual.profile.caseId)?.attorney, '李律师');
});
