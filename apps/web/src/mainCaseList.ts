import type { CaseSummary, CaseWorkStatus } from '@litigation/shared';
import { matchesCaseListFilters } from './caseListFilters';

export type MainCaseListStatus = Exclude<CaseWorkStatus, 'archived'>;

type CaseStatusCarrier = Pick<CaseSummary, 'workStatus' | 'excluded'>;

export function effectiveCaseWorkStatus(item: CaseStatusCarrier): CaseWorkStatus {
  return item.workStatus || 'active';
}

/** 最终归档与跨机排除标记只保留底层档案，不进入主界面清单、统计或快速切换。 */
export function getMainCaseListEligibleCases<T extends CaseStatusCarrier>(cases: readonly T[]): T[] {
  return cases.filter((item) => !item.excluded && effectiveCaseWorkStatus(item) !== 'archived');
}

export function filterMainCaseListByStatus<T extends CaseStatusCarrier>(
  cases: readonly T[],
  status: MainCaseListStatus = 'active'
): T[] {
  return cases.filter((item) => {
    if (item.excluded) return false;
    const workStatus = effectiveCaseWorkStatus(item);
    return workStatus !== 'archived' && workStatus === status;
  });
}

/**
 * 分类卡数字的统计口径：跟随状态、搜索、承办人，但**不跟随当前选中的分类**。
 * 否则点击“民事”后，刑事/常顾/非诉会被当前分类过滤成 0，用户无法再切换。
 */
export function filterMainCaseListForCategoryCounts<T extends CaseSummary>(
  cases: readonly T[],
  filters: { status?: MainCaseListStatus; search?: string; attorneyQuery?: string } = {}
): T[] {
  return filterMainCaseListByStatus(cases, filters.status || 'active').filter((item) =>
    matchesCaseListFilters(item, filters.search || '', filters.attorneyQuery || '')
  );
}
