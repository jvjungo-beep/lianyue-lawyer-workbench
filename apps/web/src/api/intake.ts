import type {
  ArchiveProposalItem,
  CaseDocument,
  IntakeClearResult,
  IntakeDiscardResult,
  IntakeStagedItem,
  IntakeStagingSnapshot,
  IntakeGuidanceRequest,
  IntakeCommitStep,
  IntakeGuidanceResponse,
  IntakeStageResult,
  SmsIntakeResponse,
  StandaloneTodoRecord,
  StandaloneTodoDocument,
  WechatChannelConfig,
  WechatChannelStatus,
  WechatConversationPage,
  WechatDeliveryExecuteResponse,
  WechatDeliveryFindResponse,
  WechatDeliveryKind,
  WechatDeliveryPlan,
  WechatDeliveryPreviewResponse,
  SuggestedNewCaseInfo
} from '@litigation/shared';
import { req } from './client';

/** 模块 1：信息和材料入口（微信助理、单案上传与归档确认、跨案收件、短信与未立项待办）。 */
export const intakeApi = {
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
  /** 回发前必须先预览：返回一次性计划（收件人、来源会话、实际内容），确认前零发送。 */
  wechatDeliveryPreview: (id: string, kind: WechatDeliveryKind) =>
    req<WechatDeliveryPreviewResponse>(`/api/wechat/files/${encodeURIComponent(id)}/delivery-preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind })
    }),
  /** 按计划执行：必须带 planId、operationId 与本人确认。 */
  wechatDeliveryExecute: (
    id: string,
    kind: WechatDeliveryKind,
    input: { planId: string; operationId: string; confirmed: true }
  ) =>
    req<WechatDeliveryExecuteResponse>(
      `/api/wechat/files/${encodeURIComponent(id)}/${kind === 'original' ? 'send' : 'summary'}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input)
      }
    ),
  /** 按当前主体、绑定代次、原会话、文件与类型查最近回发意图，不触发发送。 */
  wechatDeliveryFind: (id: string, kind: WechatDeliveryKind) =>
    req<WechatDeliveryFindResponse>(
      `/api/wechat/files/${encodeURIComponent(id)}/deliveries?kind=${encodeURIComponent(kind)}`
    ),
  /** 按操作号只核对回执，不触发发送。 */
  wechatDeliveryLookup: (operationId: string) =>
    req<{ plan: WechatDeliveryPlan }>(`/api/wechat/deliveries/${encodeURIComponent(operationId)}`),
  wechatSaveFile: (id: string, caseId: string) =>
    req<{ caseId: string; relPath: string; docId?: string; warning?: string }>(
      `/api/wechat/files/${encodeURIComponent(id)}/save`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ caseId })
      }
    ),
  /** 工作台确认归档后台识别出的法院文书批次，并按冻结识别结果补建庭期/保全/上诉提醒。 */
  wechatArchiveCourtIntake: (batchId: string, caseId?: string) =>
    req<{ ok: boolean; message: string }>(
      `/api/wechat/court-intakes/${encodeURIComponent(batchId)}/archive`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(caseId ? { caseId } : {})
      }
    ),

  // Upload & Auto-Archive (supports optional targetFolderPath when dropped directly onto a left folder)
  uploadFiles: async (
    caseId: string,
    files: File[],
    options: { autoApply?: boolean; forceMineru?: boolean; targetFolderPath?: string; threadId?: string } = {}
  ): Promise<{ batchId: string; messageId: string; proposals: ArchiveProposalItem[] }> => {
    const form = new FormData();
    files.forEach((f) => form.append('files', f, f.name));
    form.append('autoApply', String(options.autoApply ?? true));
    form.append('forceMineru', String(options.forceMineru ?? false));
    if (options.targetFolderPath) {
      form.append('targetFolderPath', options.targetFolderPath);
    }
    if (options.threadId) form.append('threadId', options.threadId);
    return req(`/api/cases/${encodeURIComponent(caseId)}/upload`, {
      method: 'POST',
      body: form
    });
  },

  // 粘贴材料先存本机（只落盘原文并回读校验，不触发模型/OCR）
  stageIntakeText: (payload: { text: string; operationId: string; sourceName?: string }) =>
    req<IntakeStageResult>('/api/intake/stage', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    }),
  // Global Cross-Case Intake
  analyzeStagedIntake: (
    intakeIds: string[],
    options: { mode: 'auto' | 'manual'; manualCaseId?: string; forceMineru?: boolean }
  ) =>
    req<{ items: IntakeStagedItem[] }>('/api/intake/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        intakeIds,
        mode: options.mode,
        manualCaseId: options.manualCaseId,
        forceMineru: options.forceMineru ?? false
      })
    }),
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
      threadId?: string;
      createNewCase?: SuggestedNewCaseInfo;
      targetFolderPath: string;
      fileName?: string;
      confirmHearing?: boolean;
      confirmPreservation?: boolean;
      confirmAppeal?: boolean;
      operationId?: string;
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
        appealError?: string;
        operationId?: string;
        state?: 'committed' | 'partial' | 'not_applied';
        fileState?: 'committed' | 'reused' | 'not_applied';
        steps?: IntakeCommitStep[];
      }>;
    }>('/api/intake/commit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ assignments })
    }),
  /** 单步补办：按原操作号与原 docId 只重做确认未生效的一步。 */
  retryIntakeStep: (operationId: string, stepId: string) =>
    req<{
      ok: boolean;
      operationId: string;
      stepId: string;
      state: IntakeCommitStep['state'];
      step?: IntakeCommitStep;
      steps: IntakeCommitStep[];
      error?: string;
      message?: string;
    }>(`/api/intake/operations/${encodeURIComponent(operationId)}/steps/${encodeURIComponent(stepId)}/retry`, {
      method: 'POST'
    }),
  /** 仍需补办或待核实的归档回执：关闭重开后仍可见。 */
  listPendingIntakeOperations: (signal?: AbortSignal) =>
    req<{
      operations: Array<{
        operationId: string;
        intakeId: string;
        caseId: string;
        caseName: string;
        docId: string;
        fileName: string;
        folderPath: string;
        updatedAt: string;
        steps: IntakeCommitStep[];
      }>;
      readStatus?: 'ready' | 'partial';
      unreadableCount?: number;
    }>('/api/intake/operations/pending', { signal }),
  listStagedIntake: (signal?: AbortSignal) =>
    req<{ items: IntakeStagedItem[]; todoAddedIds: string[]; snapshot: IntakeStagingSnapshot }>('/api/intake/staged', { signal }),
  discardIntake: (intakeId: string, expectedVersion: string) =>
    req<IntakeDiscardResult>(`/api/intake/${encodeURIComponent(intakeId)}?confirmed=true`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ expectedVersion })
    }),
  clearIntake: (input: { snapshotToken: string; items: Array<{ intakeId: string; version: string }> }) =>
    req<IntakeClearResult>('/api/intake?confirmed=true', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input)
    }),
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
  completeStandaloneTodo: (id: string, expectedUpdatedAt: string) =>
    req<{ todo: StandaloneTodoRecord }>(`/api/standalone-todos/${encodeURIComponent(id)}/complete`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ expectedUpdatedAt })
    }),
  rescheduleStandaloneTodo: (id: string, eventDate: string, expectedUpdatedAt: string) =>
    req<{ todo: StandaloneTodoRecord }>(`/api/standalone-todos/${encodeURIComponent(id)}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ eventDate, expectedUpdatedAt })
    }),
  deleteStandaloneTodo: (id: string, expectedUpdatedAt: string) =>
    req<{ todo: StandaloneTodoRecord }>(`/api/standalone-todos/${encodeURIComponent(id)}`, {
      method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ expectedUpdatedAt })
    }),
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
    })
};
