import test from 'node:test';
import assert from 'node:assert/strict';
import { strToU8, zipSync } from 'fflate';
import { anchorMineruDirectUrl, extractMineruMarkdownFromZip } from '../mineruClient.js';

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

test('MinerU 直连 ZIP 支持嵌套目录并拒绝缺失 Markdown', () => {
  const nested = zipSync({ 'result/markdown.md': strToU8('正文') });
  assert.equal(extractMineruMarkdownFromZip(nested), '正文');
  assert.throws(
    () => extractMineruMarkdownFromZip(zipSync({ 'result/doc.docx': new Uint8Array([1]) })),
    /缺少 markdown\.md/
  );
});
