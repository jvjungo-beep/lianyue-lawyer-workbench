import type { DocumentPage, PreservationExpiryDraft } from '@litigation/shared';
import { sourceLabel } from './modules/caseAnalysis/sourceLabel.js';

// Preservation-expiry extraction for intake documents. Hard rule: only dates
// explicitly printed on the document are used — never derive an expiry from
// "查封期限一年" style durations or statutory maximum terms.

const DATE = String.raw`(\d{4})\s*(?:年|[-/.])\s*(\d{1,2})\s*(?:月|[-/.])\s*(\d{1,2})\s*日?`;
const TERM = String.raw`(?:壹年|贰年|叁年|一年|二年|两年|三年|半年|[一二三四五六七八九十]+个?月|[一二三四五六七八九十]+年)`;
// Table row on 查封/扣押/冻结财产通知书: 实施保全措施时间 + 保全期限 + 保全到期日.
const TABLE_ROW_RE = new RegExp(String.raw`${DATE}\s*${TERM}\s*${DATE}`, 'g');
// Prose form: "冻结期限至 2027 年 5 月 27 日" / "查封期限自…至…".
// 以期限动词定位首日，只在同一事项内跨过起算时刻或含首日等说明。
const DECLARED_START = new RegExp(String.raw`(?:(?:期限|期间)\s*(?:为\s*)?[：:]?\s*(?:自|从)?|自|从)\s*${DATE}`);
// 仅续接起算相关词，不能把下一行的另一财产拼进本项。
const SAME_PERIOD = String.raw`(?:[\s，,（）()：:\d零一二三四五六七八九十]|起算|起计|起|开始|计算|执行|不?含|包括|当日|该日|本日|首日|起始日|上午|下午|时|点|分|秒){0,32}`;
const EXPLICIT_RANGE_RE = new RegExp(String.raw`${DECLARED_START.source}${SAME_PERIOD}至\s*${DATE}`, 'g');
const RANGE_START = new RegExp(String.raw`${DATE}${SAME_PERIOD}至`);
const PROSE_RE = new RegExp(String.raw`(?:查封|冻结|扣押|保全)[^\n。；;]{0,80}?(?:\r?\n[ \t]*(?:期限|期间)?)?至\s*${DATE}`, 'g');
// 列表中的“财产保全担保函”是提交对象。即使提交动作在上行，也不是对财产采取保全。
const PROCEDURAL_DEADLINE_RE = /补交|补正|补充提交|补缴|补件|(?:提交|递交).{0,12}(?:材料|申请书)|保全(?:申请材料|申请书|材料|担保(?:函|书|材料)|保险保函)|(?:申请|材料).{0,8}(?:递交|提交)期限/;
const PRESERVATION_RELEASED_RE = /解除|解封|撤销|已到期|期满失效/;
// 仅接回叙述递交申请这一动作的词组，不能顺带接上下一行独立裁定的法院。
const FILING = /(?:提\s*出|递\s*交|提\s*交|撤\s*回|受\s*理|收\s*到|驳\s*回)(?:\s*了)?(?:\s*(?:上\s*述|书\s*面|口\s*头|(?:财\s*产\s*)?保\s*全))*\s*(?:申\s*请|请\s*求)(?:\s*(?:之\s*)?后)?/g;
const FILED_AT_END = new RegExp(FILING.source + '(?=[，,]*$)');
const PRINTED_DATE = new RegExp(DATE);
const PRINTED_END = new RegExp(String.raw`至\s*${DATE}`);
const IMPLEMENTED_ON = new RegExp(String.raw`^(?:已经|已|现)?于${DATE}`);

