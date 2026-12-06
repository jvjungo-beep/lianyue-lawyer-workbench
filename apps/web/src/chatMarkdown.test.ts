import assert from 'node:assert/strict';
import test from 'node:test';
import { renderMarkdownWithCitationsHtml } from './chatMarkdown.js';

test('renderMarkdownWithCitationsHtml escapes raw HTML and active XSS payloads', () => {
  const input = [
    '正常分析 **加粗**。',
    '',
    '<img src=x onerror=alert(1)>',
    '',
    '<svg onload="alert(2)">',
    '',
    '<iframe srcdoc="<script>alert(3)</script>"></iframe>'
  ].join('\n');

  const html = renderMarkdownWithCitationsHtml(input);
  assert.ok(html.includes('<strong>加粗</strong>'));
  assert.ok(!html.includes('<img'), 'must not render raw <img> tag');
  assert.ok(!html.includes('<svg'), 'must not render raw <svg> tag');
  assert.ok(!html.includes('<iframe'), 'must not render raw <iframe> tag');
  assert.ok(!html.includes('<script'), 'must not render <script> tag');
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
});

test('renderMarkdownWithCitationsHtml blocks unsafe markdown link and image protocols', () => {
  const input = [
    '[点我](javascript:alert(1))',
    '[编码](javascript&#58;alert(1))',
    '![坏图](data:image/svg+xml;base64,PHN2Zz4=)',
    '![坏图2](data:image/svg+xml,<svg onload=alert(1)>)',
    '[官网](https://example.com/path?a=1)'
  ].join('\n\n');

  const html = renderMarkdownWithCitationsHtml(input);
  assert.ok(!html.includes('javascript:'), 'must block javascript: scheme');
  assert.ok(!html.includes('data:image/svg+xml;base64'), 'must block data:image/svg+xml image src');
  assert.ok(!html.includes('<img'), 'must not render unsafe <img>');
  assert.ok(!html.includes('<svg'), 'must not render unsafe <svg>');
  assert.ok(html.includes('点我'));
  assert.ok(html.includes('<a href="https://example.com/path?a=1" target="_blank" rel="noopener noreferrer">官网</a>'));
});

test('renderMarkdownWithCitationsHtml preserves safe citation pill buttons and escapes label', () => {
  const html = renderMarkdownWithCitationsHtml('详见 [[ref:doc_123#page=4|起诉状<img src=x onerror=alert(1)>]]。');
  assert.ok(html.includes('data-cite-doc="doc_123"'));
  assert.ok(html.includes('data-cite-page="4"'));
  assert.ok(html.includes('起诉状&lt;img src=x onerror=alert(1)&gt;</button>'));
  assert.ok(!html.includes('<img src=x'));
});
