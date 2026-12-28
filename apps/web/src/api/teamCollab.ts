import type {
  AddTeamTodoEventInput,
  CaseLogEntry,
  CaseLogUpdateInput,
  CaseLogVersion,
  CaseProfile,
  CaseTodosLogsBatchOperation,
  CaseTodosLogsBatchResult,
  CaseTodosLogsDeleteInput,
  CaseWorkLogExportResult,
  CollabConfirmation,
  CollabOperationReceipt,
  CollabOperationRecord,
  CollabScope,
  CollabSyncStatus,
  ConvertDeadlineToLogInput,
  ConvertDeadlineToLogResult,
  CreateTeamTodoInput,
  DailyCaseLogBatch,
  DeadlineRecord,
  LocalLogDraft,
  LocalPendingIntentRecord,
  LogBackupInventory,
  LogBackupJob,
  LogBackupSelectionResponse,
  LogBackupVerificationParts,
  LogExportPreview,
  LogRestorePreview,
  TeamLogAction,
  WorkLogOutboxRecordV2,
  WorkLogProfileInfo,
  WorkLogProfileStatus,
  WorkLogV2ClientLog,
  WorkLogV2Draft,
  TeamLogStatus,
  TeamTodoConfig,
  TeamTodoConfigPatch,
  TeamTodoItem,
  TeamTodoOverview,
  FolderCollabCreateLogInput,
  FolderCollabCreateTodoInput,
  FolderCollabSnapshot,
  FolderCollabTodoEventInput,
  FolderCollabWriteResult
} from '@litigation/shared';
import { ensureWorkbenchCsrfToken, req } from './client';

const jsonHeaders = { 'Content-Type': 'application/json' } as const;
const jsonRequest = (method: string, body: unknown): RequestInit => ({
  method,
  headers: jsonHeaders,
  body: JSON.stringify(body)
});

export interface CaseLogDeleteInput {
  expectedRevision?: number;
  operationId?: string;
  confirmationId?: string;
  reason?: string;
}

export interface CaseLogExportInput {
  operationId: string;
  planId: string;
  confirmedManifestDigest: string;
  /** 逐条确认的实际对客清单：包含/排除、可独立编辑对客文本。 */
  confirmedEntries: Array<{ logId: string; included: boolean; clientContent?: string }>;
}

export type CaseLogUpdateResult =
  | { log: CaseLogEntry }
  | { operationId: string; state: 'committed' | 'processing' | 'unknown'; scope: CollabScope; revision?: number };

export type CaseLogDeleteResult =
  | { id: string; caseId: string; deleted: true }
  | { operationId: string; state: 'committed' | 'processing' | 'unknown'; scope?: CollabScope; revision?: number };

export interface LocalLogDraftInput {
  ownerKey: string;
  scope: CollabScope;
  caseId: string | null;
  logId?: string;
  baseRevision?: number;
  date: string;
  content: string;
  clientVisible?: boolean;
  operationId?: string;
  expectedVersion?: number;
}

export interface LogExportPreviewInput {
  scope: CollabScope;
  purpose: 'client_report' | 'log_backup';
  caseIds: string[];
  unassignedLogIds?: string[];
  destinationId: string;
}

export interface CreateLogBackupInput {
  operationId: string;
  planId: string;
  scope: CollabScope;
  caseIds: string[];
  unassignedLogIds?: string[];
  destinationId: string;
  /** 独立恢复凭据仅用于本次本机备份请求，不写草稿或本地存储。 */
  password: string;
}

/**
 * 只传本机受控路径/句柄，不读取 File 内容、不使用 FormData，也不把整包上传中央。
 * filePath 与 fileHandle 至少一个由本机适配层提供；approved 必须来自真实用户选择。
 */
export interface VerifyLogBackupInput {
  approved: true;
  filePath?: string;
  fileHandle?: string;
  password: string;
}

export interface VerifiedBackupSource {
  backupId: string;
  filePath: string;
  source: CollabScope;
  caseIds: string[];
  unassignedLogIds: string[];
  verifiedAt: string;
  requiresReverify: boolean;
}

