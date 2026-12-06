import test from 'node:test';
import assert from 'node:assert/strict';
import { strToU8, zipSync } from 'fflate';
import { anchorMineruDirectUrl, buildOcrTaskRequest, extractMineruMarkdownFromZip, interpretOcrHealth, selectOcrEndpoints } from '../mineruClient.js';

const endpoint = 'https://47.107.140.75:9443/ocr';

test('MinerU 直连 URL 重锚定到公网端点并补全 /ocr 前缀', () => {
  assert.equal(
    anchorMineruDirectUrl('http://127.0.0.1:18020/v1/results/demo.zip?signature=abc', endpoint),
    'https://47.107.140.75:9443/ocr/v1/results/demo.zip?signature=abc'
  );
  assert.equal(
    anchorMineruDirectUrl('v1/results/demo.zip?signature=abc', endpoint),
    'https://47.107.140.75:9443/ocr/v1/results/demo.zip?signature=abc'
  );
});

test('MinerU 直连 URL 不重复添加已有 /ocr 前缀', () => {
  assert.equal(
    anchorMineruDirectUrl('http://127.0.0.1:18020/ocr/v1/results/demo.zip', endpoint),
    'https://47.107.140.75:9443/ocr/v1/results/demo.zip'
  );
});

test('MinerU 直连 ZIP 只提取 Markdown 正文', () => {
  const zip = zipSync({
    'markdown.md': strToU8('## VISION OK\n\nCODE 4827\n'),
    'images/ignored.jpg': new Uint8Array([1, 2, 3])
  });
  assert.equal(extractMineruMarkdownFromZip(zip), '## VISION OK\n\nCODE 4827\n');
});

test('OCR 建任务不指定模型、引擎或 tier', () => {
  const body = buildOcrTaskRequest('传票.pdf', 128);
  assert.deepEqual(Object.keys(body).sort(), ['files', 'output_formats']);
  assert.equal(JSON.stringify(body).includes('tier'), false);
  assert.equal(JSON.stringify(body).includes('ocr_mode'), false);
  assert.equal(JSON.stringify(body).includes('model'), false);
  assert.equal(JSON.stringify(body).includes('engine'), false);
});

test('OCR 健康检查接受当前模型名，拒绝未就绪状态', () => {
  const healthy = interpretOcrHealth({ status: 'ok', model: 'PP-OCRv6_medium', engine: 'paddle' });
  assert.equal(healthy.ok, true);
  assert.match(healthy.detail, /PP-OCRv6_medium|paddle/);
  assert.equal(interpretOcrHealth({ engine: 'paddle' }).ok, true);
  assert.equal(interpretOcrHealth({ status: 'down' }).ok, false);
  assert.equal(interpretOcrHealth({ error: 'stopped' }).ok, false);
});

test('OCR 端点优先使用配置文件，空配置回退局域网和公网入口', () => {
  assert.deepEqual(
    selectOcrEndpoints('http://192.168.8.77:18021\n# vpn\nhttps://47.107.140.75:9443/ocr\n', 'https://ignored.example'),
    ['http://192.168.8.77:18021', 'https://47.107.140.75:9443/ocr']
  );
  assert.deepEqual(
    selectOcrEndpoints(null, 'https://47.107.140.75:9443'),
    ['http://192.168.8.77:18021', 'https://47.107.140.75:9443/ocr']
  );
});

test('MinerU 直连 ZIP 支持嵌套目录并拒绝缺失 Markdown', () => {
  const nested = zipSync({ 'result/markdown.md': strToU8('正文') });
  assert.equal(extractMineruMarkdownFromZip(nested), '正文');
  assert.throws(
    () => extractMineruMarkdownFromZip(zipSync({ 'result/doc.docx': new Uint8Array([1]) })),
    /缺少 markdown\.md/
  );
});
