import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Document, Packer, Paragraph } from 'docx';

const storage = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-editor-regression-')));
process.env.CASE_STORAGE_ROOT = storage;

const { createNewCase, closeAllCaseWatchers, computeSha256 } = await import('../caseManager.js');
const caseFiles = await import('../caseFiles.js');
const { registerCaseFile, readWordContent, saveWordContent } = await import('../wordEditor.js');
const { readTextContent, saveTextContent } = await import('../textEditor.js');
const { serveSuperDocFile, saveSuperDocFile } = await import('../superdocEditor.js');
const { getDocument } = await import('../db.js');

after(async () => {
  await closeAllCaseWatchers();
  fs.rmSync(storage, { recursive: true, force: true });
});

function conflictStatus(error: unknown): number | undefined {
  return (error as { statusCode?: number; status?: number })?.statusCode ?? (error as { status?: number })?.status;
}

test('普通登记、读写、新建目录逐级拒绝中间及标准目录 symlink，案卷外字节不变', async () => {
  const { rootPath, profile } = createNewCase({ caseName: '虚拟逐级软链测试' });
  const caseId = profile.caseId;
  const outside = fs.mkdtempSync(path.join(storage, 'outside-editor-'));
  fs.mkdirSync(path.join(outside, 'inner'), { recursive: true });
  fs.writeFileSync(path.join(outside, 'inner', '外部.txt'), 'outside-original');
  fs.mkdirSync(path.join(rootPath, '07_客户补充材料', 'safe'), { recursive: true });
  fs.renameSync(path.join(rootPath, '07_客户补充材料', 'safe'), path.join(rootPath, '07_客户补充材料', 'safe-real'));
  fs.symlinkSync(outside, path.join(rootPath, '07_客户补充材料', 'safe'), 'dir');

  assert.throws(() => caseFiles.createCaseSubfolder(caseId, '07_客户补充材料/safe/inner', '不得创建'), /符号链接|普通|目录/);
  await assert.rejects(registerCaseFile(caseId, '07_客户补充材料/safe/inner/外部.txt', { previewOnly: true }), /符号链接|普通|目录/);
  assert.equal(fs.existsSync(path.join(outside, 'inner', '不得创建')), false);
  assert.equal(fs.readFileSync(path.join(outside, 'inner', '外部.txt'), 'utf-8'), 'outside-original');

  fs.writeFileSync(path.join(rootPath, '07_客户补充材料', 'safe-real', '说明.txt'), 'case-original');
  const registered = await registerCaseFile(caseId, '07_客户补充材料/safe-real/说明.txt', { previewOnly: true });
  fs.renameSync(path.join(rootPath, '07_客户补充材料', 'safe-real'), path.join(rootPath, '07_客户补充材料', 'safe-original'));
  fs.writeFileSync(path.join(outside, '说明.txt'), 'outside-registered');
  fs.symlinkSync(outside, path.join(rootPath, '07_客户补充材料', 'safe-real'), 'dir');
  await assert.rejects(readTextContent(registered.document.id), /符号链接|普通|目录/);

  const moveSafely = (caseFiles as unknown as {
    moveCaseDocumentSafely?: (docId: string, targetFolderPath: string, newFileName?: string) => unknown;
  }).moveCaseDocumentSafely;
  assert.equal(typeof moveSafely, 'function', '应提供接入移动路由的逐级安全移动实现');
  assert.throws(() => moveSafely?.(registered.document.id, '01_基础信息与代理手续'), /符号链接|普通|目录/);
  assert.equal(fs.readFileSync(path.join(outside, 'inner', '外部.txt'), 'utf-8'), 'outside-original');
});

