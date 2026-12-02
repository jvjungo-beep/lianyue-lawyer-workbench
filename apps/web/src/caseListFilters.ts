import type { CaseSummary } from '@litigation/shared';

export const UNASSIGNED_ATTORNEY = '__UNASSIGNED__';

export function splitAttorneys(raw?: string): string[] {
  if (!raw) return [];
  return Array.from(
    new Set(
      raw
        .split(/[、,，;；/／\s]+/)
        .map((item) => item.trim())
        .filter(Boolean)
    )
  );
}

/** 状态/分类之外的筛选：搜索、承办人。分类卡数字必须忽略“当前分类”本身。 */
export function matchesCaseListFilters(
  item: Pick<CaseSummary, 'name' | 'caseNumber' | 'court' | 'attorney' | 'stage'>,
  search: string,
  attorneyQuery: string
): boolean {
  const query = search.trim().toLowerCase();
  const aq = attorneyQuery.trim().toLowerCase();
  const itemAttorneys = splitAttorneys(item.attorney);
  if (attorneyQuery === UNASSIGNED_ATTORNEY) {
    if (itemAttorneys.length > 0) return false;
  } else if (aq) {
    if (!itemAttorneys.some((name) => name.toLowerCase().includes(aq))) return false;
  }
  if (!query) return true;
  return [item.name, item.caseNumber, item.court, item.attorney || '', item.stage || '']
    .some((value) => value.toLowerCase().includes(query));
}
