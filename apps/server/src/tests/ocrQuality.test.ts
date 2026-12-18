import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assessTextLayerQuality,
  buildAnchoredOcrText,
  shouldForceOcrForFactExtraction
} from '../ocrQuality.js';

const CLEAN_PAGE = [
  '补充协议',
  '签约日期：2024年5月21日',
  '甲方：广东富欧实业有限公司',
  '乙方：中山市固邦包装材料有限公司',
  '甲乙双方已签订原《租赁合同》，现对承租房产及用电事宜，双方经自愿协商达成如下补充内容：',
  '第一条 乙方应于2024年5月25日前向甲方一次性缴纳A栋厂房三个月押金60000元。',
  '第二条 本协议经甲乙双方签字或盖章之日起生效，一式贰份，双方各执壹份。'
].join('\n');

test('质量路由：字多但日期碎裂的旧文字层必须强制 OCR', () => {
  const garbled = [
    '补充协议',
    '签约日期:202以年【月7E',
    '甲方:广东言欧实业有限公司',
    '乙方:中山市固邦包装材料有限公司',
    '平乙双方已签订原《租凭合同》的41合同乙双方经自原协商如下补充内容',
    '1.因乙方生产需要,甲乙双方对厂房配电事宜达成如下内容(202以年【月7E）',
    '2.乙方须向甲方缴纳的电费(每度电的电价),按照原合同约定的缴费方式'
  ].join('\n');
  const result = assessTextLayerQuality([{ pageNumber: 1, text: garbled }, { pageNumber: 2, text: garbled }]);
  assert.equal(result.verdict, 'ocr_required');
  assert.equal(result.forceOcr, true);
  assert.ok(result.metrics.brokenDateSignals >= 2);
  assert.ok(result.reasons.some((reason) => reason.includes('日期格式碎裂')));
  assert.equal(shouldForceOcrForFactExtraction(result), true);
});

test('质量路由：无文字层与平均每页少于45字符保持扫描件处理', () => {
  const empty = assessTextLayerQuality([{ pageNumber: 1, text: '' }, { pageNumber: 2, text: '   ' }]);
  assert.equal(empty.verdict, 'ocr_required');
  assert.equal(empty.forceOcr, true);
  assert.ok(empty.reasons.some((reason) => reason.includes('没有可用文字层')));

  const short = assessTextLayerQuality([{ pageNumber: 1, text: '合同正文' }]);
  assert.equal(short.verdict, 'ocr_required');
  assert.ok(short.reasons.some((reason) => reason.includes('<45')));
});

test('质量路由：完整正常电子文本可标记 native_usable 且不强制 OCR', () => {
  const pages = [
    { pageNumber: 1, text: CLEAN_PAGE },
    { pageNumber: 2, text: `${CLEAN_PAGE}\n第三条 本协议未尽事宜继续按照原合同内容执行。` }
  ];
  const result = assessTextLayerQuality(pages);
  assert.equal(result.verdict, 'native_usable', JSON.stringify(result.reasons));
  assert.equal(result.forceOcr, false);
  assert.equal(shouldForceOcrForFactExtraction(result), false);
  assert.equal(result.metrics.brokenDateSignals, 0);
});

test('质量路由：括号不配对或文本量偏少时规则无法确认，保守转 OCR', () => {
  const uncertain = assessTextLayerQuality([{ pageNumber: 1, text: `${CLEAN_PAGE}\n第四条 附件（另附` }]);
  assert.notEqual(uncertain.verdict, 'native_usable');
  assert.equal(uncertain.forceOcr, true);
  assert.ok(uncertain.reasons.some((reason) => reason.includes('配对异常')));

  const sparse = assessTextLayerQuality([{ pageNumber: 1, text: CLEAN_PAGE }]);
  // 单页文本量足够时仍可 native_usable；拆分多页摊薄到 <80 字符时只能保守转 OCR。
  assert.equal(sparse.verdict, 'native_usable');
  const diluted = assessTextLayerQuality([
    { pageNumber: 1, text: CLEAN_PAGE },
    { pageNumber: 2, text: '' },
    { pageNumber: 3, text: '' }
  ]);
  assert.notEqual(diluted.verdict, 'native_usable');
  assert.equal(diluted.forceOcr, true);
});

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