test('MD/TXT 读取返回 sourceSha，保存强制 expectedSha、409 冲突且同文档串行', async () => {
  const { rootPath, profile } = createNewCase({ caseName: '虚拟文本乐观锁测试' });
  const relPath = '07_客户补充材料/并发.md';
  const sourcePath = path.join(rootPath, relPath);
  fs.mkdirSync(path.dirname(sourcePath), { recursive: true });
  fs.writeFileSync(sourcePath, '初始文本');
  const { document: doc } = await registerCaseFile(profile.caseId, relPath, { previewOnly: true });

  const read = await readTextContent(doc.id);
  assert.equal(read.sourceSha, computeSha256(fs.readFileSync(sourcePath)));
  await assert.rejects(saveTextContent(doc.id, '缺少哈希不得保存', ''), (error) => conflictStatus(error) === 409);
  assert.equal(fs.readFileSync(sourcePath, 'utf-8'), '初始文本');

  fs.writeFileSync(sourcePath, '外部已变化');
  await assert.rejects(saveTextContent(doc.id, '陈旧编辑不得覆盖', read.sourceSha), (error) => conflictStatus(error) === 409);
  assert.equal(fs.readFileSync(sourcePath, 'utf-8'), '外部已变化');

  const fresh = await readTextContent(doc.id);
  const [first, second] = await Promise.allSettled([
    saveTextContent(doc.id, '第一串行保存', fresh.sourceSha),
    saveTextContent(doc.id, '第二串行保存', fresh.sourceSha)
  ]);
  assert.equal([first, second].filter((result) => result.status === 'fulfilled').length, 1, JSON.stringify([first, second]));
  const rejected = [first, second].find((result) => result.status === 'rejected');
  assert.ok(rejected && rejected.status === 'rejected');
  assert.equal(conflictStatus(rejected.reason), 409);
  assert.notEqual(getDocument(doc.id)?.sha256, doc.sha256);
});

test('DOCX 正文与 SuperDoc 共用 sourceSha/expectedSha，陈旧保存不写原件', async () => {
  const { rootPath, profile } = createNewCase({ caseName: '虚拟Word乐观锁测试' });
  const relPath = '07_客户补充材料/编辑.docx';
  const sourcePath = path.join(rootPath, relPath);
  fs.mkdirSync(path.dirname(sourcePath), { recursive: true });
  const initial = new Document({ sections: [{ children: [new Paragraph('虚拟初始正文')] }] });
  fs.writeFileSync(sourcePath, await Packer.toBuffer(initial));
  const { document: doc } = await registerCaseFile(profile.caseId, relPath, { previewOnly: true });

  const read = await readWordContent(doc.id);
  assert.match(read.sourceSha, /^[a-f0-9]{64}$/);
  const served = await serveSuperDocFile(doc.id);
  assert.equal(served.sourceSha, read.sourceSha);
  const before = fs.readFileSync(sourcePath);

  const staleEdit = new Document({ sections: [{ children: [new Paragraph('陈旧内容')] }] });
  const staleBuffer = await Packer.toBuffer(staleEdit);
  await assert.rejects(saveWordContent(doc.id, '陈旧正文', '0'.repeat(64)), (error) => conflictStatus(error) === 409);
  await assert.rejects(saveSuperDocFile(doc.id, staleBuffer, '0'.repeat(64)), (error) => conflictStatus(error) === 409);
  assert.deepEqual(fs.readFileSync(sourcePath), before);

  const result = await saveSuperDocFile(doc.id, staleBuffer, read.sourceSha);
  assert.notEqual(result.document.sha256, doc.sha256);
  const after = await serveSuperDocFile(doc.id);
  assert.equal(after.sourceSha, result.document.sha256);
});

test('原件下载打开不跟随事后换上的符号链接', () => {
  const { rootPath } = createNewCase({ caseName: '虚拟原件下载软链测试' });
  const relPath = '07_客户补充材料/原件.txt';
  const sourcePath = path.join(rootPath, relPath);
  fs.mkdirSync(path.dirname(sourcePath), { recursive: true });
  fs.writeFileSync(sourcePath, 'case-bytes');
  const outside = path.join(storage, 'outside-raw.txt');
  fs.writeFileSync(outside, 'outside-bytes');
  fs.rmSync(sourcePath);
  fs.symlinkSync(outside, sourcePath);
  assert.throws(() => caseFiles.openSafeCaseReadStream(rootPath, relPath), /符号链接|普通|目录/);
  assert.equal(fs.readFileSync(outside, 'utf-8'), 'outside-bytes');
});
