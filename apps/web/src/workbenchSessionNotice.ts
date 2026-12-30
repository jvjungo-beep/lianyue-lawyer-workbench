export const SESSION_EXPIRED_TITLE = '当前页面未建立工作台会话';

export const SESSION_EXPIRED_GUIDE =
  '本地服务可能已重启，或本页是直接输入网址打开的。为保护办案与高危审批安全，请关闭当前页面并重新双击「启动工作台.command」，或在终端执行 pnpm start 后使用一次性启动地址重新打开。';

/**
 * 统一识别“需要重新通过启动器建立工作台会话”的状态。
 * 兼容 ApiError（status/code）、ReadState（phase/errorStatus/errorCode）以及弹窗内错误分类。
 */
export function isWorkbenchSessionRequiredError(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  if (record.phase === 'forbidden' || record.kind === 'session_required' || record.countState === 'session_required') {
    return true;
  }
  const status = record.status ?? record.errorStatus;
  const code = record.code ?? record.errorCode;
  return status === 403 && code === 'WORKBENCH_SESSION_REQUIRED';
}

export function formatNoticeTime(iso?: string): string {
  if (!iso) return '尚未成功读取';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return `上次成功 ${date.toLocaleTimeString('zh-CN', { hour12: false })}`;
}
