import type {
  ArchiveProposalItem,
  BusinessControlSourceInfo,
  BusinessControlSyncResult,
  BulkDismissResult,
  CaseBusinessCategory,
  CaseDismissal,
  CaseDismissalMarkerBackfillResult,
  CaseDocument,
  CaseFileNode,
  CaseLogEntry,
  CaseLogUpdateInput,
  CaseTodosLogsBatchOperation,
  CaseTodosLogsBatchResult,
  CaseTodosLogsDeleteInput,
  DailyCaseLogBatch,
  CaseOcrBatchKind,
  CaseOcrFileEntry,
  CaseOcrRunRecord,
  CaseOcrStatusSummary,
  CaseProfile,
  CaseWorkStatus,
  CaseWorkLogExportResult,
  CaseCommandRoute,
  ContractReviewCandidate,
  ContractReviewCleanupResult,
  CaseSummary,
  ChatMessageChannel,
  ChatMessageRecord,
  ConvertDeadlineToLogInput,
  ConvertDeadlineToLogResult,
  CriminalReviewOcrResult,
  CriminalReviewPreflight,
  CriminalReviewStatusResult,
  DashboardData,
  DeadlineRecord,
  DeadlineParseResult,
  DeadlineEditInput,
  DeadlineDeleteResult,
  DocumentPage,
  KinglexConflictResult,
  FilingDraft,
  FolderPickerEntry,
  IncrementalScanConfig,
  IncrementalScanCandidate,
  IncrementalScanStatus,
  IntakeStagedItem,
  IntakeGuidanceRequest,
  IntakeGuidanceResponse,
  SmsIntakeResponse,
  StandaloneTodoRecord,
  StandaloneTodoDocument,
  KinglexDuplicateRecord,
  KinglexFilingProgress,
  KinglexFilingStep,
  KinglexPrepareResult,
  KinglexRecordRequest,
  KinglexSessionStatus,
  LawyerProfile,
  LawyerTitle,
  LitigationTemplateKey,
  LocalScanCounts,
  LocalScanSummary,
  PartyInfo,
  PartyPosition,
  ApplyNutstoreRootsResult,
  NutstoreRootDiscovery,
  PortableMetadataExportResult,
  PortableMetadataRebuildResult,
  RetainerGenerateRequest,
  RetainerGenerateResult,
  RuntimeSettingsPublic,
  CourtIntakeSettings,
  SuspectCaseAudit,
  WechatChannelConfig,
  WechatChannelStatus,
  WechatConversationPage,
  ScannedCaseItem,
  SkillInfo,
  SuggestedNewCaseInfo,
  TaskRunRecord,
  TeamTodoOverview,
  AgentApprovalItem,
  TeamTodoConfig,
  TeamTodoConfigPatch,
  TeamTodoItem,
  CreateTeamTodoInput,
  AddTeamTodoEventInput
} from '@litigation/shared';
import type { BulkUpdateCaseWorkStatusResult } from './bulkCaseActions';

export interface LedgerStatus {
  initialized: boolean;
  rootPath: string;
  recommendedRoot: string;
  hasExistingData: boolean;
  files: Record<string, boolean>;
}

const BASE = '';

