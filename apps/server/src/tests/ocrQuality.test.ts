import test from 'node:test';
import assert from 'node:assert/strict';
import { buildAnchoredOcrText } from '../ocrQuality.js';

test('逐页 OCR Markdown 拼成 skill 锚点文本，保持页码不丢页', () => {
  const text = buildAnchoredOcrText([
    { pageNumber: 1, text: '补充协议\n签约日期：2024年5月21日' },
    { pageNumber: 2, text: '  ' },
    { pageNumber: 3, text: '第三条 履行期限' }
  ]);
  assert.equal((text.match(/<!-- ===== PDF页序 P\d+ ===== -->/g) || []).length, 3);
  assert.ok(text.includes('<!-- ===== PDF页序 P1 ===== -->\n补充协议'));
  assert.ok(text.includes('<!-- ===== PDF页序 P3 ===== -->\n第三条 履行期限'));
});

test('锚点拼装对缺页号、非法页号和空文本保守规范化', () => {
  const text = buildAnchoredOcrText([
    { pageNumber: 0, text: '第一页' },
    { pageNumber: Number.NaN, text: '  缺页号  ' },
    { pageNumber: 2.9, text: null }
  ]);
  assert.equal(
    text,
    [
      '<!-- ===== PDF页序 P1 ===== -->\n第一页',
      '<!-- ===== PDF页序 P1 ===== -->\n缺页号',
      '<!-- ===== PDF页序 P2 ===== -->\n'
    ].join('\n\n')
  );
  assert.equal(buildAnchoredOcrText([]), '');
});
