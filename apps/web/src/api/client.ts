import { requiresWorkbenchSession } from '@litigation/shared';
import { commandDraftOwnerKey } from '../commandDraft';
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

let workbenchCsrfToken = '';
let workbenchBootstrapPromise: Promise<string> | null = null;

/** 仅测试或受控启动设置：页面级 CSRF 令牌只存内存，不写 localStorage/sessionStorage。 */
export function setWorkbenchCsrfToken(token: string): void {
  workbenchCsrfToken = token;
  workbenchBootstrapPromise = null;
}

export function getWorkbenchCsrfTokenForClient(): string {
  return workbenchCsrfToken;
}

function takeBootstrapTicketFromLocation(): string {
  if (typeof window === 'undefined') return '';
  try {
    const rawHash = window.location.hash.startsWith('#') ? window.location.hash.slice(1) : window.location.hash;
    if (!rawHash) return '';
    const params = new URLSearchParams(rawHash);
    const ticket = params.get('wb_bootstrap') || '';
    if (!ticket) return '';
    params.delete('wb_bootstrap');
    const rest = params.toString();
    window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}${rest ? `#${rest}` : ''}`);
    return ticket;
  } catch { return ''; }
}

async function exchangeBootstrapOrRefresh(): Promise<string> {
  const ticket = takeBootstrapTicketFromLocation();
  if (ticket) {
    try {
      const res = await fetch(`${BASE}/api/workbench/session/bootstrap`, {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ ticket })
      });
      if (res.ok) {
        const body = await res.json() as { csrfToken?: unknown };
        if (typeof body.csrfToken === 'string' && body.csrfToken.length >= 20) {
          workbenchCsrfToken = body.csrfToken;
          return workbenchCsrfToken;
        }
      }
    } catch { /* 票据交换失败后继续尝试已有 HttpOnly Cookie 会话 */ }
  }
  // 页面刷新：HttpOnly Cookie 自动携带，向同源接口换回页面级 CSRF 令牌（不暴露 Cookie）。
  try {
    const res = await fetch(`${BASE}/api/workbench/session/csrf`, {
      credentials: 'same-origin', headers: { Accept: 'application/json' }
    });
    if (!res.ok) return '';
    const body = await res.json() as { csrfToken?: unknown };
    if (typeof body.csrfToken === 'string' && body.csrfToken.length >= 20) workbenchCsrfToken = body.csrfToken;
  } catch { /* 页面初始化失败时 V2 接口将以缺令牌拒绝，不降级为静态头 */ }
  return workbenchCsrfToken;
}

export async function ensureWorkbenchCsrfToken(): Promise<string> {
  if (workbenchCsrfToken) return workbenchCsrfToken;
  if (typeof window === 'undefined') return '';
  if (!workbenchBootstrapPromise) {
    workbenchBootstrapPromise = exchangeBootstrapOrRefresh().finally(() => { workbenchBootstrapPromise = null; });
  }
  return workbenchBootstrapPromise;
}

export function isV2WorkbenchUrl(url: string, method = 'GET'): boolean {
  return requiresWorkbenchSession(method.toUpperCase(), url, true);
}

export async function request(url: string, init?: RequestInit): Promise<Response> {
  try {
    const method = init?.method?.toUpperCase() || 'GET';
    // 常规桌面请求同样携带会话，确保任务、建案和证据写入与后续回查同属一个分区。
    const headers = new Headers(init?.headers);
    const direct = headers.get('x-litigation-direct-user') !== '0';
    const author = commandDraftOwnerKey();
    const authenticated = direct || requiresWorkbenchSession(method, url, direct);
    const csrfToken = authenticated ? await ensureWorkbenchCsrfToken() : undefined;
    if (author !== commandDraftOwnerKey()) throw new DOMException('署名已切换', 'AbortError');
    const extra: Record<string, string> = {};
    headers.forEach((value, name) => {
      if (!['x-litigation-workbench', 'x-litigation-direct-user', 'x-litigation-work-author', 'x-litigation-csrf-token'].includes(name)) {
        extra[name] = value;
      }
    });
    return await fetch(`${BASE}${url}`, {
      ...init, credentials: authenticated ? 'include' : 'same-origin', headers: {
        ...extra, 'X-Litigation-Workbench': '1', 'X-Litigation-Direct-User': direct ? '1' : '0',
        'X-Litigation-Work-Author': author, ...(csrfToken ? { 'X-Litigation-CSRF-Token': csrfToken } : {})
      }
    });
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
