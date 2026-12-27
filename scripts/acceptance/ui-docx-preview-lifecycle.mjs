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
      window.show = doc => root.render(<PreviewPane doc={doc} targetPage={1} highlightToken={0}
        externalModifiedNotice={false} onPageChange={noop} onReparseDone={noop} onNotify={noop} />);
    ` : null
  }],
  build: { write: false, minify: false, rollupOptions: { input: entry, output: { inlineDynamicImports: true } } }
});
const script = [bundle].flat().flatMap(output => output.output).find(item => item.type === 'chunk' && item.isEntry).code;
const docs = ['doc_10000001', 'doc_retainer_10000002'].map((id, i) => ({
  id, sha256: String(i).repeat(64), fileName: '合成' + i + '.docx', ext: '.docx'
}));
const files = await Promise.all(docs.map(doc => Packer.toBuffer(
  new Document({ sections: [{ children: [new Paragraph(doc.fileName)] }] })
)));
const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/') return res.end('<div id="root"></div><script type="module" src="/app.js"></script>');
  if (url.pathname === '/app.js') return res.writeHead(200, { 'Content-Type': 'text/javascript' }).end(script);
  const i = docs.findIndex(d => url.pathname.startsWith('/api/documents/' + d.id + '/'));
  if (i < 0) return res.writeHead(404).end();
  if (url.pathname.endsWith('/docx-preview')) return res.end(files[i]);
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify({ pages: [], text: docs[i].fileName, sourceSha: docs[i].sha256, formatNotice: '' }));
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
} finally {
  await browser.close();
  server.close();
}
