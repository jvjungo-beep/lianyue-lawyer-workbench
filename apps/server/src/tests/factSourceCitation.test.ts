import test from 'node:test';
import assert from 'node:assert/strict';
import { buildFactSourceCitation, factPhysicalPage } from '../factSourceCitation.js';

test('事实来源引用：与案卷点击角标同形，按物理页锚点生成', () => {
  assert.equal(factPhysicalPage('PDF页序 P12'), 12);
  assert.equal(factPhysicalPage('第3页'), null);
  const citation = buildFactSourceCitation({
    documentId: 'doc_abc123',
    documentName: '证据材料|合订本[2026].pdf',
    materialId: 'M001',
    locator: 'PDF页序 P12',
    blockIds: ['B000003', 'B000003', 'B000002'],
    quote: '合成原文引句',
    verificationStatus: 'text_read'
  });
  assert.equal(citation.schema_version, 1);
  assert.equal(citation.document_id, 'doc_abc123');
  assert.equal(citation.page, 12);
  assert.deepEqual(citation.block_ids, ['B000003', 'B000002']);
  assert.equal(citation.label, '证据材料 合订本 2026 .pdf·P12');
  assert.equal(citation.ref, '[[ref:doc_abc123#page=12|证据材料 合订本 2026 .pdf·P12]]');
  assert.equal(citation.ref?.includes('|证据材料'), true);
});

test('事实来源引用：缺唯一文档或物理页时保留定位但绝不伪造可点击 ref', () => {
  const noDoc = buildFactSourceCitation({
    documentId: null,
    documentName: '证据.pdf',
    materialId: 'M001',
    locator: 'PDF页序 P2',
    blockIds: ['B000001'],
    quote: '原文',
    verificationStatus: 'text_read'
  });
  assert.equal(noDoc.page, 2);
  assert.equal(noDoc.ref, null);
  assert.equal(noDoc.document_id, null);
  assert.equal(noDoc.locator, 'PDF页序 P2');

  const noPage = buildFactSourceCitation({
    documentId: 'doc_abc123',
    documentName: '证据.pdf',
    materialId: 'M001',
    locator: '定位待核',
    blockIds: ['B000001'],
    quote: '原文',
    verificationStatus: 'unresolved'
  });
  assert.equal(noPage.page, null);
  assert.equal(noPage.ref, null);
  assert.equal(noPage.label, '证据.pdf·定位待核');
  assert.equal(noPage.verification_status, 'unresolved');
});