function toIsoDate(year: string, month: string, day: string): string | null {
  const y = Number(year);
  const m = Number(month);
  const d = Number(day);
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
  return `${year}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function classifyProperty(text: string): string {
  if (/银行|账户|存款|余额/.test(text)) return '银行存款';
  if (/股权|股份/.test(text)) return '股权';
  if (/不动产|房产|房屋|土地/.test(text)) return '不动产';
  if (/车辆|机动车/.test(text)) return '车辆';
  return '';
}

/** 只把未结束的措施、补交动作接到紧随其后的本项期限或申请材料。 */
function joinPreservationLines(text: string): string {
  const lines: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const previous = lines.at(-1)?.trim() || '';
    const action = previous.match(/查封|冻结|扣押|保全/g)?.at(-1);
    const term = line.match(/^\s*(查封|冻结|扣押|保全)?(?:期限|期间)\s*(?:自|从|至|为|[：:])/);
    const continuesMeasure = action && ((term && (!term[1] || term[1] === action)) || /^\s*(?:自|从)\s*\d{4}/.test(line)) &&
      !PRINTED_DATE.test(previous.slice(previous.lastIndexOf(action))) && !PRESERVATION_RELEASED_RE.test(previous);
    const continuesRequest = /(?:补交|补正|补充提交|补缴|提交|递交)(?:以下|下列|上述)?(?:财产)?(?:保全(?:申请)?)?$/.test(previous)
      && /^\s*(?:(?:财产)?保全)?(?:申请书|申请材料|材料)/.test(line);
    // 法院全称或谓词中的折行仍属本项。只接回当前分句的末尾，保留相邻对象的边界。
    const tail = previous.slice(Math.max(previous.lastIndexOf('，'), previous.lastIndexOf(',')) + 1).trim();
    if (continuesMeasure || continuesRequest || continuesCourtAction(tail, line, tail !== previous)) {
      lines[lines.length - 1] += ' ' + line.trimStart();
    } else {
      lines.push(line);
    }
  }
  return lines.join('\n');
}

function precedingTableProperty(segments: string[], index: number, property: string): string {
  const parts: string[] = [];
  let nearest = property;
  for (let i = index - 1; i >= Math.max(0, index - 3); i--) {
    const row = segments[i];
    if (PRINTED_DATE.test(row) || PRESERVATION_RELEASED_RE.test(row) || PROCEDURAL_DEADLINE_RE.test(row)) break;
    const kind = classifyProperty(row);
    if (nearest && kind && nearest !== kind) break;
    nearest ||= kind;
    parts.unshift(row);
    // “账户内的存款”等通用词上方可能才是银行或账户标识，仅回溯至本项措施。
    if (/^(?:本院|依法|现)?\s*(?:查封|冻结|扣押|保全)|^\d+$/.test(row)) break;
  }
  return parts.join(' ');
}

/** 解析时折叠的换行在引句中还原，便于和原页逐字核对。 */
function originalQuote(page: string, quote: string): string {
  if (page.includes(quote)) return quote;
  const pattern = quote.split(/\s+/).map(word => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+');
  return page.match(new RegExp(pattern))?.[0] ?? quote;
}

/** 仅识别句首法院主语。连接词属于原引句，不是名称的一部分；简称沿用文头。 */
function courtSubject(value: string) {
  const start = value.replace(/\s/g, '').replace(/^(?:另行|同时|并|另)/, '');
  const match = /^(本院|法院|人民法院|[一-龥]{2,30}?人民法院)(.*)$/.exec(start);
  if (!match || /申请|要求|请/.test(match[1])) return;
  const name = match[1].length > '人民法院'.length ? match[1] : undefined;
  return { name, predicate: match[2] };
}

function continuesCourtAction(tail: string, next: string, afterComma: boolean) {
  if (!tail || tail.length > 42) return false;
  const subject = courtSubject(tail);
  if (!subject) {
    // 下一行本身有完整主语时，不能把独立标题或上一项财产拼进法院全称。
    if ((!afterComma && courtSubject(next)) || classifyProperty(tail) || PRINTED_DATE.test(tail)) return false;
    return !!courtSubject(tail + next) && beginsMeasure(tail + next);
  }
  if (!subject.name) return false;
  if (!subject.predicate) return /^(?:已|现|依法|决定|裁定)/.test(next.trimStart());
  return /^(?:已|现|依法|决定|裁定|如下|[：:])+$/.test(subject.predicate) && beginsMeasure(next);
}

function openRequest(value: string) {
  // 只看末次请求是否已有所请求的措施。日期、受词、冒号都不能代替该动作。
  // 提交、受理等动作的宾语是申请本身。只有在分句末尾才按已叙明的事项处理，
  // “提出申请：…”和随后另起的“请求某院裁定…”仍要保留其请求范围。
  const clause = measureAction(value).replace(FILED_AT_END, '');
  const parts = clause.split(/(?<!保全)申请(?!书|材料)|请求|要求|提请|拟请/);
  return parts.length > 1 && !/查封|冻结|扣押|保全/.test(parts.at(-1)!);
}

function headingCourt(text: string) {
  let previous = '';
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const court = courtSubject(line);
    if (court?.name && !openRequest(previous) &&
        (!court.predicate || /^(?:民事|刑事|行政|执行)?(?:裁定书|决定书|通知书|公告)$/.test(court.predicate))) return court.name;
    previous = line;
  }
}

export function extractPreservationExpiries(pages: DocumentPage[]): PreservationExpiryDraft[] {
  const results: PreservationExpiryDraft[] = [];
  const seen = new Set<string>();
  for (const page of pages) {
    const text = page.text || '';
    if (!/查封|冻结|扣押|保全/.test(text)) continue;
    const pageCourt = headingCourt(text);

    const extractSegments = (segments: string[]) => {
      let lastCourt = pageCourt;
      for (let index = 0; index < segments.length; index += 1) {
        const segment = segments[index].trim();
        if (!segment || PRESERVATION_RELEASED_RE.test(segment)) continue;
        TABLE_ROW_RE.lastIndex = 0;
        const hasTableRow = TABLE_ROW_RE.test(segment);
        TABLE_ROW_RE.lastIndex = 0;
        if (!hasTableRow && !/查封|冻结|扣押|保全/.test(segment)) continue;
        const property = classifyProperty(segment);
        const nearby = hasTableRow ? precedingTableProperty(segments, index, property) : '';
        const propertySummary = property || classifyProperty(nearby) || undefined;
        const actor = courtSubject(segment);
        // 日期失效只排除本项，不改变同句下一项共用的实施法院。
        if (actor && beginsMeasure(segment)) lastCourt = actor.name ?? pageCourt;
        const preservationCourt = actor ? actor.name ?? pageCourt : lastCourt;
        const pushCandidate = (expiry: string, quote: string) => {
          // 候选身份关联页、对象、引句与日期：同日不同对象分别保留，绝不按日期合并。
          const key = `${page.pageNumber}|${expiry}|${propertySummary || ''}|${quote.replace(/\s+/g, ' ')}`;
          if (seen.has(key)) return;
          seen.add(key);
          results.push({
            eventDate: expiry,
            quote: originalQuote(text, quote),
            sourcePage: page.pageNumber,
            sourceLabel: sourceLabel(page),
            propertySummary,
            preservationCourt
          });
        };

        TABLE_ROW_RE.lastIndex = 0;
        let match: RegExpExecArray | null;
        while ((match = TABLE_ROW_RE.exec(segment)) !== null) {
          const expiry = toIsoDate(match[4], match[5], match[6]);
          const implemented = toIsoDate(match[1], match[2], match[3]);
          if (!expiry || !implemented || expiry < implemented || PROCEDURAL_DEADLINE_RE.test(segment)) continue;
          // 表格行的对象描述常在日期行之前：把邻近对象标识并入引句与去重键，
          // 确保同日同类不同账户/不动产各自成为独立候选。
          pushCandidate(expiry, hasTableRow && nearby ? `${nearby} ${segment}` : segment);
        }

        PROSE_RE.lastIndex = 0;
        while ((match = PROSE_RE.exec(segment)) !== null) {
          // “补交保全申请材料”中的动作在“保全”前，核对本条至日期为止的文字。
          const context = segment.slice(0, PROSE_RE.lastIndex).replace(/\s+/g, '');
          if (PROCEDURAL_DEADLINE_RE.test(context) || requestsMeasure(context)) continue;
          const expiry = toIsoDate(match[1], match[2], match[3]);
          if (!expiry) continue;
          const start = match[0].match(DECLARED_START) ?? match[0].match(RANGE_START);
          if (start) {
            const implemented = toIsoDate(start[1], start[2], start[3]);
            if (!implemented || implemented > expiry) continue;
          }
          pushCandidate(expiry, segment);
        }
      }
    };

    // 先接回断在请求动词和受词内部的换行，避免将“申请人民法院”截读成“申请人”。
    const unwrap = (value: string) => value.replace(/\s*\n\s*/g, ' ');
    const unwrapped = text
      // 只接词内折行。“提出申请”与下一行“本院”之间的边界留给分句判断。
      .replace(FILING, unwrap)
      .replace(/(?:申\s*请|请\s*求|要\s*求|提\s*请|拟\s*请)(?:[ \t]*(?:(?:人\s*民\s*)?法\s*院|本\s*院))?/g, unwrap)
      .replace(TABLE_ROW_RE, unwrap).replace(EXPLICIT_RANGE_RE, unwrap).replace(PROSE_RE, unwrap);
    for (const sentence of unwrapped.split(/[。；;]/)) {
      extractSegments(splitPreservationClauses(joinPreservationLines(sentence)));
    }
  }
  return results;
}

/** “申请人”及“被申请人”是主体，“申请人民法院查封”仍是请求。
 *  法院已根据申请作出的措施，不能把其中的申请依据当成未决请求。 */
function measureAction(value: string) {
  return value.replace(/\s/g, '').replace(/申请人(?!民法院)/g, '当事人')
    .replace(/(?:根据|依照|应当事人|依(?=当事人|申请|请求))[^，,。；;]{0,32}?(?:申请|请求)(?=，|,|$|本院|法院|已|依法|现|裁定|决定|对|查封|冻结|扣押)/g, '')
    .replace(/(?:准许|准予)[^，,。；;]{0,32}?申请(?=，|,|$)/g, '');
}

function requestsMeasure(value: string) {
  return /申请(?!获准|已获准|书|材料)|请求|要求|拟请|提请|(?:请|拟)(?:对|查封|冻结|扣押|保全)/.test(measureAction(value));
}

/** “本院依法查封房产”和“另对房产采取查封措施”都是新的措施，不能继承前项的补件动作。 */
function beginsMeasure(value: string) {
  const clause = value.replace(/\s/g, '');
  if (PROCEDURAL_DEADLINE_RE.test(clause) || requestsMeasure(clause)) return false;
  const predicate = courtSubject(clause)?.predicate ?? clause;
  const action = measureAction(predicate).replace(IMPLEMENTED_ON, '')
    .replace(/^(?:依法|另行|另|同时|并|现|已经|已|继续|决定|裁定|如下|[：:]|予以|采取)+/, '');
  if (/^(?:续封|轮候查封|查封|冻结|扣押|保全)(?!期限|期间|到期|止|申请|材料)/.test(action)) return true;
  return /^对[^，,。；;]{1,64}?(?:依法|予以|采取|进行)?(?:查封|冻结|扣押|保全)(?!期限|期间|到期|止|申请|材料)/.test(action) &&
    !/解除|撤销/.test(action);
}

/**
 * 句号与分号已分开处理。句内按换行切分，逗号仅在后段以新的保全动词开头时才拆分，
 * 避免把“查封…，期限至…”或千分位金额 “1,000,000” 截断造成漏提。
 */
function splitPreservationClauses(text: string): string[] {
  const result: string[] = [];
  const tokens = text.split(/(\n+|[，,]|(?<=[日止）)\d])(?=(?:并|同时|另)(?:对|查封|冻结|扣押|保全)(?!期限|期间)))/);
  let current = tokens[0] || '';
  for (let index = 1; index < tokens.length; index += 2) {
    const separator = tokens[index];
    const next = tokens[index + 1] || '';
    const open = openRequest(current);
    const awaiting = requestsMeasure(current) && (open || !PROCEDURAL_DEADLINE_RE.test(current));
    const measure = beginsMeasure(next);
    const actor = courtSubject(next);
    // 请求中的法院是受词。独立实施或另起的裁定才切断请求，不能因申请书上写了日期而切断。
    const ruling = !!actor && /^(?:已|现|依法)?(?:裁定|决定)(?:如下)?[：:]?$/.test(actor.predicate);
    const independent = ruling || (measure && (!!actor || /^(?:另行|同时|并|另)?(?:裁定|决定|已)/.test(next.trim())));
    // “提出申请，某院已冻结”中有明确实施事实，即使前文没列出申请的具体措施。
    const issued = independent && (actor?.predicate.startsWith('已') || !open);
    let separate: boolean;
    if (separator.includes('\n')) {
      separate = !awaiting || issued;
    } else {
      // 只有明确截止日可帮助划分前后两项，材料中其他日期不表示本项已结束。
      const ended = PRINTED_END.test(current);
      const action = /查封|冻结|扣押|保全/.test(next);
      const newObject = ended && action && Boolean(classifyProperty(next));
      const newRequest = requestsMeasure(next) && (action || ended);
      const followingSubmission = ended && PROCEDURAL_DEADLINE_RE.test(next);
      separate = newRequest || followingSubmission || (awaiting ? issued : newObject || measure);
    }
    if (separate) {
      if (current.trim()) result.push(current.trim());
      current = next;
    } else {
      current += separator + next;
    }
  }
  if (current.trim()) result.push(current.trim());
  return result;
}
