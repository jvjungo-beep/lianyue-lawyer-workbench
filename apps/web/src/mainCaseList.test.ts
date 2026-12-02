import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summarizeCaseCategories } from './caseCategorySummary';
import {
  filterMainCaseListByStatus,
  getMainCaseListEligibleCases
} from './mainCaseList';
import type { MainCaseListStatus } from './mainCaseList';

const mixedCases = [
  { id: 'active', workStatus: 'active', businessCategory: 'civil' },
  { id: 'legacy', workStatus: undefined, businessCategory: 'criminal' },
  { id: 'preparing', workStatus: 'preparing', businessCategory: 'retainer' },
  { id: 'closed', workStatus: 'pending_archive', businessCategory: 'civil' },
  { id: 'archived', workStatus: 'archived', businessCategory: 'civil' }
] as const;

test('主清单默认只取在办，缺省状态按在办，分类数字使用同一口径', () => {
  const active = filterMainCaseListByStatus(mixedCases);
  assert.deepEqual(active.map((item) => item.id), ['active', 'legacy']);

  const summary = summarizeCaseCategories(active);
  assert.equal(summary.total, 2);
  assert.deepEqual(summary.counts, {
    civil: 1,
    criminal: 1,
    retainer: 0,
    non_litigation: 0
  });
  assert.equal(summary.unclassified, 0);
});

test('分类数字跟随当前状态筛选结果，而非固定沿用默认在办统计', () => {
  const preparingSummary = summarizeCaseCategories(filterMainCaseListByStatus(mixedCases, 'preparing'));
  assert.equal(preparingSummary.total, 1);
  assert.deepEqual(preparingSummary.counts, {
    civil: 0,
    criminal: 0,
    retainer: 1,
    non_litigation: 0
  });

  const closedSummary = summarizeCaseCategories(filterMainCaseListByStatus(mixedCases, 'pending_archive'));
  assert.equal(closedSummary.total, 1);
  assert.equal(closedSummary.counts.civil, 1);
  assert.equal(closedSummary.counts.criminal, 0);
});

test('准备立案与结案待归档仅可按需筛选，最终归档从所有主界面入口排除', () => {
  assert.deepEqual(
    getMainCaseListEligibleCases(mixedCases).map((item) => item.id),
    ['active', 'legacy', 'preparing', 'closed']
  );
  assert.deepEqual(filterMainCaseListByStatus(mixedCases, 'preparing').map((item) => item.id), ['preparing']);
  assert.deepEqual(filterMainCaseListByStatus(mixedCases, 'pending_archive').map((item) => item.id), ['closed']);
  assert.deepEqual(filterMainCaseListByStatus(mixedCases, 'archived' as MainCaseListStatus), []);
});
