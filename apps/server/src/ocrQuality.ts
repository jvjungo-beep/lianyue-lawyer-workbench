/**
 * 事实提炼 OCR 有效文本的锚点拼装工具（无网络/无数据库）。
 *
 * 历史说明：本文件曾包含“旧文字层质量判定/路由”纯函数，但工作台事实提炼入口
 * 始终强制 PRO 4000 OCR（documentAccess.parseDocumentForFactExtraction →
 * forceMineru=true），质量路由从未启用。为避免维护者误以为存在可切换的
 * native 判定路径，这里只保留生产实际使用的逐页锚点拼装。
 */

export interface AnchoredOcrPageInput {
  pageNumber?: number;
  text?: string | null;
}

/** 将逐页 OCR Markdown 拼成 skill 可识别物理页锚点的有效文本（保持输入页序）。 */
export function buildAnchoredOcrText(pages: ReadonlyArray<AnchoredOcrPageInput>): string {
  return (pages || [])
    .map((page) => {
      const pageNumber = Math.max(1, Math.trunc(Number(page?.pageNumber)) || 1);
      return `<!-- ===== PDF页序 P${pageNumber} ===== -->\n${String(page?.text ?? '').trim()}`;
    })
    .join('\n\n');
}
