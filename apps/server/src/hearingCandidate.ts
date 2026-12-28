import type { DocumentPage } from '@litigation/shared';
import { parseDeadlineByRules } from './commandRouter.js';
import { sourceLabel } from './modules/caseAnalysis/sourceLabel.js';

const HEARING_KEYWORD = /庭审时间|到庭时间|传唤时间|应到时间|应到日期|开庭(?!(?:的|相关|证据)*(?:材料|申请|证据))/;
const SPECIFIC_HEARING = /(?:法庭调查|庭前会议|听证|庭询)(?!(?:会|的|相关|证据)*(?:材料|申请|证据))/;
const PAPERWORK = /(?:提交|补交|递交|收到|收取|接收|寄送)(?:(?!举行|参加|召开|，|,).){0,16}(?:开庭|庭审|法庭调查|庭前会议|听证|庭询)/;
const HEARING_NEGATED = /取消|改期|延期|原定|另行通知|已开庭|[已曾]于\s*20\d{2}|举行了|进行了|开庭审理了|审理终结|开庭完毕|休庭/;
const HEARING_SCHEDULE = /定于|将于|安排于|拟于|^现改期至|开庭日期|开庭时间|庭审时间|到庭时间|传唤时间|应到时间|应到日期|请.{0,20}到庭/;
const ISSUE_DATE = /(?:签发|落款|印发|发出|制发|送达)(?:日期|时间)?[：:\s为]*20\d{2}/;
const HEARING_REFERENCE = /^(?:本次|该次|此次|上述|本案|第[一二三四五六七八九十\d]+次)/;
const HEARING_NUMBER = /第[一二三四五六七八九十\d]+次(?=开庭|庭审|庭前会议|听证|庭询|法庭调查)/;
// “取消开庭前提交材料的要求”中，开庭只是提交的时间限定。
const HEARING_SUBJECT = /^(开庭|庭审|庭前会议|听证|庭询|法庭调查)(?!(?:会|的|相关|证据)*(?:材料|申请|证据)|前(?:提交|补交|递交))(?:时间|日期)?/;
// 在动作前剥离法院主体、时间连接词和明确原因，不能跳过“申请、要求”等非决定性动作。
const CHANGE_REASON = /^(?:因故|(?:由于|因)(?:审判|审理|庭审|本院)?(?:工作安排|工作需要|排期调整|安排冲突|特殊情况|故障|不可抗力))/;
function changeLead(value: string) {
  return value.replace(/^(?:随后|后又|后|之后|现又)?(?:本院|法院)?(?:现将|将)?/, '')
    .replace(CHANGE_REASON, '').replace(/^(?:本院|法院)/, '');
}
const CHANGE = /^(?:因故|临时|已|现|决定|予以?|再次|又|再)*(取消|另行通知|待定|(?:改期|延期|推迟)(?:至|到|为)?|(?:变更|调整)(?:为|至)?|改为|改至|改在|重新定于|现定于)/;
const DATE = /20\d{2}\s*[-年/.]\s*\d{1,2}\s*[-月/.]\s*\d{1,2}/g;
const SCHEDULE_VERB_BREAK = /(?<=定|将|安排)\s*\n\s*(?=于)/g;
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
  const text = page.text.replace(DATE, date => date.replace(/\s*\n\s*/g, ' '))
    .replace(/(开|庭前|法庭|进)\s*\n\s*(庭|会议|调查|行)/g, '$1$2')
    .replace(/(开庭|庭审|庭前会议|听证|庭询|法庭调查)\s*\n\s*(?=时间|日期)/g, '$1')
    .replace(/(时|日)\s*\n\s*(?=间|期)/g, '$1')
    .replace(SCHEDULE_VERB_BREAK, '')
    .replace(/(应到时间|应到日期|开庭时间|开庭日期|(?:改期|延期|推迟)(?:至|到|为)|(?:变更|调整)(?:为|至)|改为|改至|改在|定于)([：:]?)\s*\n\s*(?=20\d{2})/g, '$1$2 ');
  for (const sentence of text.split(/[。；;！!]/)) {
    // 保留日期与开庭地点间的逗号，只在另起取消、改期或材料动作时断开。
    const pieces = sentence.split(/\n|[，,](?=\s*(?:(?:因故|本次|该次|此次|上述|本案)[^，,\n]{0,8}[，,\n]\s*)?[^，,\n]{0,18}(?:取消|延期|改期|推迟|(?:变更|调整)(?:至|为)|改为|改至|改在|待定|另行通知|重新定于|现定于|提交|补交|递交|收到|收取))/)
      .map(item => cleanCjkSpaces(item) || '').filter(Boolean);
    for (let index = 0; index < pieces.length; index++) {
      let context = pieces[index];
      const lead = context.replace(HEARING_REFERENCE, '').replace(HEARING_SUBJECT, '').replace(/^审理/, '');
      if (!lead.replace(CHANGE_REASON, '') && CHANGE.test(changeLead(pieces[index + 1] || ''))) {
        context += pieces[++index];
      }
      if (CHANGE.exec(context)?.[0] === context &&
          /^(?:本次|该次|此次|上述|本案|开庭|庭审|庭前会议|听证|庭询|法庭调查|提交|补交|递交|提前提交)/.test(pieces[index + 1] || '')) {
        context += pieces[++index];
      }
      clauses.push({ page, context });
    }
  }
  return clauses;
}

