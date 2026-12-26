import type { CaseFileNode } from '@litigation/shared';

export const CRIMINAL_REVIEW_OUTPUT_ROOT = '05_办案工作底稿/刑事阅卷';
export const OCR_OUTPUT_ROOT = 'OCR_Markdown';

export function isCriminalReviewSourcePath(path: string): boolean {
  if (typeof path !== 'string' || !path || /[\\\0]/.test(path) || path.startsWith('/') || /^[a-z]:/i.test(path)) return false;
  const segments = path.split('/');
  if (segments.some((segment) => !segment || segment === '.' || segment === '..' || segment.startsWith('.'))) return false;
  return /\.pdf$/i.test(path) && !isExcludedCriminalReviewPath(path);
}

export function isExcludedCriminalReviewPath(path: string): boolean {
  const normalized = path.toLowerCase();
  const excludedRoots = [CRIMINAL_REVIEW_OUTPUT_ROOT, OCR_OUTPUT_ROOT].map((value) => value.toLowerCase());
  return excludedRoots.some((root) => normalized === root || normalized.startsWith(`${root}/`));
}

/** Exact files only. A selected path never authorizes its parent or siblings. */
export function normalizeCriminalReviewSelection(paths: readonly string[]): string[] {
  return [...new Set(paths.filter(isCriminalReviewSourcePath))].sort((a, b) => a.localeCompare(b, 'zh-CN'));
}

export function toggleCriminalReviewFile(path: string, selectedPaths: readonly string[]): string[] {
  if (!isCriminalReviewSourcePath(path)) return normalizeCriminalReviewSelection(selectedPaths);
  const selected = normalizeCriminalReviewSelection(selectedPaths);
  return selected.includes(path)
    ? selected.filter((item) => item !== path)
    : normalizeCriminalReviewSelection([...selected, path]);
}

export function collectCriminalReviewPdfPaths(nodes: readonly CaseFileNode[]): Set<string> {
  const result = new Set<string>();
  const visit = (items: readonly CaseFileNode[]) => {
    for (const node of items) {
      if (node.kind === 'file' && isCriminalReviewSourcePath(node.relPath)) result.add(node.relPath);
      if (node.children?.length) visit(node.children);
    }
  };
  visit(nodes);
  return result;
}

/** Reconcile against the complete refreshed tree, never against search-filtered rows. */
export function retainValidCriminalReviewSelection(
  selectedPaths: readonly string[],
  completeTree: readonly CaseFileNode[]
): string[] {
  const available = collectCriminalReviewPdfPaths(completeTree);
  return normalizeCriminalReviewSelection(selectedPaths).filter((path) => available.has(path));
}

export function sameCriminalReviewSelection(a: readonly string[], b: readonly string[]): boolean {
  const left = normalizeCriminalReviewSelection(a);
  const right = normalizeCriminalReviewSelection(b);
  return left.length === right.length && left.every((path, index) => path === right[index]);
}

/**
 * UI guard for the dedicated button. Keeping the callback behind this helper makes
 * the no-selection/no-network/no-model invariant directly unit-testable.
 */
export async function requestCriminalReviewWhenSelected(
  selectedPaths: readonly string[],
  request: (paths: string[]) => Promise<void>
): Promise<{ kind: 'requested'; paths: string[] } | { kind: 'selection_required'; message: string }> {
  const paths = normalizeCriminalReviewSelection(selectedPaths);
  if (!paths.length) return { kind: 'selection_required', message: '请先在左栏勾选需要阅卷的具体 PDF 文件' };
  await request(paths);
  return { kind: 'requested', paths };
}
