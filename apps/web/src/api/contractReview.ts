import type {
  ContractReviewConversionPlanView,
  ContractReviewConversionRequest,
  ContractReviewConversionResponse,
  ContractReviewEngine,
  ContractReviewListResponse,
  ContractReviewMode,
  ContractReviewRecord,
  ContractReviewRole,
  ContractReviewScale,
  QwenReasoningEffort,
  TempProjectListResponse,
  TempProjectRecord
} from '@litigation/shared';
import { ApiError, BASE, req } from './client';

export interface ContractReviewUploadOptions {
  role: ContractReviewRole;
  mode: ContractReviewMode;
  /** 默认 llm：模型按技能主审协议自主审查/起草；rules 仅为旧规则筛查辅助/兼容。 */
  reviewEngine?: ContractReviewEngine;
  /** v0.2 审查尺度请求：auto（默认）/concise/standard/deep。 */
  reviewScale?: ContractReviewScale;
  /** 本次合同审查思考档位（深度尺度自动开 high，可手动切换）。 */
  reasoningEffort?: QwenReasoningEffort;
  contractType?: string;
  tempProjectName?: string;
  clientName?: string;
}

export interface ContractReviewDetailResult {
  review: ContractReviewRecord;
  tempProject: TempProjectRecord | null;
}

export interface TempProjectDetailResult {
  tempProject: TempProjectRecord;
  reviews: ContractReviewRecord[];
  conversionPlan?: ContractReviewConversionPlanView | null;
}

async function uploadContractReview(file: File, options: ContractReviewUploadOptions): Promise<{ review: ContractReviewRecord }> {
  const form = new FormData();
  form.append('file', file, file.name);
  form.append('role', options.role);
  form.append('mode', options.mode);
  form.append('reviewEngine', options.reviewEngine || 'llm');
  form.append('reviewScale', options.reviewScale || 'auto');
  if (options.reasoningEffort) form.append('reasoningEffort', options.reasoningEffort);
  if (options.contractType?.trim()) form.append('contractType', options.contractType.trim());
  if (options.tempProjectName?.trim()) form.append('tempProjectName', options.tempProjectName.trim());
  if (options.clientName?.trim()) form.append('clientName', options.clientName.trim());
  const res = await fetch(`${BASE}/api/contract-reviews`, {
    method: 'POST',
    headers: { 'X-Litigation-Workbench': '1', 'X-Litigation-Direct-User': '1' },
    body: form
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    let message = text || `HTTP ${res.status}`;
    let code: string | undefined;
    let details: Record<string, unknown> = {};
    try {
      const body = JSON.parse(text) as Record<string, unknown>;
      message = String(body.error || body.message || text);
      code = typeof body.code === 'string' ? body.code : undefined;
      details = body;
    } catch { /* plain text */ }
    throw new ApiError(message, res.status, code, details);
  }
  return res.json() as Promise<{ review: ContractReviewRecord }>;
}

export interface ContractReviewReportPartMeta {
  part_id: string;
  index: number;
  scope: string;
  title?: string;
  block_ids?: string[];
  content_sha256: string;
  file_name: string;
  required: boolean;
}

export interface ContractReviewReportManifest {
  manifest_version?: string;
  source_file_sha256?: string;
  source_text_sha256?: string;
  part_count?: number;
  parts?: ContractReviewReportPartMeta[];
  [key: string]: unknown;
}

export interface ContractReviewSupplementAnswer {
  question_id: string;
  answer: string;
}

export interface ContractReviewSupplementPreview {
  previewId: string;
  reviewId: string;
  outcome: string;
  applied: number;
  appended: number;
  skipped: Array<Record<string, unknown>>;
  reportData: Record<string, unknown>;
  reportSha256: string;
  questionsAnswered: number;
}

export interface ContractReviewReportPartView {
  manifest: ContractReviewReportManifest;
  part: ContractReviewReportPartMeta;
  payload: unknown;
}

/** 模块 4：合同审查与临时项目（LLM 主审 + 技能校验写回；D-D3 真修订痕迹、D-D4 二次确认转正）。 */
export const contractReviewApi = {
  listContractReviews: (filters: { caseId?: string; tempProjectId?: string } = {}) => {
    const params = new URLSearchParams();
    if (filters.caseId) params.set('caseId', filters.caseId);
    if (filters.tempProjectId) params.set('tempProjectId', filters.tempProjectId);
    const query = params.toString();
    return req<ContractReviewListResponse>(`/api/contract-reviews${query ? `?${query}` : ''}`);
  },
  uploadContractReview,
  getContractReview: (id: string) => req<ContractReviewDetailResult>(`/api/contract-reviews/${encodeURIComponent(id)}`),
  contractReviewDownloadUrl: (id: string, kind: 'redline' | 'clean' | 'report' | 'report_md') =>
    `${BASE}/api/contract-reviews/${encodeURIComponent(id)}/download?kind=${kind}`,
  getReportManifest: (id: string) => req<{ manifest: ContractReviewReportManifest }>(`/api/contract-reviews/${encodeURIComponent(id)}/report-manifest`),
  getReportPart: (id: string, index: number) => req<ContractReviewReportPartView>(`/api/contract-reviews/${encodeURIComponent(id)}/report-parts/${index}`),
  getReportData: (id: string) => req<{ data: Record<string, unknown>; sha256: string }>(`/api/contract-reviews/${encodeURIComponent(id)}/report-data`),
  previewSupplement: (id: string, answers: ContractReviewSupplementAnswer[]) => req<ContractReviewSupplementPreview>(`/api/contract-reviews/${encodeURIComponent(id)}/supplement-preview`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ answers }) }),
  confirmSupplement: (id: string, previewId: string) => req<{ review: ContractReviewRecord }>(`/api/contract-reviews/${encodeURIComponent(id)}/supplement-confirm`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ preview_id: previewId }) }),
  listTempProjects: () => req<TempProjectListResponse>('/api/temp-projects'),
  getTempProject: (id: string) => req<TempProjectDetailResult>(`/api/temp-projects/${encodeURIComponent(id)}`),
  convertTempProject: (id: string, payload: ContractReviewConversionRequest) =>
    req<ContractReviewConversionResponse>(`/api/temp-projects/${encodeURIComponent(id)}/convert`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    })
};
