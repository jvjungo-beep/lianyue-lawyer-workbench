/**
 * 一审判决法定上诉期提醒计算器。
 *
 * 业务口径：
 * - 民事 / 行政（及未标明刑事的）一审判决：自**实际收到/送达判决书之日**起 **15 日**（《民诉法》第 171 条、《行诉法》第 85 条），提前提醒 `[10, 5, 3, 1]` 天；
 * - 刑事（及刑事附带民事）一审判决：自实际收到/送达之次日起 **10 日**（《刑诉法》第 230 条），提前提醒 `[7, 3, 1]` 天；
 * - **收到日期确认红线**：判决书**落款日期**（签发/作出日期）往往不是实际收到/送达日期；缺少明确绑定判决书的收到/送达日期时，绝不默默用落款日期或假定今天算出届满日，而是返回 `receiptDateConfirmed: false` 的「待确认送达日」提醒，引导律师先确认实际收到日期；
 * - 二审 / 终审 / 再审判决不生成上诉期待办；
 * - 保全红线隔离：本模块**仅**适用于一审判决法定上诉期，严禁用于推算任何财产保全到期日。
 */

export const FIRST_INSTANCE_APPEAL_DAYS = 15;
export const CRIMINAL_FIRST_INSTANCE_APPEAL_DAYS = 10;

export const APPEAL_CONFIRM_RECEIPT_MESSAGE =
  '请先确认实际收到/送达判决书的日期（注意：判决书落款日期往往不是实际收到日期，请勿直接按落款日期起算）。确认后我将按民事/行政 +15 日（刑事 +10 日）计算上诉期届满日。';

export const FINAL_JUDGMENT_NO_APPEAL_MESSAGE =
  '检测到二审/终审/再审判决，通常不适用常规上诉期，已拦截自动生成上诉待办。如需申请再审或其他期限提醒，请手动补充具体日期。';

export interface AppealDeadlineCandidate {
  eventType: '上诉';
  title: string;
  /** 基准日期（YYYY-MM-DD）：明确收到日，或未确认时为收件/登记当天（仅用于提醒核对，非落款日期） */
  baseDate: string;
  /** 是否取自明确绑定判决书的收到/送达日期 */
  baseDateExplicit: boolean;
  /** true = 已获得明确收到/送达日并计算届满日；false = 必须先向用户确认收到判决书日期 */
  receiptDateConfirmed: boolean;
  /** 法定上诉期天数（民事/行政 15，刑事 10） */
  days: number;
  /** 待办日期（YYYY-MM-DD）：confirmed 时为届满日，未确认时为待核对当天 */
  eventDate: string;
  remindBeforeDays: number[];
  isCriminal: boolean;
  notes: string;
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

export function todayLocalIso(now = new Date()): string {
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
}

/** 按日历日加减天数（使用 UTC 避免夏令时偏移）。 */
export function computeAppealDeadlineDate(baseIsoDate: string, days = FIRST_INSTANCE_APPEAL_DAYS): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(baseIsoDate || '').trim());
  if (!m) throw new Error(`无效的基准日期：${baseIsoDate}`);
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  dt.setUTCDate(dt.getUTCDate() + days);
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}

