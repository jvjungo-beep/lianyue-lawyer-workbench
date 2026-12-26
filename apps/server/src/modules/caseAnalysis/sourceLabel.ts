import type { DocumentPage } from '@litigation/shared';

/** 非 PDF 的 pageNumber 可能只是分段序号，不能当作纸面页码。 */
export function sourceLabel(page: Pick<DocumentPage, 'pageNumber' | 'locatorType' | 'startLine' | 'endLine'>): string {
  if (page.locatorType === 'line_range') {
    const { startLine, endLine } = page;
    return startLine && startLine > 0 && endLine && endLine >= startLine
      ? `第${startLine}至${endLine}行`
      : '行号待核';
  }
  if (!(page.pageNumber > 0)) return '定位待核';
  return page.locatorType === 'document_structure' ? `第${page.pageNumber}段` : `第${page.pageNumber}页`;
}
