import test from 'node:test';
import assert from 'node:assert/strict';
import { isDraftingDirty } from './drafting';

test('只有手工材料、参考风格或未保存个人风格也构成未保存草稿', () => {
  assert.equal(isDraftingDirty(), false);
  assert.equal(isDraftingDirty({ materials: [{ autoListed: true }, { autoListed: true }] }), false);
  assert.equal(isDraftingDirty({ materials: [{ autoListed: false }] }), true);
  assert.equal(isDraftingDirty({ referenceOptions: ['多用短句'] }), true);
  assert.equal(isDraftingDirty({ referenceSelected: ['多用短句'] }), true);
  assert.equal(isDraftingDirty({ personalStyleDirty: true }), true);
});

test('填写值、主体、临时版本和证据候选任一变化都聚合成未保存草稿', () => {
  assert.equal(isDraftingDirty({ values: ['', '  '] }), false);
  assert.equal(isDraftingDirty({ values: ['已填写'] }), true);
  assert.equal(isDraftingDirty({ parties: {} }), false);
  assert.equal(isDraftingDirty({ parties: { 0: ['原告甲'] } }), true);
  assert.equal(isDraftingDirty({ versions: [] }), false);
  assert.equal(isDraftingDirty({ versions: [{ values: [] }] }), true);
  assert.equal(isDraftingDirty({ evidenceDirty: true }), true);
  assert.equal(isDraftingDirty({ values: ['已保存'], versions: [{}], evidenceDirty: true, saved: true }), false);
});

test('保存或明确清除后草稿回到干净状态，自动列出本案文件本身不计脏', () => {
  assert.equal(isDraftingDirty({
    materials: [{ autoListed: true }],
    referenceOptions: [],
    referenceSelected: [],
    personalStyleDirty: false,
  }), false);
  assert.equal(isDraftingDirty({ materials: [{}], referenceOptions: ['旧风格'], saved: true }), false);
  assert.equal(isDraftingDirty({ referenceSelected: ['旧风格'], personalStyleDirty: true, cleared: true }), false);
});
