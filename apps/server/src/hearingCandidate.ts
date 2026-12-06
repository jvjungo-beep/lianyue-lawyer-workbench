import type { DocumentPage } from '@litigation/shared';
import { parseDeadlineByRules } from './commandRouter.js';

// 「法庭调查」同样是法院安排的到庭事项；PDF 常在「定」与「于」之间换行，
// 所以先按原文本逐行找，找不到再把页面空白折叠后按句号重试。
const HEARING_KEYWORD = /开庭|庭审时间|到庭时间|传唤时间|应到时间|应到日期|法庭调查|庭前会议|听证|庭询/;
const HEARING_NEGATED = /取消|改期|延期|原定|另行通知|已开庭|公开开庭审理|开庭审理了|开庭进行了审理|审理终结|开庭完毕|休庭/;
const COMPLETED_HEARING_DOC_RE = /(?:民事|行政|刑事)?(?:判决书|裁定书|调解书|庭审笔录|询问笔录|谈话笔录)/;

/** PDF 换行常把中文词拆成「进 行」「定 于」，展示前折叠中文之间的空格。 */
function cleanCjkSpaces(value: string | undefined): string | undefined {
  return value
    ?.replace(/(?<=[\u4e00-\u9fff])\s+(?=[\u4e00-\u9fff])/g, '')
    .trim();
}

function extractFromPages(pages: DocumentPage[]) {
  const headText = pages.slice(0, 2).map((p) => p.text).join('\n');
  const isCompletedDoc = COMPLETED_HEARING_DOC_RE.test(headText) && !/传票|开庭通知|应到时间|应到日期|传唤时间/.test(headText);
  if (isCompletedDoc) return undefined;

  for (const page of pages) {
    for (const sentence of page.text.split(/[。；;\n]/)) {
      // 广东高院传票版式为「应到时间 2026 年 12 月 23 日 14:30」，关键词与日期都要兼容。
      if (!HEARING_KEYWORD.test(sentence) || HEARING_NEGATED.test(sentence)) continue;
      const dates = sentence.match(/20\d{2}\s*[-年/.]\s*\d{1,2}\s*[-月/.]\s*\d{1,2}/g);
      if (dates?.length !== 1) continue;
      const [draft] = parseDeadlineByRules(sentence);
      if (!draft) continue;
      const isInvestigation = /法庭调查|庭前会议|听证|庭询/.test(sentence);
      const place = cleanCjkSpaces(draft.place)?.replace(/(?:进行|开庭|举行)$/, '').trim() || draft.place;
      return {
        ...draft,
        ...(place !== undefined ? { place } : {}),
        title: isInvestigation ? '法庭调查' : '开庭',
        eventType: '开庭',
        sourcePage: page.pageNumber,
        sourceLabel: page.locatorType === 'line_range'
          ? `第${page.startLine || 1}至${page.endLine || page.startLine || 1}行`
          : page.locatorType === 'document_structure'
            ? `第${page.pageNumber}段`
            : `第${page.pageNumber}页`,
        quote: cleanCjkSpaces(sentence) || sentence.trim()
      };
    }
  }
  return undefined;
}

// Use the hearing sentence, never the document issue date or an inferred service date.
export function extractHearing(pages: DocumentPage[]) {
  const direct = extractFromPages(pages);
  if (direct) return direct;
  // PDF 排版换行会把「法庭调查定 / 于 2026 年…」拆成两行；折叠空白后重试。
  const normalized = pages.map((page) => ({
    ...page,
    text: page.text.replace(/\s+/g, ' ')
  }));
  return extractFromPages(normalized);
}
