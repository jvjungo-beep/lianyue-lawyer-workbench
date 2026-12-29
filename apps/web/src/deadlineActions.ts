import { ApiError } from './api';

export type DeadlineActionVerb = '办结' | '改期' | '编辑' | '修改' | '删除' | '取消节点' | '恢复';

/** 统一待办动作错误提示：首页与案件内待办共用同一口径。 */
export function deadlineActionFailureMessage(action: DeadlineActionVerb, error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 409) {
      if (error.code === 'SHARED_SCHEDULE_READ_ONLY') return '共享节点日期和时间以案件总控为准，请在总控改期；本次未写入。';
      return '该待办已在其他页面变更，已刷新清单，请重新核对后再操作。';
    }
    if (error.status === 404) {
      if (error.code === 'DEADLINE_NOT_FOUND') return '该待办已不存在，已刷新清单。';
      return `当前工作台后端版本不支持${action}待办。请更新并重启本机工作台服务后重试。`;
    }
  }
  return `${action}失败，${error instanceof Error ? error.message : String(error)}`;
}

/** 409 版本冲突与 404 已不存在均需刷新清单后再操作。 */
export function shouldRefreshAfterDeadlineFailure(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 409 || error.status === 404);
}
