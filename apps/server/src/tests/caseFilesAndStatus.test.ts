import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-files-status-'));
process.env.CASE_STORAGE_ROOT = root;

const { createNewCase, closeAllCaseWatchers, assertValidTargetFolder, updateCaseProfile } = await import('../caseManager.js');
const { listCaseFileTree } = await import('../caseFiles.js');
const { updateCaseWorkStatus } = await import('../caseStatus.js');
const { getCaseRow, listCases } = await import('../db.js');

after(async () => {
  await closeAllCaseWatchers();
  fs.rmSync(root, { recursive: true, force: true });
});

test('真实文件树、摘要同步、三态移动与恢复均保留案件身份和原件', async () => {
  const created = createNewCase({ caseName: '真实目录与归档测试案', attorney: '张律师' });
  const caseId = created.profile.caseId;
  const originalRoot = created.rootPath;
  const customDir = path.join(originalRoot, '07_客户补充材料', '图片与扫描件');
  fs.mkdirSync(customDir, { recursive: true });
  fs.writeFileSync(path.join(customDir, '未登记图片.txt'), '虚构图片占位材料', 'utf-8');
  assertValidTargetFolder(caseId, '07_客户补充材料/图片与扫描件');
  assert.throws(() => assertValidTargetFolder(caseId, '../outside'), /安全目录/);

  const tree = listCaseFileTree(caseId);
  const custom = tree.find((node) => node.relPath === '07_客户补充材料');
  assert.ok(custom);
  const nested = custom.children?.find((node) => node.relPath === '07_客户补充材料/图片与扫描件');
  assert.equal(nested?.children?.[0]?.name, '未登记图片.txt');
  assert.equal(nested?.children?.[0]?.docId, undefined);

  const renamed = updateCaseProfile(caseId, { caseName: '人工确认的真实案件名称' });
  assert.equal(renamed?.caseName, '人工确认的真实案件名称');
  assert.equal(getCaseRow(caseId)?.rootPath, originalRoot);
  assert.equal(listCases().find((item) => item.id === caseId)?.name, '人工确认的真实案件名称');
  assert.equal(listCases().find((item) => item.id === caseId)?.stage, '一审');
  assert.match(fs.readFileSync(path.join(originalRoot, '_案件摘要.md'), 'utf-8'), /人工确认的真实案件名称/);
  assert.match(fs.readFileSync(path.join(originalRoot, '01_基础信息与代理手续', 'case_profile.json'), 'utf-8'), /人工确认的真实案件名称/);

  const pending = await updateCaseWorkStatus(caseId, 'pending_archive');
  assert.equal(pending.rootPath, originalRoot);
  assert.match(fs.readFileSync(path.join(originalRoot, '_案件摘要.md'), 'utf-8'), /工作状态: 结案待归档/);
  assert.match(fs.readFileSync(path.join(originalRoot, '_案件摘要.md'), 'utf-8'), /承办律师: 张律师/);

  const archived = await updateCaseWorkStatus(caseId, 'archived');
  assert.equal(archived.profile.workStatus, 'archived');
  assert.notEqual(archived.rootPath, originalRoot);
  assert.equal(fs.existsSync(originalRoot), false);
  assert.ok(archived.rootPath.includes(`${path.sep}已归档${path.sep}`));
  assert.equal(fs.existsSync(path.join(archived.rootPath, '07_客户补充材料', '图片与扫描件', '未登记图片.txt')), true);
  assert.match(fs.readFileSync(path.join(archived.rootPath, '_案件摘要.md'), 'utf-8'), /是否结案: true/);
  assert.equal(getCaseRow(caseId)?.rootPath, archived.rootPath);
  assert.equal(listCases().find((item) => item.id === caseId)?.workStatus, 'archived');

  const restored = await updateCaseWorkStatus(caseId, 'active');
  assert.equal(restored.rootPath, originalRoot);
  assert.equal(fs.existsSync(path.join(originalRoot, '07_客户补充材料', '图片与扫描件', '未登记图片.txt')), true);
  assert.match(fs.readFileSync(path.join(originalRoot, '_案件摘要.md'), 'utf-8'), /工作状态: 在办/);
  assert.equal(getCaseRow(caseId)?.profile.caseId, caseId);
});
