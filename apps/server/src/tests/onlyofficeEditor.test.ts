import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Document, Packer, Paragraph, TextRun } from 'docx';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-onlyoffice-'));
process.env.CASE_STORAGE_ROOT = root;

const { createNewCase, closeAllCaseWatchers } = await import('../caseManager.js');
const { registerCaseFile } = await import('../wordEditor.js');
const { buildOnlyOfficeEditorConfig, buildOnlyOfficeEditorHtml, handleOnlyOfficeCallback } = await import('../onlyofficeEditor.js');
const { getDocumentPages } = await import('../db.js');

after(async () => {
  await closeAllCaseWatchers();
  fs.rmSync(root, { recursive: true, force: true });
});

test('ONLYOFFICE 配置与保存回调先备份再回写并刷新索引', async () => {
  const created = createNewCase({ caseName: 'ONLYOFFICE 测试案' });
  const word = new Document({ sections: [{ properties: {}, children: [new Paragraph({ children: [new TextRun('初始条款')] })] }] });
  const dir = path.join(created.rootPath, '07_客户补充材料');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '测试.docx'), await Packer.toBuffer(word));
  const { document: doc } = await registerCaseFile(created.profile.caseId, '07_客户补充材料/测试.docx');

  const config = await buildOnlyOfficeEditorConfig(doc.id) as {
    document: { key: string; url: string; fileType: string };
    editorConfig: { callbackUrl: string; mode: string };
    token: string;
  };
  assert.ok(config.token.split('.').length === 3);
  assert.equal(config.document.fileType, 'docx');
  assert.ok(config.document.key.length === 32);
  assert.match(config.document.url, /onlyoffice-file$/);
  assert.match(config.editorConfig.callbackUrl, /onlyoffice-callback$/);
  assert.equal(config.editorConfig.mode, 'edit');
  const html = await buildOnlyOfficeEditorHtml(doc.id);
  assert.match(html, /web-apps\/apps\/api\/documents\/api\.js/);

  const edited = new Document({ sections: [{ properties: {}, children: [new Paragraph({ children: [new TextRun('ONLYOFFICE 实时编辑后的条款')] })] }] });
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(new Uint8Array(await Packer.toBuffer(edited)));
  try {
    const result = await handleOnlyOfficeCallback(doc.id, { status: 2, url: 'http://localhost:8080/cache/result.docx' });
    assert.deepEqual(result, { error: 0 });
  } finally {
    globalThis.fetch = previousFetch;
  }
  assert.match(getDocumentPages(doc.id).map((page) => page.text).join('\n'), /ONLYOFFICE 实时编辑后的条款/);
  const backupDir = path.join(created.rootPath, '.litigation_index', 'onlyoffice-backups');
  assert.ok(fs.readdirSync(backupDir).some((name) => name.startsWith(doc.id)));
});