/** 变更可以先说动作也可以先点明庭次，不能拿提交要求或延期申请当作庭次。 */
function hearingChange(context: string) {
  const clause = changeLead(context).replace(HEARING_REFERENCE, '');
  const before = clause.match(HEARING_SUBJECT);
  const tail = changeLead(clause.slice(before?.[0].length ?? 0).replace(/^审理/, ''));
  const action = tail.match(CHANGE);
  if (!action) return;
  const rest = tail.slice(action[0].length).replace(/^[：:\s]*/, '');
  if (/^(?:申请|材料|要求|请求|(?:提前)?(?:提交|补交|递交))/.test(rest)) return;
  const after = rest.replace(HEARING_REFERENCE, '').match(HEARING_SUBJECT);
  const subject = before?.[1] || after?.[1];
  const changedDate = /(?:至|为|到|在|定于)$/.test(action[1]);
  if (!subject && !changedDate && !/^(?:$|[，,（(]|举行|并将)/.test(rest)) return;
  return {
    title: subject ? (subject === '庭审' ? '开庭' : subject) : changedDate ? hearingTitle(rest) : undefined,
    replacement: changedDate && /^20\d{2}/.test(rest) ? rest : undefined
  };
}

/** 按非空白字符定位原页片段。展示只接合“定于”等排期动词，保留日期、改期等原文折行。 */
function hearingQuote(text: string, context: string) {
  if (text.includes(context)) return context;
  const compact = context.replace(/\s/g, '');
  const offset = text.replace(/\s/g, '').indexOf(compact);
  if (offset < 0) return context;
  let start = 0, seen = 0;
  for (let i = 0; i < text.length; i++) {
    if (/\s/.test(text[i])) continue;
    if (seen === offset) start = i;
    if (++seen === offset + compact.length) return text.slice(start, i + 1).replace(SCHEDULE_VERB_BREAK, '');
  }
  return context;
}

function scheduledHearing(page: DocumentPage, title: string, context: string, dateText: string) {
  if (dateText.match(DATE)?.length !== 1 || HEARING_NEGATED.test(dateText) || ISSUE_DATE.test(dateText)) return;
  if (!HEARING_SCHEDULE.test(context) &&
      /签发|落款|印发|发出|制发|送达日期|开庭通知书|开庭传票|公开开庭审理|本院(?:已|曾)?于.*开庭审理/.test(context)) return;
  const [draft] = parseDeadlineByRules(dateText);
  if (!draft) return;
  const place = cleanCjkSpaces(draft.place)?.replace(/(?:进行|开庭|举行)$/, '').trim() || draft.place;
  return {
    ...draft,
    ...(place !== undefined ? { place } : {}),
    title, eventType: '开庭', sourcePage: page.pageNumber, sourceLabel: sourceLabel(page), quote: hearingQuote(page.text, context)
  };
}

export function extractHearing(pages: DocumentPage[]) {
  const headText = pages.slice(0, 2).map((p) => p.text).join('\n');
  if (COMPLETED_HEARING_DOC_RE.test(headText) && !/传票|开庭通知|应到时间|应到日期|传唤时间/.test(headText)) return;

  // 单候选接口仍优先第一项安排，但须读完后续通知才能确定该庭次是否仍有效。
  const hearings = new Map<string, ReturnType<typeof scheduledHearing>>();
  const latest = new Map<string, string>();
  let last: { title: string; page: DocumentPage } | undefined;
  for (const { page, context } of pages.flatMap(hearingClauses)) {
    if (PAPERWORK.test(context) || ISSUE_DATE.test(context)) {
      last = undefined;
      continue;
    }
    const ordinal = context.match(HEARING_NUMBER)?.[0];
    const change = hearingChange(context);
    if (change) {
      const title: string | undefined = change.title || (last?.page === page ? last.title : undefined);
      if (!title) continue;
      if (last && last.page !== page && !change.replacement && !/(?:本次|该次|此次|上述|本案)/.test(context)) continue;
      // 先撤销再解析。日期不完整、无效或改成另行通知时，不能回退到上一版。
      const key = ordinal ? ordinal + title : latest.get(title) ?? title;
      latest.set(title, key);
      hearings.set(key, change.replacement ? scheduledHearing(page, title, context, change.replacement) : undefined);
      last = { title, page };
      continue;
    }
    const title = hearingTitle(context);
    if (!title || !context.match(DATE)) continue;
    const draft = scheduledHearing(page, title, context, context);
    if (draft || /原定/.test(context)) {
      const key = (ordinal || '') + title;
      latest.set(title, key);
      if (draft) hearings.set(key, draft);
      last = { title, page };
    }
  }
  return [...hearings.values()].find(Boolean);
}
