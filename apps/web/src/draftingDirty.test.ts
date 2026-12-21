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
