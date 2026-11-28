import { createModelClient, describeActualModel, getModelRequestDefaults, resolveChatModel } from './modelProvider.js';
import type { DeadlineInput } from './workflowService.js';

export type CaseCommandKind = 'deadline' | 'artifact' | 'assistant';

export interface CaseCommandRoute {
  kind: CaseCommandKind;
  skillId?: string;
  reason: string;
}

export function routeCaseCommand(input: string): CaseCommandRoute {
  const text = input.trim();
  if (/证据(清单|目录)|案件成果|文书成果|已有成果/.test(text)) {
    return { kind: 'artifact', skillId: 'evidence-list', reason: '识别为案件成果或证据清单任务' };
  }
  if (/节点|开庭|庭期|期限|截止|举证|上诉|缴费|续封|查封|保全|会见|开庭|答辩期|履行期/.test(text)) {
    return { kind: 'deadline', reason: '识别为时间、期限或程序节点任务' };
  }
  if (/证据目录|证据清单/.test(text)) {
    return { kind: 'artifact', skillId: 'evidence-list', reason: '识别为证据清单成果任务' };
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
  const current = now.getDay();
  let delta = (target - current + 7) % 7;
  if (delta === 0) delta = 7;
  return addDays(now, delta);
}

function inferEventType(text: string): string {
  if (/开庭|庭期|庭审/.test(text)) return '开庭';
  if (/举证/.test(text)) return '举证';
  if (/上诉/.test(text)) return '上诉';
  if (/缴费|诉讼费/.test(text)) return '缴费';
  if (/续封|查封|冻结|保全/.test(text)) return '查封续期';
  return '其他';
}

export function parseDeadlineByRules(input: string, now = new Date()): DeadlineDraft[] {
  const text = input.trim();
  if (!text) return [];
  let eventDate = '';
  const absolute = text.match(/(20\d{2})[-年/.](\d{1,2})[-月/.](\d{1,2})日?/);
  if (absolute) {
    eventDate = localIsoDate(new Date(Number(absolute[1]), Number(absolute[2]) - 1, Number(absolute[3])));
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
  if (!eventDate) return [];
  const time = text.match(/(?:上午|下午|早上|晚上)?\s*(\d{1,2})[点时:：](\d{1,2})?/);
  let eventTime = '';
  if (time) {
    let hour = Number(time[1]);
    const minute = Number(time[2] || 0);
    if (/下午|晚上/.test(text) && hour < 12) hour += 12;
    if (hour <= 23 && minute <= 59) eventTime = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
  }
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