export class ApiError extends Error {
  constructor(message: string, public readonly status: number, public readonly code?: string) {
    super(message);
    this.name = 'ApiError';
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

async function req<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE}${url}`, {
    ...init,
    // X-Litigation-Direct-User：本机 UI 人工直连标识，agent 通道不携带；
    // 服务端据此区分「律师手动操作」与「agent 自主操作」，后者才过高危审批。
    headers: { 'X-Litigation-Workbench': '1', 'X-Litigation-Direct-User': '1', ...(init?.headers || {}) }
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    let message = txt;
    let code: string | undefined;
    try {
      const body = JSON.parse(txt);
      message = body.message || body.error || txt;
      code = typeof body.code === 'string' ? body.code : undefined;
    } catch { /* plain-text response */ }
    throw new ApiError(message || `HTTP ${res.status}`, res.status, code);
  }
  return res.json() as Promise<T>;
}

export const api = {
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
  testMineru: () => req<{ ok: boolean; tools?: string[]; message: string }>('/api/settings/test-mineru', { method: 'POST' }),

  // 微信助理（设置 → 本机环境 → 微信助理卡片）
  wechatStatus: () => req<WechatChannelStatus>('/api/wechat/status'),
  wechatConversations: (options: { q?: string; before?: number; signal?: AbortSignal } = {}) => {
    const query = new URLSearchParams();
    if (options.q) query.set('q', options.q);
    if (options.before) query.set('before', String(options.before));
    return req<WechatConversationPage>(`/api/wechat/conversations?${query}`, { signal: options.signal });
  },
  wechatRequestQrcode: () =>
    req<{ ok: boolean; message: string }>('/api/wechat/qrcode', { method: 'POST' }),
  wechatUnbind: () => req<WechatChannelStatus>('/api/wechat/unbind', { method: 'POST' }),
  wechatUpdateConfig: (patch: Partial<WechatChannelConfig>) =>
    req<WechatChannelStatus>('/api/wechat/config', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch)
    }),
  wechatVerifyCode: (code: string) =>
    req<WechatChannelStatus>('/api/wechat/verify-code', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code })
    }),
  wechatTest: () => req<{ ok: boolean; message: string }>('/api/wechat/test', { method: 'POST' }),
  wechatSendFileSummary: (id: string) =>
    req<{ ok: boolean; message: string; summary?: string }>(
      `/api/wechat/files/${encodeURIComponent(id)}/summary`,
      { method: 'POST' }
    ),
  wechatSaveFile: (id: string, caseId: string) =>
    req<{ caseId: string; relPath: string; docId?: string; warning?: string }>(
      `/api/wechat/files/${encodeURIComponent(id)}/save`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ caseId })
      }
    ),

  // Cases
  listCases: () => req<{ cases: CaseSummary[] }>('/api/cases'),
  reconcileCases: () =>
    req<{
      checkedCount: number;
      removed: Array<{ id: string; name: string; rootPath: string }>;
      preservedWithoutPath: Array<{ id: string; name: string; rootPath: string; portableId: string }>;
      unmountedSkipped: number;
      cases: CaseSummary[];
    }>('/api/cases/reconcile', { method: 'POST' }),
  exportCaseMetadata: (payload: { dryRun?: boolean; caseIds?: string[] } = {}) =>
    req<PortableMetadataExportResult>('/api/cases/metadata/export', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    }),
  rebuildCaseMetadata: (payload: { dryRun?: boolean; roots?: string[] } = {}) =>
    req<PortableMetadataRebuildResult>('/api/cases/metadata/rebuild', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    }),
  listContractReviewCandidates: () =>
    req<{ items: ContractReviewCandidate[] }>('/api/cases/contract-review/candidates'),
  cleanupContractReviewCases: (payload: { dryRun?: boolean } = {}) =>
    req<ContractReviewCleanupResult>('/api/cases/contract-review/cleanup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    }),
  createCase: (payload: {
    operationId: string;
    caseName: string;
    caseNumber?: string;
    court?: string;
    causeOfAction?: string;
    stage?: string;
    attorney?: string;
    ourPosition?: PartyPosition;
    businessCategory?: CaseBusinessCategory;
    parentDir?: string;
    ourParties?: PartyInfo[];
    opponentParties?: PartyInfo[];
    templateKey?: LitigationTemplateKey;
    autoArchiveThreshold?: number;
    notes?: string;
  }) =>
    req<{ profile: CaseProfile; rootPath: string }>('/api/cases', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    }),
  createDemoCase: () => req<{ profile: CaseProfile; rootPath: string }>('/api/cases/demo', { method: 'POST' }),
  getCase: (caseId: string) =>
    req<{ profile: CaseProfile; rootPath: string; documents: CaseDocument[] }>(`/api/cases/${encodeURIComponent(caseId)}`),
  updateCaseProfile: (caseId: string, patch: Partial<CaseProfile>) =>
    req<{ profile: CaseProfile }>(`/api/cases/${encodeURIComponent(caseId)}/profile`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch)
    }),
  updateCaseWorkStatus: (caseId: string, workStatus: CaseWorkStatus) =>
    req<{ profile: CaseProfile; rootPath: string }>(`/api/cases/${encodeURIComponent(caseId)}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workStatus })
    }),
  bulkCloseCases: (caseIds: string[]) =>
    req<BulkUpdateCaseWorkStatusResult>('/api/cases/bulk-status', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ caseIds, workStatus: 'pending_archive' })
    }),
  // ─── 律师名册与委托手续生成 ───────────────────────────
  listLawyers: () => req<LawyerProfile[]>('/api/lawyers'),
  createLawyer: (payload: { name: string; phone?: string; title?: LawyerTitle; isDefault?: boolean }) =>
    req<LawyerProfile>('/api/lawyers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    }),
  updateLawyer: (id: string, patch: { name?: string; phone?: string; title?: LawyerTitle; isDefault?: boolean; sortOrder?: number }) =>
    req<LawyerProfile>(`/api/lawyers/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch)
    }),
  deleteLawyer: (id: string) =>
    req<{ ok: boolean }>(`/api/lawyers/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  generateRetainerDocuments: (caseId: string, payload: Omit<RetainerGenerateRequest, 'caseId'>) =>
    req<RetainerGenerateResult>(`/api/cases/${encodeURIComponent(caseId)}/retainer/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    }),

  // ─── 金助理立案 ──────────────────────────────────────
  kinglexOpenSession: () => req<KinglexSessionStatus>('/api/kinglex/session/open', { method: 'POST' }),
  kinglexSessionStatus: () => req<KinglexSessionStatus>('/api/kinglex/session/status'),
  kinglexCloseSession: () => req<{ ok: boolean }>('/api/kinglex/session/close', { method: 'POST' }),
  kinglexPrepareFiling: (payload: { caseId: string; draft: FilingDraft }) =>
    req<KinglexPrepareResult>('/api/kinglex/filing/prepare', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
    }),
  kinglexLatestFiling: (caseId: string) =>
    req<KinglexFilingProgress | null>(`/api/kinglex/filing/latest?caseId=${encodeURIComponent(caseId)}`),
  kinglexOpenFilingForm: (caseId: string) =>
    req<{ fingerprint: string; message: string; disabledFields: string[] }>('/api/kinglex/filing/open-form', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ caseId })
    }),
  kinglexApproveFiling: (caseId: string, fingerprint: string) =>
    req<KinglexFilingProgress>('/api/kinglex/filing/approve', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ caseId, fingerprint })
    }),
  kinglexConfirmFinalForm: (caseId: string, evidence: string) =>
    req<KinglexFilingProgress>('/api/kinglex/filing/confirm-final-form', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ caseId, evidence })
    }),
  kinglexBeginStep: (payload: { caseId: string; step: Exclude<KinglexFilingStep, 'verify'>; fingerprint: string; runId: string }) =>
    req<KinglexFilingProgress>('/api/kinglex/filing/begin', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
    }),
  kinglexExecuteFiling: (payload: { caseId: string; step: Exclude<KinglexFilingStep, 'verify'>; fingerprint: string; runId: string }) =>
    req<KinglexFilingProgress>('/api/kinglex/filing/execute', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
    }),
  kinglexReconcileAbsent: (caseId: string, evidence: string) =>
    req<KinglexFilingProgress>('/api/kinglex/filing/reconcile-absent', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ caseId, evidence })
    }),
  kinglexRecordStep: (payload: KinglexRecordRequest) =>
    req<KinglexFilingProgress>('/api/kinglex/filing/record', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
    }),
  kinglexConflictCheck: (parties: string[]) =>
    req<KinglexConflictResult>('/api/kinglex/session/conflict-check', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ parties })
    }),
  kinglexDuplicateCheck: (caseName: string) =>
    req<{ ok: boolean; total?: number; records?: KinglexDuplicateRecord[]; message?: string }>(
      '/api/kinglex/session/duplicate-check',
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ caseName }) }
    ),
  excludeCase: (caseId: string, excluded: boolean) =>
    req<{ profile: CaseProfile }>(`/api/cases/${encodeURIComponent(caseId)}/exclude`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ excluded })
    }),
  deleteCase: (caseId: string) =>
    req<{ ok: boolean }>(`/api/cases/${encodeURIComponent(caseId)}`, { method: 'DELETE' }),
  // 人工确认「这不是案件」：只删平台登记，物理文件夹零改动
  dismissCase: (caseId: string) =>
    req<{
      ok: boolean;
      caseId: string;
      caseName: string;
      rootPath: string;
      documentCount: number;
      physicalFilesUntouched: true;
    }>(`/api/cases/${encodeURIComponent(caseId)}/dismiss`, { method: 'POST' }),
  listCaseDismissals: () => req<CaseDismissal[]>('/api/case-dismissals'),
  writePortableDismissalMarkers: (payload: { dryRun?: boolean } = {}) =>
    req<CaseDismissalMarkerBackfillResult>('/api/case-dismissals/write-portable-markers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    }),
  restoreCaseDismissal: (id: string) =>
    req<{ ok: boolean; caseId: string; caseName: string; rootPath: string; existed: boolean }>(
      '/api/case-dismissals/restore',
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }) }
    ),
  removeCaseDismissal: (id: string) =>
    req<{ ok: boolean; removed: CaseDismissal }>('/api/case-dismissals/remove', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id })
    }),
  auditSuspectCases: () => req<SuspectCaseAudit>('/api/case-audit/suspects'),
  bulkDismissCases: (caseIds: string[]) =>
    req<BulkDismissResult>('/api/case-audit/bulk-dismiss', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ caseIds })
    }),
  revealCaseFolder: (caseId: string) =>
    req<{ ok: boolean; path?: string }>(`/api/cases/${encodeURIComponent(caseId)}/reveal`, { method: 'POST' }),
  getCaseOcrStatus: (caseId: string, folderRelPath: string) =>
    req<CaseOcrStatusSummary>(`/api/cases/${encodeURIComponent(caseId)}/ocr/status?${new URLSearchParams({ folderRelPath })}`),
  streamCaseIncrementalOcr: async (
    caseId: string,
    selection: { folderRelPath: string; selectedPaths: string[]; retryFailed?: boolean },
    handlers: {
      onStatus?: (data: { message: string; totalPending?: number; skippedCount?: number; currentIndex?: number }) => void;
      onFileStart?: (data: { sourceRelPath: string; outputRelPath: string; batchKind: CaseOcrBatchKind; index: number; total: number }) => void;
      onFileProgress?: (data: { sourceRelPath: string; message: string }) => void;
      onFileDone?: (data: { entry: CaseOcrFileEntry; index: number; total: number }) => void;
      onFileError?: (data: { sourceRelPath: string; error: string; index: number; total: number }) => void;
      onDone?: (data: { summary: CaseOcrStatusSummary; run: CaseOcrRunRecord | null; message: string }) => void;
      onError?: (err: string) => void;
    }
  ) => {
    const res = await fetch(`/api/cases/${encodeURIComponent(caseId)}/ocr/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Litigation-Workbench': '1' },
      body: JSON.stringify(selection)
    });
    if (!res.ok || !res.body) {
      const txt = await res.text().catch(() => '');
      let msg = txt;
      try { const body = JSON.parse(txt); msg = body.message || body.error || txt; } catch { /* plain */ }
      handlers.onError?.(msg || `HTTP ${res.status}`);
      return;
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const parts = buffer.split('\n\n');
      buffer = parts.pop() || '';
      for (const part of parts) {
        const lines = part.split('\n');
        let eventName = 'message';
        let dataStr = '';
        for (const line of lines) {
          if (line.startsWith('event:')) eventName = line.slice(6).trim();
          else if (line.startsWith('data:')) dataStr += line.slice(5).trim();
        }
        if (!dataStr) continue;
        try {
          const parsed = JSON.parse(dataStr);
          if (eventName === 'status') handlers.onStatus?.(parsed);
          else if (eventName === 'file_start') handlers.onFileStart?.(parsed);
          else if (eventName === 'file_progress') handlers.onFileProgress?.(parsed);
          else if (eventName === 'file_done') handlers.onFileDone?.(parsed);
          else if (eventName === 'file_error') handlers.onFileError?.(parsed);
          else if (eventName === 'done') handlers.onDone?.(parsed);
          else if (eventName === 'error') handlers.onError?.(parsed.error || parsed.message || 'PDF OCR 转换失败');
        } catch {
          // ignore partial json
        }
      }
    }
  },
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
  extractCaseProfile: (caseId: string) =>
    req<{
      profile: CaseProfile;
      updatedFields: Array<'caseNumber' | 'court' | 'causeOfAction' | 'ourParties' | 'opponentParties' | 'thirdParties'>;
      sourceDocumentCount: number;
      diskReadCount: number;
      sources: Array<{ field: string; source: string; quote: string }>;
      message: string;
    }>(`/api/cases/${encodeURIComponent(caseId)}/extract-profile`, { method: 'POST' }),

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

  // Upload & Auto-Archive (supports optional targetFolderPath when dropped directly onto a left folder)
  uploadFiles: async (
    caseId: string,
    files: File[],
    options: { autoApply?: boolean; forceMineru?: boolean; targetFolderPath?: string } = {}
  ): Promise<{ batchId: string; messageId: string; proposals: ArchiveProposalItem[] }> => {
    const form = new FormData();
    files.forEach((f) => form.append('files', f, f.name));
    form.append('autoApply', String(options.autoApply ?? true));
    form.append('forceMineru', String(options.forceMineru ?? false));
    if (options.targetFolderPath) {
      form.append('targetFolderPath', options.targetFolderPath);
    }
    return req(`/api/cases/${encodeURIComponent(caseId)}/upload`, {
      method: 'POST',
      body: form
    });
  },

  // Global Cross-Case Intake
  analyzeIntake: async (
    files: File[],
    options: { mode: 'auto' | 'manual'; manualCaseId?: string; forceMineru?: boolean }
  ): Promise<{ items: IntakeStagedItem[] }> => {
    const form = new FormData();
    files.forEach((f) => form.append('files', f, f.name));
    form.append('mode', options.mode);
    if (options.manualCaseId) form.append('manualCaseId', options.manualCaseId);
    form.append('forceMineru', String(options.forceMineru ?? false));
    return req('/api/intake/analyze', {
      method: 'POST',
      body: form
    });
  },
  commitIntake: (
    assignments: Array<{
      intakeId: string;
      caseId?: string;
      createNewCase?: SuggestedNewCaseInfo;
      targetFolderPath: string;
      fileName?: string;
      confirmHearing?: boolean;
      confirmPreservation?: boolean;
    }>
  ) =>
    req<{
      results: Array<{
        intakeId: string;
        ok: boolean;
        caseId?: string;
        caseName?: string;
        docId?: string;
        fileName?: string;
        folderPath?: string;
        duplicate?: boolean;
        error?: string;
        hearingError?: string;
        preservationError?: string;
      }>;
    }>('/api/intake/commit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ assignments })
    }),
  listStagedIntake: (signal?: AbortSignal) =>
    req<{ items: IntakeStagedItem[]; todoAddedIds: string[] }>('/api/intake/staged', { signal }),
  discardIntake: (intakeId: string) =>
    req<{ ok: boolean }>(`/api/intake/${encodeURIComponent(intakeId)}`, { method: 'DELETE' }),
  clearIntake: () => req<{ cleared: number }>('/api/intake', { method: 'DELETE' }),
  guideIntake: (payload: IntakeGuidanceRequest) =>
    req<IntakeGuidanceResponse>('/api/intake/guidance', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    }),
  processSmsIntake: (text: string) =>
    req<SmsIntakeResponse>('/api/intake/sms', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text })
    }),
  addIntakeTodo: (intakeId: string) =>
    req<{ ok: true; intakeId: string; todos: StandaloneTodoRecord[] }>(
      `/api/intake/${encodeURIComponent(intakeId)}/todo`,
      { method: 'POST' }
    ),
  listStandaloneTodos: () => req<{ items: StandaloneTodoRecord[] }>('/api/standalone-todos'),
  standaloneTodoDocument: (id: string, caseId?: string, signal?: AbortSignal) =>
    req<StandaloneTodoDocument>(`/api/standalone-todos/${encodeURIComponent(id)}/document${caseId ? `?caseId=${encodeURIComponent(caseId)}` : ''}`, { signal }),
  archiveStandaloneTodoDocument: (id: string, caseId: string, folderPath: string) =>
    req<{ relPath: string; caseId: string; docId?: string; warning?: string }>(
      `/api/standalone-todos/${encodeURIComponent(id)}/archive`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ caseId, folderPath })
      }
    ),
  completeStandaloneTodo: (id: string) =>
    req<{ todo: StandaloneTodoRecord }>(`/api/standalone-todos/${encodeURIComponent(id)}/complete`, { method: 'POST' }),
  confirmArchiveProposal: (
    caseId: string,
    payload: {
      messageId: string;
      docId: string;
      targetFolderPath: string;
      newFileName?: string;
    }
  ) =>
    req<{ ok: boolean; document: CaseDocument }>(`/api/cases/${encodeURIComponent(caseId)}/archive/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    }),
  revertArchiveBatch: (caseId: string, batchId: string, messageId?: string) =>
    req<{ ok: boolean; revertedCount: number }>(`/api/cases/${encodeURIComponent(caseId)}/archive/revert`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ batchId, messageId })
    }),
  dismissIngestedDocuments: (caseId: string, payload: { docIds: string[]; messageId: string }) =>
    req<{ ok: boolean; removedCount: number }>(`/api/cases/${encodeURIComponent(caseId)}/archive/dismiss`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    }),
  generateEvidenceList: (caseId: string, documentIds?: string[]) => req<{ document: CaseDocument }>(`/api/cases/${encodeURIComponent(caseId)}/export/evidence-list`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({documentIds})
  }),

  // Skills
  listSkills: () => req<{ skills: SkillInfo[] }>('/api/skills'),
  toggleSkill: (skillId: string, enabled: boolean) =>
    req<{ skills: SkillInfo[] }>(`/api/skills/${encodeURIComponent(skillId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled })
    }),

  // Criminal review: exact selected PDFs, background runs and OCR confirmation
  preflightCriminalReview: (caseId: string, sourceRelativePaths: string[]) =>
    req<CriminalReviewPreflight>(`/api/cases/${encodeURIComponent(caseId)}/criminal-review/preflight`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sourceRelativePaths })
    }),
  startCriminalReview: (caseId: string, sourceRelativePaths: string[], selectedReadablePaths?: string[]) =>
    req<CriminalReviewStatusResult>(`/api/cases/${encodeURIComponent(caseId)}/criminal-review/start`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sourceRelativePaths, selectedReadablePaths })
    }),
  getCriminalReviewStatus: (caseId: string) =>
    req<CriminalReviewStatusResult>(`/api/cases/${encodeURIComponent(caseId)}/criminal-review/status`),
  cancelCriminalReview: (caseId: string) =>
    req<CriminalReviewStatusResult>(`/api/cases/${encodeURIComponent(caseId)}/criminal-review/cancel`, { method: 'POST' }),
  resumeCriminalReview: (caseId: string, runId?: string) =>
    req<CriminalReviewStatusResult>(`/api/cases/${encodeURIComponent(caseId)}/criminal-review/resume`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ runId })
    }),
  abandonCriminalReview: (caseId: string, runId?: string) =>
    req<CriminalReviewStatusResult>(`/api/cases/${encodeURIComponent(caseId)}/criminal-review/abandon`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ runId })
    }),
  runCriminalReviewOcr: (caseId: string, sourceRelativePaths: string[], ocrPaths: string[], retryFailed = false) =>
    req<CriminalReviewOcrResult>(`/api/cases/${encodeURIComponent(caseId)}/criminal-review/ocr`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sourceRelativePaths, ocrPaths, retryFailed })
    }),

  // Chat
  listMessages: (caseId: string, channel: ChatMessageChannel = 'assistant') =>
    req<{ messages: ChatMessageRecord[] }>(
      `/api/cases/${encodeURIComponent(caseId)}/messages${channel === 'todos_logs' ? '?channel=todos_logs' : ''}`
    ),
  clearMessages: (caseId: string, channel: ChatMessageChannel = 'assistant') =>
    req<{ ok: boolean }>(
      `/api/cases/${encodeURIComponent(caseId)}/messages${channel === 'todos_logs' ? '?channel=todos_logs' : ''}`,
      { method: 'DELETE' }
    ),
  streamChat: async (
    caseId: string,
    payload: {
      message: string;
      channel?: ChatMessageChannel;
      defaultAuthorId?: string | null;
      skillId?: string;
      referencedDocIds?: string[];
      externalReferences?: string[];
    },
    handlers: {
      onStart?: (taskId: string) => void;
      onDelta?: (delta: string) => void;
      onTool?: (event: { name: string; status: string; summary?: string }) => void;
      onStatus?: (status: string) => void;
      onDone?: (msg: ChatMessageRecord) => void | Promise<void>;
      onCancelled?: (message?: string) => void;
      onError?: (err: string) => void;
    },
    signal?: AbortSignal
  ) => {
    let terminal = false;
    let errorReported = false;
    const reportError = (message: string) => {
      if (errorReported) return;
      errorReported = true;
      handlers.onError?.(message);
    };
    try {
      const res = await fetch(`/api/cases/${encodeURIComponent(caseId)}/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Litigation-Workbench': '1' },
        body: JSON.stringify(payload),
        signal
      });
      if (!res.ok || !res.body) throw new Error(await res.text() || `请求失败（${res.status}）`);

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
          if (eventName === 'start' && parsed.taskId) handlers.onStart?.(String(parsed.taskId));
          else if (eventName === 'delta') handlers.onDelta?.(String(parsed.text || ''));
          else if (eventName === 'tool') handlers.onTool?.(parsed as unknown as { name: string; status: string; summary?: string });
          else if (eventName === 'status') handlers.onStatus?.(String(parsed.message || ''));
          else if (eventName === 'heartbeat') handlers.onStatus?.(String(parsed.message || '办案引擎仍在运行，可点击停止'));
          else if (eventName === 'done') {
            terminal = true;
            await handlers.onDone?.(parsed.message as ChatMessageRecord);
          } else if (eventName === 'cancelled') {
            terminal = true;
            handlers.onCancelled?.(String(parsed.message || '已停止本次处理'));
          } else if (eventName === 'error') {
            terminal = true;
            reportError(String(parsed.error || '未知错误'));
          }
        }
      }
      if (!terminal && !signal?.aborted) throw new Error('处理连接已中断，未收到完成结果；请刷新后核对任务状态，不要重复提交');
    } catch (error) {
      if (signal?.aborted) {
        if (signal.reason === CHAT_CANCEL_REQUEST_FAILED || signal.reason === CHAT_CASE_ACTIVATION_ABORT) return;
        handlers.onCancelled?.('已停止本次处理');
        return;
      }
      reportError(error instanceof Error ? error.message : String(error));
    }
  },
  cancelTask: (taskId: string) => req<{ ok: boolean; status?: string; message?: string }>(`/api/tasks/${encodeURIComponent(taskId)}/cancel`, { method: 'POST' }),

  listCaseLogs: (caseId: string) =>
    req<{ logs: CaseLogEntry[] }>(`/api/cases/${encodeURIComponent(caseId)}/logs`),
  addCaseLog: (caseId: string, entry: { date: string; content: string; operationId: string; authorId: string }) =>
    req<CaseLogEntry>(`/api/cases/${encodeURIComponent(caseId)}/logs`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(entry)
    }),
  updateCaseLog: (caseId: string, logId: string, patch: CaseLogUpdateInput) =>
    req<{ log: CaseLogEntry }>(`/api/cases/${encodeURIComponent(caseId)}/logs/${encodeURIComponent(logId)}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch)
    }),
  deleteCaseLog: (caseId: string, logId: string) =>
    req<{ id: string; caseId: string; deleted: true }>(`/api/cases/${encodeURIComponent(caseId)}/logs/${encodeURIComponent(logId)}`, {
      method: 'DELETE'
    }),
  convertDeadlineToLog: (caseId: string, deadlineId: string, payload: ConvertDeadlineToLogInput = {}) =>
    req<ConvertDeadlineToLogResult>(`/api/cases/${encodeURIComponent(caseId)}/deadlines/${encodeURIComponent(deadlineId)}/to-log`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
    }),
  getTodosLogsSnapshot: (caseId: string) =>
    req<{ caseId: string; profile: CaseProfile; deadlines: DeadlineRecord[]; logs: CaseLogEntry[] }>(
      `/api/cases/${encodeURIComponent(caseId)}/todos-logs/snapshot`
    ),
  batchTodosLogs: (caseId: string, operations: CaseTodosLogsBatchOperation[], defaultAuthorId?: string | null) =>
    req<CaseTodosLogsBatchResult>(`/api/cases/${encodeURIComponent(caseId)}/todos-logs/batch`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ operations, defaultAuthorId })
    }),
  deleteTodosLogs: (caseId: string, payload: CaseTodosLogsDeleteInput) =>
    req<{ ok: boolean; deletedDeadlineIds: string[]; deletedLogIds: string[] }>(
      `/api/cases/${encodeURIComponent(caseId)}/todos-logs/delete`,
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }
    ),
  exportCaseWorkLogs: (caseId: string) =>
    req<CaseWorkLogExportResult>(`/api/cases/${encodeURIComponent(caseId)}/logs/export`, { method: 'POST' }),
  getDailyCaseLogs: () => req<{ logs: CaseLogEntry[]; pending: DailyCaseLogBatch[] }>('/api/case-logs/daily'),
  recordDailyCaseLog: (entry: { date: string; text: string; operationId: string; authorId: string }) =>
    req<DailyCaseLogBatch>('/api/case-logs/daily', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(entry)
    }),
  assignDailyCaseLog: (entry: { batchId: string; itemId: string; caseId?: string; unengaged?: boolean }) =>
    req<DailyCaseLogBatch>('/api/case-logs/daily/assign', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(entry)
    }),

  // Global dashboard, matter deadlines and persisted task runs.
  getDashboard: () => req<DashboardData>('/api/dashboard'),
  routeCaseCommand: (caseId: string, command: string) => req<CaseCommandRoute>(`/api/cases/${encodeURIComponent(caseId)}/route-command`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ command })
  }),
  parseDeadlineCommand: (caseId: string, command: string) => req<DeadlineParseResult>(`/api/cases/${encodeURIComponent(caseId)}/deadlines/parse`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ command })
  }),
  listDeadlines: (caseId: string, includeClosed = true) =>
    req<{ shared?:boolean; deadlines: DeadlineRecord[] }>(`/api/cases/${encodeURIComponent(caseId)}/deadlines?includeClosed=${includeClosed}`),
  createDeadline: (caseId: string, payload: {
    eventType: string;
    title: string;
    eventDate: string;
    eventTime?: string;
    place?: string;
    owner?: string;
    notes?: string;
    sourceDocId?: string;
    operationId?: string;
    remindBeforeDays?: number[];
    propertySummary?: string;
    preservationCourt?: string;
    relatedDeadlineId?: string;
  }) => req<{ deadline: DeadlineRecord }>(`/api/cases/${encodeURIComponent(caseId)}/deadlines`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  }),
  bindLedger: (id:string) => req<{ok:boolean}>(`/api/cases/${encodeURIComponent(id)}/bind-ledger`,{method:'POST'}),
  rescheduleDeadline: (id:string,date:string,time:string,expected:string) =>
    req<{deadline:DeadlineRecord}>(`/api/deadlines/${encodeURIComponent(id)}/reschedule`, {method:'POST', headers:{'Content-Type':'application/json'},body:JSON.stringify({date,time,expected})}),
  updateDeadline: (deadlineId: string, payload: { status: 'pending' | 'done' | 'cancelled'; result?: string; expectedUpdatedAt: string }) =>
    req<{ deadline: DeadlineRecord }>(`/api/deadlines/${encodeURIComponent(deadlineId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    }),
  editDeadline: (deadlineId: string, payload: DeadlineEditInput) =>
    req<{ deadline: DeadlineRecord }>(`/api/deadlines/${encodeURIComponent(deadlineId)}/details`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    }),
  deleteDeadline: (deadlineId: string, payload: { expectedUpdatedAt: string }) =>
    req<DeadlineDeleteResult>(`/api/deadlines/${encodeURIComponent(deadlineId)}`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    }),
  completeDeadline: (deadlineId: string, payload: {
    expectedUpdatedAt: string;
    result?: string;
    next?: {
      eventType: string;
      title: string;
      eventDate: string;
      eventTime?: string;
      place?: string;
      owner?: string;
      notes?: string;
      remindBeforeDays?: number[];
      propertySummary?: string;
      preservationCourt?: string;
      relatedDeadlineId?: string;
    };
  }) => req<{ completed: DeadlineRecord; next?: DeadlineRecord }>(`/api/deadlines/${encodeURIComponent(deadlineId)}/complete`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  }),
  listBusinessControlSources: () =>
    req<{ sources: BusinessControlSourceInfo[] }>('/api/sync/business-control/sources'),
  previewBusinessControlSync: (payload: { sourcePath: string; caseOverrides?: Record<string, string>; includePast?: boolean }) =>
    req<BusinessControlSyncResult>('/api/sync/business-control/preview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    }),
  applyBusinessControlSync: (payload: { sourcePath: string; previewFingerprint: string; caseOverrides?: Record<string, string>; includePast?: boolean }) =>
    req<BusinessControlSyncResult>('/api/sync/business-control/apply', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    }),
  // Team todos: local/private configuration and append-only shared records
  getTeamTodoOverview: () => req<TeamTodoOverview>('/api/team-todos'),
  syncTeamTodos: () => req<TeamTodoOverview>('/api/team-todos/sync', { method: 'POST', headers: { 'X-Litigation-Workbench': '1' } }),
  // Agent 高危操作审批中心（仅 UI 使用，不对 agent 开放）
  listAgentApprovals: (status?: 'pending' | 'approved' | 'rejected' | 'expired') =>
    req<{ approvals: AgentApprovalItem[]; pendingCount: number }>(`/api/agent-approvals${status ? `?status=${status}` : ''}`),
  approveAgentApproval: (id: string, decidedBy?: string) =>
    req<{ result: unknown }>(`/api/agent-approvals/${encodeURIComponent(id)}/approve`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ decidedBy })
    }),
  rejectAgentApproval: (id: string, reason?: string, decidedBy?: string) =>
    req<{ ok: boolean }>(`/api/agent-approvals/${encodeURIComponent(id)}/reject`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ decidedBy, reason })
    }),
  getTeamTodoConfig: () => req<TeamTodoConfig>('/api/team-todos/config'),
  updateTeamTodoConfig: (patch: TeamTodoConfigPatch) =>
    req<TeamTodoConfig>('/api/team-todos/config', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'X-Litigation-Workbench': '1' },
      body: JSON.stringify(patch)
    }),
  createTeamTodo: (input: CreateTeamTodoInput) =>
    req<TeamTodoItem>('/api/team-todos', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Litigation-Workbench': '1' },
      body: JSON.stringify(input)
    }),
  addTeamTodoEvent: (todoId: string, input: AddTeamTodoEventInput) =>
    req<TeamTodoItem>(`/api/team-todos/${encodeURIComponent(todoId)}/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Litigation-Workbench': '1' },
      body: JSON.stringify(input)
    }),
  bindWechatUser: (input: { fromUserId: string; personKey: string }) =>
    req<TeamTodoConfig>('/api/team-todos/bindings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Litigation-Workbench': '1' },
      body: JSON.stringify(input)
    }),
  listTasks: (caseId?: string) => req<{ tasks: TaskRunRecord[] }>(`/api/tasks${caseId ? `?caseId=${encodeURIComponent(caseId)}` : ''}`),

  // AI Local Case Scanner (pure AI hierarchy & 4-category recognition)
  getNutstoreRoots: () => req<NutstoreRootDiscovery>('/api/scan/nutstore-roots'),
  applyNutstoreRoots: () => req<ApplyNutstoreRootsResult>('/api/scan/nutstore-roots/apply', { method: 'POST' }),
  getIncrementalScanStatus: () => req<IncrementalScanStatus>('/api/scan/incremental/status'),
  updateIncrementalScanConfig: (patch: Partial<IncrementalScanConfig>) =>
    req<IncrementalScanStatus>('/api/scan/incremental/config', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch)
    }),
  checkIncrementalScan: () => req<IncrementalScanStatus>('/api/scan/incremental/check', { method: 'POST' }),
  listIncrementalScanCandidates: () => req<{ items: IncrementalScanCandidate[] }>('/api/scan/incremental/candidates'),
  ignoreIncrementalScanCandidates: (ids: string[]) => req<IncrementalScanStatus>('/api/scan/incremental/ignore', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids })
  }),
  browseFolders: (directory?: string) =>
    req<{current: string; parent: string | null; folders: FolderPickerEntry[]}>('/api/scan/folders', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({directory})
    }),
  createLocalFolder: (directory: string, name: string) =>
    req<{ folder: { name: string; path: string } }>('/api/scan/folders/create', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ directory, name })
    }),
  createCaseFolder: (caseId: string, parentRelPath: string, name: string) =>
    req<{ folder: { name: string; relPath: string } }>(`/api/cases/${encodeURIComponent(caseId)}/folders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ parentRelPath, name })
    }),
  revealLocalPath: (targetPath: string) =>
    req<{ ok: boolean }>('/api/scan/reveal-path', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetPath })
    }),
  registerScannedCases: (
    items: Array<{
      absPath: string;
      caseName: string;
      category: CaseBusinessCategory;
      caseNumber?: string;
      court?: string;
      parentProject?: string;
      reason?: string;
      closed?: boolean;
      manualOverride?: boolean;
    }>
  ) =>
    req<{
      registeredCount: number;
      skippedCount: number;
      failedCount: number;
      results: Array<{
        absPath: string;
        caseId: string;
        caseName: string;
        existed: boolean;
        status: 'registered' | 'existing' | 'failed';
        error?: string;
        overrodeExclusion?: boolean;
      }>;
      warning?: string;
    }>('/api/scan/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items })
    }),
  streamLocalCaseScan: async (
    payload: { rootPath?: string; maxDepth?: number; fullDisk?: boolean; extraRoots?: string[] },
    handlers: {
      onStatus?: (data: { message: string; modelLabel?: string; depth?: number; inspectedDirs?: number }) => void;
      onBatchResult?: (data: {
        cases: ScannedCaseItem[];
        counts: LocalScanCounts;
        inspectedDirs: number;
        llmRounds: number;
      }) => void;
      onDone?: (summary: LocalScanSummary) => void;
      onError?: (err: string, meta?: { incomplete?: boolean }) => void;
    },
    signal?: AbortSignal
  ) => {
    let terminal = false;
    let errorReported = false;
    const reportError = (message: string, meta?: { incomplete?: boolean }) => {
      if (errorReported) return;
      errorReported = true;
      handlers.onError?.(message, meta);
    };
    try {
      const res = await fetch('/api/scan/local-cases', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Litigation-Workbench': '1' },
        body: JSON.stringify(payload),
        signal
      });
      if (!res.ok || !res.body) {
        reportError((await res.text()) || `扫描请求失败（${res.status}）`);
        return;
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
          if (signal?.aborted || terminal) break;
          const lines = part.split('\n');
          let eventName = 'message';
          let dataStr = '';
          for (const line of lines) {
            if (line.startsWith('event:')) eventName = line.slice(6).trim();
            else if (line.startsWith('data:')) dataStr += line.slice(5).trim();
          }
          if (!dataStr) continue;
          try {
            const parsed = JSON.parse(dataStr);
            if (eventName === 'status') handlers.onStatus?.(parsed);
            else if (eventName === 'batch_result') handlers.onBatchResult?.(parsed);
            else if (eventName === 'done') {
              terminal = true;
              handlers.onDone?.(parsed.summary);
            } else if (eventName === 'error') {
              terminal = true;
              reportError(parsed.message || parsed.error || '扫描失败');
            }
          } catch {
            // An incomplete frame without a terminal event is rejected at EOF.
          }
        }
      }
      if (!terminal && !signal?.aborted) {
        reportError('扫描结果不完整：连接已结束但未收到 done/error 终态；现有候选不得直接登记，请重新扫描', { incomplete: true });
      }
    } catch (error) {
      if (signal?.aborted) return;
      reportError(error instanceof Error ? error.message : String(error));
    }
  }
};
