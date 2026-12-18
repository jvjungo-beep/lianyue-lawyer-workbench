import type { FactChronologyBatchView, FactChronologyResponse, FactChronologyValidationView } from '@litigation/shared';
import { req } from './client';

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
    })
};