function resolveCalendarIso(year: number, month: number, day: number): string | null {
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (dt.getUTCFullYear() !== year || dt.getUTCMonth() !== month - 1 || dt.getUTCDate() !== day) return null;
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

function normalizeCompact(text: string): string {
  return String(text || '').normalize('NFKC').replace(/\s+/g, '');
}

const NON_JUDGMENT_DOC_NEAR_RE =
  /起诉状|诉状|反诉状|答辩状|申请书|证据|材料|上诉状|传票|裁定书?|函件|缴费|立案|受理通知|通知书|回执/;

function isCleanJudgmentReceiptContext(text: string, matchIndex: number, matchLen: number): boolean {
  const after = text.slice(matchIndex + matchLen, matchIndex + matchLen + 14);
  const before = text.slice(Math.max(0, matchIndex - 14), matchIndex);
  // Reject "收到起诉状 / 收到被告证据 / 受理通知书送达" even if "判决" appears elsewhere in the document.
  if (NON_JUDGMENT_DOC_NEAR_RE.test(after)) return false;
  if (/起诉状|诉状|反诉状|答辩状|申请书|证据|材料|上诉状|传票|裁定书?/.test(before)) return false;
  return true;
}

/**
 * 严格识别明确绑定「判决书/判决」的实际收到/送达/签收日期。
 * 绝不把判决书正文里的「收到起诉状/证据」、也绝不把「宣判日/落款日」误认作收到日。
 */
export function extractExplicitReceiptDate(text: string, now = new Date()): string | null {
  const source = String(text || '').normalize('NFKC');
  if (!source.trim() || !/判决/.test(source)) return null;

  // 1) 明确相对日（仅限简短口语指令，如「今天收到一审判决」「昨天送达的一审判决」）
  if (source.length <= 120) {
    const relPatterns: Array<{ re: RegExp; groupIdx: number }> = [
      { re: /(今天|今日|昨天|昨日|前天)(?:实际)?(?:收到|送达|签收)(?:了|到|的|本|该|一审|民事|行政|刑事|附带民事){0,6}判决/, groupIdx: 1 },
      { re: /判决书?(?:是|于)?(今天|今日|昨天|昨日|前天)(?:实际)?(?:收到|送达|签收)/, groupIdx: 1 }
    ];
    for (const { re, groupIdx } of relPatterns) {
      const m = re.exec(source);
      if (!m || m.index === undefined) continue;
      if (!isCleanJudgmentReceiptContext(source, m.index, m[0].length)) continue;
      const word = m[groupIdx];
      const delta = word === '前天' ? -2 : (word === '昨天' || word === '昨日') ? -1 : 0;
      return computeAppealDeadlineDate(todayLocalIso(now), delta);
    }
  }

  // 2) 绝对日期紧邻「收到/送达/签收」且明确修饰「判决」
  const absJudgmentPatterns = [
    /(20\d{2})\s*[-年/.]\s*(\d{1,2})\s*[-月/.]\s*(\d{1,2})\s*日?\s*(?:实际)?(?:收到|送达|签收)(?:了|到|的|本|该|一审|民事|行政|刑事|附带民事){0,6}判决/,
    /判决书?(?:实际)?(?:收到|送达|签收)(?:日期|时间)?[：:为于在是]?\s*(20\d{2})\s*[-年/.]\s*(\d{1,2})\s*[-月/.]\s*(\d{1,2})\s*日?/,
    /(?:实际)?(?:收到|送达|签收)(?:了|到|的|本|该|一审|民事|行政|刑事|附带民事){0,6}判决书?(?:的)?(?:日期|时间)?[：:为于在是]?\s*(20\d{2})\s*[-年/.]\s*(\d{1,2})\s*[-月/.]\s*(\d{1,2})\s*日?/,
    /判决书?(?:是|于)?\s*(20\d{2})\s*[-年/.]\s*(\d{1,2})\s*[-月/.]\s*(\d{1,2})\s*日?\s*(?:实际)?(?:收到|送达|签收)/
  ];
  for (const re of absJudgmentPatterns) {
    const match = re.exec(source);
    if (!match || match.index === undefined) continue;
    if (!isCleanJudgmentReceiptContext(source, match.index, match[0].length)) continue;
    const iso = resolveCalendarIso(Number(match[1]), Number(match[2]), Number(match[3]));
    if (iso) return iso;
  }

  // 3) 简短口语指令中明确写出「送达日(期)/收到日(期)：YYYY-MM-DD」，且无其他非判决文书干扰
  if (source.length <= 120 && !NON_JUDGMENT_DOC_NEAR_RE.test(source)) {
    const shortMatch = /(?:送达|收到|签收)(?:日期|日|时间)?[：:为于在]?\s*(20\d{2})\s*[-年/.]\s*(\d{1,2})\s*[-月/.]\s*(\d{1,2})\s*日?/.exec(source);
    if (shortMatch) {
      const iso = resolveCalendarIso(Number(shortMatch[1]), Number(shortMatch[2]), Number(shortMatch[3]));
      if (iso) return iso;
    }
    const shortRev = /(20\d{2})\s*[-年/.]\s*(\d{1,2})\s*[-月/.]\s*(\d{1,2})\s*日?\s*(?:实际)?(?:收到|送达|签收)/.exec(source);
    if (shortRev) {
      const iso = resolveCalendarIso(Number(shortRev[1]), Number(shortRev[2]), Number(shortRev[3]));
      if (iso) return iso;
    }
  }

  return null;
}

// 归一化去空白并放行法院代字里的数字/字母（如（2026）粤03民终83号、（2026）粤 03 民再 12 号）
const FINAL_OR_APPEAL_CASE_NO_RE =
  /\(\d{4}\)[a-zA-Z0-9\u4e00-\u9fa5]{1,12}(?:民终|行终|刑终|民再|行再|刑再|民申)/;

const FINAL_OR_APPEAL_TEXT_RE =
  /(?:二审|终审|再审)(?:民事|行政|刑事)?判决|本院二审|二审审理|二审程序|本案系二审|本判决为终审判决|系终审判决|终审判决|不得上诉|维持原判/;

const FIRST_INSTANCE_JUDGMENT_RE =
  /一审(?:民事|行政|刑事|附带民事)?判决|(?:民事|行政|刑事|附带民事)判决书|如不服本判决/;

const EXPLICIT_CRIMINAL_JUDGMENT_RE = /刑事(?:附带民事)?(?:一审)?判决/;
const TEN_DAY_APPEAL_RE = /十日内.{0,12}上诉/;

export function isFinalOrAppealJudgmentDoc(
  text: string,
  docType?: string | null,
  fileName?: string | null
): boolean {
  const compact = normalizeCompact(`${docType || ''}\n${fileName || ''}\n${text || ''}`);
  if (!compact) return false;
  if (FINAL_OR_APPEAL_CASE_NO_RE.test(compact)) return true;
  if (FINAL_OR_APPEAL_TEXT_RE.test(compact)) return true;
  return false;
}

export function isFirstInstanceJudgmentDoc(
  text: string,
  docType?: string | null,
  fileName?: string | null
): boolean {
  const combined = `${docType || ''}\n${fileName || ''}\n${text || ''}`;
  if (!/判决/.test(combined)) return false;
  if (isFinalOrAppealJudgmentDoc(text, docType, fileName)) return false;
  if (/如不服本判决.{0,60}上诉/.test(combined)) return true;
  return FIRST_INSTANCE_JUDGMENT_RE.test(combined);
}

export function isCriminalAppealJudgment(
  text: string,
  docType?: string | null,
  fileName?: string | null
): boolean {
  const combined = `${docType || ''}\n${fileName || ''}\n${text || ''}`;
  if (EXPLICIT_CRIMINAL_JUDGMENT_RE.test(combined)) return true;
  return TEN_DAY_APPEAL_RE.test(combined) && !/十五日|15\s*日/.test(combined);
}

/**
 * 从文书正文或自然语言指令提取一审判决上诉期候选。
 * - 非一审判决或二审/终审/再审判决返回 null；
 * - 明确绑定判决书的收到/送达日存在时：按 +15（刑事 +10）计算届满日（`receiptDateConfirmed: true`）；
 * - 缺失实际收到/送达日时：返回 `receiptDateConfirmed: false` 的「待确认送达日」提醒（绝不拿落款日期或今天冒充已确认送达日）。
 */
export function extractFirstInstanceAppealDeadline(
  text: string,
  options: {
    docType?: string | null;
    fileName?: string | null;
    /** 缺少明确送达/签收日时用于放置「待确认送达日」提醒的当天日期（YYYY-MM-DD） */
    fallbackBaseDate?: string;
    caseLabel?: string;
    now?: Date;
  } = {}
): AppealDeadlineCandidate | null {
  if (!isFirstInstanceJudgmentDoc(text, options.docType, options.fileName)) return null;
  const now = options.now || new Date();
  const isCriminal = isCriminalAppealJudgment(text, options.docType, options.fileName);
  const days = isCriminal ? CRIMINAL_FIRST_INSTANCE_APPEAL_DAYS : FIRST_INSTANCE_APPEAL_DAYS;
  const explicitBase = extractExplicitReceiptDate(text, now);
  const suffix = options.caseLabel ? `：${options.caseLabel}` : '';
  const lawNote = isCriminal
    ? '刑事一审判决法定上诉期为 10 日（《刑事诉讼法》第 230 条）'
    : '一审判决法定上诉期为 15 日（《民事诉讼法》第 171 条 / 《行政诉讼法》第 85 条）';

  if (explicitBase) {
    const eventDate = computeAppealDeadlineDate(explicitBase, days);
    return {
      eventType: '上诉',
      title: `${isCriminal ? '刑事' : ''}一审判决上诉期届满${suffix}`,
      baseDate: explicitBase,
      baseDateExplicit: true,
      receiptDateConfirmed: true,
      days,
      eventDate,
      remindBeforeDays: isCriminal ? [7, 3, 1] : [10, 5, 3, 1],
      isCriminal,
      notes: `${lawNote}；依据收到/送达日 ${explicitBase} + ${days} 日计算（请确认该日期为实际收到判决书日期，而非判决书落款日期）`
    };
  }

  const baseDate = options.fallbackBaseDate || todayLocalIso(now);
  return {
    eventType: '上诉',
    title: `【待确认送达日】核对${isCriminal ? '刑事' : ''}一审判决收到日期并设置上诉期${suffix}`,
    baseDate,
    baseDateExplicit: false,
    receiptDateConfirmed: false,
    days,
    eventDate: baseDate,
    remindBeforeDays: [],
    isCriminal,
    notes: `${lawNote}；系统未按判决书落款日期起算（落款日期往往不是实际收到/送达日期）。请先确认实际收到/电子送达日期，再按 +${days} 日准确设置上诉期届满日。`
  };
}
