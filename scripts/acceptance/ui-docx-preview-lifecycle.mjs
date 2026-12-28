// node scripts/acceptance/ui-docx-preview-lifecycle.mjs （可用 CHROME_PATH 指定本地浏览器）
// 真实 React、PreviewPane 和 docx-preview；只读内存中的合成 Word，不连接日常服务。
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';

const web = new URL('../../apps/web/', import.meta.url);
const { build } = await import(createRequire(new URL('package.json', web)).resolve('vite'));
const serverRequire = createRequire(new URL('../../apps/server/package.json', import.meta.url));
const { Document, Packer, Paragraph } = serverRequire('docx');
const { chromium } = serverRequire('playwright-core');
const entry = fileURLToPath(new URL('src/preview-check.tsx', web));
const bundle = await build({
  root: fileURLToPath(web), configFile: false, publicDir: false, logLevel: 'error',
  plugins: [{
    name: 'preview-check',
    resolveId: id => id === entry ? entry : null,
    load: id => id === entry ? `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { PreviewPane } from './components/PreviewPane';
      const root = createRoot(document.getElementById('root'));
      const noop = () => {};
      window.saved = [];
      window.notices = [];
      window.updates = 0;
      window.show = doc => root.render(<PreviewPane doc={doc} targetPage={1} highlightToken={0}
        externalModifiedNotice={false} onPageChange={noop} onReparseDone={d => window.saved.push(d.id)}
        onBackgroundSave={refresh => { window.versions = window.versions.map(refresh); window.updates++; }}
        onNotify={message => window.notices.push(message)} />);
    ` : null
  }],
  build: { write: false, minify: false, rollupOptions: { input: entry, output: { inlineDynamicImports: true } } }
});
const script = [bundle].flat().flatMap(output => output.output).find(item => item.type === 'chunk' && item.isEntry).code;
const docs = ['doc_10000001', 'doc_retainer_10000002'].map((id, i) => ({
  id, caseId: 'case_a', relPath: '合成' + i + '.docx', updatedAt: 'v1',
  sha256: String(i).repeat(64), fileName: '合成' + i + '.docx', ext: '.docx'
}));
const txtDoc = {
  id: 'doc_10000003', caseId: 'case_a', relPath: '合成说明.txt', updatedAt: 'v1',
  sha256: '3'.repeat(64), fileName: '合成说明.txt', ext: '.txt'
};
const files = await Promise.all(docs.map(doc => Packer.toBuffer(
  new Document({ sections: [{ children: [new Paragraph(doc.fileName)] }] })
)));
const responses = new Map();
const retries = [];
let completeRetry;
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/') return res.end('<div id="root"></div><script type="module" src="/app.js"></script>');
  if (url.pathname === '/app.js') return res.writeHead(200, { 'Content-Type': 'text/javascript' }).end(script);
  if (req.method === 'POST' && url.pathname === '/api/cases/case_a/register-file') {
    let body = '';
    for await (const chunk of req) body += chunk;
    retries.push(JSON.parse(body));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    await new Promise(resolve => { completeRetry = resolve; });
    return res.end(JSON.stringify({ document: { ...docs[1], sha256: 'c'.repeat(64), updatedAt: 'v3' }, pages: [] }));
  }
  const allDocs = [...docs, txtDoc];
  const i = allDocs.findIndex(d => url.pathname.startsWith('/api/documents/' + d.id + '/'));
  if (i < 0) return res.writeHead(404).end();
  if (url.pathname.endsWith('/docx-preview')) return res.end(files[i]);
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'PUT') {
    const gate = responses.get(allDocs[i].id);
    if (!gate) return res.writeHead(500).end();
    responses.delete(allDocs[i].id);
    res.writeHead(gate.status);
    res.flushHeaders();
    await gate.released;
    return res.end(JSON.stringify(gate.status === 200
      ? { document: gate.document, pages: [], formatNotice: '合成回执' }
      : gate.status === 500 && i !== 1 ? { code: 'ERR_SQLITE_ERROR', message: '合成页登记失败' }
      : gate.status === 500
        ? { code: 'RETAINER_EDIT_INDEX_FAILED', retainerEditReceipt: 'receipt-a', message: '手续编辑稿已写入磁盘，原件已备份，索引登记失败，请核对后重新登记。' }
        : { message: '合成冲突' }));
  }
  res.end(JSON.stringify({ pages: [], text: allDocs[i].fileName, sourceSha: allDocs[i].sha256, formatNotice: '' }));
});
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless: true, args: ['--disable-background-networking', '--disable-sync', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']
});
try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto('http://127.0.0.1:' + server.address().port);
  const mode = page.getByLabel('打开方式');
  for (const doc of docs) {
    await page.evaluate(d => window.show(d), doc);
    const preview = page.locator('.word-preview-host section').getByText(doc.fileName, { exact: true }).first();
    // 必须等真实正文渲染完成，不能只等响应或容器出现。
    await preview.waitFor();
    await mode.selectOption('editor');
    await page.waitForFunction(() => !document.querySelector('.preview-pane') ||
      !!document.querySelector('textarea[aria-label="Word 正文编辑"]')?.value);
    assert.deepEqual(errors, []);
    const field = page.getByLabel('Word 正文编辑');
    await field.waitFor();
    assert.equal(await field.inputValue(), doc.fileName);
    await field.fill('临时草稿');
    await mode.selectOption('preview'); // 浏览器默认取消未保存确认
    assert.equal(await mode.inputValue(), 'editor');
    assert.equal(await field.inputValue(), '临时草稿');
    page.once('dialog', dialog => dialog.accept());
    await mode.selectOption('preview');
    await preview.waitFor();
    assert.equal(await field.count(), 0);
    assert.deepEqual(errors, []);
    console.log('通过', doc.id);
  }

  const [plain, letter] = docs;
  const field = page.getByLabel('Word 正文编辑');
  const save = page.getByLabel('保存 Word 正文');
  async function edit(doc, draft) {
    await page.evaluate(d => window.show(d), doc);
    await page.locator('.word-preview-host section').getByText(doc.fileName, { exact: true }).first().waitFor();
    await mode.selectOption('editor');
    await page.waitForFunction(text => document.querySelector('textarea')?.value === text, doc.fileName);
    await field.fill(draft);
  }
  async function holdSave(doc, status, document = doc) {
    const url = 'http://127.0.0.1:' + server.address().port + '/api/documents/' + doc.id + '/word-content';
    let release;
    responses.set(doc.id, { status, document, released: new Promise(resolve => { release = resolve; }) });
    const sent = page.waitForRequest(url);
    const text = await field.inputValue();
    const response = page.waitForResponse(r => r.url() === url && r.request().method() === 'PUT');
    await save.click();
    const request = await sent;
    assert.equal(request.method(), 'PUT');
    assert.deepEqual(request.postDataJSON(), { text, expectedSha: doc.sha256 });
    assert(await save.isDisabled());
    return async () => {
      release();
      assert.equal((await response).status(), status);
      await (await response).finished();
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    };
  }
  const updated = { ...letter, updatedAt: 'v2', sha256: 'b'.repeat(64) };
  const unrelated = [plain, { ...letter, caseId: 'case_b' }, { ...letter, relPath: '移动后.docx' },
    { ...letter, sha256: 'a'.repeat(64) }, { ...letter, updatedAt: '独立登记' }];
  await page.evaluate(docs => { window.versions = docs; }, [letter, ...unrelated]);
  await edit(letter, '甲首稿');
  const finishA = await holdSave(letter, 200, updated);
  await edit(plain, '乙待存');
  assert(await save.isEnabled());
  const finishB = await holdSave(plain, 200);
  await field.fill('乙保存中继续编辑');
  await finishA();
  assert(await save.isDisabled());
  assert.equal(await field.inputValue(), '乙保存中继续编辑');
  assert.deepEqual(await page.evaluate(() => window.saved), []);
  assert.deepEqual(await page.evaluate(() => window.versions), [updated, ...unrelated]);
  await finishB();
  assert(await save.isEnabled());
  assert.equal(await field.inputValue(), '乙保存中继续编辑');
  assert.deepEqual(await page.evaluate(() => window.saved), [plain.id]);
  docs[1] = updated;
  const preview = page.waitForRequest(r => r.url().includes('/' + letter.id + '/docx-preview'));
  await edit(await page.evaluate(() => window.versions[0]), '甲上一轮');
  assert.equal(new URL((await preview).url()).search, '?currentSha=' + updated.sha256);
  for (const status of [200, 409]) {
    await field.fill('甲上一轮' + status);
    const finish = await holdSave(updated, status);
    await edit(plain, '乙新稿');
    assert(await save.isEnabled());
    await edit(updated, '甲重入新稿');
    assert(await save.isDisabled());
    await finish();
    assert(await save.isEnabled());
    assert.equal(await field.inputValue(), '甲重入新稿');
    assert.deepEqual(await page.evaluate(() => window.saved), [plain.id]);
    assert.equal(await page.evaluate(() => window.notices.length), 1);
    assert.equal(await page.evaluate(() => window.updates), 2);
  }
  const failCurrent = await holdSave(updated, 409);
  await failCurrent();
  assert(await save.isEnabled());
  assert.equal(await field.inputValue(), '甲重入新稿');
  assert.match(await page.locator('.preview-pane').innerText(), /保存冲突.*合成冲突.*当前草稿仍保留.*核对磁盘文件/);
  assert.deepEqual(errors, []);
  const failIndex = await holdSave(updated, 500);
  await failIndex();
  const feedback = await page.locator('.preview-pane').innerText();
  assert.match(feedback, /已写入磁盘.*已备份.*登记失败.*重新登记/);
  assert.doesNotMatch(feedback, /保存未写入/);
  assert.equal(await field.inputValue(), '甲重入新稿');
  assert.deepEqual(await page.evaluate(() => window.saved), [plain.id]);
  assert.deepEqual(errors, []);
  const retry = page.getByRole('button', { name: '核对后重新登记' });
  assert.equal(await retry.count(), 1);
  assert.equal(retries.length, 0);
  await retry.click(); // 未确认不提交
  assert.equal(retries.length, 0);
  assert(await save.isDisabled());
  await field.fill('甲登记期间追加');
  page.once('dialog', dialog => dialog.accept());
  const submitted = page.waitForRequest(r => r.url().endsWith('/register-file'));
  await retry.click();
  await submitted;
  assert(await page.getByRole('button', { name: '正在登记…' }).isDisabled());
  await edit(plain, '乙仍在编辑');
  assert.equal(await retry.count(), 0);
  assert.deepEqual(retries, [{ documentId: updated.id, retainerEditReceipt: 'receipt-a', confirmed: true, previewOnly: true }]);
  completeRetry();
  await page.waitForFunction(() => window.updates === 3);
  assert.equal(await field.inputValue(), '乙仍在编辑');
  assert.deepEqual(await page.evaluate(() => window.saved), [plain.id]);
  assert.equal(await page.evaluate(() => window.versions[0].updatedAt), 'v3');
  assert.deepEqual(errors, []);
  const failPlain = await holdSave(plain, 500);
  await failPlain();
  const plainNotice = await page.locator('.preview-pane').innerText();
  assert.match(plainNotice, /保存结果未确定.*合成页登记失败.*当前草稿仍保留.*可能已写入.*未完成登记.*核对.*磁盘/);
  assert.doesNotMatch(plainNotice, /保存未写入|已写入磁盘|重新登记|。。/);
  assert.equal(await retry.count(), 0);
  assert.equal(retries.length, 1);
  assert.equal(await field.inputValue(), '乙仍在编辑');
  assert.deepEqual(errors, []);

  await page.evaluate(d => window.show(d), txtDoc);
  await page.locator('.preview-pane').getByText(txtDoc.fileName, { exact: true }).first().waitFor();
  await mode.selectOption('editor');
  const txtField = page.getByLabel('纯文本编辑');
  await page.waitForFunction(text => document.querySelector('textarea[aria-label="纯文本编辑"]')?.value === text, txtDoc.fileName);
  await txtField.fill('非手续TXT751');
  const txtSave = page.getByLabel('保存纯文本');
  const txtUrl = 'http://127.0.0.1:' + server.address().port + '/api/documents/' + txtDoc.id + '/text-content';
  let releaseTxt;
  responses.set(txtDoc.id, { status: 500, document: txtDoc, released: new Promise(resolve => { releaseTxt = resolve; }) });
  const txtSent = page.waitForRequest(txtUrl);
  const txtResponse = page.waitForResponse(r => r.url() === txtUrl && r.request().method() === 'PUT');
  await txtSave.click();
  const txtRequest = await txtSent;
  assert.equal(txtRequest.method(), 'PUT');
  assert.deepEqual(txtRequest.postDataJSON(), { text: '非手续TXT751', expectedSha: txtDoc.sha256 });
  assert(await txtSave.isDisabled());
  releaseTxt();
  assert.equal((await txtResponse).status(), 500);
  await (await txtResponse).finished();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const txtNotice = await page.locator('.preview-pane').innerText();
  assert.match(txtNotice, /保存结果未确定.*合成页登记失败.*当前草稿仍保留.*可能已写入.*未完成登记.*核对.*磁盘/);
  assert.doesNotMatch(txtNotice, /保存未写入|已写入磁盘|重新登记|。。/);
  assert.equal(await retry.count(), 0);
  assert.equal(retries.length, 1);
  assert.equal(await txtField.inputValue(), '非手续TXT751');
  assert.ok((await page.evaluate(() => window.notices)).some(n => n.includes('文本保存失败') && !n.includes('已写入磁盘') && !n.includes('重新登记')));
  assert.deepEqual(errors, []);
  console.log('通过 普通 Word 与 TXT 写入结果未确定时保留草稿和人工核对提示');
  console.log('通过 手动确认、等待登记时切件和迟到回执');
  console.log('通过 手续落盘后登记失败保留草稿与核对提示');
  console.log('通过 双件保存、重入、迟到成功与冲突、当前冲突保留草稿');
} finally {
  await browser.close();
  server.close();
}
