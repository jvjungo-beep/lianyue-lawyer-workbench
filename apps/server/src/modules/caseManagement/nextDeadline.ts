import { getDb } from '../../db.js';
import type { DeadlineInput } from '../../workflowService.js';

const ALLOWED = new Set([
  'eventType', 'title', 'eventDate', 'eventTime', 'place', 'owner', 'notes',
  'remindBeforeDays', 'propertySummary', 'preservationCourt', 'relatedDeadlineId'
]);

function invalid(message: string, field: string): never {
  throw Object.assign(new Error(message), { statusCode: 400, code: 'INVALID_NEXT_DEADLINE', field });
}

export function normalizeNextDeadline(
  next: Omit<DeadlineInput, 'caseId' | 'operationId'> & { operationId?: string },
  context: { caseId?: string; currentDeadlineId?: string } = {}
): Omit<DeadlineInput, 'caseId'> {
  if (!next || typeof next !== 'object') invalid('下一节点必须是完整对象', 'next');
  for (const key of Object.keys(next)) {
    if (!ALLOWED.has(key)) invalid(`下一节点包含不支持的字段 ${key}`, key);
  }
  const eventType = String(next.eventType || '').trim();
  const title = String(next.title || '').trim();
  const eventDate = String(next.eventDate || '').trim();
  if (!eventType || !title || !eventDate) invalid('下一节点类型、标题和日期均必填', 'next');
  const date = new Date(`${eventDate}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(eventDate) || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== eventDate) {
    invalid('下一节点日期无效', 'eventDate');
  }
  if (next.eventTime && !/^([01]\d|2[0-3]):[0-5]\d$/.test(next.eventTime)) {
    invalid('下一节点时间无效', 'eventTime');
  }
  if (next.relatedDeadlineId) {
    const related = getDb().prepare('SELECT id,case_id FROM deadlines WHERE id=?').get(next.relatedDeadlineId) as
      { id: string; case_id: string } | undefined;
    if (!related) invalid('下一节点关联的原父节点不存在', 'relatedDeadlineId');
    if (context.caseId && related.case_id !== context.caseId) {
      invalid('下一节点不能关联其他案件的节点', 'relatedDeadlineId');
    }
    if (context.currentDeadlineId && related.id !== context.currentDeadlineId) {
      // 仅允许关联当前被办结节点作为父节点，禁止跳接无关节点。
      invalid('下一节点只能关联当前办结事项', 'relatedDeadlineId');
    }
  }
  return { ...next, eventType, title, eventDate };
}
