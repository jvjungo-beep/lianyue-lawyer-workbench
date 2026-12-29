import type {
  CaseDocument,
  CaseOcrBatchKind,
  CaseOcrFileEntry,
  CaseOcrRunRecord,
  CaseOcrStatusSummary,
  CaseProfile,
  ProfileCandidate,
  ProfileConflict,
  RejectedProfileCandidate,
  CriminalReviewOcrResult,
  CriminalReviewPreflight,
  CriminalReviewStatusResult,
  QwenReasoningEffort
} from '@litigation/shared';
import { req } from './client';

/** 抽取候选确认表的返回体（与模块 6 候选接口对齐；接口落库待 B1 迁移基座）。 */
export interface ProfileCandidateListResult {
  caseId: string;
  candidates: ProfileCandidate[];
}

export interface ProfileCandidateAcceptResult {
  ok: true;
  candidate: ProfileCandidate;
  profile: CaseProfile | null;
  manualOverride: boolean;
}

export interface ProfileCandidateRejectResult {
  ok: boolean;
  candidate: ProfileCandidate | null;
}

/** 模块 6：案卷梳理（增量 OCR、画像抽取、证据清单导出与刑事阅卷）。 */
export const caseAnalysisApi = {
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

  extractCaseProfile: (caseId: string) =>
    req<{
      profile: CaseProfile;
      updatedFields: Array<'caseNumber' | 'court' | 'causeOfAction' | 'ourParties' | 'opponentParties' | 'thirdParties'>;
      sourceDocumentCount: number;
      diskReadCount: number;
      sources: Array<{ field: string; source: string; quote: string }>;
      message: string;
      // 抽取改造后追加的确认区数据；服务端完全接入前仍声明为可选，面板按空值兜底。
      conflicts?: ProfileConflict[];
      candidates?: ProfileCandidate[];
      rejected?: RejectedProfileCandidate[];
      warnings?: string[];
      truncated?: boolean;
    }>(`/api/cases/${encodeURIComponent(caseId)}/extract-profile`, { method: 'POST' }),

  // 抽取候选确认表（与模块 6 候选接口逐字对应；接口落库待 B1 迁移基座）。
  listProfileCandidates: (caseId: string, options: { status?: 'pending' | 'confirmed' | 'rejected' } = {}) => {
    const status = options.status ? `?status=${encodeURIComponent(options.status)}` : '';
    return req<ProfileCandidateListResult>(`/api/cases/${encodeURIComponent(caseId)}/profile-candidates${status}`);
  },
  acceptProfileCandidate: (
    caseId: string,
    candidateId: string,
    options: { overwriteManual?: boolean; decidedBy?: string } = {}
  ) =>
    req<ProfileCandidateAcceptResult>(
      `/api/cases/${encodeURIComponent(caseId)}/profile-candidates/${encodeURIComponent(candidateId)}/accept`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // overwriteManual 必须显式为 true 才会覆盖律师手填值；缺省一律按 false 发送。
        body: JSON.stringify({
          overwriteManual: options.overwriteManual === true,
          ...(options.decidedBy ? { decidedBy: options.decidedBy } : {})
        })
      }
    ),
  rejectProfileCandidate: (caseId: string, candidateId: string, options: { decidedBy?: string } = {}) =>
    req<ProfileCandidateRejectResult>(
      `/api/cases/${encodeURIComponent(caseId)}/profile-candidates/${encodeURIComponent(candidateId)}/reject`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...(options.decidedBy ? { decidedBy: options.decidedBy } : {}) })
      }
    ),
  reopenProfileCandidate: (caseId: string, candidateId: string) =>
    req<ProfileCandidateRejectResult>(
      `/api/cases/${encodeURIComponent(caseId)}/profile-candidates/${encodeURIComponent(candidateId)}/reopen`,
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) }
    ),

  generateEvidenceList: (caseId: string, documentIds?: string[], operationId?: string, sourceVersions?: Array<{ docId: string; sha256: string }>, retryConfirmed?: boolean) => req<{
    document: CaseDocument; entries: unknown[]; operationId?: string; state: 'committed'; replayed?: boolean;
    receipt: { caseId: string; documentId: string; relPath: string; sha256: string; sizeBytes: number; entryCount: number };
  }>(`/api/cases/${encodeURIComponent(caseId)}/export/evidence-list`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ documentIds, operationId, sourceVersions, ...(retryConfirmed === true ? { retryConfirmed } : {}) })
  }),
  getEvidenceListOperation: (caseId: string, operationId: string) => req<{
    operationId: string; caseId: string; state: string; canRetry: boolean; artifactState?: 'available' | 'changed' | 'missing' | 'unknown';
    attempt?: number; errorCode?: string; message?: string; relPath?: string;
    receipt?: { caseId: string; documentId: string; relPath: string; sha256: string; sizeBytes: number; entryCount: number };
  }>(`/api/cases/${encodeURIComponent(caseId)}/export/evidence-list/operations/${encodeURIComponent(operationId)}`),

  // Criminal review: exact selected PDFs, background runs and OCR confirmation
  preflightCriminalReview: (caseId: string, sourceRelativePaths: string[]) =>
    req<CriminalReviewPreflight>(`/api/cases/${encodeURIComponent(caseId)}/criminal-review/preflight`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sourceRelativePaths })
    }),
  startCriminalReview: (caseId: string, sourceRelativePaths: string[], selectedReadablePaths?: string[], reasoningEffort?: QwenReasoningEffort) =>
    req<CriminalReviewStatusResult>(`/api/cases/${encodeURIComponent(caseId)}/criminal-review/start`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sourceRelativePaths, selectedReadablePaths, ...(reasoningEffort ? { reasoningEffort } : {}) })
    }),
  getCriminalReviewStatus: (caseId: string) =>
    req<CriminalReviewStatusResult>(`/api/cases/${encodeURIComponent(caseId)}/criminal-review/status`),
  cancelCriminalReview: (caseId: string) =>
    req<CriminalReviewStatusResult>(`/api/cases/${encodeURIComponent(caseId)}/criminal-review/cancel`, { method: 'POST' }),
  resumeCriminalReview: (caseId: string, runId?: string, reasoningEffort?: QwenReasoningEffort) =>
    req<CriminalReviewStatusResult>(`/api/cases/${encodeURIComponent(caseId)}/criminal-review/resume`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ runId, ...(reasoningEffort ? { reasoningEffort } : {}) })
    }),
  abandonCriminalReview: (caseId: string, runId?: string) =>
    req<CriminalReviewStatusResult>(`/api/cases/${encodeURIComponent(caseId)}/criminal-review/abandon`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ runId })
    }),
  runCriminalReviewOcr: (caseId: string, sourceRelativePaths: string[], ocrPaths: string[], retryFailed = false) =>
    req<CriminalReviewOcrResult>(`/api/cases/${encodeURIComponent(caseId)}/criminal-review/ocr`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sourceRelativePaths, ocrPaths, retryFailed })
    })
};
