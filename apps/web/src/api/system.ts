import type {
  CaseDocument,
  CaseFileNode,
  ChatMessageChannel,
  ChatMessageRecord,
  ChatThreadRecord,
  DocumentPage,
  QwenReasoningEffort,
  RuntimeSettingsPublic,
  CourtIntakeSettings,
  SkillInfo,
  TaskRunRecord,
  TaskOverview,
  PrivateDraftRecord,
  AgentApprovalItem, PrivateDraftSummary } from '@litigation/shared';
import { BASE, ensureWorkbenchCsrfToken, ApiError, CHAT_CANCEL_REQUEST_FAILED, CHAT_CASE_ACTIVATION_ABORT, req, type LedgerStatus } from './client';
import { commandDraftOwnerKey } from '../commandDraft';

const privateDraftHeaders = () => ({ 'X-Litigation-Work-Author': commandDraftOwnerKey() });

/** Layer 0：台账状态、系统设置、文件树/预览/SuperDoc、技能、审批中心与对话流接口。 */
export const systemApi = {
  // Settings & Health
  getLedgerStatus: () => req<LedgerStatus>('/api/ledger/status'),
  initializeLedger: (rootPath: string) =>
    req<{ rootPath: string; migrated: boolean; backupPath?: string; caseCount: number; deadlineCount: number }>('/api/ledger/initialize', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rootPath })
    }),
  getSettings: () => req<RuntimeSettingsPublic & CourtIntakeSettings>('/api/settings'),
  updateSettings: (patch: Record<string, unknown>) =>
    req<RuntimeSettingsPublic & CourtIntakeSettings>('/api/settings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch)
    }),
  testMineru: (mineruApiKey?: string) => req<{ ok: boolean; tools?: string[]; message: string }>('/api/settings/test-mineru', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(mineruApiKey ? { mineruApiKey } : {})
  }),

  revealCaseFolder: (caseId: string) =>
    req<{ ok: boolean; path?: string }>(`/api/cases/${encodeURIComponent(caseId)}/reveal`, { method: 'POST' }),

  listCaseFiles: async (caseId: string) => {
    const result = await req<{ files: CaseFileNode[]; truncated?: boolean; error?: string }>(`/api/cases/${encodeURIComponent(caseId)}/files`);
    if (result.truncated || result.error || !Array.isArray(result.files)) {
      const detail = result.error ? `（${result.error}）` : '';
      throw new ApiError(`文件树响应不完整${detail}，未更新当前目录与选择`, 409, 'CASE_FILE_TREE_INCOMPLETE');
    }
    return { files: result.files };
  },
  registerCaseFile: (caseId: string, relPath: string) =>
    req<{ document: CaseDocument; pages: DocumentPage[] }>(`/api/cases/${encodeURIComponent(caseId)}/register-file`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ relPath, previewOnly: true })
    }),
  openCaseFile: (caseId: string, relPath: string, reveal = false) =>
    req<{ ok: boolean }>(`/api/cases/${encodeURIComponent(caseId)}/open-file`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ relPath, reveal })
    }),

  // Documents
  listDocuments: (caseId: string) => req<{ documents: CaseDocument[] }>(`/api/cases/${encodeURIComponent(caseId)}/documents`),
  getDocumentPages: (docId: string) =>
    req<{ document: CaseDocument; pages: DocumentPage[] }>(`/api/documents/${encodeURIComponent(docId)}/pages`),
  getWordContent: (docId: string) =>
    req<{ text: string; formatNotice: string; sourceSha: string }>(`/api/documents/${encodeURIComponent(docId)}/word-content`),
  loadSuperDocFile: async (docId: string, fileName: string, signal: AbortSignal) => {
    const res = await fetch(`${BASE}/api/documents/${encodeURIComponent(docId)}/superdoc-file`, { signal });
    if (!res.ok) throw new Error(`读取 Word 文件失败（${res.status}）`);
    const sourceSha = res.headers.get('X-Source-Sha');
    if (!sourceSha) throw new Error('Word 文件缺少版本信息，请重新打开');
    const blob = await res.blob();
    return { file: new File([blob], fileName, { type: blob.type }), sourceSha };
  },
  saveSuperDocFile: (docId: string, file: Blob, expectedSha: string) =>
    req<{ document: CaseDocument; pages: DocumentPage[]; backupPath: string }>(`/api/documents/${encodeURIComponent(docId)}/superdoc-file`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'X-Source-Sha': expectedSha
      },
      body: file
    }),
  saveWordContent: (docId: string, text: string, expectedSha: string) =>
    req<{ document: CaseDocument; pages: DocumentPage[]; backupPath: string; formatNotice: string }>(`/api/documents/${encodeURIComponent(docId)}/word-content`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, expectedSha })
    }),
  getTextContent: (docId: string) =>
    req<{ text: string; formatNotice: string; sourceSha: string }>(`/api/documents/${encodeURIComponent(docId)}/text-content`),
  saveTextContent: (docId: string, text: string, expectedSha: string) =>
    req<{ document: CaseDocument; pages: DocumentPage[]; backupPath: string; formatNotice: string }>(`/api/documents/${encodeURIComponent(docId)}/text-content`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, expectedSha })
    }),
  moveDocument: (docId: string, payload: { targetFolderPath: string; newFileName?: string; needsReview?: boolean }) =>
    req<{ document: CaseDocument }>(`/api/documents/${encodeURIComponent(docId)}/move`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    }),
  reparseDocument: (docId: string, forceMineru = false) =>
    req<{ document: CaseDocument; pages: DocumentPage[] }>(`/api/documents/${encodeURIComponent(docId)}/reparse`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ forceMineru })
    }),
  deleteDocument: (docId: string) =>
    req<{ ok: boolean }>(`/api/documents/${encodeURIComponent(docId)}`, { method: 'DELETE' }),
  openDocumentLocal: (docId: string, reveal = false) =>
    req<{ ok: boolean }>(`/api/documents/${encodeURIComponent(docId)}/open-local`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reveal })
    }),
  documentRawUrl: (docId: string) => `/api/documents/${encodeURIComponent(docId)}/raw`,
  documentDocxPreviewUrl: (docId: string) => `/api/documents/${encodeURIComponent(docId)}/docx-preview`,

  // Skills
  listSkills: () => req<{ skills: SkillInfo[] }>('/api/skills'),
  toggleSkill: (skillId: string, enabled: boolean) =>
    req<{ skills: SkillInfo[] }>(`/api/skills/${encodeURIComponent(skillId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled })
    }),

  // Chat
  listChatThreads: (caseId: string, channel: ChatMessageChannel = 'assistant') =>
    req<{ threads: ChatThreadRecord[] }>(
      `/api/cases/${encodeURIComponent(caseId)}/chat/threads${channel === 'todos_logs' ? '?channel=todos_logs' : ''}`
    ),
  createChatThread: (caseId: string, payload: { channel?: ChatMessageChannel; title?: string } = {}) =>
    req<{ thread: ChatThreadRecord }>(`/api/cases/${encodeURIComponent(caseId)}/chat/threads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    }),
  renameChatThread: (caseId: string, threadId: string, payload: { channel?: ChatMessageChannel; title: string }) =>
    req<{ thread: ChatThreadRecord }>(
      `/api/cases/${encodeURIComponent(caseId)}/chat/threads/${encodeURIComponent(threadId)}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      }
    ),
  deleteChatThread: (caseId: string, threadId: string, channel: ChatMessageChannel = 'assistant') =>
    req<{ ok: boolean }>(
      `/api/cases/${encodeURIComponent(caseId)}/chat/threads/${encodeURIComponent(threadId)}${channel === 'todos_logs' ? '?channel=todos_logs' : ''}`,
      { method: 'DELETE' }
    ),
  listMessages: (caseId: string, channel: ChatMessageChannel = 'assistant', threadId?: string) => {
    const params = new URLSearchParams();
    if (channel === 'todos_logs') params.set('channel', 'todos_logs');
    if (threadId) params.set('threadId', threadId);
    const qs = params.toString();
    return req<{ messages: ChatMessageRecord[] }>(
      `/api/cases/${encodeURIComponent(caseId)}/messages${qs ? `?${qs}` : ''}`
    );
  },
  clearMessages: (caseId: string, channel: ChatMessageChannel = 'assistant', threadId?: string) => {
    const params = new URLSearchParams();
    if (channel === 'todos_logs') params.set('channel', 'todos_logs');
    if (threadId) params.set('threadId', threadId);
    const qs = params.toString();
    return req<{ ok: boolean }>(
      `/api/cases/${encodeURIComponent(caseId)}/messages${qs ? `?${qs}` : ''}`,
      { method: 'DELETE' }
    );
  },
  streamChat: async (
    caseId: string,
    payload: {
      message: string;
      channel?: ChatMessageChannel;
      threadId?: string;
      defaultAuthorId?: string | null;
      skillId?: string;
      referencedDocIds?: string[];
      externalReferences?: string[];
      reasoningEffort?: QwenReasoningEffort;
      draftId?: string;
      draftRevision?: number;
      operationId?: string;
      originTab?: string;
    },
    handlers: {
      onStart?: (taskId: string) => void;
      onEvent?: (event: string, data: Record<string, unknown>) => void;
      onDelta?: (delta: string) => void;
      onTool?: (event: { name: string; status: string; summary?: string }) => void;
      onStatus?: (status: string) => void;
      onDone?: (msg: ChatMessageRecord) => void | Promise<void>;
      onCancelled?: (message?: string) => void;
      onError?: (err: string) => void;
    },
    signal?: AbortSignal
  ): Promise<{ outcome: 'done' | 'cancelled' | 'error' | 'interrupted' | 'aborted'; error?: string; status?: number; code?: string; taskId?: string }> => {
    let terminal = false;
    let errorReported = false;
    let lastError = '';
    const reportError = (message: string) => {
      lastError = message;
      if (errorReported) return;
      errorReported = true;
      handlers.onError?.(message);
    };
    let terminalOutcome: 'done' | 'cancelled' | 'error' | null = null;
    try {
      const author = privateDraftHeaders();
      const csrf = await ensureWorkbenchCsrfToken();
      const res = await fetch(`/api/cases/${encodeURIComponent(caseId)}/chat`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-Litigation-Workbench': '1', ...author,
          ...(csrf ? { 'X-Litigation-CSRF-Token': csrf } : {}) },
        body: JSON.stringify(payload),
        signal
      });
      if (!res.ok || !res.body) {
        const text = await res.text();
        let details: Record<string, unknown> = {};
        try { details = JSON.parse(text) as Record<string, unknown>; } catch { /* plain error */ }
        throw new ApiError(typeof details.error === 'string' ? details.error : text || `请求失败（${res.status}）`, res.status,
          typeof details.code === 'string' ? details.code : undefined, details);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      while (true) {
        if (signal?.aborted) break;
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const parts = buffer.split('\n\n');
        buffer = parts.pop() || '';
        for (const part of parts) {
          if (signal?.aborted) break;
          const lines = part.split('\n');
          let eventName = 'message';
          let dataStr = '';
          for (const line of lines) {
            if (line.startsWith('event:')) eventName = line.slice(6).trim();
            else if (line.startsWith('data:')) dataStr += line.slice(5).trim();
          }
          if (!dataStr) continue;
          let parsed: Record<string, unknown>;
          try {
            parsed = JSON.parse(dataStr) as Record<string, unknown>;
          } catch {
            continue;
          }
          handlers.onEvent?.(eventName, parsed);
          if (eventName === 'start' && parsed.taskId) handlers.onStart?.(String(parsed.taskId));
          else if (eventName === 'delta') handlers.onDelta?.(String(parsed.text || ''));
          else if (eventName === 'tool') handlers.onTool?.(parsed as unknown as { name: string; status: string; summary?: string });
          else if (eventName === 'status') handlers.onStatus?.(String(parsed.message || ''));
          else if (eventName === 'heartbeat') handlers.onStatus?.(String(parsed.message || '办案引擎仍在运行，可点击停止'));
          else if (eventName === 'done') {
            terminal = true;
            terminalOutcome = 'done';
            await handlers.onDone?.(parsed.message as ChatMessageRecord);
          } else if (eventName === 'cancelled') {
            terminal = true;
            terminalOutcome = 'cancelled';
            handlers.onCancelled?.(String(parsed.message || '已停止本次处理'));
          } else if (eventName === 'error') {
            terminal = true;
            terminalOutcome = 'error';
            reportError(String(parsed.error || '未知错误'));
          }
        }
      }
      // 分片/读流间被取消时 signal 已 aborted，必须返回 cancelled/aborted，
      // 不能落到下方默认 outcome:'done'。
      if (signal?.aborted && !terminal) {
        if (signal.reason === CHAT_CANCEL_REQUEST_FAILED || signal.reason === CHAT_CASE_ACTIVATION_ABORT) {
          return { outcome: 'aborted' };
        }
        return { outcome: 'aborted' };
      }
      if (!terminal) {
        reportError('处理连接已中断，未收到完成结果；请刷新后核对任务状态，不要重复提交');
        return { outcome: 'interrupted', error: lastError };
      }
      if (terminalOutcome === 'error') return { outcome: 'error', error: lastError };
      if (terminalOutcome === 'cancelled') return { outcome: 'cancelled' };
      return { outcome: 'done' };
    } catch (error) {
      if (signal?.aborted) {
        if (signal.reason === CHAT_CANCEL_REQUEST_FAILED || signal.reason === CHAT_CASE_ACTIVATION_ABORT) {
          return { outcome: 'aborted' };
        }
        return { outcome: 'aborted' };
      }
      reportError(error instanceof Error ? error.message : String(error));
      return { outcome: 'error', error: lastError, ...(error instanceof ApiError ? {
        status: error.status, code: error.code, taskId: typeof error.details.taskId === 'string' ? error.details.taskId : undefined
      } : {}) };
    }
  },
  cancelTask: (taskId: string) => req<{ ok: boolean; status?: string; message?: string }>(`/api/tasks/${encodeURIComponent(taskId)}/cancel`, { method: 'POST', headers: privateDraftHeaders() }),

  // Agent 高危操作审批中心（仅 UI 使用，不对 agent 开放）
  listAgentApprovals: (status?: 'pending' | 'approved' | 'rejected' | 'expired') =>
    req<{ approvals: AgentApprovalItem[]; pendingCount: number }>(`/api/agent-approvals${status ? `?status=${status}` : ''}`),
  getAgentApproval: (id: string) => req<{
    approval: AgentApprovalItem; targets: Array<{ kind: string; id: string; caseId?: string; caseName?: string; title: string; date?: string; relPath?: string; version: string; impact: string }>;
    targetDigest: string; canApprove: boolean; blockedReason?: string; confirmationToken?: string; expiresAt?: string;
  }>(`/api/agent-approvals/${encodeURIComponent(id)}`),
  approveAgentApproval: (id: string, decidedBy?: string, confirmation?: { targetDigest: string; confirmationToken: string }) =>
    req<{ result: unknown; executionState?: string }>(`/api/agent-approvals/${encodeURIComponent(id)}/approve`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decidedBy, ...(confirmation ? { confirmed: true, ...confirmation } : {}) })
    }),
  rejectAgentApproval: (id: string, reason?: string, decidedBy?: string) =>
    req<{ ok: boolean }>(`/api/agent-approvals/${encodeURIComponent(id)}/reject`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ decidedBy, reason })
    }),

  listTasks: (caseId?: string, sinceSeq?: number) => {
    const params = new URLSearchParams();
    if (caseId) params.set('caseId', caseId);
    if (sinceSeq !== undefined) params.set('sinceSeq', String(sinceSeq));
    const query = params.toString();
    return req<{ tasks: TaskRunRecord[]; serverSeq?: number }>(`/api/tasks${query ? `?${query}` : ''}`, { headers: privateDraftHeaders() });
  },
  getTaskByOperation: (operationId: string) =>
    req<{ task: TaskRunRecord | null }>(`/api/tasks/by-operation/${encodeURIComponent(operationId)}`, { headers: privateDraftHeaders() }),
  getTaskProgress: (taskId: string) => req<{
    task: TaskRunRecord; revision: number; phase: string; startedAt: string; progressAt?: string;
    partialText?: string; truncated?: boolean; tools?: Array<{ name: string; status: string; summary?: string }>;
  }>(`/api/tasks/${encodeURIComponent(taskId)}/progress`, { headers: privateDraftHeaders() }),
  getTaskOverview: (bucket = 'active', cursor?: string) => {
    const params = new URLSearchParams({ bucket });
    if (cursor) params.set('cursor', cursor);
    return req<TaskOverview>(`/api/tasks/overview?${params}`, { headers: privateDraftHeaders() });
  },
  markTaskSeen: (taskId: string, revision: number, assistantMessageId?: string) =>
    req<{ taskId: string; seenRevision: number; seenAt: string }>(`/api/tasks/${encodeURIComponent(taskId)}/seen`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...privateDraftHeaders() }, body: JSON.stringify({ revision, assistantMessageId })
    }),
  listPrivateDrafts: (kind?: string, subjectKey?: string) => {
    const params = new URLSearchParams();
    if (kind) params.set('kind', kind);
    if (subjectKey) params.set('subjectKey', subjectKey);
    return req<{ items: PrivateDraftSummary[] }>(`/api/workbench/drafts${params.size ? `?${params}` : ''}`, { headers: privateDraftHeaders() });
  },
  getPrivateDraft: (draftId: string) => req<{ draft: PrivateDraftRecord }>(`/api/workbench/drafts/${encodeURIComponent(draftId)}`, { headers: privateDraftHeaders() }),
  putPrivateDraft: (draftId: string, input: Record<string, unknown>) =>
    req<{ draft: PrivateDraftRecord }>(`/api/workbench/drafts/${encodeURIComponent(draftId)}`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json', ...privateDraftHeaders() }, body: JSON.stringify(input)
    }),
  settlePrivateDraft: (draftId: string, input: Record<string, unknown>) =>
    req<{ draftId: string; state: string; version: number }>(`/api/workbench/drafts/${encodeURIComponent(draftId)}/settle`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...privateDraftHeaders() }, body: JSON.stringify(input)
    })
};
