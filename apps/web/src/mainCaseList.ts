import type { CaseSummary, CaseWorkStatus } from '@litigation/shared';

export type MainCaseListStatus = Exclude<CaseWorkStatus, 'archived'>;

type CaseStatusCarrier = Pick<CaseSummary, 'workStatus'>;

export function effectiveCaseWorkStatus(item: CaseStatusCarrier): CaseWorkStatus {
  return item.workStatus || 'active';
}

/** 最终归档只保留底层档案，不进入主界面的案件清单、统计或快速切换入口。 */
export function getMainCaseListEligibleCases<T extends CaseStatusCarrier>(cases: readonly T[]): T[] {
  return cases.filter((item) => effectiveCaseWorkStatus(item) !== 'archived');
}

export function filterMainCaseListByStatus<T extends CaseStatusCarrier>(
  cases: readonly T[],
  status: MainCaseListStatus = 'active'
): T[] {
  return cases.filter((item) => {
    const workStatus = effectiveCaseWorkStatus(item);
    return workStatus !== 'archived' && workStatus === status;
  });
}
