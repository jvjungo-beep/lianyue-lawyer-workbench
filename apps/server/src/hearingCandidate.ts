import type { DocumentPage } from '@litigation/shared';
import { parseDeadlineByRules } from './commandRouter.js';
import { sourceLabel } from './modules/caseAnalysis/sourceLabel.js';

// 「法庭调查」同样是法院安排的到庭事项；PDF 常在「定」与「于」之间换行，
// 所以先按原文本逐行找，找不到再把页面空白折叠后按句号重试。
const HEARING_KEYWORD = /庭审时间|到庭时间|传唤时间|应到时间|应到日期|开庭(?!(?:的|相关|证据)*(?:材料|申请|证据))/;
const SPECIFIC_HEARING = /(?:法庭调查|庭前会议|听证|庭询)(?!(?:会|的|相关|证据)*(?:材料|申请|证据))/;
const PAPERWORK = /(?:提交|补交|递交|收到|收取|接收|寄送)(?:(?!举行|参加|召开|，|,).){0,16}(?:开庭|庭审|法庭调查|庭前会议|听证|庭询)/;
const HEARING_NEGATED = /取消|改期|延期|原定|另行通知|已开庭|[已曾]于\s*20\d{2}|举行了|进行了|开庭审理了|审理终结|开庭完毕|休庭/;
const HEARING_SCHEDULE = /定于|将于|安排于|拟于|^现改期至|开庭日期|开庭时间|庭审时间|到庭时间|传唤时间|应到时间|应到日期|请.{0,20}到庭/;
const ISSUE_DATE = /(?:签发|落款|印发|发出|制发|送达)(?:日期|时间)?[：:\s为]*20\d{2}/;
const HEARING_REFERENCE = /^(?:本次|该次|此次|上述|本案)/;
// “取消开庭前提交材料的要求”中，开庭只是提交的时间限定。
const HEARING_SUBJECT = /^(开庭|庭审|庭前会议|听证|庭询|法庭调查)(?!(?:会|的|相关|证据)*(?:材料|申请|证据)|前(?:提交|补交|递交))(?:时间|日期)?/;
const RESCINDED_NEXT = /^(?:因故|现已|已|现|决定|予以)*(?:取消|改期|延期|另行通知)/;
const NEW_DATE = /^(?:(?:本次|该次|此次|上述|本案)?(?:开庭|庭审|庭前会议|听证|庭询|法庭调查)(?:时间|日期)?)?(?:因故|现已|已|现|决定|予以)*(?:改期|延期)至(?=\s*20\d{2})/;
const COMPLETED_HEARING_DOC_RE = /(?:民事|行政|刑事)?(?:判决书|裁定书|调解书|庭审笔录|询问笔录|谈话笔录)/;

/** PDF 换行常把中文词拆成「进 行」「定 于」，展示前折叠中文之间的空格。 */
function cleanCjkSpaces(value: string | undefined): string | undefined {
  return value
    ?.replace(/(?<=[\u4e00-\u9fff])\s+(?=[\u4e00-\u9fff])/g, '')
    .trim();
}

function hearingTitle(text: string): string | undefined {
  return text.match(SPECIFIC_HEARING)?.[0] || (HEARING_KEYWORD.test(text) ? '开庭' : undefined);
}

