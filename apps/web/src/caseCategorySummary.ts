import type { CaseBusinessCategory, CaseSummary } from '@litigation/shared';

export interface CaseCategorySummary {
  total: number;
  counts: Record<CaseBusinessCategory, number>;
  unclassified: number;
}

export function summarizeCaseCategories(
  cases: Array<Pick<CaseSummary, 'businessCategory'>>
): CaseCategorySummary {
  const counts: Record<CaseBusinessCategory, number> = {
    civil: 0,
    criminal: 0,
    retainer: 0,
    non_litigation: 0,
    bankruptcy: 0
  };
  let unclassified = 0;

  for (const item of cases) {
    switch (item.businessCategory) {
      case 'civil':
      case 'criminal':
      case 'retainer':
      case 'non_litigation':
      case 'bankruptcy':
        counts[item.businessCategory] += 1;
        break;
      default:
        unclassified += 1;
    }
  }

  return { total: cases.length, counts, unclassified };
}
