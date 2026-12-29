import type { DeadlineRecord } from '@litigation/shared';
import { ApiError } from './api';

export type DeadlineActionVerb = '办结' | '改期' | '编辑' | '修改' | '删除' | '取消节点' | '恢复';

/** 统一待办动作错误提示：首页与案件内待办共用同一口径。 */
export function deadlineActionFailureMessage(action: DeadlineActionVerb, error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 409) {
      if (error.code === 'SHARED_SCHEDULE_READ_ONLY') return '共享节点日期和时间以案件总控为准，请在总控改期；本次未写入。';
      if (error.code === 'TARGET_CHANGED') return '删除对象或版本已变化，请重新核对影响清单后再确认；本次未删除。';
      if (error.code === 'APPROVAL_EXPIRED') return '确认已过期或已使用，请重新打开删除影响清单；本次未删除。';
      if (error.code === 'CONFIRMATION_REQUIRED') return '请重新核对删除对象与影响清单，再完成本人确认；本次未删除。';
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

export function deadlineDisplayStatus(deadline: Pick<DeadlineRecord, 'status' | 'eventDate'>, today: string): string {
  if (deadline.status === 'done') return '已办结';
  if (deadline.status === 'cancelled') return '已取消';
  return today && deadline.eventDate && deadline.eventDate < today ? '逾期' : '待办';
}

export function buildConfirmedDeadlineDelete(
  preview: { targetDigest: string; confirmationToken: string; expiresAt: string },
  expectedUpdatedAt: string,
  now = Date.now()
): { expectedUpdatedAt: string; confirmed: true; targetDigest: string; confirmationToken: string } {
  const expiresAt = Date.parse(preview.expiresAt);
  if (!Number.isFinite(expiresAt) || expiresAt <= now) throw new Error('确认已过期，请重新核对删除影响清单');
  return {
    expectedUpdatedAt,
    confirmed: true,
    targetDigest: preview.targetDigest,
    confirmationToken: preview.confirmationToken
  };
}
