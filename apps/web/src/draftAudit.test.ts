import test from 'node:test';
import assert from 'node:assert/strict';
import { scan, matched, archiveName, paragraphs } from './draftAudit';
test('本机审校定位缺项、无效日期、标点，闰年不误报', () => {
  const rows = scan(['【案号】', '2025年2月29日，，', '2024年2月29日']);
  assert.deepEqual(rows.map((x) => x.index).sort(), [0, 1, 1]);
});
test('模型只保留能回查的原文，不接受空引文和越界位置', () => {
  const rows = matched(
    JSON.stringify([
      { index: 0, quote: '甲', reason: '核对' },
      { index: 0, quote: '乙', reason: '无' },
      { index: 0, quote: '', reason: '无' },
      { index: 2, quote: '甲', reason: '无' },
    ]),
    ['甲'],
  );
  assert.equal(rows.length, 1);
  assert.throws(() => matched('bad', []));
});
test('整段身份取代旧字段，空白保留标记', () => {
  assert.deepEqual(paragraphs(['申请人：【姓名】', '案号【案号】'], ['旧值', ''], { 0: ['新身份'] }), [
    '申请人：新身份',
    '案号【案号】',
  ]);
});
test('压缩包同名文件独立编号，不能写入子目录', () => {
  assert.notEqual(archiveName('相同.docx', 0), archiveName('相同.docx', 1));
  assert.doesNotMatch(archiveName('../案卷/模板.docx', 0), /[\\/]/);
});
