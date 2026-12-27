import type { DatabaseSync } from 'node:sqlite';
import { RemoteCollabError } from './remoteClient.js';
import { getProfileCredential } from './logProfiles.js';

export function normalizeWorkLogV2BaseUrl(raw: string): string {
  let url: URL;
  try { url = new URL(raw); } catch { throw new RemoteCollabError('中央服务地址格式无效', 400, 'INVALID_BASE_URL'); }
  const loopback = ['127.0.0.1', 'localhost', '::1'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) {
    throw new RemoteCollabError('中央服务仅允许 HTTPS（本机回环测试允许 HTTP）', 400, 'INVALID_BASE_URL');
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new RemoteCollabError('中央服务地址不得包含凭据、查询或片段', 400, 'INVALID_BASE_URL');
  }
  return raw.replace(/\/+$/, '');
}

export async function workLogV2Request<T>(profileId: string, input: {
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  path: string;
  body?: unknown;
  operationId?: string;
  timeoutMs?: number;
}): Promise<T> {
  const credential = getProfileCredential(profileId);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), input.timeoutMs || 15_000);
  try {
    const response = await fetch(`${credential.baseUrl}${input.path}`, {
      method: input.method,
      headers: {
        Authorization: `Bearer ${credential.token}`,
        Accept: 'application/json',
        'X-Collab-Protocol': '2',
        ...(input.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(input.operationId ? { 'Idempotency-Key': input.operationId } : {})
      },
      ...(input.body !== undefined ? { body: JSON.stringify(input.body) } : {}),
      signal: controller.signal
    });
    const text = await response.text();
    let parsed: any = {};
    if (text) {
      try { parsed = JSON.parse(text); }
      catch { throw new RemoteCollabError('中央返回了不可识别的响应', 503, 'INVALID_REMOTE_RESPONSE'); }
    }
    if (!response.ok) {
      const errorObject = parsed?.error && typeof parsed.error === 'object' ? parsed.error : parsed;
      const code = typeof errorObject?.code === 'string' ? errorObject.code : `HTTP_${response.status}`;
      const message = typeof errorObject?.message === 'string'
        ? errorObject.message
        : typeof parsed?.error === 'string' ? parsed.error : `中央请求失败（${response.status}）`;
      throw new RemoteCollabError(message, response.status, code,
        errorObject?.details && typeof errorObject.details === 'object' ? errorObject.details : {});
    }
    return parsed as T;
  } catch (error) {
    if (error instanceof RemoteCollabError) throw error;
    throw new RemoteCollabError('中央协作暂时不可达，原稿和操作号已保留', 503, 'REMOTE_UNAVAILABLE');
  } finally {
    clearTimeout(timeout);
  }
}
