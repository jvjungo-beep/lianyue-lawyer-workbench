import type { CaseCommandRoute, DeadlineParseResult } from '@litigation/shared';
import {
  APPEAL_CONFIRM_RECEIPT_MESSAGE,
  FINAL_JUDGMENT_NO_APPEAL_MESSAGE,
  extractExplicitReceiptDate,
  extractFirstInstanceAppealDeadline,
  isFinalOrAppealJudgmentDoc,
  isFirstInstanceJudgmentDoc
} from './appealCandidate.js';
import { runDshWorkflow } from './dshBridge.js';
import { getBuiltinWorkflowSkill, getSkillWithBody } from './skillLoader.js';
import { validEventDate, validEventTime, type DeadlineInput } from './workflowService.js';

export type DeadlineDraft = Omit<DeadlineInput, 'caseId' | 'operationId' | 'sourceDocId'>;

function localIsoDate(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function addDays(date: Date, days: number): Date {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
}

function nextWeekday(now: Date, target: number, nextWeek: boolean): Date {
  const currentIso = now.getDay() === 0 ? 7 : now.getDay();
  const targetIso = target === 0 ? 7 : target;
  if (nextWeek) {
    return addDays(now, (7 - currentIso) + targetIso);
  }
  let delta = targetIso - currentIso;
  if (delta < 0) delta += 7;
  return addDays(now, delta);
}

const CN_DIGITS: Record<string, number> = {
  零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9
};

function parseChineseInt(raw: string): number | null {
  if (!raw) return null;
  if (raw === '十') return 10;
  if (raw.includes('十')) {
    const [tensRaw, onesRaw] = raw.split('十');
    const tens = tensRaw ? CN_DIGITS[tensRaw] : 1;
    const ones = onesRaw ? CN_DIGITS[onesRaw] : 0;
    if (tens === undefined || ones === undefined) return null;
    return tens * 10 + ones;
  }
  let value = 0;
  for (const ch of raw) {
    const d = CN_DIGITS[ch];
    if (d === undefined) return null;
    value = value * 10 + d;
  }
  return value;
}

function parseEventTime(text: string): string {
  const adjustHour = (hour: number, period?: string): number => {
    if (!period) return hour;
    if ((period === '下午' || period === '晚上') && hour < 12) return hour + 12;
    if (period === '中午' && hour >= 1 && hour <= 10) return hour + 12;
    return hour;
  };

  // Colon form requires two explicit minute digits (avoids "1: 应到时间", "编号15：...")
  const colonMatch = text.match(/(上午|下午|中午|早上|晚上)?\s*(?<!\d)(\d{1,2})\s*[:：]\s*(\d{2})(?!\d)/);
  if (colonMatch) {
    const hour = adjustHour(Number(colonMatch[2]), colonMatch[1]);
    const minute = Number(colonMatch[3]);
    if (hour <= 23 && minute <= 59) {
      return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
    }
  }

  // "点 / 时" form rejects ordinal prefixes like "第2点"
  const dianMatch = text.match(/(?<!第)(上午|下午|中午|早上|晚上)?\s*(?<!\d)(?<!第)(\d{1,2})\s*[点时]\s*(?:(\d{1,2})(?!\d)|(半))?/);
  if (dianMatch) {
    const hour = adjustHour(Number(dianMatch[2]), dianMatch[1]);
    const minute = dianMatch[4] === '半' ? 30 : Number(dianMatch[3] || 0);
    if (hour <= 23 && minute <= 59) {
      return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
    }
  }

  const chinese = text.match(/(?<!第)(上午|下午|中午|早上|晚上)?\s*(?<!第)([零一二两三四五六七八九十]{1,3})\s*[点时](?:(半)|([零一二三四五六七八九十]{1,3})分)?/);
  if (chinese) {
    const rawHour = parseChineseInt(chinese[2]);
    if (rawHour !== null) {
      const hour = adjustHour(rawHour, chinese[1]);
      const minute = chinese[3] === '半' ? 30 : chinese[4] ? (parseChineseInt(chinese[4]) ?? 0) : 0;
      if (hour <= 23 && minute <= 59) {
        return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
      }
    }
  }

  return '';
}

function inferEventType(text: string): string {
  if (/开庭|庭期|庭审/.test(text)) return '开庭';
  if (/举证/.test(text)) return '举证';
  if (/上诉/.test(text)) return '上诉';
  if (/缴费|诉讼费/.test(text)) return '缴费';
  if (/续封|查封|冻结|保全/.test(text)) return '查封续期';
  return '其他';
}

function resolveCalendarDate(year: number, month: number, day: number): string | null {
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const candidate = new Date(year, month - 1, day);
  if (candidate.getFullYear() !== year || candidate.getMonth() !== month - 1 || candidate.getDate() !== day) {
    return null;
  }
  return localIsoDate(candidate);
}

const ABSOLUTE_DATE = /(20\d{2})\s*[-年/.]\s*(\d{1,2})\s*[-月/.]\s*(\d{1,2})\s*日?/;

export function parseDeadlineByRules(input: string, now = new Date()): DeadlineDraft[] {
  const text = input.trim();
  if (!text) return [];
  let eventDate = '';
  // PDF 排版常在数字与年月日之间留空白（如「2026 年 12 月 23 日」），日期匹配必须容忍。
  const absolute = text.match(ABSOLUTE_DATE);
  if (absolute) {
    eventDate = resolveCalendarDate(Number(absolute[1]), Number(absolute[2]), Number(absolute[3])) || '';
  } else {
    const monthDay = text.match(/(?<!\d)(\d{1,2})\s*月\s*(\d{1,2})\s*日?/);
    if (monthDay) {
      const m = Number(monthDay[1]);
      const d = Number(monthDay[2]);
      const todayIso = localIsoDate(now);
      const thisYearDate = resolveCalendarDate(now.getFullYear(), m, d);
      if (thisYearDate && thisYearDate >= todayIso) {
        eventDate = thisYearDate;
      } else {
        for (let offset = 1; offset <= 4; offset++) {
          const nextDate = resolveCalendarDate(now.getFullYear() + offset, m, d);
          if (nextDate) {
            eventDate = nextDate;
            break;
          }
        }
      }
    } else if (/大后天/.test(text)) {
      eventDate = localIsoDate(addDays(now, 3));
    } else if (/后天/.test(text)) {
      eventDate = localIsoDate(addDays(now, 2));
    } else if (/明天/.test(text)) {
      eventDate = localIsoDate(addDays(now, 1));
    } else if (/今天|今日/.test(text)) {
      eventDate = localIsoDate(now);
    } else {
      const week = text.match(/(下|本|这)周([一二三四五六日天])/);
      if (week) {
        const target = '日天'.includes(week[2]) ? 0 : '一二三四五六'.indexOf(week[2]) + 1;
        eventDate = localIsoDate(nextWeekday(now, target, week[1] === '下'));
      }
    }
  }
  if (!eventDate) return [];
  const eventTime = parseEventTime(text);
  const place = text.match(/(?:在|地点[是为：]?)\s*([^，,。；;]*(?:法院|法庭|审判庭|仲裁委|看守所)[^，,。；;]*)/)?.[1]
    ?.trim()
    .replace(/(?:开庭|庭审|会见|听证)$/, '');
  return [{
    eventType: inferEventType(text),
    title: text.slice(0, 100),
    eventDate,
    eventTime: eventTime || undefined,
    place: place || undefined,
    notes: `原始指令：${text}`
  }];
}

const ASSISTANT_SKILLS = new Set(['case-qa', 'doc-deep-read', 'hearing-preparation', 'case-archive', 'retainer-documents']);
const REVIEW_START = new Set(['刑事阅卷', '开始刑事阅卷', '启动刑事阅卷', '开始阅卷']);
const REVIEW_CONTROLS = new Set(['继续阅卷', '恢复阅卷', '恢复刑事阅卷', '继续刑事阅卷', '暂停刑事阅卷', '取消刑事阅卷', '刑事阅卷进度', '刑事阅卷状态', '刑事阅卷范围']);
const EVIDENCE_SHORTCUTS = new Set(['生成本案证据目录', '整理我方现有证据并生成证据目录']);

function reviewRoute(action: 'review-preflight' | 'review-controls'): CaseCommandRoute {
  return { kind: 'criminal-review', skillId: 'criminal-review', action, reason: '进入刑事阅卷面板' };
}

function assistantRoute(skillId: string, reason: string): CaseCommandRoute {
  const selected = getSkillWithBody(skillId) || getSkillWithBody('case-qa');
  return { kind: 'assistant', skillId: selected?.id, reason };
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function stringField(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function comparableText(value: string): string {
  return value.normalize('NFKC').replace(/\s+/g, '');
}

function readCandidateSlot(raw: Record<string, unknown>, source: string, now: Date) {
  const eventDate = stringField(raw.eventDate);
  const eventTime = stringField(raw.eventTime);
  const quote = stringField(raw.quote);
  if (!validEventDate(eventDate) || (eventTime && !validEventTime(eventTime)) ||
      !quote || !comparableText(source).includes(comparableText(quote))) return;
  // Cross-check dates the native calendar parser understands. When a quote mentions
  // multiple absolute dates (e.g. reschedule from oldDate to newDate), verify against all of them.
  const normalizedQuote = quote.normalize('NFKC');
  const absoluteMatches = Array.from(normalizedQuote.matchAll(new RegExp(ABSOLUTE_DATE.source, 'g')));
  if (absoluteMatches.length > 0) {
    const resolvedDates = absoluteMatches
      .map((m) => resolveCalendarDate(Number(m[1]), Number(m[2]), Number(m[3])))
      .filter((d): d is string => Boolean(d));
    if (!resolvedDates.includes(eventDate)) return;
    const targetMatch = absoluteMatches.find(
      (m) => resolveCalendarDate(Number(m[1]), Number(m[2]), Number(m[3])) === eventDate
    );
    const tailAfterDate = targetMatch && targetMatch.index !== undefined
      ? normalizedQuote.slice(targetMatch.index + targetMatch[0].length)
      : normalizedQuote;
    const parsedTime = parseEventTime(tailAfterDate) || (absoluteMatches.length === 1 ? parseEventTime(normalizedQuote) : '');
    if (parsedTime && parsedTime !== eventTime) return;
    return { eventDate, eventTime: eventTime || undefined, quote };
  }
  const [reference] = parseDeadlineByRules(normalizedQuote, now);
  if (reference && (reference.eventDate !== eventDate || reference.eventTime !== (eventTime || undefined))) return;
  return { eventDate, eventTime: eventTime || undefined, quote };
}

const NEGATED_APPEAL_RE = /(?:不要|别|不用|无需|不必|先不)(?:记录|登记|设置|添加|新增|提醒|建)/;
const APPEAL_READ_OR_QUESTION_RE = /(?:什么|哪里|为何|为什么|怎么|分析|摘要|总结|翻译|对比|检查|看看|阅读|解读|内容|说了啥|写了啥|主要讲)/;
const APPEAL_AFFIRMATIVE_RE = /(?:拿到|收到|送达|签收|下来|出了|拿了|设置|提醒|待办|加个|登记|新增)/;

function resolveAppealFallback(text: string, now: Date): DeadlineParseResult | null {
  if (NEGATED_APPEAL_RE.test(text)) return null;
  if (isFinalOrAppealJudgmentDoc(text) && /上诉|待办|提醒|设置|登记|新增/.test(text)) {
    return { parser: 'model', drafts: [], intent: 'clarify', message: FINAL_JUDGMENT_NO_APPEAL_MESSAGE };
  }
  const appeal = extractFirstInstanceAppealDeadline(text, { now });
  if (!appeal) return null;
  if (!appeal.receiptDateConfirmed) {
    return {
      parser: 'model',
      drafts: [],
      intent: 'clarify',
      message: APPEAL_CONFIRM_RECEIPT_MESSAGE
    };
  }
  return {
    parser: 'model',
    intent: 'create',
    drafts: [{
      title: appeal.title,
      eventType: appeal.eventType,
      eventDate: appeal.eventDate,
      remindBeforeDays: appeal.remindBeforeDays,
      notes: `${appeal.notes}；原话：${text}`
    }]
  };
}

function readDeadlinePlan(value: unknown, source: string, now: Date): DeadlineParseResult {
  const raw = asRecord(value);
  const parser = 'model' as const;
  if (raw.intent === 'list' || raw.intent === 'cancel') return { parser, drafts: [], intent: raw.intent };
  if (raw.intent === 'reschedule') {
    const change = asRecord(raw.change);
    const slot = readCandidateSlot(change, source, now);
    const originalDate = stringField(change.originalDate);
    if (slot && (!originalDate || validEventDate(originalDate))) {
      return { parser, drafts: [], intent: 'reschedule', change: {
        eventType: stringField(change.eventType) || undefined, originalDate: originalDate || undefined,
        eventDate: slot.eventDate, eventTime: slot.eventTime
      } };
    }
  }
  if (raw.intent === 'create' && Array.isArray(raw.nodes)) {
    const drafts = raw.nodes.slice(0, 12).flatMap((value) => {
      const node = asRecord(value);
      const slot = readCandidateSlot(node, source, now);
      const title = stringField(node.title);
      if (!slot || !title) return [];
      return [{
        title: title.slice(0, 100), eventType: stringField(node.eventType).slice(0, 40) || '其他',
        eventDate: slot.eventDate, eventTime: slot.eventTime,
        place: stringField(node.place).slice(0, 200) || undefined,
        owner: stringField(node.owner).slice(0, 100) || undefined,
        notes: `原话：${slot.quote}`
      }];
    });
    if (drafts.length) {
      const hasAppealDraft = drafts.some((d) => /上诉/.test(d.eventType) || /上诉/.test(d.title));
      if (hasAppealDraft && isFinalOrAppealJudgmentDoc(source)) {
        const safeDrafts = drafts.filter((d) => !/上诉/.test(d.eventType) && !/上诉/.test(d.title));
        if (safeDrafts.length) return { parser, drafts: safeDrafts, intent: 'create' };
        return { parser, drafts: [], intent: 'clarify', message: FINAL_JUDGMENT_NO_APPEAL_MESSAGE };
      }
      if (hasAppealDraft && isFirstInstanceJudgmentDoc(source)) {
        const explicitReceipt = extractExplicitReceiptDate(source, now);
        const appeal = extractFirstInstanceAppealDeadline(source, { now });
        if (!explicitReceipt) {
          // 即使模型自行按「今天」算出了草稿，未明确收到/送达判决书日期前也绝不放行
          const safeDrafts = drafts.filter((d) => !/上诉/.test(d.eventType) && !/上诉/.test(d.title));
          if (safeDrafts.length) return { parser, drafts: safeDrafts, intent: 'create' };
          return { parser, drafts: [], intent: 'clarify', message: APPEAL_CONFIRM_RECEIPT_MESSAGE };
        }
        if (appeal && appeal.receiptDateConfirmed) {
          const normalized = drafts.map((d) =>
            /上诉/.test(d.eventType)
              ? {
                  ...d,
                  title: d.title || appeal.title,
                  eventDate: appeal.eventDate,
                  remindBeforeDays: appeal.remindBeforeDays,
                  notes: `${appeal.notes}；原话：${source}`
                }
              : d
          );
          return { parser, drafts: normalized, intent: 'create' };
        }
      }
      return { parser, drafts, intent: 'create' };
    }
  }
  const appealFallback = resolveAppealFallback(source, now);
  if (appealFallback) return appealFallback;
  return { parser, drafts: [], intent: 'clarify', message: '请补充明确日期，涉及改期请同时说明原节点。' };
}

function extractFirstJsonObject(text: string): string {
  const start = text.indexOf('{');
  if (start < 0) return text;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  const end = text.lastIndexOf('}');
  return end > start ? text.slice(start, end + 1) : text;
}

export function parseDshJsonObject(text: string): Record<string, unknown> {
  const withoutThink = text.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const clean = withoutThink.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  const jsonCandidate = extractFirstJsonObject(clean);
  const value: unknown = JSON.parse(jsonCandidate);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('dsh 未返回 JSON 对象');
  return value as Record<string, unknown>;
}

async function modelCommand(text: string, now: Date, context: string): Promise<Record<string, unknown>> {
  const skill = getBuiltinWorkflowSkill('case-command');
  if (!skill?.enabled) throw new Error('案件指令技能不可用');
  const prompt = [
    skill.body,
    `【本机日期】${localIsoDate(now)}`,
    context,
    `【律师当前原话】\n${JSON.stringify(text)}`
  ].filter(Boolean).join('\n\n');
  return parseDshJsonObject(await runDshWorkflow(prompt));
}

export async function routeCaseCommand(input: string, context = ''): Promise<CaseCommandRoute> {
  const text = input.trim();
  if (REVIEW_START.has(text)) return reviewRoute('review-preflight');
  if (REVIEW_CONTROLS.has(text)) return reviewRoute('review-controls');
  if (EVIDENCE_SHORTCUTS.has(text)) {
    return { kind: 'artifact', skillId: 'evidence-list', action: 'evidence-list', reason: '生成本案证据目录' };
  }
  try {
    const now = new Date();
    const result = await modelCommand(text, now, context);
    switch (result.route) {
      case 'deadline':
        return { kind: 'deadline', reason: '在案件待办中核对', deadline: readDeadlinePlan(result.deadline, text, now) };
      case 'work-log-export':
        return { kind: 'artifact', skillId: 'case-work-log-export', action: 'work-log-export', reason: '导出客户版工作日志' };
      case 'evidence-list':
        return { kind: 'artifact', skillId: 'evidence-list', action: 'evidence-list', reason: '生成本案证据目录' };
      case 'review-preflight':
      case 'review-controls':
        return reviewRoute(result.route);
      default:
        if (typeof result.route === 'string' && ASSISTANT_SKILLS.has(result.route)) {
          if (
            result.route === 'case-qa' &&
            !NEGATED_APPEAL_RE.test(text) &&
            !APPEAL_READ_OR_QUESTION_RE.test(text) &&
            APPEAL_AFFIRMATIVE_RE.test(text) &&
            isFirstInstanceJudgmentDoc(text)
          ) {
            const appeal = resolveAppealFallback(text, now);
            if (appeal) return { kind: 'deadline', reason: '在案件待办中核对收到日期', deadline: appeal };
          }
          return assistantRoute(result.route, '交给本案助手办理');
        }
    }
  } catch (err) {
    console.warn('[commandRouter] routeCaseCommand fallback to case-qa:', err instanceof Error ? err.message : String(err));
    // No inferred write or workflow switch if routing fails. The original
    // request can still go to the case conversation when its dsh is available.
  }
  return assistantRoute('case-qa', '按原话交给本案助手');
}

export async function parseDeadlineCommand(input: string): Promise<DeadlineParseResult> {
  const text = input.trim();
  if (!text) throw new Error('请直接告诉我需要办理的事项和时间');
  try {
    const now = new Date();
    const result = await modelCommand(text, now, '这是待办台账中的自然语言输入。');
    return readDeadlinePlan(result.deadline, text, now);
  } catch (err) {
    console.warn('[commandRouter] parseDeadlineCommand unavailable:', err instanceof Error ? err.message : String(err));
    const appealFallback = resolveAppealFallback(text, new Date());
    if (appealFallback) return appealFallback;
    return { parser: 'model', drafts: [], intent: 'clarify', message: '自动识别暂不可用。可手动添加，或在原节点办理改期和取消。' };
  }
}
