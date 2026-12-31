import { commandDraftOwnerKey } from '../commandDraft';
import type {
  BusinessControlSourceInfo,
  BusinessControlSyncResult,
  BulkDismissResult,
  CaseBusinessCategory,
  CaseDismissal,
  CaseDismissalImpact,
  CaseDismissalMarkerBackfillResult,
  CaseReconcileItem,
  RelocateCaseResult,
  CaseDocument,
  CaseProfile,
  CaseWorkStatus,
  CaseCommandRoute,
  ContractReviewCandidate,
  ContractReviewCleanupResult,
  CaseSummary,
  DashboardData,
  DeadlineRecord,
  DeadlineParseResult,
  DeadlineEditInput,
  DeadlineDeleteResult,
  FolderPickerEntry,
  IncrementalScanConfig,
  IncrementalScanCandidate,
  IncrementalScanStatus,
  AutoReconcileStatus,
  LitigationTemplateKey,
  LocalScanCounts,
  LocalScanSummary,
  PartyInfo,
  PartyPosition,
  ApplyNutstoreRootsResult,
  NutstoreRootDiscovery,
  PortableMetadataExportResult,
  PortableMetadataRebuildResult,
  SuspectCaseAudit,
  ScannedCaseItem,
  FolderRenamePreview,
  FolderRenameResult,
  TagScanResult
} from '@litigation/shared';
import type { BulkUpdateCaseWorkStatusResult } from '../bulkCaseActions';
import { req } from './client';

