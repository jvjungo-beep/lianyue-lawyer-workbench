import test from 'node:test';
import assert from 'node:assert/strict';
import { learned, prioritize } from './styleLearning';
import { buildStyle, empty } from './personalStyle';
test('区分改写与定稿保留的习惯，排除原句内个案内容', () => {
  const rows = learned(
    '据此，望贵院批准。',
    '据此，恳请贵院依法予以准许。张小明与示例公司于2025年支付888元。',
  );
  assert(rows.some((r) => r.value.includes('恳请贵院依法予以准许') && r.added));
  assert(rows.some((r) => r.value.includes('据此') && !r.added));
  assert.doesNotMatch(JSON.stringify(rows), /张小明|示例公司|2025|888|望贵院/);
});
test('手写定稿不假定改写方向，保留分节与句式偏好', () => {
  const rows = learned('', '首先，说明情况。其次，提出意见。最后，恳请贵院依法支持。');
  assert(rows.every((r) => !r.added));
  assert(rows.some((r) => r.value.includes('递进')));
  assert.deepEqual(learned('首先，其次。', ''), []);
});
test('已批准的新偏好优先调用、去重，停用后不调用', () => {
  const phrases = prioritize(['新习惯'], ['旧习惯', '新习惯']);
  assert.deepEqual(phrases, ['新习惯', '旧习惯']);
  const p = { ...empty(), phrases };
  assert.equal(buildStyle(p, '')[0], '个人偏好｜新习惯');
  assert.deepEqual(buildStyle({ ...p, enabled: false }, ''), []);
});
import { examples } from './styleLearning';
test('仅预览改动所在句，遮盖公司、数字和案号', () => {
  const sample = examples(
    '其他段落。望贵院批准。无关结尾。',
    '其他段落。示例公司恳请贵院准许123元。无关结尾。',
  );
  assert.match(sample, /望贵院批准/);
  assert.doesNotMatch(sample, /示例公司|123|其他段落|无关结尾/);
});
