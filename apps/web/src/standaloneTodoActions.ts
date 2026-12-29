import type { StandaloneTodoRecord } from '@litigation/shared';

interface StandaloneTodoActionDeps {
  complete: (id: string, expectedUpdatedAt: string) => Promise<unknown>;
  reschedule: (id: string, eventDate: string, expectedUpdatedAt: string) => Promise<unknown>;
  remove: (id: string, expectedUpdatedAt: string) => Promise<unknown>;
}

function validDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export async function runStandaloneTodoAction(input: {
  action: 'complete' | 'reschedule' | 'delete';
  todo: StandaloneTodoRecord;
  eventDate?: string;
  confirmed?: boolean;
}, deps: StandaloneTodoActionDeps): Promise<void> {
  if (input.action === 'complete') { await deps.complete(input.todo.id, input.todo.updatedAt); return; }
  if (input.action === 'reschedule') {
    if (!input.eventDate || !validDate(input.eventDate)) throw new Error('请选择有效日期');
    await deps.reschedule(input.todo.id, input.eventDate, input.todo.updatedAt);
    return;
  }
  if (input.confirmed !== true) throw new Error('删除未立项提醒需要二次确认');
  await deps.remove(input.todo.id, input.todo.updatedAt);
}
