import { createModelClient, describeActualModel, getModelRequestDefaults, resolveChatModel } from './modelProvider.js';
import type { DeadlineInput } from './workflowService.js';

export type CaseCommandKind = 'deadline' | 'artifact' | 'assistant' | 'criminal-review';

export interface CaseCommandRoute {
  kind: CaseCommandKind;
  skillId?: string;
  reason: string;
}

export function routeCaseCommand(input: string): CaseCommandRoute {
  const text = input.trim();
  const hasAnalysisIntent = /(什么|哪些|哪里|怎么|如何|为何|为什么|是否|有没有|分析|审查|核对|梳理|总结|对比|漏洞|瑕疵|承认|回应|反驳|质证|责任分配|[？?]$)/.test(text);
  const hasTimeSignal = /(20\d{2}[-年/.]\d{1,2}[-月/.]\d{1,2}|(?<!\d)\d{1,2}月\d{1,2}日?|今天|今日|明天|后天|大后天|(?:下|本|这)周[一二三四五六日天]|截止|期限|到期|日前|之前|上午|下午|中午|早上|晚上|\d{1,2}[点时:：]|[一二两三四五六七八九十]+[点时])/.test(text);
  const hasCreateOrManageDeadlineIntent = /(新增|添加|记一下|记录|登记|提醒|安排|定于|将于|改为|改期|顺延|取消|办结|创建).*(节点|开庭|庭期|期限|举证|上诉|缴费|续封|查封|保全|会见|答辩期|履行期)/.test(text)
    || /^(查看|列出).*(节点|期限)$/.test(text);
  const hasArtifactActionIntent = /(生成|制作|导出|编制|整理|查看|打开|列出).*(证据(清单|目录)|案件成果|文书成果|已有成果)/.test(text)
    || /^(证据(清单|目录)|案件成果|文书成果|已有成果)$/.test(text);
  const hasCriminalReviewCommand = /^(?:刑事阅卷|(?:开始|启动|进行|继续|恢复|暂停|取消)阅卷|(?:开始|启动|继续|恢复|暂停|取消)刑事阅卷|刑事阅卷(?:状态|进度|范围))$/.test(text)
    || /^(?:开始|启动|继续|恢复|暂停|取消).{0,6}刑事阅卷$/.test(text);

  // Dedicated operation commands never fall back to unrestricted whole-case QA.
  // Analytical questions about review notes remain ordinary model conversations.
  if (hasCriminalReviewCommand) {
    return { kind: 'criminal-review', skillId: 'criminal-review', reason: '识别为结构化刑事阅卷批次操作' };
  }

  if (/(生成|制作|出具|导出).{0,30}(委托手续|委托代理合同|辩护委托合同|授权委托书|会见信|法定代表人身份证明|律师事务所函|法律顾问合同|法律顾问服务合同)/.test(text)) {
    return { kind: 'assistant', reason: '识别为生成委托手续文书' };
  }

  if (/(开庭|庭期|这场庭|节点|期限)/.test(text) && /改期|改到|改至|顺延|取消/.test(text)) {
    return {kind:'deadline',reason:'定位原节点办理变更'};
  }
  if (
    !hasCreateOrManageDeadlineIntent
    && /庭前(?:准备|提纲|发问|补证|(?:工作)?底稿)|开庭准备|备庭|争议焦点|待证事实|发问提纲|补证清单|准备.{0,20}(?:开庭|庭审)|(?:开庭|庭审).{0,12}准备/.test(text)
  ) {
    return { kind: 'assistant', skillId: 'hearing-preparation', reason: '正在整理庭前准备底稿' };
  }
  if (hasArtifactActionIntent && !/(对方|被告|原告|审查|核对|漏洞|瑕疵|分析|质证)/.test(text)) {
    return { kind: 'artifact', skillId: 'evidence-list', reason: '识别为案件成果或证据清单任务' };
  }
  if (
    /(节点|开庭|庭期|期限|截止|举证|上诉|缴费|续封|查封|保全|会见|答辩期|履行期)/.test(text)
    && (hasCreateOrManageDeadlineIntent || (hasTimeSignal && !hasAnalysisIntent))
  ) {
    return { kind: 'deadline', reason: '识别为时间、期限或程序节点任务' };
  }
  if (/精读|阅读|这份|这份材料|扫描件|截图/.test(text)) {
    return { kind: 'assistant', skillId: 'doc-deep-read', reason: '识别为当前材料阅读任务' };
  }
  if (/归档|收件|整理材料|待确认/.test(text)) {
    return { kind: 'assistant', skillId: 'case-archive', reason: '识别为案卷整理任务' };
  }
  return { kind: 'assistant', skillId: 'case-qa', reason: '识别为本案材料办理或问答任务' };
}

