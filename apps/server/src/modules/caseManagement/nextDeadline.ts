import { getDb } from '../../db.js';
import type { DeadlineInput } from '../../workflowService.js';

const FIELDS = [
  'eventType', 'title', 'eventDate', 'eventTime', 'place', 'owner', 'notes',
  'remindBeforeDays', 'propertySummary', 'preservationCourt', 'relatedDeadlineId'
] as const;
type NextDeadline = Pick<DeadlineInput, typeof FIELDS[number]>;

function invalid(message: string, field: string): never {
  throw Object.assign(new Error(message), { statusCode: 400, code: 'INVALID_NEXT_DEADLINE', field });
}

/** 以固定顺序重建下一节点。父节点和来源操作号均不能由客户端任意指定。 */
export function normalizeNextDeadline(
  next: NextDeadline,
  context: { caseId?: string; currentDeadlineId?: string; shared?: boolean } = {}
): NextDeadline {
  if (!next || typeof next !== 'object' || Array.isArray(next)) invalid('下一节点必须是完整对象', 'next');
  for (const key of Object.keys(next)) {
    if (!FIELDS.some(field => field === key)) invalid('下一节点包含不支持的字段', key);
  }
  const result = {} as NextDeadline;
  for (const field of FIELDS) {
    const value = next[field];
    if (field === 'remindBeforeDays') {
      if (value === undefined) continue;
      if (!Array.isArray(value) || value.some(day => !Number.isInteger(day) || day < 1 || day > 365)) {
        invalid('提醒天数必须为 1 至 365 的整数', field);
      }
      result.remindBeforeDays = [...new Set(value)].sort((a, b) => b - a);
      continue;
    }
    if (value === undefined && !['eventType','title','eventDate'].includes(field)) continue;
    if (typeof value !== 'string') invalid('下一节点字段必须为文字', field);
    const text = value.trim();
    if (!text && ['eventType','title','eventDate','relatedDeadlineId'].includes(field)) invalid('下一节点缺少必填字段', field);
    if (text) result[field] = text;
  }
  const date = new Date(`${result.eventDate}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(result.eventDate) || !Number.isFinite(date.getTime()) ||
      date.toISOString().slice(0, 10) !== result.eventDate) invalid('下一节点日期无效', 'eventDate');
  if (result.eventTime && !/^([01]\d|2[0-3]):[0-5]\d$/.test(result.eventTime)) invalid('下一节点时间无效', 'eventTime');
  if (result.relatedDeadlineId) {
    if (context.currentDeadlineId && result.relatedDeadlineId !== context.currentDeadlineId) {
      invalid('下一节点只能关联当前办结事项', 'relatedDeadlineId');
    }
    if (!context.shared) {
      const related = getDb().prepare('SELECT case_id FROM deadlines WHERE id=? AND deleted_at IS NULL').get(result.relatedDeadlineId);
      if (!related || (context.caseId && related.case_id !== context.caseId)) invalid('请核对本案原节点', 'relatedDeadlineId');
    }
  }
  if (context.shared) {
    for (const field of FIELDS) {
      if (result[field] !== undefined && !['title','eventDate','eventType','relatedDeadlineId'].includes(field)) {
        invalid('总控只支持下一节点日期和标题，附加信息请到总控办理', field);
      }
    }
    if (result.eventType !== '其他') invalid('下一节点类型请到总控核实办理', 'eventType');
  }
  return result;
}
