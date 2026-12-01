import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const storage = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-file-tree-integrity-')));
process.env.CASE_STORAGE_ROOT = storage;
const { createNewCase, closeAllCaseWatchers } = await import('../caseManager.js');
const { listCaseFileTree } = await import('../caseFiles.js');
after(async () => {
  await closeAllCaseWatchers();
  fs.rmSync(storage, { recursive: true, force: true });
});

test('目录读取错误必须失败，不能静默把子树当空目录', () => {
  const { rootPath, profile } = createNewCase({ caseName: '虚拟目录读取错误' });
  const target = path.join(rootPath, '07_客户补充材料', '受限目录');
  fs.mkdirSync(target, { recursive: true });
  fs.writeFileSync(path.join(target, '不得丢失.txt'), 'virtual');
  fs.chmodSync(target, 0);
  try {
    assert.throws(() => listCaseFileTree(profile.caseId), /读取|目录|权限|失败/);
  } finally {
    fs.chmodSync(target, 0o700);
  }
});

test('文件树达到节点或深度上限必须报告不完整，不能返回貌似完整的截断树', () => {
  const { rootPath, profile } = createNewCase({ caseName: '虚拟目录截断' });
  const target = path.join(rootPath, '07_客户补充材料', '大量文件');
  fs.mkdirSync(target, { recursive: true });
  for (let index = 0; index < 2501; index += 1) fs.writeFileSync(path.join(target, `f${index}.txt`), '');
  assert.throws(() => listCaseFileTree(profile.caseId), /不完整|截断|上限|过多/);
});
