import type { CaseDocument, RetainerFieldIssue } from '@litigation/shared';

export interface LedgerStatus {
  initialized: boolean;
  rootPath: string;
  recommendedRoot: string;
  hasExistingData: boolean;
  files: Record<string, boolean>;
  storageInNutstore?: boolean;
  nutstoreWarning?: string;
}

export const BASE = '';

export class ApiError extends Error {
  readonly missing?: string[];
  readonly template?: string;
  readonly requestId?: string;
  readonly field?: string;
  readonly fieldPaths?: RetainerFieldIssue[];
  readonly details: Record<string, unknown>;

  constructor(
    message: string,
    public readonly status: number,
    public readonly code?: string,
    details: Record<string, unknown> = {}
  ) {
    super(message);
    this.name = 'ApiError';
    this.details = details;
    this.missing = Array.isArray(details.missing) ? details.missing.filter((item): item is string => typeof item === 'string') : undefined;
    this.template = typeof details.template === 'string' ? details.template : undefined;
    this.requestId = typeof details.requestId === 'string' ? details.requestId : undefined;
    this.field = typeof details.field === 'string' ? details.field : undefined;
    this.fieldPaths = Array.isArray(details.fieldPaths) ? (details.fieldPaths as RetainerFieldIssue[]) : undefined;
  }
}

export interface CaseActivationToken {
  caseId: string;
  epoch: number;
}

export class StaleCaseResponseError extends Error {
  constructor() {
    super('旧案件响应已过期：当前案件已切换，结果不得写入新案件');
    this.name = 'StaleCaseResponseError';
  }
}

/** One activation epoch shared by every case-scoped async operation. */
export class CaseActivationEpoch {
  private epoch = 0;
  private activeCaseId: string | null = null;

  get currentCaseId(): string | null { return this.activeCaseId; }

  activate(caseId: string): CaseActivationToken {
    this.activeCaseId = caseId;
    return { caseId, epoch: ++this.epoch };
  }

  current(): CaseActivationToken | null {
    return this.activeCaseId ? { caseId: this.activeCaseId, epoch: this.epoch } : null;
  }

  invalidate(): void {
    this.activeCaseId = null;
    this.epoch += 1;
  }

  isCurrent(token: CaseActivationToken): boolean {
    return token.epoch === this.epoch && token.caseId === this.activeCaseId;
  }

  async guard<T>(token: CaseActivationToken, response: Promise<T>): Promise<T> {
    const value = await response;
    if (!this.isCurrent(token)) throw new StaleCaseResponseError();
    return value;
  }
}

export function selectCurrentCaseDocument(
  documents: CaseDocument[],
  selectedDocId: string | null,
  currentCaseId: string | null
): CaseDocument | null {
  if (!selectedDocId || !currentCaseId) return null;
  return documents.find((doc) => doc.id === selectedDocId && doc.caseId === currentCaseId) || null;
}

export const CHAT_CANCEL_REQUEST_FAILED = 'chat-cancel-request-failed';
export const CHAT_CASE_ACTIVATION_ABORT = 'chat-case-activation';
export const CHAT_CANCEL_CONFIRMED = 'chat-cancel-confirmed';

let workbenchSessionToken = '';

/** 仅测试或受控启动设置：令牌只存内存，不写 localStorage/sessionStorage。 */
export function setWorkbenchSessionToken(token: string): void {
  workbenchSessionToken = token;
}

export function getWorkbenchSessionTokenForClient(): string {
  return workbenchSessionToken;
}

export async function ensureWorkbenchSessionToken(): Promise<string> {
  if (workbenchSessionToken) return workbenchSessionToken;
  if (typeof window === 'undefined') return '';
  try {
    const res = await fetch(`${BASE}/api/workbench/session`, { credentials: 'same-origin', headers: { Accept: 'application/json' } });
    if (!res.ok) return '';
    const body = await res.json() as { token?: unknown };
    if (typeof body.token === 'string' && body.token.length >= 20) workbenchSessionToken = body.token;
  } catch { /* 页面初始化失败时 V2 接口将以缺令牌拒绝，不降级为静态头 */ }
  return workbenchSessionToken;
}

function isV2WorkbenchUrl(url: string): boolean {
  return url.startsWith('/api/team-collab/v2/')
    || /^\/api\/cases\/[^/]+\/logs\/export-v2(?:\/timeline)?$/.test(url);
}

const workbenchHeaders = (init?: RequestInit, sessionToken?: string) => ({
  'X-Litigation-Workbench': '1',
  'X-Litigation-Direct-User': '1',
  ...(sessionToken ? { 'X-Litigation-Workbench-Session': sessionToken } : {}),
  ...(init?.headers || {}),
});

async function request(url: string, init?: RequestInit): Promise<Response> {
  try {
    const sessionToken = isV2WorkbenchUrl(url) ? await ensureWorkbenchSessionToken() : undefined;
    return await fetch(`${BASE}${url}`, { ...init, headers: workbenchHeaders(init, sessionToken) });
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') throw error;
    // Fetch rejections may contain upstream URLs, credentials or implementation details.
    throw new ApiError('请求失败，请检查网络或服务状态。', 0, 'NETWORK_ERROR');
  }
}

async function responseError(res: Response): Promise<ApiError> {
  let txt = '';
  try {
    txt = await res.text();
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') throw error;
    return new ApiError(`HTTP ${res.status}`, res.status, 'RESPONSE_READ_FAILED');
  }
  let message = txt;
  let code: string | undefined;
  let details: Record<string, unknown> = {};
  try {
    const body: unknown = JSON.parse(txt);
    if (body && typeof body === 'object' && !Array.isArray(body)) {
      const record = body as Record<string, unknown>;
      const bodyMessage = typeof record.message === 'string' && record.message
        ? record.message
        : typeof record.error === 'string' && record.error
          ? record.error
          : undefined;
      message = bodyMessage || txt;
      code = typeof record.code === 'string' ? record.code : undefined;
      details = record;
    }
  } catch { /* plain-text response */ }
  return new ApiError(message || `HTTP ${res.status}`, res.status, code, details);
}

export async function req<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await request(url, init);
  if (!res.ok) throw await responseError(res);
  return res.json() as Promise<T>;
}

/** Binary counterpart of req; never replaces a useful server error with a generic export message. */
export async function reqBlob(url: string, init?: RequestInit): Promise<Blob> {
  const res = await request(url, init);
  if (!res.ok) throw await responseError(res);
  try {
    return await res.blob();
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') throw error;
    throw new ApiError('读取下载内容失败，请重试。', res.status, 'BLOB_READ_FAILED');
  }
}
