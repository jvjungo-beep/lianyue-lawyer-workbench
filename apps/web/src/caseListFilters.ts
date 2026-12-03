import type { CaseSummary } from '@litigation/shared';

export const UNASSIGNED_ATTORNEY = '__UNASSIGNED__';

type CaseSearchFields = Pick<CaseSummary, 'name' | 'caseNumber' | 'court' | 'attorney' | 'stage'>;

function normalizeSearch(value: string): string {
  return value.normalize('NFKC').replace(/[【\[]/g, '(').replace(/[】\]]/g, ')').toLowerCase();
}

export function matchesCaseSearch(item: CaseSearchFields, search: string): boolean {
  const query = normalizeSearch(search).trim();
  if (!query) return true;
  const caseNumber = normalizeSearch(item.caseNumber).replace(/\s+/g, '');
  if (caseNumber.includes(query.replace(/\s+/g, ''))) return true;
  const fields = [item.name, item.court, item.attorney || '', item.stage || ''].map(normalizeSearch);
  return query.split(/\s+/).every((term) => caseNumber.includes(term) || fields.some((field) => field.includes(term)));
}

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
  item: CaseSearchFields,
  search: string,
  attorneyQuery: string
): boolean {
  const aq = attorneyQuery.trim().toLowerCase();
  const itemAttorneys = splitAttorneys(item.attorney);
  if (attorneyQuery === UNASSIGNED_ATTORNEY) {
    if (itemAttorneys.length > 0) return false;
  } else if (aq) {
    if (!itemAttorneys.some((name) => name.toLowerCase().includes(aq))) return false;
  }
  return matchesCaseSearch(item, search);
}
