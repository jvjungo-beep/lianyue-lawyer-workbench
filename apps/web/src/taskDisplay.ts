/** 任务记录页与顶栏任务详情共用的状态/时间展示，避免同一状态混用内部值和中英文时间格式。 */
export const TASK_STATUS_LABELS: Record<string, string> = {
  queued: '排队中',
  running: '运行中',
  waiting_approval: '待确认',
  done: '已完成',
  failed: '失败',
  cancelled: '已取消'
};

export function taskStatusLabel(status: string | undefined, options: { staleRunning?: boolean } = {}): string {
  if (options.staleRunning && status === 'running') return '上次为运行中';
  if (!status) return '状态未知';
  return TASK_STATUS_LABELS[status] || `未知状态（${status}）`;
}

export function formatTaskDateTime(value?: string): string {
  if (!value) return '时间未知';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return value;
  return date.toLocaleString('zh-CN', { hour12: false });
}
