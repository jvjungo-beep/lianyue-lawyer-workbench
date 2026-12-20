import type {
  FactChronologyBatchView,
  FactChronologyFinalizeRequest,
  FactChronologyFinalizeResult,
  FactChronologyResponse,
  FactChronologyReviewRequest,
  FactChronologyReviewResult,
  FactChronologyValidationView
} from '@litigation/shared';
import { BASE, req } from './client';

export interface FactChronologyRunResponse {
  ok: boolean;
  status: 'ready' | 'partial' | 'blocked' | 'failed';
  message?: string;
  batch?: FactChronologyBatchView;
  validation?: FactChronologyValidationView;
}

/** 模块 6：事实梳理（PRO 4000 强制 OCR + legal-fact-chronology 候选底稿）。 */
export const factChronologyApi = {
  getFactChronology: (caseId: string) =>
    req<FactChronologyResponse>(`/api/cases/${encodeURIComponent(caseId)}/fact-chronology`),
  runFactChronology: (caseId: string, documentId: string) =>
    req<FactChronologyRunResponse>(`/api/cases/${encodeURIComponent(caseId)}/fact-chronology/extract`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ documentId })
    }),
  reviewFactChronology: (caseId: string, batchFolder: string, payload: FactChronologyReviewRequest) =>
    req<FactChronologyReviewResult>(
      `/api/cases/${encodeURIComponent(caseId)}/fact-chronology/${encodeURIComponent(batchFolder)}/review`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      }
    ),
  finalizeFactChronology: (caseId: string, batchFolder: string, payload: FactChronologyFinalizeRequest) =>
    req<FactChronologyFinalizeResult>(
      `/api/cases/${encodeURIComponent(caseId)}/fact-chronology/${encodeURIComponent(batchFolder)}/finalize`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      }
    ),
  factChronologyExportUrl: (
    caseId: string,
    batchFolder: string,
    format: 'json' | 'markdown',
    revisionId: string,
    expectedRevisionDigest: string
  ) => {
    const query = new URLSearchParams({ format, revisionId, expectedRevisionDigest });
    return `${BASE}/api/cases/${encodeURIComponent(caseId)}/fact-chronology/${encodeURIComponent(batchFolder)}/export?${query.toString()}`;
  }
};
