import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateBatch } from './draftingDrop';
test('keeps input order, checks extension case, size and mixed batches before upload', () => {
  const a = { name: '案卷.PDF', size: 123 },
    b = { name: '律师函.docx', size: 10 };
  assert.equal(validateBatch([a, b], '.docx,.pdf'), '');
  assert.match(validateBatch([a, b], '.docx'), /案卷.PDF/);
  assert.match(validateBatch([{ ...b, size: 9 * 1024 * 1024 }], '.docx', 8), /8 MiB/);
  assert.match(validateBatch([], '.docx'), /文件/);
  assert.match(validateBatch([{ ...b, name: '~$律师函.docx' }], '.docx'), /临时/);
});
