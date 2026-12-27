import type {
  KinglexConflictResult,
  FilingDraft,
  KinglexDuplicateRecord,
  KinglexFilingProgress,
  KinglexFilingStep,
  KinglexPrepareResult,
  KinglexRecordRequest,
  KinglexSessionStatus,
  LawyerProfile,
  LawyerTitle,
  RetainerChecks, RetainerTargetSnapshot,
  RetainerFieldValidationResult,
  RetainerGenerateRequest,
  RetainerGenerateResult,
  RetainerProfileSyncRequest,
  RetainerProfileSyncResult,
  RetainerTemplateGenerationRecord,
  RetainerTemplateRegistryReport
} from '@litigation/shared';
import { req, reqBlob } from './client';
import type { IntakeProfile } from '../intake';

export interface Retainer342TemplateCatalog {
  contentVersion: '342';
  version: string;
  groups: Record<string, Array<{ fileName: string; kind: string; role: string }>>;
  procedural: Array<{ id: string; fileName: string; category: string; role: string }>;
}

/** 模块 5：程序性材料生成（律师名册、委托手续生成与金助理预留接口）。 */
export const retainerApi = {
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
  checkRetainerTarget: (caseId: string, expectedDirectory: string, targetDir?: string) =>
    req<RetainerTargetSnapshot>('/api/cases/' + encodeURIComponent(caseId) + '/retainer/target', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ expectedDirectory, targetDir })
    }),
  generateRetainerDocuments: (caseId: string, payload: Omit<RetainerGenerateRequest, 'caseId'> & RetainerChecks & { expectedLawyerNames?: string[] }) =>
    req<RetainerGenerateResult>(`/api/cases/${encodeURIComponent(caseId)}/retainer/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    }),
  syncRetainerProfile: (caseId: string, payload: RetainerProfileSyncRequest) =>
    req<RetainerProfileSyncResult>(`/api/cases/${encodeURIComponent(caseId)}/retainer/profile-sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    }),
  getRetainerTemplateRegistry: () => req<RetainerTemplateRegistryReport>('/api/retainer-templates'),
  getRetainer342TemplateCatalog: () => req<Retainer342TemplateCatalog>('/api/retainer-templates/342'),
  validateRetainerRequest: (caseId: string, payload: Partial<RetainerGenerateRequest> & RetainerChecks & { includeIntakeProfile?: boolean; proposedPatch?: Partial<IntakeProfile> }) =>
    req<RetainerFieldValidationResult & { intakeProfile?: IntakeProfile; target?: RetainerTargetSnapshot }>(`/api/cases/${encodeURIComponent(caseId)}/retainer/validate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    }),
  getRetainerWord: (downloadUrl: string) => reqBlob(downloadUrl, { cache: 'no-store' }),
  listTemplateGenerations: (caseId: string) =>
    req<{ caseId: string; records: RetainerTemplateGenerationRecord[]; degraded?: boolean; warnings?: string[] }>(`/api/cases/${encodeURIComponent(caseId)}/template-generations`),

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
    )
};
