import type { DocumentPage } from '@litigation/shared';
import { parseDeadlineByRules } from './commandRouter.js';
import { sourceLabel } from './modules/caseAnalysis/sourceLabel.js';

// 「法庭调查」同样是法院安排的到庭事项；PDF 常在「定」与「于」之间换行，
// 所以先按原文本逐行找，找不到再把页面空白折叠后按句号重试。
const HEARING_KEYWORD = /开庭(?!(?:相关)?材料)|庭审时间|到庭时间|传唤时间|应到时间|应到日期|法庭调查|庭前会议|听证|庭询/;
const HEARING_NEGATED = /取消|改期|延期|原定|另行通知|已开庭|[已曾]于\s*20\d{2}|举行了|进行了|开庭审理了|审理终结|开庭完毕|休庭/;
const HEARING_SCHEDULE = /定于|将于|安排于|拟于|^现改期至|开庭日期|开庭时间|庭审时间|到庭时间|传唤时间|应到时间|应到日期|请.{0,20}到庭/;
const ISSUE_DATE = /(?:签发|落款|印发|发出|制发|送达)(?:日期|时间)?[：:\s为]*20\d{2}/;
const HEARING_REFERENCE = /^(?:本次|该次|此次|上述|本案)/;
const HEARING_SUBJECT = /^(?:开庭|庭审|庭前会议|听证|庭询|法庭调查)(?!(?:相关)?材料)/;
const RESCINDED_NEXT = /^(?:因故|现已|已|现|决定|予以)*(?:取消|改期|延期|另行通知)/;
const COMPLETED_HEARING_DOC_RE = /(?:民事|行政|刑事)?(?:判决书|裁定书|调解书|庭审笔录|询问笔录|谈话笔录)/;

/** PDF 换行常把中文词拆成「进 行」「定 于」，展示前折叠中文之间的空格。 */
function cleanCjkSpaces(value: string | undefined): string | undefined {
  return value
    ?.replace(/(?<=[\u4e00-\u9fff])\s+(?=[\u4e00-\u9fff])/g, '')
    .trim();
}

function rescindsHearing(next: string | undefined, title: string): boolean {
  // “本次开庭已取消”和“因故取消本次开庭”只核对动作前后的事项，保留后续说明。
  const clause = (cleanCjkSpaces(next) || '').split(/[，,]/, 1)[0].replace(/^因故/, '').replace(HEARING_REFERENCE, '');
  const before = clause.match(HEARING_SUBJECT)?.[0] || '';
  const action = clause.slice(before.length).match(RESCINDED_NEXT)?.[0];
  if (!action) return false;
  const rest = clause.slice(before.length + action.length);
  const subject = before || rest.replace(HEARING_REFERENCE, '').match(HEARING_SUBJECT)?.[0];
  if (subject) return (subject === '庭审' ? '开庭' : subject) === title;
  // 未指明事项时才检查动词后是否还带有其他宾语。
  return /^(?:$|至|举行)/.test(rest);
}

function extractFromPages(pages: DocumentPage[]) {
  const headText = pages.slice(0, 2).map((p) => p.text).join('\n');
  const isCompletedDoc = COMPLETED_HEARING_DOC_RE.test(headText) && !/传票|开庭通知|应到时间|应到日期|传唤时间/.test(headText);
  if (isCompletedDoc) return undefined;

  for (const page of pages) {
    const sentences = page.text.split(/[。；;\n]|[，,](?=\s*现改期至)/).map((s) => s.trim()).filter(Boolean);
    for (const [index, sentence] of sentences.entries()) {
      // 广东高院传票版式为「应到时间 2026 年 12 月 23 日 14:30」，关键词与日期都要兼容。
      const context = cleanCjkSpaces(sentence) || sentence;
      // 仅对明确改到某年某日的新安排单独取时，仍须通过下方唯一完整日期校验。
      const arrangement = context.replace(/^现改期至(?=\s*20\d{2})/, '');
      if (!HEARING_KEYWORD.test(context) || HEARING_NEGATED.test(arrangement)) continue;
      const title = context.match(/法庭调查|庭前会议|听证|庭询/)?.[0] || '开庭';
      if (rescindsHearing(sentences[index + 1], title)) continue;
      // 日期属于签发栏时排除；明确安排后的“特发出本通知”不改变该日期的性质。
      if (ISSUE_DATE.test(context)) continue;
      if (!HEARING_SCHEDULE.test(context) &&
          /签发|落款|印发|发出|制发|送达日期|开庭通知书|开庭传票|公开开庭审理|本院(?:已|曾)?于.*开庭审理/.test(context)) continue;
      const dates = sentence.match(/20\d{2}\s*[-年/.]\s*\d{1,2}\s*[-月/.]\s*\d{1,2}/g);
      if (dates?.length !== 1) continue;
      const [draft] = parseDeadlineByRules(sentence);
      if (!draft) continue;
      const place = cleanCjkSpaces(draft.place)?.replace(/(?:进行|开庭|举行)$/, '').trim() || draft.place;
      return {
        ...draft,
        ...(place !== undefined ? { place } : {}),
        title,
        eventType: '开庭',
        sourcePage: page.pageNumber,
        sourceLabel: sourceLabel(page),
        quote: context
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
