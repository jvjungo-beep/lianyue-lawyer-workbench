import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summarizeCaseCategories } from './caseCategorySummary';

test('案件类型总览分别统计四类登记案件', () => {
  const summary = summarizeCaseCategories([
    { businessCategory: 'civil' },
    { businessCategory: 'civil' },
    { businessCategory: 'criminal' },
    { businessCategory: 'retainer' },
    { businessCategory: 'non_litigation' },
    { businessCategory: 'non_litigation' }
  ]);

  assert.equal(summary.total, 6);
  assert.deepEqual(summary.counts, {
    civil: 2,
    criminal: 1,
    retainer: 1,
    non_litigation: 2
  });
  assert.equal(summary.unclassified, 0);
});

test('空列表与未分类案件不会被误算进四类', () => {
  assert.deepEqual(summarizeCaseCategories([]), {
    total: 0,
    counts: { civil: 0, criminal: 0, retainer: 0, non_litigation: 0 },
    unclassified: 0
  });

  const summary = summarizeCaseCategories([
    { businessCategory: 'civil' },
    {},
    { businessCategory: undefined }
  ]);
  assert.equal(summary.total, 3);
  assert.equal(summary.counts.civil, 1);
  assert.equal(summary.unclassified, 2);
});
