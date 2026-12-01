import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Document, Header, Packer, Paragraph, Table, TableCell, TableRow, TextRun } from 'docx';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-superdoc-'));
process.env.CASE_STORAGE_ROOT = root;

const { createNewCase, closeAllCaseWatchers } = await import('../caseManager.js');
const { registerCaseFile } = await import('../wordEditor.js');
const { saveSuperDocFile, serveSuperDocFile } = await import('../superdocEditor.js');
const { getDocumentPages } = await import('../db.js');

after(async () => {
  await closeAllCaseWatchers();
  fs.rmSync(root, { recursive: true, force: true });
});

test('SuperDoc 保存先备份再回写并保留页眉、表格和正文索引', async () => {
  const created = createNewCase({ caseName: '轻量 Word 测试案' });
  const dir = path.join(created.rootPath, '07_客户补充材料');
  fs.mkdirSync(dir, { recursive: true });
  const initial = new Document({ sections: [{ properties: {}, children: [new Paragraph({ children: [new TextRun('初始条款')] })] }] });
  fs.writeFileSync(path.join(dir, '测试.docx'), await Packer.toBuffer(initial));
  const { document: doc } = await registerCaseFile(created.profile.caseId, '07_客户补充材料/测试.docx');
  const served = await serveSuperDocFile(doc.id);
  assert.equal(served.sourcePath.endsWith('.docx'), true);
  assert.match(served.sourceSha, /^[a-f0-9]{64}$/);

  const edited = new Document({
    sections: [{
      properties: {},
      headers: { default: new Header({ children: [new Paragraph('保留页眉')] }) },
      children: [
        new Paragraph({ children: [new TextRun({ text: '轻量编辑后的条款', bold: true })] }),
        new Table({ rows: [new TableRow({ children: [new TableCell({ children: [new Paragraph('保留表格')] })] })] })
      ]
    }]
  });
  const result = await saveSuperDocFile(doc.id, await Packer.toBuffer(edited), served.sourceSha);
  assert.equal(fs.existsSync(result.backupPath), true);
  const indexedText = getDocumentPages(doc.id).map((page) => page.text).join('\n');
  assert.match(indexedText, /轻量编辑后的条款/);
  assert.match(indexedText, /保留表格/);
  const xml = fs.readFileSync(path.join(dir, '测试.docx'));
  assert.equal(xml[0] === 0x50 && xml[1] === 0x4b, true);
  assert.equal(result.document.sha256 === doc.sha256, false);
});

test('SuperDoc 非 DOCX 内容不得覆盖原件', async () => {
  const created = createNewCase({ caseName: '轻量 Word 防错测试案' });
  const dir = path.join(created.rootPath, '07_客户补充材料');
  fs.mkdirSync(dir, { recursive: true });
  const initial = new Document({ sections: [{ properties: {}, children: [new Paragraph('不得覆盖')] }] });
  const sourcePath = path.join(dir, '测试.docx');
  fs.writeFileSync(sourcePath, await Packer.toBuffer(initial));
  const { document: doc } = await registerCaseFile(created.profile.caseId, '07_客户补充材料/测试.docx');
  const before = fs.readFileSync(sourcePath);
  const served = await serveSuperDocFile(doc.id);
  await assert.rejects(saveSuperDocFile(doc.id, Buffer.from('not-a-docx'), served.sourceSha), /有效的 DOCX/);
  assert.deepEqual(fs.readFileSync(sourcePath), before);
});


test('SuperDoc 保存补齐仿宋的 eastAsia 中文字体映射', async () => {
  const created = createNewCase({ caseName: '仿宋字体测试案' });
  const dir = path.join(created.rootPath, '07_客户补充材料');
  fs.mkdirSync(dir, { recursive: true });
  const initial = new Document({ sections: [{ properties: {}, children: [new Paragraph('初始')] }] });
  const sourcePath = path.join(dir, '测试.docx');
  fs.writeFileSync(sourcePath, await Packer.toBuffer(initial));
  const { document: doc } = await registerCaseFile(created.profile.caseId, '07_客户补充材料/测试.docx');

  const edited = new Document({ sections: [{ properties: {}, children: [new Paragraph({ children: [new TextRun({ text: '仿宋正文', font: '仿宋' })] })] }] });
  const { strFromU8, strToU8, unzipSync, zipSync } = await import('fflate');
  const entries = unzipSync(await Packer.toBuffer(edited));
  const xml = strFromU8(entries['word/document.xml']).replace(/ w:eastAsia="仿宋"/g, '');
  entries['word/document.xml'] = strToU8(xml);
  const served = await serveSuperDocFile(doc.id);
  await saveSuperDocFile(doc.id, Buffer.from(zipSync(entries)), served.sourceSha);
  const saved = strFromU8(unzipSync(fs.readFileSync(sourcePath))['word/document.xml']);
  assert.match(saved, /w:ascii="仿宋"/);
  assert.match(saved, /w:hAnsi="仿宋"/);
  assert.match(saved, /w:eastAsia="仿宋"/);
});