/** 模块 2：案件扫描与管理（台账 CRUD、跨机元数据、排除清理、总控同步、首页看板、期限与本地/增量扫描）。 */
export const casesAndDashboardApi = {
  // Cases
  listCases: () => req<{ cases: CaseSummary[] }>('/api/cases'),
  /** 只读检查案卷目录：逐案返回状态、原因与候选，不删除任何登记。 */
  reconcileCases: () =>
    req<{
      checkedCount: number;
      removed: Array<{ id: string; name: string; rootPath: string }>;
      preservedWithoutPath: Array<{ id: string; name: string; rootPath: string; portableId: string }>;
      unmountedSkipped: number;
      items: CaseReconcileItem[];
      checkedAt: string;
      cases: CaseSummary[];
    }>('/api/cases/reconcile', { method: 'POST' }),
  /** 重新定位案卷目录：先核对标识（无标识旧案需本人明确指认），保留原 ID 与引用。 */
  relocateCase: (
    caseId: string,
    payload: { newPath: string; expectedKeyVersion: number; expectedRootPath?: string; acknowledgeManual?: boolean; reason?: string }
  ) =>
    req<RelocateCaseResult>(`/api/cases/${encodeURIComponent(caseId)}/relocate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    }),
  previewDismissImpact: (caseId: string) =>
    req<CaseDismissalImpact>(`/api/cases/${encodeURIComponent(caseId)}/dismiss-impact`),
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
  cleanupContractReviewCases: (payload: { dryRun?: boolean; confirmed?: boolean; confirmations?: Array<{ caseId: string; impactDigest: string; confirmed: true }> } = {}) =>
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
      headers: { 'Content-Type': 'application/json', 'X-Litigation-Work-Author': commandDraftOwnerKey() },
      body: JSON.stringify(payload)
    }),
  createDemoCase: () => req<{ profile: CaseProfile; rootPath: string }>('/api/cases/demo', { method: 'POST' }),
  getCase: (caseId: string) =>
    req<{ profile: CaseProfile; rootPath: string; documents: CaseDocument[] }>(`/api/cases/${encodeURIComponent(caseId)}`),
  getCaseArchive: (caseId: string) =>
    req<{ checklist: import('@litigation/shared').CaseArchiveChecklist; latestArchive: import('@litigation/shared').CaseArchiveRecord | null }>(
      `/api/cases/${encodeURIComponent(caseId)}/formal-archive`
    ),
  previewCaseArchive: (caseId: string, checklistDigest: string) =>
    req<{ preview: import('@litigation/shared').CaseArchivePreview }>(
      `/api/cases/${encodeURIComponent(caseId)}/formal-archive/preview`,
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ checklistDigest }) }
    ),
  confirmCaseArchive: (caseId: string, input: { previewId: string; operationId: string; checklistDigest: string; confirmed: true }) =>
    req<import('@litigation/shared').CaseArchiveConfirmResult>(
      `/api/cases/${encodeURIComponent(caseId)}/formal-archive/confirm`,
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) }
    ),
  reopenCaseArchive: (caseId: string, input: { operationId: string; archiveNo: string; reason: string; confirmed: true }) =>
    req<import('@litigation/shared').CaseArchiveConfirmResult>(
      `/api/cases/${encodeURIComponent(caseId)}/formal-archive/reopen`,
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) }
    ),
  getCaseCreateOperation: (operationId: string) =>
    req<{ state: 'committed' | 'unknown'; caseId?: string; requestHash?: string }>(`/api/cases/create-operations/${encodeURIComponent(operationId)}`, { headers: { 'X-Litigation-Work-Author': commandDraftOwnerKey() } }),
  updateCaseProfile: (caseId: string, patch: Partial<CaseProfile>, options?: { confirmRemovedParties?: string[]; expectedUpdatedAt?: string; expectedValues?: Partial<CaseProfile> }) =>
    req<{ profile: CaseProfile }>(`/api/cases/${encodeURIComponent(caseId)}/profile`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...patch,
        ...(options?.confirmRemovedParties ? { confirmRemovedParties: options.confirmRemovedParties } : {}),
        ...(options?.expectedUpdatedAt ? { expectedUpdatedAt: options.expectedUpdatedAt } : {}),
        ...(options?.expectedValues ? { expectedValues: options.expectedValues } : {})
      })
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

  excludeCase: (caseId: string, excluded: boolean) =>
    req<{ profile: CaseProfile }>(`/api/cases/${encodeURIComponent(caseId)}/exclude`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ excluded })
    }),
  deleteCase: (caseId: string, payload: { impactDigest?: string; confirmed: true }) =>
    req<{ ok: boolean }>(`/api/cases/${encodeURIComponent(caseId)}`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    }),
  // 人工确认「这不是案件」：一次弹窗确认后提交；仅删平台登记，物理文件夹零改动（可选带影响摘要）
  dismissCase: (caseId: string, payload: { impactDigest?: string; confirmed: true }) =>
    req<{
      ok: boolean;
      caseId: string;
      caseName: string;
      rootPath: string;
      documentCount: number;
      physicalFilesUntouched: true;
      folderRename?: import('@litigation/shared').FolderRenameResult;
    }>(`/api/cases/${encodeURIComponent(caseId)}/dismiss`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    }),
  listCaseDismissals: () => req<CaseDismissal[]>('/api/case-dismissals'),
  writePortableDismissalMarkers: (payload: { dryRun?: boolean } = {}) =>
    req<CaseDismissalMarkerBackfillResult>('/api/case-dismissals/write-portable-markers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    }),
  restoreCaseDismissal: (id: string, confirmed: true) =>
    req<{ ok: boolean; caseId: string; caseName: string; rootPath: string; existed: boolean }>(
      '/api/case-dismissals/restore',
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, confirmed }) }
    ),
  removeCaseDismissal: (id: string, confirmed: true) =>
    req<{ ok: boolean; removed: CaseDismissal }>('/api/case-dismissals/remove', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, confirmed })
    }),
  auditSuspectCases: () => req<SuspectCaseAudit>('/api/case-audit/suspects'),
  /** 本机 UI 批量移出：弹窗完成一次二次确认后只提交 caseIds；服务端按当前清单执行，不动硬盘文件。 */
  bulkDismissCases: (caseIds: string[]) => {
    if (!Array.isArray(caseIds) || caseIds.length === 0) {
      return Promise.reject(new Error('批量移出必须先选择案件并二次确认'));
    }
    return req<BulkDismissResult>('/api/case-audit/bulk-dismiss', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ caseIds, confirmed: true })
    });
  },

  // Global dashboard, matter deadlines and persisted task runs.
  getDashboard: () => req<DashboardData>('/api/dashboard'),
  routeCaseCommand: (caseId: string, command: string, context?: {
    threadId?: string;
    draftId?: string;
    draftRevision?: number;
    operationId?: string;
    referencedDocIds?: string[];
    reasoningEffort?: string;
  }) => req<CaseCommandRoute>(`/api/cases/${encodeURIComponent(caseId)}/route-command`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ command, ...(context || {}) })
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
  previewDeadlineDelete: (deadlineId: string, expectedUpdatedAt: string) =>
    req<{ targets: Array<Pick<DeadlineRecord, 'id' | 'caseId' | 'title' | 'eventType' | 'eventDate' | 'eventTime' | 'status' | 'updatedAt' | 'sourceKind'> & { impact: string }>; targetDigest: string; confirmationToken: string; expiresAt: string }>(`/api/deadlines/${encodeURIComponent(deadlineId)}/delete-preview`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ expectedUpdatedAt })
    }),
  deleteDeadline: (deadlineId: string, payload: { expectedUpdatedAt: string; confirmed?: boolean; targetDigest?: string; confirmationToken?: string }) =>
    req<DeadlineDeleteResult>(`/api/deadlines/${encodeURIComponent(deadlineId)}`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    }),
  getDeadlineCompletion: (deadlineId: string, operationId: string) =>
    req<{ completed?: DeadlineRecord; next?: DeadlineRecord; operationId?: string; state: 'committed' | 'running' | 'partial' | 'unknown'; replayed?: boolean }>(
      `/api/deadlines/${encodeURIComponent(deadlineId)}/completions/${encodeURIComponent(operationId)}`
    ),
  completeDeadline: (deadlineId: string, payload: {
    expectedUpdatedAt: string;
    operationId?: string;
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
  }) => req<{ completed: DeadlineRecord; next?: DeadlineRecord; operationId?: string; state?: string; replayed?: boolean }>(`/api/deadlines/${encodeURIComponent(deadlineId)}/complete`, {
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
  },

  // 文件夹类型标记（五类规范标记 + 唯一标识 + 安全反向改名）
  previewFolderRename: (
    caseId: string,
    input: { action?: 'dismiss_strip' | 'clear_tag' | 'change_category' | 'restore_add_tag'; targetCategory?: CaseBusinessCategory }
  ) => req<FolderRenamePreview>(`/api/cases/${encodeURIComponent(caseId)}/folder-tag/preview`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input)
  }),
  clearCaseFolderTag: (caseId: string, input: { confirmed: true; operationId?: string }) =>
    req<{ caseId: string; rename: FolderRenameResult }>(`/api/cases/${encodeURIComponent(caseId)}/folder-tag/clear`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input)
    }),
  changeCaseCategory: (
    caseId: string,
    input: { businessCategory: CaseBusinessCategory; syncFolderTag?: boolean; overrideContractReviewRule?: boolean; operationId?: string }
  ) => req<{ caseId: string; businessCategory: CaseBusinessCategory; rename: FolderRenameResult; rootPath: string }>(
    `/api/cases/${encodeURIComponent(caseId)}/category`,
    { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) }
  ),
  scanCasesByFolderTag: (input: { roots?: string[]; maxDepth?: number; maxDirs?: number } = {}) =>
    req<TagScanResult>('/api/scan/tags', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input)
    }),
  getAutoReconcileStatus: () => req<AutoReconcileStatus>('/api/scan/auto-reconcile/status'),
  runAutoReconcile: () => req<AutoReconcileStatus>('/api/scan/auto-reconcile/run', { method: 'POST' }),
  resolveDuplicateCaseIdentity: (input: { caseId?: string; targetPath: string; resolution: 'reissue_new' | 'relocate_existing'; confirmed: true }) =>
    req<{ ok: true; resolution: string; portableCaseId: string; rootPath: string }>(
      '/api/cases/identity/resolve-duplicate',
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) }
    ),
  resolveIdentityConflictCopy: (caseId: string, input: { keepFileName: string; confirmed: true }) =>
    req<{ ok: true; archivedCopies: string[]; portableCaseId: string }>(
      `/api/cases/${encodeURIComponent(caseId)}/identity/resolve-conflict-copy`,
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) }
    )
};
