import type { CaseWorkStatus } from '@litigation/shared';

export interface BulkUpdateCaseWorkStatusResult {
  ok: true;
  workStatus: Extract<CaseWorkStatus, 'pending_archive'>;
  updated: Array<{ caseId: string; caseName: string; rootPath: string }>;
  skipped: Array<{ caseId: string; reason: string }>;
  failed: Array<{ caseId: string; caseName?: string; error: string }>;
}

export function toggleSelectedId(selected: ReadonlySet<string>, caseId: string): Set<string> {
  const next = new Set(selected);
  if (next.has(caseId)) next.delete(caseId);
  else next.add(caseId);
  return next;
}

export function selectFilteredIds(selected: ReadonlySet<string>, filteredIds: string[], selectAll: boolean): Set<string> {
  const next = new Set(selected);
  for (const caseId of filteredIds) {
    if (selectAll) next.add(caseId);
    else next.delete(caseId);
  }
  return next;
}

export function pruneSelectedIds(selected: ReadonlySet<string>, availableIds: ReadonlySet<string>): Set<string> {
  return new Set(Array.from(selected).filter((caseId) => availableIds.has(caseId)));
}
