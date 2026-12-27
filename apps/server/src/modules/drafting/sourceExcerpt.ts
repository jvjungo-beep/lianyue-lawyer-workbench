import crypto from 'node:crypto';

export type DraftingSourceRange = 'head' | 'tail';

export interface DraftingSourceExcerpt {
  text: string;
  range: DraftingSourceRange;
  sourceSha256: string;
  sourceName?: string;
  fullDigest: string;
  totalPages: number;
  totalChars: number;
  includedPages: number[];
  pageRange: { from: number; to: number } | null;
  missingTextPages: number[];
  truncated: boolean;
  omittedChars: number;
  omittedNote: string;
}

export const DRAFTING_SOURCE_LIMIT_CODEPOINTS = 24900;

/**
 * R14：按 Unicode 码点截取材料，返回实际页段、遗漏页、截断与摘要。
 * 截断提示只作为元数据返回，不混入实际请求正文；空页列为缺文字页，不静默消失。
 */
export function buildDraftingSourceExcerpt(
  pages: Array<{ pageNumber: number; text: string }>,
  options: { range?: DraftingSourceRange; limit?: number; sourceSha256?: string; sourceName?: string } = {}
): DraftingSourceExcerpt {
  const sorted = [...pages].sort((a, b) => a.pageNumber - b.pageNumber);
  const missingTextPages = sorted.filter((page) => !page.text.trim()).map((page) => page.pageNumber);
  const segments: Array<{ pageNumber: number; text: string; start: number; end: number }> = [];
  const chunks: string[] = [];
  let cursor = 0;
  for (const page of sorted) {
    if (!page.text.trim()) continue;
    const marker = `〔第 ${page.pageNumber} 页〕 `;
    const segmentText = marker + page.text;
    const chars = Array.from(segmentText);
    if (chunks.length > 0) {
      // 页间换行也算入全局码点偏移。
      cursor += 1;
    }
    const start = cursor;
    const end = start + chars.length;
    segments.push({ pageNumber: page.pageNumber, text: segmentText, start, end });
    chunks.push(segmentText);
    cursor = end;
  }
  if (!segments.length) throw Object.assign(new Error('无可用文字层，请先在案卷中完成识别或手动填写。'), { statusCode: 400 });
  const full = chunks.join('\n');
  const fullChars = Array.from(full);
  const totalChars = fullChars.length;
  const rawLimit = options.limit ?? DRAFTING_SOURCE_LIMIT_CODEPOINTS;
  const limit = Math.max(100, Math.min(50000, Math.floor(Number.isFinite(rawLimit) ? rawLimit : DRAFTING_SOURCE_LIMIT_CODEPOINTS)));
  const range: DraftingSourceRange = options.range === 'tail' ? 'tail' : 'head';
  const truncated = totalChars > limit;
  const start = truncated ? (range === 'tail' ? totalChars - limit : 0) : 0;
  const end = truncated ? (range === 'tail' ? totalChars : limit) : totalChars;
  const excerptChars = fullChars.slice(start, end);
  const text = excerptChars.join('');
  const includedPages = segments
    .filter((segment) => segment.start < end && segment.end > start)
    .map((segment) => segment.pageNumber);
  const pageRange = includedPages.length
    ? { from: Math.min(...includedPages), to: Math.max(...includedPages) }
    : null;
  const omittedChars = totalChars - excerptChars.length;
  const omittedNote = truncated
    ? range === 'tail'
      ? `已截取尾段 ${excerptChars.length} 字（原共 ${totalChars} 字），遗漏前段 ${omittedChars} 字；请核对原件或改选前段。`
      : `已截取前段 ${excerptChars.length} 字（原共 ${totalChars} 字），遗漏后段 ${omittedChars} 字；请核对原件或改选尾段。`
    : '';
  const fullDigest = crypto.createHash('sha256').update(full, 'utf8').digest('hex');
  const sourceSha256 = options.sourceSha256 || fullDigest;
  return {
    text,
    range,
    sourceSha256,
    ...(options.sourceName ? { sourceName: options.sourceName } : {}),
    fullDigest,
    totalPages: sorted.length,
    totalChars,
    includedPages,
    pageRange,
    missingTextPages,
    truncated,
    omittedChars,
    omittedNote
  };
}