export interface LogBackupVerification {
  backupId: string;
  verifiedAt?: string;
  manifestDigest?: string;
  manifestSha256?: string;
  fileSize?: number;
  entryCount?: number;
  caseIds?: string[];
  unassignedLogIds?: string[];
  source?: CollabScope;
  scope?: CollabScope;
  counts?: {
    logCount?: number;
    versionCount?: number;
    deletedLogCount?: number;
    activeLogCount?: number;
  };
  limitations?: string[];
  message?: string;
  verificationParts?: LogBackupVerificationParts;
}

export type CollabOperationResult = CollabOperationRecord | CollabOperationReceipt | {
  operationId: string;
  state: CollabOperationRecord['state'];
  revision?: number;
  scope?: CollabScope;
  receipt?: CollabOperationReceipt;
};

function unwrap<T>(value: T | { preview: T } | { plan: T }): T {
  if (value && typeof value === 'object' && 'preview' in value) return value.preview;
  if (value && typeof value === 'object' && 'plan' in value) return value.plan;
  return value as T;
}

/** 模块 3：团队办案日志与多用户任务管理。新中央协作接口与旧坚果云 API 在此并存。 */
export const teamCollabApi = {
  teamLogs: (caseId: string, action?: TeamLogAction) =>
    req<{ logs: CaseLogEntry[]; status: TeamLogStatus; shared: string[] }>(`/api/cases/${encodeURIComponent(caseId)}/team-logs`, {
      method: 'POST', headers: jsonHeaders, body: JSON.stringify(action ?? null)
    }),
  listCaseLogs: (caseId: string) =>
    req<{ logs: CaseLogEntry[] }>(`/api/cases/${encodeURIComponent(caseId)}/logs`),
  addCaseLog: (caseId: string, entry: { date: string; content: string; operationId: string; authorId: string; clientVisible?: boolean }) =>
    req<CaseLogEntry>(`/api/cases/${encodeURIComponent(caseId)}/logs`, jsonRequest('POST', entry)),
  updateCaseLog: (caseId: string, logId: string, patch: CaseLogUpdateInput) =>
    req<CaseLogUpdateResult>(`/api/cases/${encodeURIComponent(caseId)}/logs/${encodeURIComponent(logId)}`, jsonRequest('PATCH', patch)),
  deleteCaseLog: (caseId: string, logId: string, input: CaseLogDeleteInput = {}) =>
    req<CaseLogDeleteResult>(`/api/cases/${encodeURIComponent(caseId)}/logs/${encodeURIComponent(logId)}`, {
      method: 'DELETE', headers: jsonHeaders, body: JSON.stringify(input)
    }),
  convertDeadlineToLog: (caseId: string, deadlineId: string, payload: ConvertDeadlineToLogInput = {}) =>
    req<ConvertDeadlineToLogResult>(`/api/cases/${encodeURIComponent(caseId)}/deadlines/${encodeURIComponent(deadlineId)}/to-log`, jsonRequest('POST', payload)),
  getTodosLogsSnapshot: (caseId: string) =>
    req<{ caseId: string; profile: CaseProfile; deadlines: DeadlineRecord[]; logs: CaseLogEntry[] }>(
      `/api/cases/${encodeURIComponent(caseId)}/todos-logs/snapshot`
    ),
  batchTodosLogs: (caseId: string, operations: CaseTodosLogsBatchOperation[], defaultAuthorId?: string | null) =>
    req<CaseTodosLogsBatchResult>(`/api/cases/${encodeURIComponent(caseId)}/todos-logs/batch`, jsonRequest('POST', { operations, defaultAuthorId })),
  deleteTodosLogs: (caseId: string, payload: CaseTodosLogsDeleteInput) =>
    req<{ ok: boolean; deletedDeadlineIds: string[]; deletedLogIds: string[] }>(
      `/api/cases/${encodeURIComponent(caseId)}/todos-logs/delete`, jsonRequest('POST', payload)
    ),
  /** 客户版导出必须先 preview，再携带 operationId、planId 与已确认清单摘要；无计划请求不再产文件。 */
  exportCaseWorkLogs: (caseId: string, input: CaseLogExportInput) =>
    req<CaseWorkLogExportResult>(`/api/cases/${encodeURIComponent(caseId)}/logs/export`, jsonRequest('POST', input)),
  /** 只补生成时间轴 JPG：复用原计划快照与原 Word，不生成第二份 Word。 */
  retryClientExportTimeline: (caseId: string, input: { operationId: string; planId: string }) =>
    req<CaseWorkLogExportResult>(`/api/cases/${encodeURIComponent(caseId)}/logs/export/timeline`, jsonRequest('POST', input)),
  getDailyCaseLogs: (date?: string) => req<{ logs: CaseLogEntry[]; pending: DailyCaseLogBatch[] }>(
    date ? `/api/case-logs/daily?date=${encodeURIComponent(date)}` : '/api/case-logs/daily'
  ),
  recordDailyCaseLog: (entry: { date: string; text: string; operationId: string; authorId: string }) =>
    req<DailyCaseLogBatch>('/api/case-logs/daily', jsonRequest('POST', entry)),
  assignDailyCaseLog: (entry: { batchId: string; itemId: string; caseId?: string; unengaged?: boolean; operationId?: string }) =>
    req<DailyCaseLogBatch>('/api/case-logs/daily/assign', jsonRequest('POST', entry)),
  cancelDailyCaseLog: (entry: { batchId: string; itemId: string }) =>
    req<{ ok: true; removedBatch: boolean }>(
      `/api/case-logs/daily/${encodeURIComponent(entry.batchId)}/items/${encodeURIComponent(entry.itemId)}`,
      { method: 'DELETE' }
    ),

  // Central collaboration status, local drafts, immutable versions and operation recovery.
  getCollabStatus: () => req<CollabSyncStatus>('/api/team-collab/status'),
  getCollabConfig: () => req<{
    configured: boolean;
    mode: 'local' | 'remote' | 'importer';
    baseUrl?: string;
    workspaceId?: string;
    memberUuid?: string;
    tokenExpiresAt?: string;
    hasToken: boolean;
  }>('/api/team-collab/config'),
  saveCollabConfig: (input: { baseUrl: string; workspaceId: string; token: string }) =>
    req<{
      ok: true;
      config: { configured: boolean; mode: 'local' | 'remote' | 'importer'; baseUrl?: string; workspaceId?: string; memberUuid?: string; hasToken: boolean };
      member: { memberUuid: string; displayName: string; role: string; workspaceName: string };
    }>('/api/team-collab/config', jsonRequest('PUT', input)),
  clearCollabConfig: (confirmed: true) =>
    req<{ ok: true }>('/api/team-collab/config', jsonRequest('DELETE', { confirmed })),
  registerCaseForCollab: (caseId: string) =>
    req<{ status: 'registered' | 'verified'; portableCaseId: string; accessMode: string; keyVersion: number }>(
      `/api/cases/${encodeURIComponent(caseId)}/collab/register`, { method: 'POST' }
    ),
  rotateCaseCollabKey: (caseId: string, input: { expectedKeyVersion: number; confirmed: true }) =>
    req<{ ok: true; portableCaseId: string; previousKeyVersion: number; keyVersion: number }>(
      `/api/cases/${encodeURIComponent(caseId)}/collab/rotate-key`, jsonRequest('POST', input)
    ),
  listLogDrafts: (query: { ownerKey: string; caseId?: string | null }) => {
    const params = new URLSearchParams({ ownerKey: query.ownerKey });
    // null 表示未委托/每日草稿；旧后端以空字符串查询会漏掉 NULL，因此省略后由调用方过滤。
    if (query.caseId) params.set('caseId', query.caseId);
    return req<{ drafts: LocalLogDraft[] }>(`/api/team-collab/drafts?${params.toString()}`);
  },
  getLogDraft: (draftId: string, ownerKey: string) =>
    req<{ draft: LocalLogDraft }>(`/api/team-collab/drafts/${encodeURIComponent(draftId)}?ownerKey=${encodeURIComponent(ownerKey)}`),
  saveLogDraft: (draftId: string, input: LocalLogDraftInput) =>
    req<{ draft: LocalLogDraft }>(`/api/team-collab/drafts/${encodeURIComponent(draftId)}`, jsonRequest('PUT', input)),
  /** 仅在已核实提交或用户明确丢弃后调用；expectedVersion 防止迟响应删掉新稿。 */
  discardLogDraft: (draftId: string, input: { ownerKey: string; expectedVersion: number; operationId: string }) =>
    req<{ ok: boolean }>(`/api/team-collab/drafts/${encodeURIComponent(draftId)}`, jsonRequest('DELETE', input)),
  establishCaseLogBaseline: (caseId: string, logId: string) =>
    req<{ versions: CaseLogVersion[]; backupPath?: string }>(
      `/api/cases/${encodeURIComponent(caseId)}/logs/${encodeURIComponent(logId)}/baseline`, { method: 'POST' }
    ),
  listCaseLogVersions: (caseId: string, logId: string, scope?: CollabScope) =>
    req<{ versions: CaseLogVersion[]; scope: CollabScope }>(
      `/api/cases/${encodeURIComponent(caseId)}/logs/${encodeURIComponent(logId)}/versions${scope ? `?scope=${scope}` : ''}`
    ),
  listDeletedCaseLogs: (caseId: string, scope?: CollabScope) =>
    req<{ logs: CaseLogVersion[]; scope: CollabScope }>(
      `/api/cases/${encodeURIComponent(caseId)}/logs/deleted${scope ? `?scope=${scope}` : ''}`
    ),
  createLogRestorePreview: (caseId: string, logId: string, input: {
    sourceRevision: number;
    expectedRevision: number;
    scope?: CollabScope;
    backupId?: string;
  }) => req<{ preview: LogRestorePreview }>(
    `/api/cases/${encodeURIComponent(caseId)}/logs/${encodeURIComponent(logId)}/restore-preview`, jsonRequest('POST', input)
  ),
  createCollabConfirmation: (input: {
    previewId?: string;
    operationId: string;
    reason: string;
    userConfirmed: true;
    action?: 'delete' | 'cancel' | 'restore_deleted' | 'restore_version';
    targetIds?: string[];
    expectedRevisions?: number[];
  }) => req<{ confirmation: CollabConfirmation }>('/api/team-collab/confirmations', jsonRequest('POST', input)),
  restoreCaseLog: (caseId: string, logId: string, input: {
    previewId: string;
    operationId: string;
    sourceRevision: number;
    expectedRevision: number;
    reason: string;
    confirmationId?: string;
  }) => req<{ state: 'committed' | 'processing' | 'unknown'; scope: CollabScope; operationId: string; revision?: number }>(
    `/api/cases/${encodeURIComponent(caseId)}/logs/${encodeURIComponent(logId)}/restore`, jsonRequest('POST', input)
  ),
  // R10c：未委托日志（case_id IS NULL）独立入口，不与 caseIds 混传。
  listUnassignedCaseLogs: () => req<{ logs: CaseLogEntry[] }>('/api/team-collab/unassigned-logs'),
  listUnassignedDeletedLogs: () => req<{ logs: CaseLogVersion[] }>('/api/team-collab/unassigned-logs/deleted'),
  listUnassignedLogVersions: (unassignedLogIds: string[]) =>
    req<{ items: Array<{ logId: string; versions: CaseLogVersion[] }> }>(
      '/api/team-collab/unassigned-logs/versions',
      jsonRequest('POST', { unassignedLogIds })
    ),
  establishUnassignedLogBaseline: (logId: string) =>
    req<{ versions: CaseLogVersion[]; backupPath?: string }>(
      `/api/team-collab/unassigned-logs/${encodeURIComponent(logId)}/baseline`,
      { method: 'POST' }
    ),
  createUnassignedRestorePreview: (logId: string, input: {
    sourceRevision: number;
    expectedRevision: number;
    backupId?: string;
  }) => req<{ preview: LogRestorePreview }>(
    '/api/team-collab/unassigned-logs/restore-preview',
    jsonRequest('POST', { logId, ...input })
  ),
  confirmUnassignedRestore: (input: {
    previewId: string;
    operationId: string;
    reason: string;
    userConfirmed: true;
  }) => req<{ confirmation: CollabConfirmation }>(
    '/api/team-collab/unassigned-logs/confirm',
    jsonRequest('POST', input)
  ),
  restoreUnassignedLog: (logId: string, input: {
    previewId: string;
    operationId: string;
    sourceRevision: number;
    expectedRevision: number;
    reason: string;
    confirmationId?: string;
  }) => req<{ state: 'committed' | 'processing' | 'unknown'; scope: CollabScope; operationId: string; revision?: number }>(
    '/api/team-collab/unassigned-logs/restore',
    jsonRequest('POST', { logId, ...input })
  ),
  listPendingIntents: (query: { ownerKey: string; caseId?: string; sourceKind?: string; sourceId?: string }) => {
    const params = new URLSearchParams({ ownerKey: query.ownerKey });
    if (query.caseId) params.set('caseId', query.caseId);
    if (query.sourceKind) params.set('sourceKind', query.sourceKind);
    if (query.sourceId) params.set('sourceId', query.sourceId);
    return req<{ intents: LocalPendingIntentRecord[] }>(`/api/team-collab/pending-intents?${params.toString()}`);
  },
  savePendingIntent: (input: {
    operationId: string;
    ownerKey: string;
    scope: CollabScope;
    workspaceId?: string;
    epoch?: number;
    caseId: string;
    sourceKind: string;
    sourceId: string;
    intent: string;
    request: unknown;
    state?: 'processing' | 'unknown';
  }) => req<{ intent: LocalPendingIntentRecord }>('/api/team-collab/pending-intents', jsonRequest('POST', input)),
  clearPendingIntent: (operationId: string, ownerKey: string) =>
    req<{ ok: boolean }>(`/api/team-collab/pending-intents/${encodeURIComponent(operationId)}`, {
      method: 'DELETE', headers: jsonHeaders, body: JSON.stringify({ ownerKey })
    }),
  getCollabOperation: (operationId: string) =>
    req<CollabOperationResult>(`/api/team-collab/operations/${encodeURIComponent(operationId)}`),

  // Read-only plan first, then customer export or local verified backup.
  createLogExportPreview: async (input: LogExportPreviewInput): Promise<LogExportPreview> => {
    const response = await req<LogExportPreview | { preview: LogExportPreview } | { plan: LogExportPreview }>(
      '/api/team-collab/log-export-preview', jsonRequest('POST', input)
    );
    return unwrap(response);
  },
  createLogBackup: async (input: CreateLogBackupInput): Promise<LogBackupJob> => {
    const response = await req<LogBackupJob | { job: LogBackupJob }>('/api/team-collab/log-backups', jsonRequest('POST', input));
    return 'job' in response ? response.job : response;
  },
  getLogBackup: async (jobId: string): Promise<LogBackupJob> => {
    const response = await req<LogBackupJob | { job: LogBackupJob }>(`/api/team-collab/log-backups/${encodeURIComponent(jobId)}`);
    return 'job' in response ? response.job : response;
  },
  listVerifiedBackupSources: () => req<{ sources: VerifiedBackupSource[] }>('/api/team-collab/log-backups/verified-sources'),
  getLogBackupInventory: () => req<{ inventory: LogBackupInventory }>('/api/team-collab/log-backups/inventory'),
  selectLogBackup: (input: { candidateId?: string; sourceBackupId?: string; listOnly?: boolean } = {}) =>
    req<LogBackupSelectionResponse>('/api/team-collab/log-backups/select', jsonRequest('POST', input)),
  verifyLogBackup: async (input: { selectionId: string; password: string }): Promise<LogBackupVerification> => {
    const response = await req<{ backup: LogBackupVerification }>(
      '/api/team-collab/log-backups/verify', jsonRequest('POST', input)
    );
    return response.backup;
  },

  // Team todos: local/private configuration and append-only shared records.
  getTeamTodoOverview: () => req<TeamTodoOverview>('/api/team-todos'),
  syncTeamTodos: () => req<TeamTodoOverview>('/api/team-todos/sync', { method: 'POST', headers: { 'X-Litigation-Workbench': '1' } }),
  getTeamTodoConfig: () => req<TeamTodoConfig>('/api/team-todos/config'),
  updateTeamTodoConfig: (patch: TeamTodoConfigPatch) =>
    req<TeamTodoConfig>('/api/team-todos/config', {
      method: 'PATCH', headers: { ...jsonHeaders, 'X-Litigation-Workbench': '1' }, body: JSON.stringify(patch)
    }),
  createTeamTodo: (input: CreateTeamTodoInput) =>
    req<TeamTodoItem>('/api/team-todos', {
      method: 'POST', headers: { ...jsonHeaders, 'X-Litigation-Workbench': '1' }, body: JSON.stringify(input)
    }),
  addTeamTodoEvent: (todoId: string, input: AddTeamTodoEventInput) =>
    req<TeamTodoItem>(`/api/team-todos/${encodeURIComponent(todoId)}/events`, {
      method: 'POST', headers: { ...jsonHeaders, 'X-Litigation-Workbench': '1' }, body: JSON.stringify(input)
    }),
  bindWechatUser: (input: { fromUserId: string; personKey: string }) =>
    req<TeamTodoConfig>('/api/team-todos/bindings', {
      method: 'POST', headers: { ...jsonHeaders, 'X-Litigation-Workbench': '1' }, body: JSON.stringify(input)
    }),

  // 案件物理文件夹协作（按案目录模式；前端显式携带工作台会话 CSRF）。
  getFolderCollabSnapshot: async (caseId: string) => {
    const csrfToken = await ensureWorkbenchCsrfToken();
    return req<FolderCollabSnapshot>(`/api/cases/${encodeURIComponent(caseId)}/folder-collab`, {
      headers: { 'X-Litigation-CSRF-Token': csrfToken }
    });
  },
  createFolderCollabLog: async (caseId: string, input: FolderCollabCreateLogInput) => {
    const csrfToken = await ensureWorkbenchCsrfToken();
    return req<FolderCollabWriteResult>(`/api/cases/${encodeURIComponent(caseId)}/folder-collab/logs`, {
      method: 'POST',
      headers: { ...jsonHeaders, 'X-Litigation-CSRF-Token': csrfToken },
      body: JSON.stringify(input)
    });
  },
  createFolderCollabTodo: async (caseId: string, input: FolderCollabCreateTodoInput) => {
    const csrfToken = await ensureWorkbenchCsrfToken();
    return req<FolderCollabWriteResult>(`/api/cases/${encodeURIComponent(caseId)}/folder-collab/todos`, {
      method: 'POST',
      headers: { ...jsonHeaders, 'X-Litigation-CSRF-Token': csrfToken },
      body: JSON.stringify(input)
    });
  },
  addFolderCollabTodoEvent: async (caseId: string, todoId: string, input: FolderCollabTodoEventInput) => {
    const csrfToken = await ensureWorkbenchCsrfToken();
    return req<FolderCollabWriteResult>(
      `/api/cases/${encodeURIComponent(caseId)}/folder-collab/todos/${encodeURIComponent(todoId)}/events`,
      {
        method: 'POST',
        headers: { ...jsonHeaders, 'X-Litigation-CSRF-Token': csrfToken },
        body: JSON.stringify(input)
      }
    );
  },

  // ─── V2 个人工作日志（仅传 profileId；K、角色、作者由本机服务解析） ──────────
  listWorkLogV2Profiles: () => req<{ profiles: WorkLogProfileInfo[] }>('/api/team-collab/v2/profiles'),
  bindWorkLogV2Profile: (input: { baseUrl: string; workspaceId: string; token: string; deviceId: string }) =>
    req<{ profile: WorkLogProfileInfo; member: { memberUuid: string; displayName: string; role: string; bindingKind: string }; epoch: number; authzVersion: number; deviceId: string; serverInstanceId: string }>(
      '/api/team-collab/v2/profiles/bind', jsonRequest('POST', input)
    ),
  linkWorkLogV2Case: (profileId: string, input: { localCaseId: string; portableCaseId: string; confirmed: true }) =>
    req<{ ok: boolean; localCaseId: string; portableCaseId: string }>(
      `/api/team-collab/v2/profiles/${encodeURIComponent(profileId)}/case-links`, jsonRequest('POST', input)
    ),
  getWorkLogV2Status: (profileId: string) =>
    req<{ status: WorkLogProfileStatus }>(`/api/team-collab/v2/status?profileId=${encodeURIComponent(profileId)}`),
  syncWorkLogV2: (profileId: string) =>
    req<{ applied: number; rebuilt: boolean; snapshotId?: string; cursor: string; watermark: number; acked: boolean; status: WorkLogProfileStatus }>(
      '/api/team-collab/v2/sync', jsonRequest('POST', { profileId })
    ),
  listWorkLogV2Logs: (profileId: string, query: { localCaseId?: string; portableCaseId?: string; date?: string }) => {
    const params = new URLSearchParams({ profileId });
    if (query.localCaseId) params.set('localCaseId', query.localCaseId);
    if (query.portableCaseId) params.set('portableCaseId', query.portableCaseId);
    if (query.date) params.set('date', query.date);
    return req<{ items: WorkLogV2ClientLog[]; sources: { local_only: number; personal_sync: number }; mapping: unknown }>(
      `/api/team-collab/v2/logs?${params.toString()}`
    );
  },
  getWorkLogV2Log: (profileId: string, logId: string) =>
    req<{ log: WorkLogV2ClientLog; allowedActions: string[] }>(
      `/api/team-collab/v2/logs/${encodeURIComponent(logId)}?profileId=${encodeURIComponent(profileId)}`
    ),
  listWorkLogV2Deleted: (profileId: string, portableCaseId: string) =>
    req<{ logs: Array<{ logId: string; portableCaseId: string; logDate: string; deletionRevision: number }> }>(
      `/api/team-collab/v2/logs/deleted?profileId=${encodeURIComponent(profileId)}&portableCaseId=${encodeURIComponent(portableCaseId)}`
    ),
  listWorkLogV2Versions: (profileId: string, logId: string, query: { pageToken?: string; limit?: number } = {}) => {
    const params = new URLSearchParams({ profileId });
    if (query.pageToken) params.set('pageToken', query.pageToken);
    if (query.limit) params.set('limit', String(query.limit));
    return req<{ logId: string; currentRevision: number; currentDeleted: boolean; versions: CaseLogVersion[]; nextPageToken: string | null }>(
      `/api/team-collab/v2/logs/${encodeURIComponent(logId)}/versions?${params.toString()}`
    );
  },
  createWorkLogV2Log: (input: {
    profileId: string; localCaseId?: string; portableCaseId?: string; logId?: string; operationId?: string;
    logDate: string; content: string; clientVisible?: boolean; sourceReference?: string; offline?: boolean;
  }) => req<{ outbox: WorkLogOutboxRecordV2 }>('/api/team-collab/v2/logs', jsonRequest('POST', input)),
  updateWorkLogV2Log: (logId: string, input: {
    profileId: string; expectedRevision: number; logDate?: string; content?: string;
    clientVisible?: boolean; reason?: string; operationId?: string; offline?: boolean;
  }) => req<{ outbox: WorkLogOutboxRecordV2 }>(
    `/api/team-collab/v2/logs/${encodeURIComponent(logId)}`, jsonRequest('PATCH', input)
  ),
  previewWorkLogV2Restore: (profileId: string, logId: string, input: { expectedRevision: number; sourceRevision: number }) =>
    req<{ preview: LogRestorePreview; previewToken: string; previewExpiresAt: string }>(
      `/api/team-collab/v2/logs/${encodeURIComponent(logId)}/restore-preview`,
      jsonRequest('POST', { profileId, ...input })
    ),
  previewWorkLogV2Delete: (profileId: string, logId: string, expectedRevision: number) =>
    req<{ preview: { logId: string; date: string; content: string; revision: number; clientVisible: boolean; caseName: string | null }; previewToken: string; previewExpiresAt: string }>(
      `/api/team-collab/v2/logs/${encodeURIComponent(logId)}/delete-preview`,
      jsonRequest('POST', { profileId, expectedRevision })
    ),
  deleteWorkLogV2Log: (profileId: string, logId: string, input: {
    expectedRevision: number; reason: string; operationId?: string; previewToken: string;
  }) => req<{ outbox: WorkLogOutboxRecordV2; confirmation: { expiresAt?: string } }>(
    `/api/team-collab/v2/logs/${encodeURIComponent(logId)}/delete`, jsonRequest('POST', { profileId, ...input })
  ),
  restoreWorkLogV2Log: (profileId: string, logId: string, input: {
    expectedRevision: number; sourceRevision: number; sourceDigest: string; reason: string;
    operationId?: string; previewToken: string;
  }) => req<{ outbox: WorkLogOutboxRecordV2 }>(
    `/api/team-collab/v2/logs/${encodeURIComponent(logId)}/restore`, jsonRequest('POST', { profileId, ...input })
  ),
  listWorkLogV2Outbox: (profileId: string) =>
    req<{ outbox: WorkLogOutboxRecordV2[] }>(`/api/team-collab/v2/outbox?profileId=${encodeURIComponent(profileId)}`),
  reconcileWorkLogV2Operation: (profileId: string, operationId: string, resend = false) =>
    req<{ outbox: WorkLogOutboxRecordV2 }>(
      `/api/team-collab/v2/outbox/${encodeURIComponent(operationId)}/reconcile`, jsonRequest('POST', { profileId, resend })
    ),
  listWorkLogV2Drafts: (profileId: string, caseId?: string) => {
    const params = new URLSearchParams({ profileId });
    if (caseId) params.set('caseId', caseId);
    return req<{ drafts: WorkLogV2Draft[] }>(`/api/team-collab/v2/drafts?${params.toString()}`);
  },
  saveWorkLogV2Draft: (profileId: string, draftId: string, input: {
    caseId?: string | null; portableCaseId?: string | null; logId?: string | null; baseRevision?: number;
    date: string; content: string; clientVisible?: boolean; operationId?: string; expectedVersion?: number;
  }) => req<{ draft: WorkLogV2Draft }>(
    `/api/team-collab/v2/drafts/${encodeURIComponent(draftId)}`, jsonRequest('PUT', { profileId, ...input })
  ),
  previewWorkLogV2DraftClear: (profileId: string, draftId: string) =>
    req<{ preview: { draftId: string; version: number; date: string; content: string; updatedAt: string }; previewToken: string; previewExpiresAt: string }>(
      `/api/team-collab/v2/drafts/${encodeURIComponent(draftId)}/clear-preview`, jsonRequest('POST', { profileId })
    ),
  discardWorkLogV2Draft: (profileId: string, draftId: string, input: {
    expectedVersion: number; previewToken: string; operationId?: string;
  }) => req<{ ok: boolean }>(
    `/api/team-collab/v2/drafts/${encodeURIComponent(draftId)}`,
    { method: 'DELETE', headers: jsonHeaders, body: JSON.stringify({ profileId, ...input }) }
  ),
  listWorkLogV2Devices: (profileId: string) =>
    req<{ devices: Array<{ deviceId: string; deviceLabel?: string | null; sessionRevision: number; issuedAt?: string; expiresAt?: string; revokedAt?: string | null; current?: boolean }> }>(
      `/api/team-collab/v2/profiles/${encodeURIComponent(profileId)}/devices`
    ),
  previewWorkLogV2DeviceRevoke: (profileId: string, deviceId: string) =>
    req<{ preview: { deviceId: string; deviceLabel?: string | null; sessionRevision: number; isCurrent?: boolean; expiresAt?: string | null }; previewToken: string; previewExpiresAt: string }>(
      `/api/team-collab/v2/profiles/${encodeURIComponent(profileId)}/devices/${encodeURIComponent(deviceId)}/revoke-preview`,
      jsonRequest('POST', {})
    ),
  revokeWorkLogV2Device: (profileId: string, deviceId: string, input: {
    expectedRevision: number; reason: string; previewToken: string; operationId?: string;
  }) => req<{ revoked: boolean; result: Record<string, unknown> }>(
    `/api/team-collab/v2/profiles/${encodeURIComponent(profileId)}/devices/${encodeURIComponent(deviceId)}/revoke`,
    jsonRequest('POST', input)
  ),
  previewWorkLogV2Export: (input: {
    profileId: string; purpose: 'client_report' | 'log_backup'; destinationId: string;
    caseId?: string; localCaseId?: string; portableCaseId?: string;
  }) => req<{ plan: LogExportPreview }>('/api/team-collab/v2/log-export-preview', jsonRequest('POST', input)),
  executeWorkLogV2Export: (caseId: string, input: {
    profileId: string; operationId: string; planId: string;
    confirmedManifestDigest: string;
    confirmedEntries: Array<{ logId: string; included: boolean; clientContent?: string }>;
  }) => req<CaseWorkLogExportResult>(`/api/cases/${encodeURIComponent(caseId)}/logs/export-v2`, jsonRequest('POST', input)),
  retryWorkLogV2ExportTimeline: (caseId: string, input: { profileId: string; operationId: string; planId: string }) =>
    req<CaseWorkLogExportResult>(`/api/cases/${encodeURIComponent(caseId)}/logs/export-v2/timeline`, jsonRequest('POST', input)),

};