export type DeadlineDraft = Omit<DeadlineInput, 'caseId' | 'operationId' | 'sourceDocId'>;

export interface DeadlineParseResult {
  drafts: DeadlineDraft[];
  parser: 'rules' | 'model';
  modelLabel?: string;
}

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

  const arabic = text.match(/(上午|下午|中午|早上|晚上)?\s*(\d{1,2})\s*[点时:：]\s*(\d{1,2}|半)?/);
  if (arabic) {
    const hour = adjustHour(Number(arabic[2]), arabic[1]);
    const minute = arabic[3] === '半' ? 30 : Number(arabic[3] || 0);
    if (hour <= 23 && minute <= 59) {
      return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
    }
  }

  const chinese = text.match(/(上午|下午|中午|早上|晚上)?\s*([零一二两三四五六七八九十]{1,3})\s*[点时](?:(半)|([零一二三四五六七八九十]{1,3})分)?/);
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

export function parseDeadlineByRules(input: string, now = new Date()): DeadlineDraft[] {
  const text = input.trim();
  if (!text) return [];
  let eventDate = '';
  // PDF 排版常在数字与年月日之间留空白（如「2026 年 12 月 23 日」），日期匹配必须容忍。
  const absolute = text.match(/(20\d{2})\s*[-年/.]\s*(\d{1,2})\s*[-月/.]\s*(\d{1,2})\s*日?/);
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
      } else if (thisYearDate) {
        eventDate = resolveCalendarDate(now.getFullYear() + 1, m, d) || '';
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

function cleanJson(raw: string): string {
  return raw.trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
}

function normalizeDraft(raw: Record<string, unknown>): DeadlineDraft | null {
  const eventDate = String(raw.eventDate || raw.event_date || '').trim();
  const title = String(raw.title || raw.event || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(eventDate) || !title) return null;
  const eventTime = String(raw.eventTime || raw.event_time || '').trim();
  return {
    eventType: String(raw.eventType || raw.event_type || '其他'),
    title: title.slice(0, 100),
    eventDate,
    eventTime: /^\d{2}:\d{2}$/.test(eventTime) ? eventTime : undefined,
    place: raw.place ? String(raw.place) : undefined,
    owner: raw.owner ? String(raw.owner) : undefined,
    notes: raw.notes ? String(raw.notes) : undefined
  };
}

export async function parseDeadlineCommand(input: string): Promise<DeadlineParseResult> {
  const text = input.trim();
  if (!text) throw new Error('请直接告诉我需要办理的事项和时间');
  const model = resolveChatModel();
  if (model.apiKey || model.isLocal) {
    try {
      const client = createModelClient(model);
      const completion = await client.chat.completions.create({
        ...getModelRequestDefaults(model),
        messages: [
          {
            role: 'system',
            content: `你是律师工作台的节点信息提取器。今天是 ${localIsoDate(new Date())}（本地时区）。只输出 JSON：{"nodes":[{"eventType":"开庭/举证/上诉/缴费/查封续期/其他","title":"简短节点名称","eventDate":"YYYY-MM-DD","eventTime":"HH:MM或空","place":"地点或空","owner":"负责人或空","notes":"备注或空"}]}。必须根据原话计算相对日期，不得编造。缺少明确日期的节点不要输出。`
          },
          { role: 'user', content: text }
        ],
        response_format: { type: 'json_object' },
        temperature: 0
      });
      const parsed = JSON.parse(cleanJson(completion.choices[0]?.message?.content || '{}')) as { nodes?: Array<Record<string, unknown>> };
      const drafts = (parsed.nodes || []).map(normalizeDraft).filter((d): d is DeadlineDraft => Boolean(d));
      if (drafts.length) return { drafts, parser: 'model', modelLabel: describeActualModel(model) };
    } catch {
      // Fall through to deterministic rules. Nothing has been persisted at this point.
    }
  }
  const drafts = parseDeadlineByRules(text);
  if (!drafts.length) {
    throw new Error('我没有识别到明确日期。请补充，例如“下周三上午九点在第二法庭开庭”。');
  }
  return { drafts, parser: 'rules' };
}