function hearingClauses(page: DocumentPage) {
  const clauses: Array<{ page: DocumentPage; context: string }> = [];
  for (const sentence of page.text.split(/[。；;！!]/)) {
    // 保留日期与开庭地点间的逗号，只在另起取消、改期或材料动作时断开。
    const pieces = sentence.split(/\n|[，,](?=\s*(?:(?:因故|本次|该次|此次|上述|本案)[^，,\n]{0,8}[，,\n]\s*)?[^，,\n]{0,18}(?:取消|延期|改期|另行通知|提交|补交|递交|收到|收取))/)
      .map(item => cleanCjkSpaces(item) || '').filter(Boolean);
    for (let index = 0; index < pieces.length; index++) {
      let context = pieces[index];
      if (/^(?:因故|(?:本次|该次|此次|上述|本案)?(?:开庭(?:审理)?|庭审|庭前会议|听证|庭询|法庭调查)(?:时间|日期)?(?:因故)?)$/.test(context)
          && RESCINDED_NEXT.test(pieces[index + 1] || '')) {
        context += pieces[++index];
      }
      if (RESCINDED_NEXT.exec(context)?.[0] === context &&
          /^(?:本次|该次|此次|上述|本案|开庭|庭审|庭前会议|听证|庭询|法庭调查|提交|补交|递交|提前提交)/.test(pieces[index + 1] || '')) {
        context += pieces[++index];
      }
      clauses.push({ page, context });
    }
  }
  return clauses;
}

function rescindsHearing(next: string, title: string, acrossPages: boolean): boolean {
  // “本次开庭已取消”和“因故取消本次开庭”只核对动作前后的事项，保留后续说明。
  const clause = next.split(/[，,]/, 1)[0].replace(/^因故/, '').replace(HEARING_REFERENCE, '');
  const before = clause.match(HEARING_SUBJECT);
  const afterSubject = clause.slice(before?.[0].length ?? 0).replace(/^审理/, '');
  const action = afterSubject.match(RESCINDED_NEXT)?.[0];
  if (!action) return false;
  const rest = afterSubject.slice(action.length);
  if (/^(?:申请|材料|要求)/.test(rest)) return false;
  const subject = before?.[1] || rest.replace(HEARING_REFERENCE, '').match(HEARING_SUBJECT)?.[1];
  if (acrossPages && (!subject || !/(?:本次|该次|此次|上述|本案)/.test(next))) return false;
  if (subject) return (subject === '庭审' ? '开庭' : subject) === title;
  if (NEW_DATE.test(next) && hearingTitle(rest)) return hearingTitle(rest) === title;
  // 未指明事项时才检查动词后是否还带有其他宾语。
  return /^(?:$|至|举行)/.test(rest);
}

function extractFromPages(pages: DocumentPage[]) {
  const headText = pages.slice(0, 2).map((p) => p.text).join('\n');
  const isCompletedDoc = COMPLETED_HEARING_DOC_RE.test(headText) && !/传票|开庭通知|应到时间|应到日期|传唤时间/.test(headText);
  if (isCompletedDoc) return undefined;

  const clauses = pages.flatMap(hearingClauses);
  let previousTitle: string | undefined;
  for (const [index, { page, context }] of clauses.entries()) {
    // 广东高院传票版式为「应到时间 2026 年 12 月 23 日 14:30」，关键词与日期都要兼容。
    const title: string | undefined = hearingTitle(context) || (NEW_DATE.test(context) ? previousTitle : undefined);
    previousTitle = undefined;
    if (!title || PAPERWORK.test(context)) continue;
    // 日期属于签发栏时排除；明确安排后的“特发出本通知”不改变该日期的性质。
    if (ISSUE_DATE.test(context)) continue;
    if (!HEARING_SCHEDULE.test(context) &&
        /签发|落款|印发|发出|制发|送达日期|开庭通知书|开庭传票|公开开庭审理|本院(?:已|曾)?于.*开庭审理/.test(context)) continue;
    const dates = context.match(/20\d{2}\s*[-年/.]\s*\d{1,2}\s*[-月/.]\s*\d{1,2}/g);
    if (dates?.length !== 1) continue;
    const next = clauses[index + 1];
    if (next && rescindsHearing(next.context, title, next.page !== page)) {
      if (NEW_DATE.test(next.context)) previousTitle = title;
      continue;
    }
    if (HEARING_NEGATED.test(context.replace(NEW_DATE, ''))) continue;
    const [draft] = parseDeadlineByRules(context);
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
