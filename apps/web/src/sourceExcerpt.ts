export type DraftingSourceRange = 'head' | 'tail';

export interface DraftingSourceMeta {
  range: DraftingSourceRange;
  sourceSha256: string;
  sourceName?: string;
  fullDigest?: string;
  totalPages: number;
  totalChars: number;
  includedPages: number[];
  pageRange: { from: number; to: number } | null;
  missingTextPages: number[];
  truncated: boolean;
  omittedChars: number;
  omittedNote: string;
}

export interface DraftingSourceResponse extends DraftingSourceMeta {
  text: string;
}

export function extractDraftingSourceMeta(value: Partial<DraftingSourceResponse> | null | undefined): DraftingSourceMeta | undefined {
  if (!value || typeof value.sourceSha256 !== 'string' || typeof value.totalPages !== 'number' || typeof value.totalChars !== 'number') {
    return undefined;
  }
  return {
    range: value.range === 'tail' ? 'tail' : 'head',
    sourceSha256: value.sourceSha256,
    ...(typeof value.sourceName === 'string' ? { sourceName: value.sourceName } : {}),
    ...(typeof value.fullDigest === 'string' ? { fullDigest: value.fullDigest } : {}),
    totalPages: value.totalPages,
    totalChars: value.totalChars,
    includedPages: Array.isArray(value.includedPages) ? value.includedPages.filter((n): n is number => typeof n === 'number') : [],
    pageRange: value.pageRange && typeof value.pageRange === 'object'
      ? { from: Number(value.pageRange.from), to: Number(value.pageRange.to) }
      : null,
    missingTextPages: Array.isArray(value.missingTextPages) ? value.missingTextPages.filter((n): n is number => typeof n === 'number') : [],
    truncated: Boolean(value.truncated),
    omittedChars: typeof value.omittedChars === 'number' ? value.omittedChars : 0,
    omittedNote: typeof value.omittedNote === 'string' ? value.omittedNote : ''
  };
}

export function sourceExcerptSummary(meta: DraftingSourceMeta | undefined): string {
  if (!meta) return '旧版材料缺少范围元数据：请重新选择原件并核对后使用。';
  const pages = meta.pageRange
    ? `实际页段：第 ${meta.pageRange.from}${meta.pageRange.to !== meta.pageRange.from ? `–${meta.pageRange.to}` : ''} 页（已含 ${meta.includedPages.join('、') || '无'}）`
    : '实际页段：无完整页标记';
  const missing = meta.missingTextPages.length ? `；缺文字页：第 ${meta.missingTextPages.join('、')} 页` : '';
  const truncated = meta.truncated ? `；${meta.omittedNote || `已截断，遗漏 ${meta.omittedChars} 字`}` : '';
  return `原共 ${meta.totalPages} 页 / ${meta.totalChars} 字 · ${pages}${missing}${truncated} · 当前${meta.range === 'tail' ? '尾段' : '前段'}`;
}

export function sourceExcerptWarning(meta: DraftingSourceMeta | undefined): string {
  if (!meta) return '旧版材料缺少范围信息，须重新确认。';
  if (!meta.truncated && !meta.missingTextPages.length) return '';
  const parts: string[] = [];
  if (meta.truncated) parts.push(meta.omittedNote || `已截断，遗漏 ${meta.omittedChars} 字`);
  if (meta.missingTextPages.length) parts.push(`缺文字页：第 ${meta.missingTextPages.join('、')} 页（未纳入）`);
  return parts.join('；');
}
