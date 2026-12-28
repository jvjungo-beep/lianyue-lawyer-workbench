import test from 'node:test';
import assert from 'node:assert/strict';
import type { FactChronologyBatchView, FactChronologyExcerpt } from '@litigation/shared';
import { currentFactCitation } from './components/FactChronologyPanel';

const excerpt: FactChronologyExcerpt = {
  excerpt_id: 'E1', material_id: 'M1', locator: 'P3', literal_text: '合成摘录', block_ids: ['B1'],
  carrier_digest: 'carrier', verification_status: 'text_read', fact_ids: ['F1'],
  source_citation: {
    schema_version: 1, material_id: 'M1', locator: 'P3', block_ids: ['B1'], verification_status: 'text_read',
    document_id: 'doc', page: 3, label: '虚拟材料·P3', quote: '合成摘录', ref: '[[ref:doc#page=3|虚拟材料·P3]]'
  }
};
const batch: FactChronologyBatchView = {
  batchFolder: 'batch', batchId: 'B1', revisionId: 'r1', revisionDigest: 'digest', status: 'partial',
  reviewStatus: 'pending_lawyer', confirmedExportAvailable: false, reviewed: false, finalized: false,
  exportAvailable: false, excerpts: [excerpt]
};

test('重读仍可定位到同批次同一摘录才返回原件和物理页，不默认取最新批次', () => {
  const latest = { ...batch, batchFolder: 'new', batchId: 'B2' };
  for (const status of ['ready', 'partial'] as const) {
    const view = structuredClone({ ...batch, status });
    assert.deepEqual(currentFactCitation([latest, view], batch, excerpt), { documentId: 'doc', page: 3 });
  }
  assert.equal(currentFactCitation([latest], batch, excerpt), null);
});

test('重读后批次、修订、摘录或物理定位失效都停止跳转', () => {
  const changes: Partial<FactChronologyBatchView>[] = [
    { status: 'failed' }, { status: 'blocked' }, { batchId: 'B2' }, { revisionId: 'r2' },
    { revisionDigest: 'other' }, { sourceSha256: 'other' }, { excerpts: [] }
  ];
  for (const change of changes) {
    assert.equal(currentFactCitation([{ ...batch, ...change }], batch, excerpt), null);
  }
  const source = excerpt.source_citation!;
  for (const change of [
    { excerpt_id: 'E2' }, { literal_text: '其他摘录' }, { source_citation: undefined },
    { source_citation: { ...source, ref: null } }, { source_citation: { ...source, page: 4 } },
    { source_citation: { ...source, document_id: 'new' } }
  ]) {
    const fresh = { ...batch, excerpts: [{ ...excerpt, ...change }] };
    assert.equal(currentFactCitation([fresh], batch, excerpt), null);
  }
});
