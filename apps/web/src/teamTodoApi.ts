import type { AddTeamTodoEventInput, CreateTeamTodoInput, TeamTodoConfigPatch } from '@litigation/shared';
import { ApiError, api } from './api';

export interface TeamTodoWechatSender {
  fromUserId: string;
  displayName?: string;
  lastMessageAt?: string;
}

/** 与主 agent 已接入的 api 方法一一对应，设置页额外复用现有微信状态。 */
export const teamTodoApi = {
  getOverview: () => api.getTeamTodoOverview(),
  getConfig: () => api.getTeamTodoConfig(),
  updateConfig: (patch: TeamTodoConfigPatch) => api.updateTeamTodoConfig(patch),
  createTodo: (input: CreateTeamTodoInput) => api.createTeamTodo(input),
  addEvent: (id: string, input: AddTeamTodoEventInput) => api.addTeamTodoEvent(id, input),
  bindWechatUser: (input: { fromUserId: string; personKey: string }) => api.bindWechatUser(input),

  /** 只读取状态中的最近发送人标识，不读取或暴露任何微信凭据。 */
  async getRecentWechatSenders(): Promise<TeamTodoWechatSender[]> {
    const status = await api.wechatStatus();
    const result: TeamTodoWechatSender[] = [];
    const seen = new Set<string>();
    const append = (fromUserId: string | undefined, lastMessageAt?: string) => {
      const normalized = fromUserId?.trim();
      if (!normalized || seen.has(normalized)) return;
      seen.add(normalized);
      result.push({ fromUserId: normalized, lastMessageAt });
    };
    append(status.lastFromUserId);
    for (const entry of status.recentResults || []) append(entry.fromUserId, entry.at);
    return result;
  }
};

export function isTeamTodoConflictError(error: unknown): boolean {
  if (error instanceof ApiError) {
    return error.status === 409 || error.code?.toLocaleLowerCase().includes('conflict') === true;
  }
  if (!error || typeof error !== 'object') return false;
  const record = error as { status?: unknown; code?: unknown };
  return record.status === 409 || (typeof record.code === 'string' && record.code.toLocaleLowerCase().includes('conflict'));
}
