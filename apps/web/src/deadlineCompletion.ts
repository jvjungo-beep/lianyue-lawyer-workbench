import type { DeadlineRecord } from '@litigation/shared';

export function validDeadlineDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export interface DeadlineCompletionReceipt {
  completed?: DeadlineRecord;
  next?: DeadlineRecord;
  operationId?: string;
  state?: 'committed' | 'partial' | 'unknown' | 'running' | string;
  replayed?: boolean;
}

export function isDeadlineCompletionReceiptVerified(receipt: DeadlineCompletionReceipt, deadlineId: string): boolean {
  return receipt.completed?.id === deadlineId && receipt.completed.status === 'done';
}

export function deadlineCompletionReceiptMessage(receipt: DeadlineCompletionReceipt, hasResult: boolean): string {
  if (receipt.state === 'partial') return '当前项已办结，下一节点待到总控核实';
  if (receipt.state === 'unknown' || receipt.state === 'running') {
    return `办结结果待核实，请按操作号 ${receipt.operationId || '待核对'} 查询；不会自动重发`;
  }
  return [
    '已办结',
    hasResult ? '备注已保存' : '',
    receipt.next ? `已创建下一节点《${receipt.next.title}》` : ''
  ].filter(Boolean).join('，');
}

export function buildDeadlineCompletion(input: {
  deadline: DeadlineRecord;
  result: string;
  next: { title: string; eventDate: string };
  operationId: string;
}): { kind: 'submit' | 'review'; reason?: string; payload?: {
  expectedUpdatedAt: string; result?: string; operationId: string;
  next?: { eventType: string; title: string; eventDate: string; propertySummary?: string; preservationCourt?: string; relatedDeadlineId?: string; remindBeforeDays?: number[] };
} } {
  const title = input.next.title.trim();
  const eventDate = input.next.eventDate.trim();
  if (title && !eventDate) return { kind: 'review', reason: '已填写下一节点，请选择日期，或清空下一节点后仅办结当前事项' };
  const result = input.result.trim();
  const isPreservation = /保全|续封/.test(input.deadline.eventType);
  const next = eventDate ? {
    eventType: isPreservation ? '保全到期' : '其他',
    title: title || (isPreservation ? '下一次保全到期' : '后续跟进'), eventDate,
    ...(isPreservation ? {
      propertySummary: input.deadline.propertySummary,
      preservationCourt: input.deadline.preservationCourt,
      relatedDeadlineId: input.deadline.id,
      remindBeforeDays: [30, 15, 7, 1]
    } : {})
  } : undefined;
  if (eventDate && !validDeadlineDate(eventDate)) throw new Error('下一节点请选择有效日期');
  return {
    kind: 'submit',
    payload: {
      expectedUpdatedAt: input.deadline.updatedAt,
      ...(result ? { result } : {}),
      operationId: input.operationId,
      ...(next ? { next } : {})
    }
  };
}
