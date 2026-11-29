import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import {
  flattenNestedDocxRuns,
  hasNestedDocxRuns,
  isInvalidDocxBlobError,
  normalizeDocxNestedPageBreakRuns,
  validateDocxPreviewBlob
} from './docxPreview.js';

test('DOCX preview validates ZIP magic and reports incomplete files clearly', async () => {
  const zip = new JSZip();
  zip.file('word/document.xml', '<w:document/>');
  const valid = await zip.generateAsync({ type: 'blob' });
  await assert.doesNotReject(() => validateDocxPreviewBlob(valid));
  await assert.rejects(() => validateDocxPreviewBlob(new Blob([])), /empty-docx-blob/);
  await assert.rejects(() => validateDocxPreviewBlob(new Blob(['not-a-docx'])), /invalid-docx-zip-magic/);
  assert.equal(isInvalidDocxBlobError(new Error('invalid-docx-zip-magic:6e 6f')), true);
  assert.equal(isInvalidDocxBlobError(new Error('other-render-error')), false);
});

test('nested runs are flattened and outer formatting is inherited', () => {
  const xml = '<w:document><w:body><w:p><w:r><w:rPr><w:b/></w:rPr><w:r><w:t>inner</w:t></w:r><w:br w:type="page"/></w:r></w:p></w:body></w:document>';
  assert.equal(hasNestedDocxRuns(xml), true);
  const normalized = flattenNestedDocxRuns(xml);
  assert.equal(hasNestedDocxRuns(normalized), false);
  assert.match(normalized, /<w:r><w:rPr><w:b\/><\/w:rPr><w:t>inner<\/w:t><\/w:r>/);
  assert.match(normalized, /<w:r><w:rPr><w:b\/><\/w:rPr><w:br w:type="page"\/><\/w:r>/);
});

test('normalizer rewrites only nested-run documents and fails open to the original blob', async () => {
  const nested = new JSZip();
  nested.file('word/document.xml', '<w:document><w:body><w:p><w:r><w:rPr><w:i/></w:rPr><w:r><w:t>nested</w:t></w:r></w:r></w:p></w:body></w:document>');
  const normalizedBlob = await normalizeDocxNestedPageBreakRuns(await nested.generateAsync({ type: 'blob' }));
  const readback = await JSZip.loadAsync(await normalizedBlob.arrayBuffer());
  const normalizedXml = await readback.file('word/document.xml')!.async('string');
  assert.equal(hasNestedDocxRuns(normalizedXml), false);
  assert.match(normalizedXml, /<w:rPr><w:i\/><\/w:rPr>/);

  const plain = new JSZip();
  plain.file('word/document.xml', '<w:document><w:body><w:p><w:r><w:t>plain</w:t></w:r></w:p></w:body></w:document>');
  const plainBlob = await plain.generateAsync({ type: 'blob' });
  assert.equal(await normalizeDocxNestedPageBreakRuns(plainBlob), plainBlob);

  const broken = new Blob(['broken']);
  assert.equal(await normalizeDocxNestedPageBreakRuns(broken), broken);
});
