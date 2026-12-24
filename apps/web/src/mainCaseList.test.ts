import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { CaseSummary } from '@litigation/shared';
import { matchesCaseSearch } from './caseListFilters';
import { summarizeCaseCategories } from './caseCategorySummary';
import {
  filterMainCaseListByStatus,
  filterMainCaseListForCategoryCounts,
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
    non_litigation: 0,
    bankruptcy: 0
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
    non_litigation: 0,
    bankruptcy: 0
  });

  const closedSummary = summarizeCaseCategories(filterMainCaseListByStatus(mixedCases, 'pending_archive'));
  assert.equal(closedSummary.total, 1);
  assert.equal(closedSummary.counts.civil, 1);
  assert.equal(closedSummary.counts.criminal, 0);
});

test('分类卡数字忽略当前选中的分类：点民事后刑事/常顾/非诉不再变 0', () => {
  const cases = [
    { id: 'a', name: '甲公司买卖合同纠纷', caseNumber: '', court: '', attorney: '张三', stage: '一审', workStatus: 'active', businessCategory: 'civil' },
    { id: 'b', name: '乙某诈骗案', caseNumber: '', court: '', attorney: '李四', stage: '一审', workStatus: 'active', businessCategory: 'criminal' },
    { id: 'c', name: '丙公司常年顾问', caseNumber: '', court: '', attorney: '张三', stage: '常年', workStatus: 'active', businessCategory: 'retainer' },
    { id: 'd', name: '丁某尽调专项', caseNumber: '', court: '', attorney: '王五', stage: '专项', workStatus: 'active', businessCategory: 'non_litigation' }
  ] as unknown as CaseSummary[];

  // 当前分类=民事时，列表只显示 1 个；但分类卡仍应统计全部 4 类。
  const civilList = filterMainCaseListByStatus(cases, 'active').filter((item) => item.businessCategory === 'civil');
  assert.equal(civilList.length, 1);
  const categoryCounts = summarizeCaseCategories(
    filterMainCaseListForCategoryCounts(cases, { status: 'active' })
  );
  assert.deepEqual(categoryCounts.counts, {
    civil: 1,
    criminal: 1,
    retainer: 1,
    non_litigation: 1,
    bankruptcy: 0
  });

  // 搜索/承办人仍然会影响分类数字。
  const searched = summarizeCaseCategories(
    filterMainCaseListForCategoryCounts(cases, { status: 'active', search: '诈骗' })
  );
  assert.deepEqual(searched.counts, { civil: 0, criminal: 1, retainer: 0, non_litigation: 0, bankruptcy: 0 });

  const byAttorney = summarizeCaseCategories(
    filterMainCaseListForCategoryCounts(cases, { status: 'active', attorneyQuery: '张三' })
  );
  assert.deepEqual(byAttorney.counts, { civil: 1, criminal: 0, retainer: 1, non_litigation: 0, bankruptcy: 0 });
});

test('跨机排除标记 excluded=true 的案件从主清单与分类统计中隐藏', () => {
  const cases = [
    { id: 'normal', workStatus: 'active', businessCategory: 'civil', excluded: false },
    { id: 'excluded', workStatus: 'active', businessCategory: 'criminal', excluded: true }
  ] as unknown as CaseSummary[];
  assert.deepEqual(getMainCaseListEligibleCases(cases).map((item) => item.id), ['normal']);
  assert.deepEqual(filterMainCaseListByStatus(cases, 'active').map((item) => item.id), ['normal']);
  assert.deepEqual(
    summarizeCaseCategories(filterMainCaseListForCategoryCounts(cases, { status: 'active' })).counts,
    { civil: 1, criminal: 0, retainer: 0, non_litigation: 0, bankruptcy: 0 }
  );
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

test('案件搜索兼容案号格式，支持跨案名、法院和阶段的组合关键词', () => {
  const entry = { name: '甲公司买卖纠纷', caseNumber: '（2026）粤0307民初888号', court: '龙岗法院', stage: '一审' };
  assert.equal(matchesCaseSearch(entry, '【２０２６】粤0307 民初888号'), true);
  assert.equal(matchesCaseSearch(entry, '买卖 龙岗 一审'), true);
  assert.equal(matchesCaseSearch(entry, '买卖 福田'), false);
  assert.equal(matchesCaseSearch(entry, '(2026)粤0307民初889号'), false);
});
