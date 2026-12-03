import type { ExcludedSyncRootInfo, SyncRootExclusionResult } from '@litigation/shared';

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: { 'X-Litigation-Workbench': '1', ...(init?.headers || {}) }
  });
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    let message = text;
    try {
      const body = JSON.parse(text) as { message?: string; error?: string };
      message = body.message || body.error || text;
    } catch { /* plain text */ }
    throw new Error(message || `HTTP ${response.status}`);
  }
  return response.json() as Promise<T>;
}

/** 同步根排除 API 独立模块，避免与并行开发的 api.ts 改动互相覆盖。 */
export const syncRootExclusionApi = {
  list: () => request<{ items: ExcludedSyncRootInfo[] }>('/api/scan/excluded-sync-roots'),
  setExcluded: (rootPath: string, excluded: boolean) =>
    request<SyncRootExclusionResult>('/api/scan/sync-roots/exclude', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rootPath, excluded })
    })
};
