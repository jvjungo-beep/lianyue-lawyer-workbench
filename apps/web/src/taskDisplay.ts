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

export function formatTaskElapsedSeconds(startIso?: string, endIso?: string): string {
  if (!startIso || !endIso) return '耗时未知';
  const start = Date.parse(startIso);
  const end = Date.parse(endIso);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return '耗时未知';
  return `${Math.max(0, Math.floor((end - start) / 1000))} 秒`;
}

export function formatBusinessDateTime(value?: string): string {
  if (!value) return '时间未知';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return value;
  const parts = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).formatToParts(date);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((item) => item.type === type)?.value || '';
  return `${part('year')}-${part('month')}-${part('day')} ${part('hour')}:${part('minute')}`;
}
