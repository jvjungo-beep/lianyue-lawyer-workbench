import React, { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, Gavel, ShieldCheck, X } from 'lucide-react';
import type {
  CaseBusinessCategory,
  CaseProfile,
  FilingDraft,
  FilingFeePlan,
  FilingProxyPermission,
  FilingPublicInterestKind,
  KinglexDuplicateRecord,
  KinglexFilingProgress,
  KinglexPrepareResult,
  KinglexSessionStatus,
  LawyerProfile,
  PartyPosition,
  RetainerGenerateRequest,
  RetainerGenerateResult,
  RetainerProfileSyncChange,
  RetainerProfileSyncField,
  RetainerRemovedParty
} from '@litigation/shared';
import {
  DEFAULT_FILING_APPROVER, FILING_PROXY_TRIAL_OPTIONS, FILING_PUBLIC_INTEREST_OPTIONS,
  localDateString, makeFilingDraft, parseMoneyToCents, resolveFilingFee
} from '@litigation/shared';
import { api } from '../api';
import { useProtectedDraft } from '../useProtectedDraft';
import { draftSubjectKey } from '../privateDrafts';
import { createCaseIntakeDraftSnapshot, createCaseIntakeWizardId, hasCaseIntakeContent, isCaseCreateResultUnknown, summarizeCaseIntakeDraft, type CaseIntakeDraftSnapshot } from '../caseIntakeDraft';
import { ApiError } from '../api/client';
import type { Retainer342TemplateCatalog } from '../api/retainer';
import {
  buildRetainerProfileSyncDiff,
  describeRetainerProfileSyncValue,
  pickRetainerProfileSyncFields,
  RETAINER_PROFILE_SYNC_FIELD_LABELS,
  retainerPartyRemovalSignature
} from '../retainerProfileSync';
import {
  describeRetainerGenerationError,
  retainerMissingSlotsTitle,
  type RetainerGenerationErrorInfo
} from '../retainerGenerationError';
import { FolderPickerDialog } from './FolderPickerDialog';
import {
  categoryOptionsFor, makeFixedFeePlan, moneyFromCents, receiptStatusLabel, stepTitle, uniqueCategoryPathForCause
} from '../kinglexFiling';
import {
  attachPartyMatches, buildConflictEvidence, buildDuplicateEvidence,
  buildFinalFormSummary, confirmedSaveTarget, currentGenerationResult, defaultRetainerTargetDir,
  generatedDirectory, generatedFilePath, generationInputFingerprint, intakeCaseError, intakeDocumentError,
  intakeFeeError, legalAidEvidenceFromOpenForm, manualPartyMatchError, manualPartyReference, observedPartyDefaults,
  oneTimeConditionFromDraft, parseIntakePartyNames,
  resolveSelectedLawyerIds, restorePartyMatches,
  type IntakeObservationBinding, type IntakeObservedParties, type IntakePartyMatch, type IntakePartyRole, type IntakePartyType
} from '../intake';
import { CaseIntakeFeeFields, type CaseIntakeFeeField, type CaseIntakeFeeType } from './CaseIntakeFeeFields';
import {
  composeRetainerPartyFields, createPartyDraft, filledPartyDrafts,
  partyDraftNames, partyDraftsFromNames, type RetainerPartyDraft
} from '../retainerParties';

interface CreatedCase { caseId: string; profile: CaseProfile; rootPath: string }
interface WizardProps {
  open: boolean;
  onClose: () => void;
  onCaseCreated: (caseId: string) => void | Promise<void>;
  onNotify: (message: string) => void;
  /** 主工作台收到真实生成结果后自行 listDocuments，并把对应文书接入右栏预览。 */
  onPreviewGenerated?: (caseId: string, genResult: RetainerGenerateResult) => void | Promise<void>;
  defaultStorageRoot?: string;
  caseId?: string | null;
  letterAuthority?: string;
  documentsOnly?: boolean;
  kinglexEnabled?: boolean;
}

const BUSINESS_OPTIONS: Array<{ value: CaseBusinessCategory; label: string }> = [
  { value: 'civil', label: '民事 / 商事诉讼' }, { value: 'criminal', label: '刑事辩护' },
  { value: 'retainer', label: '常年法律顾问' }, { value: 'non_litigation', label: '专项非诉' },
  { value: 'bankruptcy', label: '破产案件' }
];
const STEPS = ['① 建立案件', '② 委托手续', '③ 金助理立案'];
const inputCls = 'w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-xs disabled:bg-slate-50';
const labelCls = 'text-[11px] font-medium text-slate-600';
const buttonCls = 'rounded-md border border-[#e7c9d2] bg-white px-3 py-1.5 text-[11px] font-medium text-[#a61e3c] cursor-pointer hover:bg-[#fdf5f7] disabled:cursor-not-allowed disabled:opacity-50';
const primaryCls = 'brand-primary rounded-md px-4 py-2 text-xs font-medium text-white cursor-pointer disabled:cursor-not-allowed disabled:opacity-50';

function parseParties(value: string, current: CaseProfile['ourParties'] = []) {
  return parseIntakePartyNames(value).map((name) => current.find((party) => party.name === name) ?? { name, aliases: [] });
}

function pureRiskFeeError(riskRate: string): string {
  const raw = riskRate.trim().replace(/[%％]$/, '');
  if (!raw) return '全风险收费必须填写风险比例（0 至 100%）';
  if (!/^\d+(?:\.\d{1,2})?$/.test(raw)) return '风险比例必须是数字，最多两位小数，可省略百分号';
  const value = Number(raw);
  if (!(value > 0 && value <= 100)) return '风险比例必须大于 0 且不超过 100%';
  return '';
}

function groupProceduralTemplates(items: Retainer342TemplateCatalog['procedural']): Array<[string, Retainer342TemplateCatalog['procedural']]> {
  const groups = new Map<string, Retainer342TemplateCatalog['procedural']>();
  for (const item of items) {
    const list = groups.get(item.category) || [];
    list.push(item);
    groups.set(item.category, list);
  }
  return Array.from(groups.entries());
}

const CASE_PARENT_DIR_KEY = 'litigation.caseParentDir';

function rememberedCaseParentDir(): string {
  return '';
}

function rememberCaseParentDir(_dir: string): void {
  // 原共享 localStorage 键不再写入路径；最近目录只随本人私有向导草稿恢复。
}

function initialForm() {
  return {
    caseName: '', businessCategory: 'civil' as CaseBusinessCategory, caseNumber: '', court: '', causeOfAction: '',
    stage: '', attorney: '', ourPosition: 'plaintiff' as PartyPosition, ourPartyName: '', oppPartyName: '',
    caseParentDir: rememberedCaseParentDir(), saveTargetDir: '',
    feeAmount: '', secondInstanceFee: '', feeType: 'fixed' as CaseIntakeFeeType,
    partyType: '' as IntakePartyType, upfrontFee: '', riskRate: '', counselStart: '', counselEnd: '', counselTerm: '',
    legalRep: '', legalRepPosition: '', clientIdNo: '', clientPhone: '', clientRelationship: '', detention: '',
    team: '', acceptDate: localDateString(), categoryPath: '', scopeStages: [] as string[],
    foreign: false, publicInterestKind: 'non_public' as FilingPublicInterestKind, legalAid: false, legalAidEvidence: '',
    proxyPermission: '' as FilingProxyPermission, approver: { ...DEFAULT_FILING_APPROVER },
    businessSupervisor: '', sourceOriginator: '', allocationReview: '', subjectAmount: '', subjectAmountReason: '',
    paymentMethod: 'one_time' as 'one_time' | 'installments', receivableCondition: '按委托合同约定', receivableExpectedDate: '',
    feePlans: makeFixedFeePlan(null, '按委托合同约定'), feePlanAmounts: [''], planDifferenceReason: '', noOpponentReason: '',
    clientMatch: '' as '' | 'matched' | 'created_and_verified', clientReference: '',
    conflictEvidence: '', conflictCleared: false, duplicateEvidence: '', duplicateOutcome: 'unchecked' as FilingDraft['duplicate']['outcome'], existingProjectId: '',
    groupConfirmed: false, formReviewed: false, finalFormConfirmed: false, testNote: ''
  };
}
type FormState = ReturnType<typeof initialForm>;

function intakeProfileFields(profile: CaseProfile): Partial<FormState> {
  return {
    attorney: profile.attorney || '', caseName: profile.caseName, businessCategory: profile.businessCategory || 'civil',
    caseNumber: profile.caseNumber, court: profile.court, causeOfAction: profile.causeOfAction, stage: profile.stage,
    ourPosition: profile.ourPosition,
    ourPartyName: profile.ourParties.map((party) => party.name).join('、'),
    oppPartyName: profile.opponentParties.map((party) => party.name).join('、')
  };
}

type FilingProgress = KinglexFilingProgress & {
  runId?: string;
  revisionOf?: { run_id: string; project_id?: string; workflow_id?: string; workflow_status?: string } | null;
};

interface RetainerProfileSyncPlan {
  operationId: string;
  expectedUpdatedAt: string;
  fields: RetainerProfileSyncField[];
  patch: Partial<Pick<CaseProfile, RetainerProfileSyncField>>;
  changes: RetainerProfileSyncChange[];
  removedPartiesConfirmed?: string[];
  generatedRecordId?: string;
}

interface RetainerProfileSyncReceipt {
  status: 'applied' | 'replayed' | 'conflict' | 'failed' | 'unknown';
  message: string;
  fields: RetainerProfileSyncField[];
  changes: RetainerProfileSyncChange[];
  currentUpdatedAt?: string;
  profile?: CaseProfile;
  plan?: RetainerProfileSyncPlan;
}

export const CaseIntakeWizard: React.FC<WizardProps> = ({ open, onClose, onCaseCreated, onNotify, onPreviewGenerated, defaultStorageRoot, caseId, letterAuthority, documentsOnly = false, kinglexEnabled = false }) => {
  const letterOnly = letterAuthority !== undefined;
  const localOnly = letterOnly || documentsOnly;
  const filingAvailable = !localOnly && kinglexEnabled;
  const [step, setStep] = useState(1);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState<FormState>(initialForm);
  const createAttempt = useRef<{ key: string; operationId: string; state?: 'frozen' | 'unknown' } | null>(null);
  const [created, setCreated] = useState<CreatedCase | null>(null);
  const [lawyers, setLawyers] = useState<LawyerProfile[]>([]);
  const [selectedLawyerIds, setSelectedLawyerIds] = useState<string[]>([]);
  const [genResult, setGenResult] = useState<RetainerGenerateResult | null>(null);
  /**
   * V-01：服务端 400 RETAINER_TEMPLATE_SLOT_MISSING 的结构化错误。
   * 必须单独保存，才能把模板名与缺失槽位清单直接渲染出来，而不是只弹一句「系统错误」。
   */
  const [genError, setGenError] = useState<RetainerGenerationErrorInfo | null>(null);
  const [genFingerprint, setGenFingerprint] = useState('');
  const [session, setSession] = useState<KinglexSessionStatus | null>(null);
  const [sessionAutoTried, setSessionAutoTried] = useState(false);
  const [prep, setPrep] = useState<KinglexPrepareResult | null>(null);
  const [progress, setProgress] = useState<FilingProgress | null>(null);
  const [reviewedFingerprint, setReviewedFingerprint] = useState('');
  const [formMessage, setFormMessage] = useState('');
  const [partyMatches, setPartyMatches] = useState<IntakePartyMatch[]>([]);
  const [observedParties, setObservedParties] = useState<IntakeObservedParties | null>(null);
  const [confirmedFinalFormSummary, setConfirmedFinalFormSummary] = useState('');
  const [legalAidDisabled, setLegalAidDisabled] = useState(false);
  const [conflictResult, setConflictResult] = useState('');
  const [checkedConflictParties, setCheckedConflictParties] = useState('');
  const [dupRecords, setDupRecords] = useState<KinglexDuplicateRecord[]>([]);
  const [duplicateQuery, setDuplicateQuery] = useState('');
  const [recordId, setRecordId] = useState('');
  const [relatedProjectId, setRelatedProjectId] = useState('');
  const [recordStatus, setRecordStatus] = useState('saved');
  const [recordNote, setRecordNote] = useState('');
  const [absenceEvidence, setAbsenceEvidence] = useState('');
  const [absenceConfirmed, setAbsenceConfirmed] = useState(false);
  const [observedRouteSummary, setObservedRouteSummary] = useState('');
  const [observedTeamLabel, setObservedTeamLabel] = useState('');
  const [formObservation, setFormObservation] = useState<(IntakeObservationBinding & { formFacts: Record<string, string> }) | null>(null);
  const [pickerMode, setPickerMode] = useState<null | 'caseDir' | 'saveDir'>(null);
  const [restoring, setRestoring] = useState(Boolean(caseId));
  /** R-10：当事人明细草稿；全部为空时仍走旧的单一委托方名单（后端回退 plaintiff/defendant）。 */
  const [partyDrafts, setPartyDrafts] = useState<RetainerPartyDraft[]>([]);
  const [partyDraftNotice, setPartyDraftNotice] = useState('');
  const [proceduralTemplates, setProceduralTemplates] = useState<Retainer342TemplateCatalog['procedural']>([]);
  const [proceduralTemplateIds, setProceduralTemplateIds] = useState<string[]>([]);
  // R15/N15：文书生成与档案更新分开。档案同步默认关闭，仅显式勾选并确认字段后才更新。
  const [profileSyncEnabled, setProfileSyncEnabled] = useState(false);
  const [profileSyncSelection, setProfileSyncSelection] = useState<Record<string, boolean>>({});
  const [profileSyncPlan, setProfileSyncPlan] = useState<RetainerProfileSyncPlan | null>(null);
  const [profileSyncReceipt, setProfileSyncReceipt] = useState<RetainerProfileSyncReceipt | null>(null);
  const [profileSyncing, setProfileSyncing] = useState(false);
  const [draftPartyRemovalPrompt, setDraftPartyRemovalPrompt] = useState<{ id: string; name: string } | null>(null);
  const [syncPartyRemovalPrompt, setSyncPartyRemovalPrompt] = useState<{ signature: string; removed: RetainerRemovedParty[]; intent: 'generate' | 'sync' } | null>(null);
  const confirmedSyncRemovalRef = useRef('');
  const wizardMode = letterOnly ? 'letterOnly' : documentsOnly ? 'documentsOnly' : caseId ? 'existing' : 'new';
  const [wizardId, setWizardId] = useState(() => caseId || createCaseIntakeWizardId());
  const [draftChoices, setDraftChoices] = useState<Array<ReturnType<typeof summarizeCaseIntakeDraft>>>([]);
  const [choiceReady, setChoiceReady] = useState(Boolean(caseId));
  const [choiceLoading, setChoiceLoading] = useState(!caseId);
  const [createUnknown, setCreateUnknown] = useState(false);
  const wizardDraft = useProtectedDraft({
    kind: 'case-intake', subjectKey: draftSubjectKey({ wizardId, mode: wizardMode }),
    editorId: 'case-intake-wizard', initialPayload: {}
  });
  const restoredWizardRef = useRef(false);
  useEffect(() => {
    if (!open || caseId) return;
    let alive = true;
    setChoiceLoading(true);
    void api.listPrivateDrafts('case-intake').then(async ({ items }) => {
      const choices = await Promise.all(items.map(async item => {
        const { draft } = await api.getPrivateDraft(item.draftId);
        const key = Object.fromEntries(JSON.parse(draft.subjectKey)) as { wizardId?: string; mode?: string };
        if (!alive || key.wizardId === wizardId || key.mode !== 'new' || !draft.payload.form) return null;
        return summarizeCaseIntakeDraft(key.wizardId || draft.draftId, draft.payload as unknown as CaseIntakeDraftSnapshot, draft.updatedAt);
      }));
      if (alive) setDraftChoices(choices.filter((item): item is NonNullable<typeof item> => Boolean(item)));
    }).catch(error => { if (alive) onNotify(`读取建案草稿清单失败：${error instanceof Error ? error.message : String(error)}`); })
      .finally(() => { if (alive) setChoiceLoading(false); });
    return () => { alive = false; };
  }, [open, caseId]);
  useEffect(() => {
    restoredWizardRef.current = false;
  }, [open, caseId, wizardId, wizardMode]);
  useEffect(() => {
    if (!open || !choiceReady || !wizardDraft.loaded || restoredWizardRef.current) return;
    void Promise.resolve().then(() => {
      if (!open || restoredWizardRef.current) return;
      restoredWizardRef.current = true;
      const snapshot = wizardDraft.payload as unknown as CaseIntakeDraftSnapshot;
      if (!snapshot.form || typeof snapshot.form !== 'object') return;
      setForm((previous) => ({ ...previous, ...snapshot.form, ...(snapshot.form.caseParentDir ? { caseParentDir: '' } : {}) }) as FormState);
      if (snapshot.form.caseParentDir) setFormMessage('原案件目录需重新选择确认；未沿用旧路径');
      if (snapshot.step) setStep(snapshot.step);
      if (snapshot.createAttempt) {
        createAttempt.current = snapshot.createAttempt;
        if (!snapshot.createdCaseId && snapshot.createAttempt.state === 'unknown') setCreateUnknown(true);
      }
      if (snapshot.partyDrafts) setPartyDrafts(snapshot.partyDrafts as unknown as RetainerPartyDraft[]);
      if (snapshot.selectedLawyerIds) setSelectedLawyerIds(snapshot.selectedLawyerIds);
      if (snapshot.proceduralTemplateIds) setProceduralTemplateIds(snapshot.proceduralTemplateIds);
      if (snapshot.createdCaseId) {
        setRestoring(true);
        void api.getCase(snapshot.createdCaseId).then((detail) => {
          setCreated({ caseId: snapshot.createdCaseId!, profile: detail.profile, rootPath: detail.rootPath });
        }).catch(error => {
          setCreateUnknown(true);
          setFormMessage('原案件暂不可见，已冻结提交：' + (error instanceof Error ? error.message : String(error)));
        }).finally(() => setRestoring(false));
      }
    });
  }, [open, choiceReady, wizardDraft.loaded]);
  useEffect(() => {
    if (!open || !choiceReady || !restoredWizardRef.current) return;
    const snapshot = createCaseIntakeDraftSnapshot({
      step, form: form as unknown as Record<string, unknown>, partyDrafts: partyDrafts as unknown as Array<Record<string, unknown>>,
      selectedLawyerIds, proceduralTemplateIds, createAttempt: createAttempt.current, createdCaseId: created?.caseId
    });
    if (hasCaseIntakeContent(snapshot)) wizardDraft.update(snapshot as unknown as Record<string, unknown>);
  }, [open, step, form, partyDrafts, selectedLawyerIds, proceduralTemplateIds, created?.caseId]);

  const invalidateObservedForm = useCallback(() => {
    setReviewedFingerprint(''); setFormMessage(''); setObservedParties(null); setObservedRouteSummary('');
    setFormObservation(null); setConfirmedFinalFormSummary('');
    setForm((previous) => ({ ...previous, finalFormConfirmed: false }));
  }, []);
  const setField = useCallback(<K extends keyof FormState>(key: K, value: FormState[K]) => {
    if (key !== 'finalFormConfirmed') invalidateObservedForm();
    setForm((previous) => ({ ...previous, [key]: value }));
  }, [invalidateObservedForm]);
  const parties = useCallback(() => ({
    clients: parseParties(form.ourPartyName), opponents: parseParties(form.oppPartyName)
  }), [form.ourPartyName, form.oppPartyName]);
  const allPartyNames = useCallback(() => {
    const list = parties();
    return [...list.clients, ...list.opponents].map((party) => party.name);
  }, [parties]);

  const applyDraft = useCallback((draft: FilingDraft, profile: CaseProfile) => {
    setForm((previous) => ({
      ...previous, ...intakeProfileFields(profile),
      team: draft.team, acceptDate: draft.acceptDate || localDateString(), categoryPath: draft.categoryPath.join('>'),
      scopeStages: draft.scopeStages.length ? draft.scopeStages : (profile.stage ? [profile.stage] : []),
      foreign: draft.caseFlags.foreign,
      publicInterestKind: draft.caseFlags.publicInterestKind || (draft.caseFlags.publicInterest ? '' : 'non_public'),
      legalAid: draft.caseFlags.legalAid === true, legalAidEvidence: draft.caseFlags.legalAidDisabledEvidence,
      proxyPermission: draft.proxyPermission, approver: { ...draft.approver },
      businessSupervisor: draft.businessSupervisor, sourceOriginator: draft.sourceOriginator, allocationReview: draft.allocationReview,
      subjectAmount: moneyFromCents(draft.subjectAmountCents), subjectAmountReason: draft.subjectAmountReason,
      feeType: draft.feeMode === 'risk' ? 'semi-risk' : 'fixed', feeAmount: moneyFromCents(draft.feeAmountCents),
      secondInstanceFee: draft.secondInstanceFeeCents === null ? '' : moneyFromCents(draft.secondInstanceFeeCents),
      upfrontFee: moneyFromCents(draft.upfrontFeeCents), riskRate: draft.riskPercent === null ? '' : String(draft.riskPercent),
      paymentMethod: draft.paymentMethod || 'one_time', receivableCondition: oneTimeConditionFromDraft(draft), receivableExpectedDate: draft.feePlans[0]?.expectedDate || '',
      feePlans: draft.feePlans.map((plan) => ({ ...plan })), feePlanAmounts: draft.feePlans.map((plan) => moneyFromCents(plan.amountCents)), planDifferenceReason: draft.planDifferenceReason,
      noOpponentReason: draft.noOpponentReason, clientMatch: draft.clientMatch, clientReference: draft.clientReference,
      conflictCleared: draft.conflict.cleared, conflictEvidence: draft.conflict.evidence,
      duplicateOutcome: draft.duplicate.outcome, duplicateEvidence: draft.duplicate.evidence, existingProjectId: draft.duplicate.existingProjectId,
      groupConfirmed: draft.groupCase.confirmedNotGroup, formReviewed: draft.formReview.reviewed,
      finalFormConfirmed: false, testNote: draft.testNote
    }));
    setPartyMatches(restorePartyMatches(draft));
    setObservedParties(null);
    setLegalAidDisabled(draft.caseFlags.legalAid === 'disabled_verified');
  }, []);

  useEffect(() => {
    if (!open) return;
    setStep(1); setBusy(false); setForm(initialForm()); setCreated(null); setLawyers([]); setSelectedLawyerIds([]);
    setGenResult(null); setGenError(null); setGenFingerprint(''); setSession(null); setSessionAutoTried(false); setPrep(null); setProgress(null); setReviewedFingerprint(''); setFormMessage(''); setConflictResult(''); setCheckedConflictParties('');
    setPartyMatches([]); setObservedParties(null); setConfirmedFinalFormSummary(''); setLegalAidDisabled(false);
    setDupRecords([]); setDuplicateQuery(''); setRecordId(''); setRelatedProjectId(''); setRecordStatus('saved'); setRecordNote('');
    setObservedRouteSummary(''); setObservedTeamLabel(''); setFormObservation(null); setPickerMode(null); setRestoring(false);
    setAbsenceEvidence(''); setAbsenceConfirmed(false);
    setPartyDrafts([]); setPartyDraftNotice(''); setProceduralTemplateIds([]); setProceduralTemplates([]);
    setProfileSyncEnabled(false); setProfileSyncSelection({}); setProfileSyncPlan(null); setProfileSyncReceipt(null); setProfileSyncing(false);
    setDraftPartyRemovalPrompt(null); setSyncPartyRemovalPrompt(null); confirmedSyncRemovalRef.current = '';
    if (!caseId) return;
    setRestoring(true);
    let active = true;
    void (async () => {
      try {
        const detail = await api.getCase(caseId);
        if (!active) return;
        setCreated({ caseId, profile: detail.profile, rootPath: detail.rootPath });
        setForm((previous) => ({ ...previous, ...intakeProfileFields(detail.profile), court: letterAuthority ?? detail.profile.court, saveTargetDir: defaultRetainerTargetDir(detail.rootPath) }));
        if (localOnly || !filingAvailable) { setStep(2); return; }
        const latest = await api.kinglexLatestFiling(caseId);
        if (!active) return;
        setProgress(latest);
        setObservedRouteSummary(latest?.route?.summary || '');
        if (latest?.draft) {
          applyDraft(latest.draft, detail.profile);
          const checked = (latest.preparation?.conflict as { checked_parties?: unknown } | undefined)?.checked_parties;
          if (latest.draft.conflict.cleared && latest.draft.conflict.evidence && Array.isArray(checked)) {
            setCheckedConflictParties(checked.map(String).join('\n'));
          }
          if (latest.draft.duplicate.outcome !== 'unchecked' && latest.draft.duplicate.evidence) setDuplicateQuery(detail.profile.caseName);
        }
        setStep(latest ? 3 : 2);
        if (latest?.inFlight) onNotify('已恢复未完成的线上操作；请先在金助理回查，再补录原回执，勿重复申请');
      } catch (error) { if (active) onNotify(`${filingAvailable ? '恢复立案进度' : '恢复案件资料'}失败：${error instanceof Error ? error.message : String(error)}`); }
      finally { if (active) setRestoring(false); }
    })();
    return () => { active = false; };
  }, [open, caseId, applyDraft, onNotify, letterAuthority, localOnly, filingAvailable]);

  useEffect(() => {
    if (!open || step < 2) return;
    api.listLawyers().then((list) => {
      setLawyers(list);
      const restoredIds = resolveSelectedLawyerIds(created?.profile.attorney || form.attorney, list);
      setSelectedLawyerIds((previous) => {
        if (!previous.length) return restoredIds;
        const valid = previous.filter(id => list.some(lawyer => lawyer.id === id));
        if (valid.length !== previous.length) onNotify('部分原选律师已不在名册，请重新选择');
        return valid;
      });
    }).catch((error) => onNotify(`律师名册加载失败：${error instanceof Error ? error.message : String(error)}`));
    api.getRetainer342TemplateCatalog().then((catalog) => {
      setProceduralTemplates(catalog.procedural);
      setProceduralTemplateIds(previous => {
        const valid = previous.filter(id => catalog.procedural.some(template => template.id === id));
        if (valid.length !== previous.length) onNotify('部分原选模板已不可用，请重新选择');
        return valid;
      });
    }).catch((error) => onNotify(`3.4.2 程序性文书模板目录加载失败：${error instanceof Error ? error.message : String(error)}`));
  }, [open, step, created?.caseId, onNotify]);

  useEffect(() => {
    if (!progress) return;
    setRelatedProjectId(progress.ids.project || '');
    if (progress.inFlight === 'save_case') setRecordStatus('saved');
    else if (progress.inFlight === 'submit_case' || progress.nextStep === 'verify') setRecordStatus('pending');
  }, [progress?.inFlight, progress?.nextStep, progress?.ids.project]);

  const generationCaseType = form.businessCategory === 'civil' ? 'civil' : form.businessCategory === 'criminal' ? 'criminal' : form.businessCategory === 'retainer' ? 'legal_counsel' : null;
  const filingFeeMode = generationCaseType === 'civil' && form.feeType === 'semi-risk' ? 'risk' : 'fixed';
  // R-10：当事人明细只在民事/刑事委托手续里生效；未填明细时 parties 为空，继续走旧的 plaintiff/defendant。
  const partyDetailsActive = generationCaseType === 'civil' || generationCaseType === 'criminal';
  const caseNoValue = (created?.profile.caseNumber || form.caseNumber).trim();
  // 请求字段与单测共用同一个组装函数，避免界面显示与真正提交的内容不一致。
  const partyCompose = composeRetainerPartyFields({
    caseType: generationCaseType ?? 'legal_counsel',
    drafts: partyDrafts,
    declaredClientNames: parseIntakePartyNames(form.ourPartyName),
    declaredPartyType: form.partyType,
    caseNumber: caseNoValue,
    legacyClientIdNo: form.clientIdNo,
    legacyClientRelationship: form.clientRelationship
  });
  const partyErrors = partyCompose.errors;
  const partyFacts = partyCompose.parties ?? [];
  // 服务端只对民事接收 parties；刑事仍是单一委托方字段，明细只用于补位证件号与关系。
  const civilPartyFacts = generationCaseType === 'civil' ? partyFacts : [];
  const criminalFallback = { clientIdNo: partyCompose.clientIdNo, clientRelationship: partyCompose.clientRelationship };
  const effectivePartyType: IntakePartyType = partyCompose.partyType ?? form.partyType;
  const templateGroupLabel = generationCaseType === 'legal_counsel' ? '常年法律顾问' : generationCaseType === 'criminal' ? '刑事' : effectivePartyType === 'organization' ? '公司委托' : effectivePartyType === 'individual' ? '个人委托' : '待选主体类型';
  const feeModeLabel = generationCaseType === 'civil' ? (form.feeType === 'semi-risk' ? '半风险收费' : form.feeType === 'pure-risk' ? '全风险收费' : '固定收费') : '固定收费';

  useEffect(() => {
    if (!created || step !== 3 || form.categoryPath) return;
    const path = uniqueCategoryPathForCause(created.profile.businessCategory || 'civil', created.profile.causeOfAction);
    if (path) setField('categoryPath', path);
  }, [created, step, form.categoryPath, setField]);

  const currentGenFingerprint = generationInputFingerprint({
    caseId: created?.caseId || '', caseType: generationCaseType,
    clients: form.ourPartyName, opponents: form.oppPartyName,
    cause: created?.profile.causeOfAction || '', stage: created?.profile.stage || '', court: form.court,
    lawyerIds: selectedLawyerIds, saveTargetDir: form.saveTargetDir,
    caseNo: partyCompose.caseNo ?? '', parties: partyFacts,
    partyType: effectivePartyType, feeType: form.feeType, feeAmount: form.feeAmount, secondInstanceFee: form.secondInstanceFee,
    upfrontFee: form.upfrontFee, riskRate: form.riskRate,
    counselStart: form.counselStart, counselEnd: form.counselEnd, counselTerm: form.counselTerm,
    legalRep: form.legalRep, legalRepPosition: form.legalRepPosition,
    clientIdNo: form.clientIdNo, clientPhone: form.clientPhone,
    clientRelationship: form.clientRelationship, detention: form.detention,
    proceduralTemplateIds, contentVersion: '342'
  });
  const activeGenResult = currentGenerationResult(genResult, genFingerprint, currentGenFingerprint);
  useEffect(() => {
    if (genResult && !activeGenResult) {
      setGenResult(null);
      setGenFingerprint('');
    }
  }, [genResult, activeGenResult]);

  const selectedLawyerNames = selectedLawyerIds
    .map((lawyerId) => lawyers.find((lawyer) => lawyer.id === lawyerId)?.name || '')
    .filter(Boolean)
    .join('、');
  const profileSyncDiff = buildRetainerProfileSyncDiff(created?.profile, {
    ourPartyName: form.ourPartyName,
    oppPartyName: form.oppPartyName,
    attorney: selectedLawyerNames || form.attorney,
    court: form.court,
    stage: form.stage
  });
  const selectedSyncFieldSet = new Set<RetainerProfileSyncField>(
    profileSyncDiff.fields.filter((field) => profileSyncSelection[field] !== false)
  );
  const selectedSyncDiff = pickRetainerProfileSyncFields(profileSyncDiff, selectedSyncFieldSet);

  const buildProfileSyncPlan = (
    diff: typeof selectedSyncDiff,
    expectedUpdatedAt: string,
    generatedRecordId?: string,
    operationId?: string
  ): RetainerProfileSyncPlan => ({
    operationId: operationId || crypto.randomUUID(),
    expectedUpdatedAt,
    fields: diff.fields,
    patch: diff.patch,
    changes: diff.changes,
    ...(diff.removedParties.length
      ? { removedPartiesConfirmed: Array.from(new Set(diff.removedParties.map((item) => item.name))) }
      : {}),
    ...(generatedRecordId ? { generatedRecordId } : {})
  });

  const executeProfileSyncPlan = async (plan: RetainerProfileSyncPlan) => {
    if (!created || profileSyncing || plan.fields.length === 0) return;
    setProfileSyncing(true);
    setProfileSyncPlan(plan);
    try {
      const result = await api.syncRetainerProfile(created.caseId, { ...plan, authorized: true });
      if (result.profile) setCreated((previous) => previous ? { ...previous, profile: result.profile! } : previous);
      setProfileSyncReceipt({
        status: result.status,
        message: result.message,
        fields: result.fields,
        changes: result.changes,
        currentUpdatedAt: result.currentUpdatedAt,
        profile: result.profile,
        plan
      });
      if (result.ok) {
        setProfileSyncPlan(null);
        onNotify(result.status === 'replayed' ? '已核实原档案同步操作，未重复写入' : `已更新案件档案 ${result.fields.length} 个所选字段`);
      } else {
        onNotify(result.message);
      }
    } catch (error) {
      const knownRejected = error instanceof ApiError && error.status >= 400 && error.status < 500;
      const message = error instanceof Error ? error.message : String(error);
      setProfileSyncReceipt({
        status: knownRejected ? 'failed' : 'unknown',
        message,
        fields: plan.fields,
        changes: plan.changes,
        plan
      });
      onNotify(knownRejected ? `档案同步失败：${message}` : `档案同步结果不明，请核实旧操作后再重试：${message}`);
    } finally {
      setProfileSyncing(false);
    }
  };

  const verifyCreateAttempt = async () => {
    const attempt = createAttempt.current;
    if (!attempt || busy) return;
    setBusy(true);
    try {
      const lookup = await api.getCaseCreateOperation(attempt.operationId);
      if (lookup.state === 'committed' && lookup.caseId) {
        const detail = await api.getCase(lookup.caseId);
        setCreated({ caseId: lookup.caseId, profile: detail.profile, rootPath: detail.rootPath });
        setForm(previous => ({ ...previous, saveTargetDir: defaultRetainerTargetDir(detail.rootPath) }));
        setCreateUnknown(false);
        setStep(2);
        await onCaseCreated(lookup.caseId);
        onNotify('原建案请求已核实完成，已恢复原案件，未重复建案');
      } else onNotify('原建案结果仍待核实，已冻结提交且未重复建案');
    } catch (error) {
      onNotify(`建案回查失败：${error instanceof Error ? error.message : String(error)}；未重复提交`);
    } finally { setBusy(false); }
  };

  const handleCreateCase = async () => {
    if (created) { setStep(2); return; }
    const validation = intakeCaseError({
      caseName: form.caseName, category: form.businessCategory, causeOfAction: form.causeOfAction,
      stage: form.stage, opponentNames: form.oppPartyName
    });
    if (busy || createUnknown || validation) {
      if (validation) onNotify(validation);
      else if (createUnknown) onNotify('原建案结果待核实，请先只读回查，未重复提交');
      return;
    }
    setBusy(true);
    try {
      const payload = {
        caseName: form.caseName.trim(), caseNumber: form.caseNumber.trim(), court: form.court.trim(), causeOfAction: form.causeOfAction.trim(),
        stage: form.stage.trim(), attorney: form.attorney.trim(), businessCategory: form.businessCategory, ourPosition: form.ourPosition,
        parentDir: form.caseParentDir.trim() || undefined, ourParties: parseParties(form.ourPartyName), opponentParties: parseParties(form.oppPartyName)
      };
      const key = JSON.stringify(payload);
      if (createAttempt.current?.key !== key) createAttempt.current = { key, operationId: crypto.randomUUID(), state: 'frozen' };
      const attempt = createAttempt.current;
      wizardDraft.update(createCaseIntakeDraftSnapshot({
        step, form: form as unknown as Record<string, unknown>, partyDrafts: partyDrafts as unknown as Array<Record<string, unknown>>,
        selectedLawyerIds, proceduralTemplateIds, createAttempt: attempt
      }) as unknown as Record<string, unknown>);
      if ((await wizardDraft.flush()).dirty) throw new Error('冻结请求未能保存在本机，尚未提交建案');
      attempt.state = 'unknown';
      wizardDraft.update(createCaseIntakeDraftSnapshot({
        step, form: form as unknown as Record<string, unknown>, partyDrafts: partyDrafts as unknown as Array<Record<string, unknown>>,
        selectedLawyerIds, proceduralTemplateIds, createAttempt: attempt
      }) as unknown as Record<string, unknown>);
      if ((await wizardDraft.flush()).dirty) {
        attempt.state = 'frozen';
        throw new Error('提交状态未能保存在本机，尚未提交建案');
      }
      const result = await api.createCase({ ...payload, operationId: attempt.operationId });
      rememberCaseParentDir(form.caseParentDir);
      const next = { caseId: result.profile.caseId, profile: result.profile, rootPath: result.rootPath };
      setCreateUnknown(false);
      setCreated(next);
      setForm((previous) => ({ ...previous, saveTargetDir: defaultRetainerTargetDir(result.rootPath) }));
      setStep(2);
      await onCaseCreated(result.profile.caseId);
      onNotify('案件已建立；返回上一步不会重复建案');
    } catch (error) {
      const attempt = createAttempt.current;
      let recovered = false;
      if (attempt) {
        try {
          const lookup = await api.getCaseCreateOperation(attempt.operationId);
          if (lookup.state === 'committed' && lookup.caseId) {
            const detail = await api.getCase(lookup.caseId);
            setCreated({ caseId: lookup.caseId, profile: detail.profile, rootPath: detail.rootPath });
            setForm((previous) => ({ ...previous, saveTargetDir: defaultRetainerTargetDir(detail.rootPath) }));
            setStep(2);
            await onCaseCreated(lookup.caseId);
            onNotify('原建案请求已核实完成，已恢复原案件，未重复建案');
            recovered = true;
          }
        } catch { /* 保留冻结卡继续核实 */ }
      }
      if (!recovered) {
        const unknown = attempt?.state === 'unknown' && isCaseCreateResultUnknown(error);
        setCreateUnknown(Boolean(unknown));
        if (!unknown && attempt) attempt.state = 'frozen';
        onNotify(`${unknown ? '建立案件结果待核实' : '建立案件失败'}：${error instanceof Error ? error.message : String(error)}；已保留原操作号，不会自动重试`);
      }
    }
    finally { setBusy(false); }
  };

  const toggleLawyer = (id: string) => {
    let next: string[];
    if (selectedLawyerIds.includes(id)) next = selectedLawyerIds.filter((item) => item !== id);
    else if (selectedLawyerIds.length >= 2) { onNotify('模板最多支持两名律师'); return; }
    else next = [...selectedLawyerIds, id];
    setSelectedLawyerIds(next);
    const attorney = next.map((lawyerId) => lawyers.find((lawyer) => lawyer.id === lawyerId)?.name || '').filter(Boolean).join('、');
    setForm((previous) => ({ ...previous, attorney }));
  };

  const toggleProceduralTemplate = (id: string) => {
    setProceduralTemplateIds((previous) => previous.includes(id) ? previous.filter((item) => item !== id) : [...previous, id]);
  };

  /** 当事人与承办律师只有这一处 PATCH，文书生成和进入准备单共同复用。 */
  const syncIntakeProfile = async (attorneyOverride?: string) => {
    if (!created) throw new Error('请先建立案件');
    const attorney = (attorneyOverride ?? form.attorney).trim();
    const updated = await api.updateCaseProfile(created.caseId, {
      ourParties: parseParties(form.ourPartyName, created.profile.ourParties),
      opponentParties: parseParties(form.oppPartyName, created.profile.opponentParties), attorney, court: form.court.trim()
    });
    const next = { ...created, profile: updated.profile };
    setCreated(next);
    setForm((previous) => ({ ...previous, attorney }));
    return next;
  };

  // ─── R-10：当事人明细逐人编辑 ─────────────────────────
  const addPartyDraft = () => {
    setPartyDraftNotice('');
    setPartyDrafts((previous) => [...previous, createPartyDraft(crypto.randomUUID())]);
  };
  const patchPartyDraft = (id: string, patch: Partial<Omit<RetainerPartyDraft, 'id'>>) => {
    setPartyDraftNotice('');
    setPartyDrafts((previous) => previous.map((draft) => (draft.id === id ? { ...draft, ...patch } : draft)));
  };
  const requestRemovePartyDraft = (id: string) => {
    const draft = partyDrafts.find((item) => item.id === id);
    if (!draft) return;
    setDraftPartyRemovalPrompt({ id, name: draft.name.trim() || '（尚未填写姓名）' });
  };
  const confirmRemovePartyDraft = () => {
    const prompt = draftPartyRemovalPrompt;
    if (!prompt) return;
    setPartyDraftNotice('');
    setPartyDrafts((previous) => previous.filter((draft) => draft.id !== prompt.id));
    setDraftPartyRemovalPrompt(null);
  };
  const removePartyDraft = (id: string) => requestRemovePartyDraft(id);
  const prefillPartyDrafts = () => {
    const names = parseIntakePartyNames(form.ourPartyName);
    if (!names.length) { onNotify('请先在上方填写委托方名单，再按名单生成当事人明细'); return; }
    if (filledPartyDrafts(partyDrafts).length) { onNotify('已有当事人明细，请先删除现有明细再按委托方名单预填，避免覆盖已填事实'); return; }
    setPartyDrafts(partyDraftsFromNames(names, () => crypto.randomUUID()));
    setPartyDraftNotice(`已按委托方名单预填 ${names.length} 位当事人；请逐人选择主体类型并补全证件 / 信用代码与法定代表人`);
  };
  const syncPartyNames = () => {
    const names = partyDraftNames(partyDrafts);
    if (!names.length) { onNotify('当事人明细还没有可用姓名，无法同步委托方名单'); return; }
    setField('ourPartyName', names.join('、'));
    setPartyDraftNotice(`已按明细同步委托方名单：${names.join('、')}`);
  };

  const handleGenerate = async (confirmedRemovalSignature?: string) => {
    if (!created || busy || !generationCaseType) return;
    // R-10：先拦住非法逐人事实，避免把多人/缺证件静默降级成单一 plaintiff 字符串。
    const freshCompose = composeRetainerPartyFields({
      caseType: generationCaseType, drafts: partyDrafts,
      declaredClientNames: parseIntakePartyNames(form.ourPartyName), declaredPartyType: form.partyType,
      caseNumber: caseNoValue, legacyClientIdNo: form.clientIdNo, legacyClientRelationship: form.clientRelationship
    });
    if (freshCompose.errors.length) { onNotify(freshCompose.errors[0]); return; }
    const requestPartyType: IntakePartyType = freshCompose.partyType ?? form.partyType;
    const validation = intakeDocumentError({
      category: form.businessCategory, clientNames: form.ourPartyName, opponentNames: form.oppPartyName,
      causeOfAction: created.profile.causeOfAction, stage: created.profile.stage, partyType: requestPartyType,
      lawyerCount: selectedLawyerIds.length, counselStart: form.counselStart, counselEnd: form.counselEnd, counselTerm: form.counselTerm
    });
    if (letterOnly && !form.court.trim().replace(/[：:]+$/, '').trim()) { onNotify('请填写办案机关全称，用于律师事务所函抬头'); return; }
    const pureRisk = generationCaseType === 'civil' && form.feeType === 'pure-risk';
    const feeValidation = letterOnly ? '' : pureRisk ? pureRiskFeeError(form.riskRate) : intakeFeeError({ feeMode: filingFeeMode, feeAmount: form.feeAmount, upfrontFee: form.upfrontFee, riskRate: form.riskRate });
    if (validation || feeValidation) { onNotify(validation || feeValidation); return; }
    const plannedSyncDiff = profileSyncEnabled ? selectedSyncDiff : null;
    if (plannedSyncDiff?.removedParties.length) {
      const signature = retainerPartyRemovalSignature(plannedSyncDiff.removedParties);
      if (confirmedSyncRemovalRef.current !== signature && confirmedRemovalSignature !== signature) {
        setSyncPartyRemovalPrompt({ signature, removed: plannedSyncDiff.removedParties, intent: 'generate' });
        return;
      }
      confirmedSyncRemovalRef.current = signature;
    }
    setBusy(true);
    setGenError(null);
    try {
      const targetDir = confirmedSaveTarget(created.rootPath, form.saveTargetDir);
      const fee = letterOnly || pureRisk ? undefined : resolveFilingFee({ feeMode: filingFeeMode, feeAmount: form.feeAmount, upfrontFee: form.upfrontFee, riskRate: form.riskRate });
      const generatePayload: Omit<RetainerGenerateRequest, 'caseId'> = {
        contentVersion: '342',
        lawyerIds: selectedLawyerIds, targetDir, caseType: generationCaseType,
        documentKinds: letterOnly ? ['law_firm_letter'] : undefined,
        proceduralTemplateIds: generationCaseType === 'civil' && !letterOnly && proceduralTemplateIds.length ? proceduralTemplateIds : undefined,
        partyType: generationCaseType === 'civil' && requestPartyType ? requestPartyType : undefined,
        feeType: generationCaseType === 'civil' ? form.feeType : undefined,
        feeAmount: !letterOnly && !pureRisk && filingFeeMode === 'fixed' ? form.feeAmount : undefined,
        secondInstanceFee: generationCaseType === 'civil' && !letterOnly && form.feeType === 'fixed' ? form.secondInstanceFee.trim() || undefined : undefined,
        upfrontFee: !pureRisk && filingFeeMode === 'risk' ? fee?.upfrontFee : undefined,
        riskRate: generationCaseType === 'civil' && form.feeType === 'semi-risk' ? fee?.riskRate : pureRisk ? form.riskRate.trim() : undefined,
        // 有逐人明细时 plaintiff 必须等于逐人姓名按顿号合并，否则服务端会判为不一致而拒绝。
        plaintiff: freshCompose.plaintiff || form.ourPartyName.trim(),
        defendant: form.oppPartyName.trim(),
        // 真实案号只来自案件资料；缺失时不传，由服务端留空占位，绝不编造。
        caseNo: freshCompose.caseNo,
        parties: freshCompose.parties,
        crime: generationCaseType === 'criminal' ? created.profile.causeOfAction : undefined,
        cause: generationCaseType === 'civil' ? created.profile.causeOfAction : undefined,
        feeDesc: fee?.feeDesc ?? '', stage: created.profile.stage, court: form.court.trim() || created.profile.court || undefined,
        // 有逐人明细时法定代表人以逐人事实为准（服务端取首位组织当事人的明细），不再用旧的单一全局字段覆盖。
        legalRep: generationCaseType === 'civil' && requestPartyType === 'organization' && !freshCompose.parties ? form.legalRep.trim() : undefined,
        legalRepPosition: generationCaseType === 'civil' && requestPartyType === 'organization' && !freshCompose.parties ? form.legalRepPosition.trim() : undefined,
        // 刑事不接收 parties：旧字段留空时用明细首位自然人的证件号与关系补位，界面同步展示。
        clientIdNo: generationCaseType === 'criminal' ? freshCompose.clientIdNo : undefined,
        clientPhone: generationCaseType === 'criminal' ? form.clientPhone.trim() : undefined,
        clientRelationship: generationCaseType === 'criminal' ? freshCompose.clientRelationship : undefined,
        detention: generationCaseType === 'criminal' ? form.detention.trim() : undefined,
        counselStartDate: generationCaseType === 'legal_counsel' ? form.counselStart : undefined,
        counselEndDate: generationCaseType === 'legal_counsel' ? form.counselEnd : undefined,
        counselTerm: generationCaseType === 'legal_counsel' ? form.counselTerm.trim() : undefined
      };
      const result = await api.generateRetainerDocuments(created.caseId, generatePayload);
      setGenFingerprint(currentGenFingerprint);
      setGenResult(result);
      setGenError(null);
      setProfileSyncReceipt(null);
      setProfileSyncPlan(null);
      onNotify(result.success ? `已生成 ${result.files.length} 份文书` : '生成未成功，请核对错误');
      if (result.success && profileSyncEnabled && plannedSyncDiff && plannedSyncDiff.fields.length > 0) {
        // 文件已生成、登记并读回后，才按冻结的档案版本与所选字段单独同步档案。
        const plan = buildProfileSyncPlan(plannedSyncDiff, created.profile.updatedAt, result.recordId);
        await executeProfileSyncPlan(plan);
      }
    } catch (error) {
      // V-01：缺槽是业务错误而不是「系统错误」，必须把模板名与缺失清单原样展示出来。
      const info = describeRetainerGenerationError(error);
      setGenError(info);
      onNotify(info.kind === 'template_slot_missing' ? info.message : `生成失败：${info.message}`);
    }
    finally { setBusy(false); }
  };

  const handleSupplementProfileSync = async () => {
    if (!created || profileSyncing || selectedSyncDiff.fields.length === 0) return;
    if (selectedSyncDiff.removedParties.length) {
      const signature = retainerPartyRemovalSignature(selectedSyncDiff.removedParties);
      if (confirmedSyncRemovalRef.current !== signature) {
        setSyncPartyRemovalPrompt({ signature, removed: selectedSyncDiff.removedParties, intent: 'sync' });
        return;
      }
    }
    const plan = buildProfileSyncPlan(selectedSyncDiff, created.profile.updatedAt, activeGenResult?.recordId);
    await executeProfileSyncPlan(plan);
  };

  const handleRetryProfileSync = async () => {
    if (!created || profileSyncing) return;
    const receipt = profileSyncReceipt;
    if (!receipt) return;
    if (receipt.status === 'conflict') {
      if (selectedSyncDiff.fields.length === 0) {
        onNotify('请先勾选需要同步的档案字段');
        return;
      }
      if (selectedSyncDiff.removedParties.length) {
        const signature = retainerPartyRemovalSignature(selectedSyncDiff.removedParties);
        if (confirmedSyncRemovalRef.current !== signature) {
          setSyncPartyRemovalPrompt({ signature, removed: selectedSyncDiff.removedParties, intent: 'sync' });
          return;
        }
      }
      const plan = buildProfileSyncPlan(selectedSyncDiff, created.profile.updatedAt, activeGenResult?.recordId);
      await executeProfileSyncPlan(plan);
      return;
    }
    if (receipt.plan) {
      // 结果不明/旧操作必须先沿用原操作号回查；服务器已生效时只返回核实回执，不再写入。
      await executeProfileSyncPlan(receipt.plan);
    }
  };

  const confirmSyncPartyRemoval = () => {
    const prompt = syncPartyRemovalPrompt;
    if (!prompt) return;
    confirmedSyncRemovalRef.current = prompt.signature;
    setSyncPartyRemovalPrompt(null);
    if (prompt.intent === 'generate') void handleGenerate(prompt.signature);
    else void handleSupplementProfileSync();
  };

  const goToFiling = async () => {
    if (!created || busy || !filingAvailable) return;
    setBusy(true);
    try {
      const selectedAttorney = selectedLawyerIds.map((id) => lawyers.find((lawyer) => lawyer.id === id)?.name || '').filter(Boolean).join('、');
      await syncIntakeProfile(selectedAttorney || form.attorney);
      setStep(3);
    } catch (error) { onNotify(`同步当事人失败：${error instanceof Error ? error.message : String(error)}`); }
    finally { setBusy(false); }
  };

  type OpenActualFormResult = Awaited<ReturnType<typeof api.kinglexOpenFilingForm>> & {
    runId: string;
    projectId: string;
    formFacts: Record<string, string>;
    observedDefaults?: {
      team: { teamId: string; teamName: string; displayLabel: string };
      businessSupervisor: { empId: string; name: string };
      leadLawyer: { empId: string; name: string };
    };
    observedParties?: IntakeObservedParties;
    routeSummary?: string;
    approver?: FilingDraft['approver'];
  };

  const applyOpenFormResult = (result: OpenActualFormResult, preserveFinalConfirmation = false) => {
    const observed = result.observedParties;
    const legalAidEvidence = legalAidEvidenceFromOpenForm(result);
    setObservedTeamLabel(result.observedDefaults?.team.displayLabel || '');
    setObservedRouteSummary(result.routeSummary || '');
    setFormObservation({ fingerprint: result.fingerprint, runId: result.runId, projectId: result.projectId, formFacts: { ...result.formFacts } });
    setPartyMatches(observed?.parties || []);
    setObservedParties(observed || null);
    setLegalAidDisabled(Boolean(result.disabledFields?.includes('是否法援')));
    if (!preserveFinalConfirmation) setConfirmedFinalFormSummary('');
    setForm((previous) => {
      const next = {
        ...previous,
        finalFormConfirmed: preserveFinalConfirmation ? previous.finalFormConfirmed : false,
        team: result.observedDefaults?.team.teamName || previous.team,
        businessSupervisor: result.observedDefaults?.businessSupervisor.name || previous.businessSupervisor,
        approver: result.approver ? { ...result.approver } : previous.approver,
        legalAidEvidence: result.disabledFields?.includes('是否法援') ? legalAidEvidence : ''
      };
      if (observed) {
        const defaults = observedPartyDefaults(observed);
        next.clientMatch = defaults.clientMatch;
        next.clientReference = defaults.clientReference;
        if (observed.allocationReview !== undefined) next.allocationReview = defaults.allocationReview;
        if (defaults.sourceOriginator !== undefined) next.sourceOriginator = defaults.sourceOriginator;
      }
      return next;
    });
  };

  const openKinglex = async () => {
    if (busy || !filingAvailable) return;
    setSessionAutoTried(true);
    setBusy(true);
    try {
      const status = await api.kinglexOpenSession(); setSession(status);
      onNotify(status.loggedIn ? `已核对金助理登录机构：${status.companyName}` : status.message || '请在托管浏览器登录');
    } catch (error) { onNotify(`打开会话失败：${error instanceof Error ? error.message : String(error)}`); }
    finally { setBusy(false); }
  };

  useEffect(() => {
    if (!open || !filingAvailable || step !== 3 || !created || sessionAutoTried || busy) return;
    void openKinglex();
  }, [open, filingAvailable, step, created?.caseId, sessionAutoTried, busy]);

  const finalFormSummary = buildFinalFormSummary({
    message: formMessage, routeSummary: observedRouteSummary, observedParties: observedParties || undefined,
    fingerprint: formObservation?.fingerprint, runId: formObservation?.runId, projectId: formObservation?.projectId,
    formFacts: formObservation?.formFacts
  });

  const currentDraft = (reviewer: string, currentEmpName = session?.empName || ''): FilingDraft => {
    if (!created) throw new Error('请先建立或恢复案件');
    const profile = created.profile;
    const self = currentEmpName.trim();
    const currentParties = parties();
    const relevantMatches = partyMatches.filter((match) => [...currentParties.clients.map((party) => ({ ...party, role: 'client' })), ...currentParties.opponents.map((party) => ({ ...party, role: 'opponent' }))]
      .some((party) => party.name === match.name && party.role === match.role));
    const matchedParties = attachPartyMatches(currentParties.clients, currentParties.opponents, relevantMatches);
    const allPartiesMatched = currentParties.clients.length > 0 && !manualPartyMatchError(currentParties.clients, currentParties.opponents, relevantMatches);
    const explicitLead = lawyers.find((lawyer) => lawyer.id === selectedLawyerIds[0])?.name || form.attorney.trim() || (profile.attorney || '').trim();
    return makeFilingDraft({
      applicant: self || profile.attorney || explicitLead, leadLawyer: explicitLead,
      category: form.businessCategory === 'bankruptcy' ? 'non_litigation' : form.businessCategory, caseTitle: profile.caseName, causeOfAction: profile.causeOfAction, stage: profile.stage,
      position: profile.ourPosition, attorney: explicitLead, reviewer,
      team: form.team, acceptDate: form.acceptDate,
      categoryPath: form.categoryPath || uniqueCategoryPathForCause(profile.businessCategory || 'civil', profile.causeOfAction),
      scopeStages: form.scopeStages.join('、'),
      businessSupervisor: form.businessSupervisor, sourceOriginator: form.sourceOriginator, allocationReview: form.allocationReview,
      proxyPermission: form.proxyPermission, approver: form.approver,
      subjectAmount: form.subjectAmount, subjectAmountReason: form.subjectAmountReason,
      feeMode: filingFeeMode, feeAmount: form.feeAmount, secondInstanceFee: form.secondInstanceFee,
      upfrontFee: form.upfrontFee, riskRate: form.riskRate, paymentMethod: form.paymentMethod,
      receivableCondition: form.receivableCondition,
      feePlans: form.paymentMethod === 'installments' ? form.feePlans.map((plan, index) => {
        const raw = form.feePlanAmounts[index] || '';
        if (!raw.trim()) throw new Error(`第 ${index + 1} 期金额不能为空，系统不会回填合同总额`);
        if (plan.amountCents === null || plan.amountCents <= 0) throw new Error(`第 ${index + 1} 期金额必须是大于 0 的合法金额或千分位`);
        return { ...plan, condition: plan.condition };
      }) : generationCaseType === 'civil' && form.feeType === 'semi-risk' ? [] : makeFixedFeePlan(parseMoneyToCents(form.feeAmount), form.receivableCondition).map((plan) => ({ ...plan, expectedDate: form.receivableExpectedDate })),
      planDifferenceReason: form.planDifferenceReason, foreign: form.foreign,
      publicInterest: form.publicInterestKind ? form.publicInterestKind !== 'non_public' : false,
      publicInterestKind: form.publicInterestKind,
      legalAid: form.legalAid ? true : form.legalAidEvidence.trim() ? 'disabled_verified' : false,
      legalAidDisabledEvidence: form.legalAidEvidence,
      ...matchedParties, noOpponentReason: form.noOpponentReason,
      clientMatch: allPartiesMatched ? 'matched' : form.clientMatch,
      clientReference: allPartiesMatched ? manualPartyReference(relevantMatches) : form.clientReference,
      conflictCleared: form.conflictCleared, conflictEvidence: form.conflictEvidence,
      duplicateOutcome: form.duplicateOutcome, duplicateEvidence: form.duplicateEvidence, existingProjectId: form.existingProjectId,
      groupConfirmed: form.groupConfirmed, formReviewed: form.formReviewed, localDate: localDateString(), testNote: form.testNote
    });
  };

  const openActualForm = async () => {
    if (!created || !progress || busy) return;
    setBusy(true);
    try {
      const result = await api.kinglexOpenFilingForm(created.caseId) as OpenActualFormResult;
      setReviewedFingerprint(result.fingerprint); setFormMessage(result.message); applyOpenFormResult(result);
      setSession(await api.kinglexSessionStatus());
      onNotify('真实表单已打开；本次仅填写可识别字段，尚未保存项目或申请立案');
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes('法援当前禁用')) {
        setLegalAidDisabled(true);
        setForm((previous) => ({ ...previous, legalAidEvidence: legalAidEvidenceFromOpenForm({ message }, true) }));
      }
      onNotify(`打开真实表单失败：${message}`);
    }
    finally { setBusy(false); }
  };

  const handlePrepare = async () => {
    if (!created || busy) return;
    if (progress?.inFlight) { onNotify('有未决线上操作，请先回查，不可重新生成准备单'); return; }
    setBusy(true);
    try {
      const liveSession = await api.kinglexSessionStatus(); setSession(liveSession);
      const result = await api.kinglexPrepareFiling({ caseId: created.caseId, draft: currentDraft(liveSession.empName || created.profile.attorney || '', liveSession.empName || '') });
      setPrep(result);
      if (result.ok) {
        const latest = await api.kinglexLatestFiling(created.caseId); setProgress(latest);
        onNotify(result.gates.length ? `准备单已保存，尚有 ${result.gates.length} 项待核对` : '准备单已完整保存，可以核对并批准');
      } else onNotify(result.message || '准备单生成失败');
    } catch (error) { onNotify(`准备单失败：${error instanceof Error ? error.message : String(error)}`); }
    finally { setBusy(false); }
  };

  const runChecks = async () => {
    if (!created || busy) return;
    setBusy(true);
    invalidateObservedForm();
    setConflictResult(''); setCheckedConflictParties(''); setDupRecords([]); setDuplicateQuery('');
    setForm((previous) => ({
      ...previous, conflictCleared: false, conflictEvidence: '',
      duplicateOutcome: 'unchecked', duplicateEvidence: '', existingProjectId: ''
    }));
    const issues: string[] = [];
    const checkedDate = localDateString();
    try {
      const result = await api.kinglexConflictCheck(allPartyNames());
      const resultText = result.resultText || result.message || '';
      setConflictResult(resultText);
      if (result.ok) {
        setCheckedConflictParties(result.checkedParties.join('\n'));
        setForm((previous) => ({ ...previous, conflictEvidence: buildConflictEvidence(result, checkedDate) }));
      } else issues.push(result.message || '利冲检索失败');
    } catch (error) {
      issues.push(`利冲检索失败：${error instanceof Error ? error.message : String(error)}`);
    }
    // 查重必须等待利冲请求结束，沿用服务端串行浏览器会话，不能并行点击。
    try {
      const result = await api.kinglexDuplicateCheck(created.profile.caseName);
      if (result.ok) {
        const records = result.records || [];
        setDupRecords(records); setDuplicateQuery(created.profile.caseName);
        setForm((previous) => ({
          ...previous,
          duplicateEvidence: buildDuplicateEvidence({ caseName: created.profile.caseName, total: result.total, records }, checkedDate)
        }));
      } else issues.push(result.message || '查重失败');
    } catch (error) {
      issues.push(`查重失败：${error instanceof Error ? error.message : String(error)}`);
    }
    onNotify(issues.length ? issues.join('；') : '已完成真实利冲与查重；依据已只读生成，请律师分别勾选结论');
    setBusy(false);
  };

  const handleApprove = async () => {
    if (!created || !prep?.ok || busy) return;
    if (!form.conflictCleared || !checkedConflictParties || checkedConflictParties !== allPartyNames().join('\n') || !form.conflictEvidence.trim()) { onNotify('请对当前当事人实际执行利冲检索，并填写核对依据'); return; }
    if (!form.groupConfirmed || !form.formReviewed || !form.clientMatch || !form.clientReference.trim()) { onNotify('请完成本人声明、正式表单和客户档案核对'); return; }
    if (!duplicateQuery || form.duplicateOutcome === 'unchecked' || !form.duplicateEvidence.trim()) { onNotify('请先实际查重，再选择明确结论并填写依据'); return; }
    const currentParties = parties();
    const partyProofError = manualPartyMatchError(currentParties.clients, currentParties.opponents, partyMatches);
    if (partyProofError) { onNotify(partyProofError); return; }
    const restoredDuplicateId = String((progress?.preparation?.duplicate as { existing_project_id?: unknown } | undefined)?.existing_project_id || '');
    const duplicateSelectionVerified = dupRecords.some((record) => record.caseId === form.existingProjectId) || (!!restoredDuplicateId && form.existingProjectId === restoredDuplicateId);
    if (form.duplicateOutcome === 'resume_existing_draft' && !duplicateSelectionVerified) { onNotify('续提时必须选择查重返回的原项目编号'); return; }
    setBusy(true);
    try {
      const result = await api.kinglexPrepareFiling({ caseId: created.caseId, draft: currentDraft(session?.empName || created.profile.attorney || '', session?.empName || '') });
      setPrep(result);
      if (!result.ok || result.gates.length) { onNotify(result.message || `仍有 ${result.gates.length} 项待解决：${result.gates[0]?.label || ''}`); return; }
      if (created.profile.businessCategory === 'civil' && reviewedFingerprint !== result.fingerprint) {
        setProgress(await api.kinglexLatestFiling(created.caseId));
        onNotify('请先打开当前指纹对应的真实表单核对；内容变化后须重新核对'); return;
      }
      const next = await api.kinglexApproveFiling(created.caseId, result.fingerprint!);
      setProgress(next);
      onNotify('准备单已批准；可直接在向导内通过 API 保存项目');
    } catch (error) { onNotify(`批准失败：${error instanceof Error ? error.message : String(error)}`); }
    finally { setBusy(false); }
  };

  const startStep = async () => {
    if (!created || !progress || progress.status !== 'authorized' || busy) return;
    const next = progress.nextStep;
    if (next !== 'save_case' && next !== 'submit_case') return;
    if (next === 'submit_case') {
      if (!form.finalFormConfirmed || !confirmedFinalFormSummary || !finalFormSummary) {
        onNotify('请先取得完整真实回读，并勾选最终表单确认'); return;
      }
      if (confirmedFinalFormSummary !== finalFormSummary) {
        onNotify('真实回读摘要已变化，请重新核对并勾选最终确认'); return;
      }
    }
    setBusy(true);
    try {
      const liveSession = await api.kinglexOpenSession();
      setSession(liveSession);
      if (!liveSession.loggedIn) throw new Error('请先登录并核对律师事务所，再登记线上动作');
      let formResult: OpenActualFormResult | null = null;
      if (next === 'save_case') {
        formResult = await api.kinglexOpenFilingForm(created.caseId) as OpenActualFormResult;
        setReviewedFingerprint(formResult.fingerprint); setFormMessage(formResult.message); applyOpenFormResult(formResult);
      }
      if (next === 'submit_case') {
        formResult = await api.kinglexOpenFilingForm(created.caseId) as OpenActualFormResult;
        if (!formResult.routeSummary || !formResult.approver?.empId) throw new Error('未取得真实审批链与默认审批人 empId，已停止，不登记开始申请');
        const freshSummary = buildFinalFormSummary(formResult);
        if (!freshSummary) {
          setFormMessage(formResult.message); applyOpenFormResult(formResult);
          throw new Error('缺少当前指纹/runId/projectId 绑定的表单事实、逐人官方 ID 或审批链回读，已停止');
        }
        if (freshSummary !== confirmedFinalFormSummary) {
          setReviewedFingerprint(formResult.fingerprint); setFormMessage(formResult.message); applyOpenFormResult(formResult);
          throw new Error('本次真实回读与已勾选摘要不一致，请重新核对后再开始');
        }
        setReviewedFingerprint(formResult.fingerprint); setFormMessage(formResult.message); applyOpenFormResult(formResult, true);
        await api.kinglexConfirmFinalForm(created.caseId, freshSummary);
      }
      if (!formResult || formResult.fingerprint !== progress.fingerprint || !progress.runId || formResult.runId !== progress.runId) {
        throw new Error('刚观察的 fingerprint/runId 与当前进度不一致，已停止 begin');
      }
      const nextProgress = await api.kinglexExecuteFiling({
        caseId: created.caseId, step: next, fingerprint: formResult.fingerprint, runId: formResult.runId
      });
      setProgress(nextProgress); setRecordId(''); setRecordNote('');
      setForm((previous) => ({ ...previous, finalFormConfirmed: false })); setConfirmedFinalFormSummary('');
      onNotify(next === 'save_case' ? '已通过官方 API 保存项目并自动登记回执' : '已通过官方 API 申请立案并自动登记回执');
    } catch (error) {
      onNotify(`自动执行未完成：${error instanceof Error ? error.message : String(error)}；如结果不明请先回查，不要重复提交`);
      try { setProgress(await api.kinglexLatestFiling(created.caseId)); } catch { /* 保留当前进度显示 */ }
    }
    finally { setBusy(false); }
  };

  const handleReconcileAbsent = async () => {
    if (!created || !progress?.inFlight || busy) return;
    if (!absenceConfirmed || !absenceEvidence.trim()) { onNotify('只有独立回查明确证明线上未执行，才能填写证明并解除未决状态'); return; }
    setBusy(true);
    try {
      const next = await api.kinglexReconcileAbsent(created.caseId, absenceEvidence.trim());
      setProgress(next); setRecordId(''); setRecordNote(''); setAbsenceEvidence(''); setAbsenceConfirmed(false);
      if (progress.inFlight === 'submit_case') {
        setForm((previous) => ({ ...previous, finalFormConfirmed: false }));
        setConfirmedFinalFormSummary(''); setObservedParties(null); setFormMessage(''); setObservedRouteSummary(''); setFormObservation(null);
      }
      onNotify('已记录明确未执行证明；请重新核对当前表单后再开始，不会新建案件');
    } catch (error) { onNotify(`未执行恢复失败：${error instanceof Error ? error.message : String(error)}`); }
    finally { setBusy(false); }
  };

  const handleRecord = async () => {
    if (!created || !progress || busy) return;
    const receiptStep = progress.inFlight || progress.nextStep;
    if (!receiptStep || (receiptStep !== 'verify' && !progress.inFlight)) { onNotify('请先登记对应线上动作的开始标记'); return; }
    if (!recordId.trim() || !recordNote.trim() || (receiptStep !== 'save_case' && !relatedProjectId.trim())) { onNotify('请填写线上编号、关联项目编号和真实回执依据'); return; }
    if (!progress.runId) { onNotify('当前进度缺少 runId，请重新打开真实表单核对'); return; }
    setBusy(true);
    try {
      const payload = {
        caseId: created.caseId, step: receiptStep, id: recordId.trim(), status: recordStatus,
        relatedId: receiptStep === 'save_case' ? recordId.trim() : relatedProjectId.trim(), evidence: recordNote.trim(),
        fingerprint: progress.fingerprint, runId: progress.runId
      };
      const next = await api.kinglexRecordStep(payload);
      setProgress(next); setRecordNote(''); setRecordId('');
      onNotify(receiptStep === 'verify' ? '独立回查已登记' : '回执已登记，可继续下一步；如失败可保留编号补录');
    } catch (error) { onNotify(`登记失败：${error instanceof Error ? error.message : String(error)}；请保留编号，先回查后再补录`); }
    finally { setBusy(false); }
  };

  const updatePlan = (index: number, patch: Partial<FilingFeePlan>) => {
    invalidateObservedForm();
    setForm((previous) => ({ ...previous, feePlans: previous.feePlans.map((plan, position) => position === index ? { ...plan, ...patch } : plan) }));
  };

  const updatePartyMatch = (role: IntakePartyRole, name: string, patch: Partial<Pick<IntakePartyMatch, 'officialId' | 'matchSource' | 'matchEvidence'>>) => {
    invalidateObservedForm();
    setPartyMatches((previous) => {
      const existing = previous.find((match) => match.role === role && match.name === name);
      const next = { ...(existing || { role, name, officialId: '', matchSource: '', matchEvidence: '' }), ...patch };
      return [...previous.filter((match) => !(match.role === role && match.name === name)), next];
    });
  };

  const updateFeeField = (field: CaseIntakeFeeField, value: string) => {
    if (field === 'feeType') setField('feeType', value as CaseIntakeFeeType);
    else setField(field, value);
  };

  const toggleScopeStage = (stage: string, checked: boolean) => {
    invalidateObservedForm();
    setForm((previous) => ({
      ...previous,
      scopeStages: checked ? [...new Set([...previous.scopeStages, stage])] : previous.scopeStages.filter((item) => item !== stage)
    }));
  };

  const renderPartyEvidence = (role: IntakePartyRole, name: string, index: number) => {
    const match = partyMatches.find((item) => item.role === role && item.name === name);
    const prefix = role === 'client' ? '委托方' : '对方';
    return <div key={`${role}-${name}-${index}`} className="rounded border border-slate-200 bg-white p-2">
      <div className="mb-2 font-medium text-slate-700">{prefix}：{name}</div>
      <div className="grid grid-cols-2 gap-2">
        <label className={labelCls}>真实来源（必填）<input aria-label={`${prefix}${name}真实来源`} value={match?.matchSource || ''} onChange={(event) => updatePartyMatch(role, name, { matchSource: event.target.value })} placeholder="如：金助理客户档案页 / 档案查询结果" className={`mt-1 ${inputCls}`} /></label>
        <label className={labelCls}>官方 ID（必填）<input aria-label={`${prefix}${name}官方 ID`} value={match?.officialId || ''} onChange={(event) => updatePartyMatch(role, name, { officialId: event.target.value })} className={`mt-1 ${inputCls}`} /></label>
      </div>
      <label className={`${labelCls} mt-2 block`}>逐人匹配证明（必填，须同时写明姓名和官方 ID）<textarea aria-label={`${prefix}${name}逐人匹配证明`} rows={2} value={match?.matchEvidence || ''} onChange={(event) => updatePartyMatch(role, name, { matchEvidence: event.target.value })} placeholder={`写明${name}与所填官方 ID 的查询位置、核对时间和对应关系`} className={`mt-1 ${inputCls}`} /></label>
    </div>;
  };

  /** R-10：逐人当事人明细；未选主体类型前同时保留证件与信用代码输入，不默认任何主体类型。 */
  const renderPartyDraft = (draft: RetainerPartyDraft, index: number) => {
    const position = index + 1;
    const isOrganization = draft.partyType === 'organization';
    return <div key={draft.id} className="rounded border border-slate-200 bg-white p-2">
      <div className="mb-1 flex items-center justify-between text-[11px] text-slate-500"><span>第 {position} 位当事人</span><button type="button" onClick={() => removePartyDraft(draft.id)} className={buttonCls}>删除本行</button></div>
      <div className="grid grid-cols-4 gap-2">
        <label className={labelCls}>主体类型 *<select aria-label={`第${position}位当事人主体类型`} value={draft.partyType} onChange={(event) => patchPartyDraft(draft.id, { partyType: event.target.value as RetainerPartyDraft['partyType'] })} className={`mt-1 ${inputCls}`}><option value="">请选择</option><option value="individual">个人</option><option value="organization">组织 / 公司</option></select></label>
        <label className={labelCls}>{isOrganization ? '名称' : '姓名'} *<input aria-label={`第${position}位当事人姓名`} value={draft.name} onChange={(event) => patchPartyDraft(draft.id, { name: event.target.value })} placeholder="一人一行，不得含顿号等分隔符" className={`mt-1 ${inputCls}`} /></label>
        <label className={labelCls}>身份证号（个人）<input aria-label={`第${position}位当事人身份证号`} value={draft.idNo} onChange={(event) => patchPartyDraft(draft.id, { idNo: event.target.value })} className={`mt-1 ${inputCls}`} /></label>
        <label className={labelCls}>统一社会信用代码（组织）<input aria-label={`第${position}位当事人统一社会信用代码`} value={draft.creditCode} onChange={(event) => patchPartyDraft(draft.id, { creditCode: event.target.value })} className={`mt-1 ${inputCls}`} /></label>
      </div>
      <div className="mt-2 grid grid-cols-3 gap-2">
        <label className={labelCls}>法定代表人（组织）<input aria-label={`第${position}位当事人法定代表人`} value={draft.legalRep} onChange={(event) => patchPartyDraft(draft.id, { legalRep: event.target.value })} className={`mt-1 ${inputCls}`} /></label>
        <label className={labelCls}>法定代表人职务（组织）<input aria-label={`第${position}位当事人法定代表人职务`} value={draft.legalRepPosition} onChange={(event) => patchPartyDraft(draft.id, { legalRepPosition: event.target.value })} className={`mt-1 ${inputCls}`} /></label>
        <label className={labelCls}>与委托人关系<input aria-label={`第${position}位当事人与委托人关系`} value={draft.relationship} onChange={(event) => patchPartyDraft(draft.id, { relationship: event.target.value })} placeholder="如 本人 / 父子 / 同一事故受害人" className={`mt-1 ${inputCls}`} /></label>
      </div>
    </div>;
  };

  const requestClose = async () => {
    if (busy) { onNotify('当前有未决写入，已保留冻结请求；请先核实结果再关闭'); return; }
    const hasDraft = hasCaseIntakeContent(createCaseIntakeDraftSnapshot({
      step, form: form as unknown as Record<string, unknown>, partyDrafts: partyDrafts as unknown as Array<Record<string, unknown>>,
      selectedLawyerIds, proceduralTemplateIds, createAttempt: createAttempt.current, createdCaseId: created?.caseId
    }));
    if (!hasDraft) { onClose(); return; }
    if (window.confirm('保存草稿并关闭？取消可选择继续填写或放弃草稿。')) {
      wizardDraft.update(createCaseIntakeDraftSnapshot({
        step, form: form as unknown as Record<string, unknown>, partyDrafts: partyDrafts as unknown as Array<Record<string, unknown>>,
        selectedLawyerIds, proceduralTemplateIds, createAttempt: createAttempt.current, createdCaseId: created?.caseId
      }) as unknown as Record<string, unknown>);
      if ((await wizardDraft.flush()).dirty) { onNotify('草稿保存失败，已保留当前向导，未关闭'); return; }
      onClose();
      return;
    }
    if (window.confirm('继续填写？取消进入放弃草稿核对。')) return;
    if (!window.confirm(`放弃这份建案草稿（${form.caseName.trim() || '未命名案件'}）？已创建的案件不会删除。`)) return;
    if (!(await wizardDraft.discard())) { onNotify('草稿仍未能保存，未放弃也未关闭'); return; }
    onClose();
  };

  if (!open) return null;
  const activeReceiptStep = progress?.inFlight || progress?.nextStep;
  const filingFactsLocked = progress?.status === 'authorized' || progress?.status === 'monitoring' || progress?.status === 'verified';
  const currentPartyGroups = [
    ...parseParties(form.ourPartyName).map((party, index) => ({ role: 'client' as const, name: party.name, index })),
    ...parseParties(form.oppPartyName).map((party, index) => ({ role: 'opponent' as const, name: party.name, index }))
  ];
  return (
    <div className="modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="flex h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xl">
        <div className="flex shrink-0 items-center justify-between border-b border-slate-100 px-4 py-3">
          <div><h3 className="flex items-center gap-2 text-sm font-semibold text-slate-900"><Gavel className="h-4 w-4 text-[#a61e3c]" />{letterOnly ? '生成律师事务所函' : documentsOnly ? '生成委托手续' : filingAvailable ? '立案向导' : '建案与委托手续'}</h3>{(created || !localOnly) && <p className="mt-0.5 text-[11px] text-slate-500">{created ? created.profile.caseName : filingAvailable ? '建立案件 → 委托手续 → 金助理立案' : '建立案件 → 委托手续'}</p>}</div>
          <button type="button" aria-label="关闭立案向导" onClick={() => void requestClose()} className="cursor-pointer p-1 text-slate-400 hover:text-slate-700"><X className="h-4 w-4" /></button>
        </div>
        {!localOnly && <div className="flex shrink-0 gap-2 border-b border-slate-100 bg-slate-50/60 px-4 py-2">
          {STEPS.slice(0, filingAvailable ? 3 : 2).map((label, index) => <span key={label} className={`rounded-full px-2.5 py-1 text-[11px] ${step === index + 1 ? 'bg-[#a61e3c] text-white' : 'bg-slate-100 text-slate-500'}`}>{step > index + 1 ? '✓ ' : ''}{label}</span>)}
        </div>}
        <div className="thin-scroll flex-1 space-y-4 overflow-y-auto p-5 text-xs">
          {!caseId && !choiceReady && <section aria-label="未完成建案草稿" className="space-y-3">
            <h4 className="font-semibold text-slate-800">继续未完成建案</h4>
            {choiceLoading ? <p className="text-slate-500">正在读取本机私有草稿…</p> : <>
              {draftChoices.map(choice => <div key={choice.wizardId} className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 p-3">
                <div><div className="font-medium text-slate-800">{choice.caseName}</div><div className="mt-1 text-[11px] text-slate-500">第 {choice.step} 步 · {new Date(choice.updatedAt).toLocaleString('zh-CN')}</div></div>
                <button type="button" onClick={() => { setWizardId(choice.wizardId); setChoiceReady(true); }} className={buttonCls}>继续该草稿</button>
              </div>)}
              <button type="button" onClick={() => { setWizardId(createCaseIntakeWizardId()); setChoiceReady(true); }} className={primaryCls}>另开空白向导</button>
            </>}
          </section>}
          {restoring && <div className="text-slate-500">{filingAvailable ? '正在恢复本案的立案记录…' : '正在恢复本案资料…'}</div>}
          {choiceReady && !restoring && step === 1 && <>
            {created && <div className="rounded-md border border-emerald-200 bg-emerald-50 p-3 text-emerald-700">本案已建立，编号 {created.caseId}。已保留原目录；更正当事人请在第二步进行。</div>}
            <div className="grid grid-cols-2 gap-3">
              <label className={labelCls}>案件名称 *<input aria-label="案件名称" disabled={!!created} value={form.caseName} onChange={(event) => setField('caseName', event.target.value)} className={`mt-1 ${inputCls}`} /></label>
              <label className={labelCls}>业务类别 *<select aria-label="业务类别" disabled={!!created} value={form.businessCategory} onChange={(event) => setField('businessCategory', event.target.value as CaseBusinessCategory)} className={`mt-1 ${inputCls}`}>{BUSINESS_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
              <label className={labelCls}>案号（可后补）<input disabled={!!created} value={form.caseNumber} onChange={(event) => setField('caseNumber', event.target.value)} className={`mt-1 ${inputCls}`} /></label>
              <label className={labelCls}>办案机关<input disabled={!!created} value={form.court} onChange={(event) => setField('court', event.target.value)} className={`mt-1 ${inputCls}`} /></label>
              <label className={labelCls}>{form.businessCategory === 'criminal' ? '罪名 *' : form.businessCategory === 'civil' ? '案由 *' : '案由 / 事项类型'}<input aria-label={form.businessCategory === 'criminal' ? '罪名' : '案由'} disabled={!!created} value={form.causeOfAction} onChange={(event) => setField('causeOfAction', event.target.value)} className={`mt-1 ${inputCls}`} /></label>
              <label className={labelCls}>当前阶段{form.businessCategory !== 'non_litigation' ? ' *' : ''}<input aria-label="当前阶段" disabled={!!created} value={form.stage} onChange={(event) => { const stage = event.target.value; setForm((previous) => ({ ...previous, stage, scopeStages: previous.scopeStages.length === 0 || (previous.scopeStages.length === 1 && previous.scopeStages[0] === previous.stage) ? (stage ? [stage] : []) : previous.scopeStages })); }} className={`mt-1 ${inputCls}`} /></label>
              <label className={labelCls}>承办律师（与名册同名可自动匹配）<input disabled={!!created} value={form.attorney} onChange={(event) => setField('attorney', event.target.value)} className={`mt-1 ${inputCls}`} /></label>
              <label className={labelCls}>我方诉讼地位<select aria-label="我方诉讼地位" disabled={!!created} value={form.ourPosition} onChange={(event) => setField('ourPosition', event.target.value as PartyPosition)} className={`mt-1 ${inputCls}`}><option value="plaintiff">原告 / 申请人方</option><option value="defendant">被告 / 被申请人方</option><option value="third_party">第三人</option></select></label>
              <label className={labelCls}>委托方（多人用顿号分隔）<input disabled={!!created} value={form.ourPartyName} onChange={(event) => setField('ourPartyName', event.target.value)} className={`mt-1 ${inputCls}`} /></label>
              <label className={labelCls}>对方当事人（可多人）<input disabled={!!created} value={form.oppPartyName} onChange={(event) => setField('oppPartyName', event.target.value)} className={`mt-1 ${inputCls}`} /></label>
            </div>
            {!created && <div className="rounded-lg border border-slate-200 bg-slate-50/60 p-3"><div className={labelCls}>案件文件夹位置（只选父目录，不移动已有案卷）</div><div className="mt-1.5 flex gap-2"><span className="min-w-0 flex-1 truncate rounded-md border bg-white px-2 py-1.5">{form.caseParentDir || defaultStorageRoot || '默认存储目录'}</span><button type="button" onClick={() => setPickerMode('caseDir')} className={buttonCls}>选择文件夹…</button></div></div>}
            {createUnknown && <div role="alert" className="rounded-md border border-amber-200 bg-amber-50 p-3 text-amber-900">原建案结果待核实，提交已冻结。请只读回查原操作或核对案件列表，不会重复建案。<button type="button" disabled={busy} onClick={() => void verifyCreateAttempt()} className={`ml-2 ${buttonCls}`}>核实原建案结果</button></div>}
            <button type="button" disabled={busy || createUnknown} onClick={() => void handleCreateCase()} className={primaryCls}>{created ? '继续办理委托手续 →' : '建立案件并初始化目录 →'}</button>
          </>}

          {choiceReady && !restoring && step === 2 && created && <>
            <div className="rounded-lg border border-slate-200 bg-slate-50/60 p-3 text-[11px] text-slate-600">
              <span className="font-semibold text-slate-800">3.4.2 · 委托手续与程序性文书</span>
              <span className="ml-2">案件类型：{generationCaseType === 'legal_counsel' ? '常年法律顾问' : generationCaseType === 'criminal' ? '刑事' : generationCaseType === 'civil' ? '民商事' : '未指定'}</span>
              <span className="ml-2">模板组：{templateGroupLabel}</span>
              <span className="ml-2">收费方式：{feeModeLabel}</span>
            </div>
            <div className="rounded-lg border border-slate-200 bg-slate-50/60 p-3"><div className="font-semibold text-slate-800">勾选承办律师（顺序即律师1、律师2）</div><div className="mt-1 text-[11px] text-slate-500">生成时将所选律师写回案件承办律师；恢复时优先唯一同名精确匹配。</div><div className="mt-2 flex flex-wrap gap-2">{lawyers.map((lawyer) => <label key={lawyer.id} className="flex items-center gap-1.5 rounded-full border border-slate-200 px-3 py-1.5"><input type="checkbox" checked={selectedLawyerIds.includes(lawyer.id)} onChange={() => toggleLawyer(lawyer.id)} />{lawyer.name}·{lawyer.title}</label>)}</div></div>
            <div className="grid grid-cols-2 gap-3">
              <label className={labelCls}>委托方 / 签约方<input aria-label="委托方 / 签约方" value={form.ourPartyName} onChange={(event) => setField('ourPartyName', event.target.value)} className={`mt-1 ${inputCls}`} /></label>
              <label className={labelCls}>对方当事人 / 刑事被告人<input aria-label="对方当事人 / 刑事被告人" value={form.oppPartyName} onChange={(event) => setField('oppPartyName', event.target.value)} className={`mt-1 ${inputCls}`} /></label>
              {generationCaseType === 'criminal' && <div className="col-span-2 rounded border border-slate-200 bg-slate-50 px-2 py-1.5 text-[11px]">罪名（与案件资料同源）：{created.profile.causeOfAction || '未填写'}；刑事委托方与被告人也在第一步和本步共用同一名单。</div>}
              {generationCaseType === 'civil' && <label className={labelCls}>办案机关<input aria-label="办案机关" value={form.court} onChange={(event) => setField('court', event.target.value)} placeholder="填写全称，作为律师事务所函抬头" className={`mt-1 ${inputCls}`} /></label>}
              {generationCaseType === 'civil' && <label className={labelCls}>主体类型 *<select aria-label="主体类型" value={effectivePartyType} disabled={civilPartyFacts.length > 0} onChange={(event) => setField('partyType', event.target.value as IntakePartyType)} className={`mt-1 ${inputCls}`}><option value="">请选择</option><option value="individual">个人</option><option value="organization">公司 / 组织</option></select>{civilPartyFacts.length > 0 && <span className="mt-1 block font-normal text-slate-500">已按当事人明细判定：含组织当事人时按组织分支渲染</span>}</label>}
              {generationCaseType === 'legal_counsel' && <><label className={labelCls}>顾问服务开始日 *<input aria-label="顾问服务开始日" type="date" value={form.counselStart} onChange={(event) => setField('counselStart', event.target.value)} className={`mt-1 ${inputCls}`} /></label><label className={labelCls}>顾问服务结束日 *<input aria-label="顾问服务结束日" type="date" value={form.counselEnd} onChange={(event) => setField('counselEnd', event.target.value)} className={`mt-1 ${inputCls}`} /></label><label className={labelCls}>顾问期限 *<input aria-label="顾问期限" value={form.counselTerm} onChange={(event) => setField('counselTerm', event.target.value)} placeholder="如：壹年" className={`mt-1 ${inputCls}`} /></label></>}
            </div>
            {partyDetailsActive && <div className="rounded-lg border border-slate-200 p-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <div className="font-semibold text-slate-800">当事人明细（可选，逐人结构化）</div>
                  <div className="mt-1 text-[11px] text-slate-500">{generationCaseType === 'civil' ? '填写后按逐人事实提交 parties 与案件真实案号：每人各自的主体类型、证件/信用代码、法定代表人与关系；不填则沿用上方委托方名单（旧行为）。' : '刑事委托服务端只接收单一委托人：明细用于逐人核对，旧字段留空时用首位自然人的身份证号与关系补位；不填则沿用旧字段。'}</div>
                </div>
                <div className="flex gap-2">
                  {!filledPartyDrafts(partyDrafts).length && <button type="button" onClick={prefillPartyDrafts} className={buttonCls}>按委托方名单预填</button>}
                  <button type="button" onClick={addPartyDraft} className={buttonCls}>+ 添加当事人</button>
                  {filledPartyDrafts(partyDrafts).length > 0 && <button type="button" onClick={syncPartyNames} className={buttonCls}>同步委托方名单</button>}
                </div>
              </div>
              {partyDrafts.length === 0
                ? <div className="mt-2 rounded bg-slate-50 p-2 text-[11px] text-slate-500">未填写明细：按单一委托方名单生成，提交时不传 parties（与旧版一致）。</div>
                : <div className="mt-2 space-y-2">{partyDrafts.map(renderPartyDraft)}</div>}
              {partyDraftNotice && <div className="mt-2 text-[11px] text-emerald-700">{partyDraftNotice}</div>}
              {partyErrors.length > 0 && <div className="mt-2 rounded border border-red-200 bg-red-50 p-2 text-red-700"><div className="font-medium">当事人明细需修正后才能生成：</div><ul className="mt-1 list-disc pl-4">{partyErrors.map((error) => <li key={error}>{error}</li>)}</ul></div>}
              {partyErrors.length === 0 && filledPartyDrafts(partyDrafts).length > 0 && <div className="mt-2 rounded bg-slate-50 p-2 text-[11px] text-slate-600">{generationCaseType === 'civil'
                ? `将提交 ${partyFacts.length} 位当事人；主体类型 ${partyCompose.partyType}；委托方 ${partyCompose.plaintiff}；案号 ${partyCompose.caseNo || '未登记（文书内留空占位）'}`
                : `刑事不传 parties；补位结果：身份证号 ${criminalFallback.clientIdNo || '未填写'}，关系 ${criminalFallback.clientRelationship || '未填写'}`}</div>}
            </div>}
            {generationCaseType === 'civil' && !letterOnly && proceduralTemplates.length > 0 && (
              <details className="rounded-lg border border-slate-200 bg-slate-50/60 p-3">
                <summary className="cursor-pointer font-medium text-slate-700">
                  附加程序性文书（可选，{proceduralTemplates.length} 份）{proceduralTemplateIds.length > 0 ? ` · 已选 ${proceduralTemplateIds.length} 份` : ''}
                </summary>
                <p className="mt-1 text-[11px] text-slate-500">勾选后一并生成；自动填法院、委托方、对方、案由、阶段、年份 6 个占位符，请求事项、金额、财产线索等下划线请律师手填。</p>
                <div className="mt-2 space-y-2">
                  {groupProceduralTemplates(proceduralTemplates).map(([category, items]) => (
                    <div key={category}>
                      <div className="text-[11px] font-semibold text-slate-600">{category}</div>
                      <div className="mt-1 flex flex-wrap gap-1.5">
                        {items.map((item) => (
                          <label key={item.id} className="flex items-center gap-1 rounded-full border border-slate-200 bg-white px-2 py-1 text-[11px] text-slate-700">
                            <input type="checkbox" checked={proceduralTemplateIds.includes(item.id)} onChange={() => toggleProceduralTemplate(item.id)} />
                            {item.fileName.replace(/\.docx$/i, '')}
                          </label>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </details>
            )}
            {!letterOnly && ((generationCaseType === 'civil' && effectivePartyType === 'organization') || generationCaseType === 'criminal') && <details className="rounded-lg border border-slate-200 bg-slate-50/60 p-3"><summary className="cursor-pointer font-medium text-slate-700">签署前补充信息（可后补）</summary><p className="mt-1 text-[11px] text-amber-700">留空不会伪造事实；缺失项会在生成结果中明确列为 pending，签署前再补。{civilPartyFacts.length > 0 && '已启用当事人明细：法定代表人按每位组织当事人的明细取用，下方全局字段不再覆盖。'}</p><div className="mt-2 grid grid-cols-2 gap-3">
              {generationCaseType === 'civil' && <><label className={labelCls}>公司法定代表人<input aria-label="公司法定代表人" value={form.legalRep} onChange={(event) => setField('legalRep', event.target.value)} className={`mt-1 ${inputCls}`} /></label><label className={labelCls}>法定代表人职务<input aria-label="法定代表人职务" value={form.legalRepPosition} onChange={(event) => setField('legalRepPosition', event.target.value)} className={`mt-1 ${inputCls}`} /></label></>}
              {generationCaseType === 'criminal' && <><label className={labelCls}>委托人身份证号<input aria-label="委托人身份证号" value={form.clientIdNo} onChange={(event) => setField('clientIdNo', event.target.value)} className={`mt-1 ${inputCls}`} /></label><label className={labelCls}>委托人电话<input aria-label="委托人电话" value={form.clientPhone} onChange={(event) => setField('clientPhone', event.target.value)} className={`mt-1 ${inputCls}`} /></label><label className={labelCls}>与被告人关系<input aria-label="与被告人关系" value={form.clientRelationship} onChange={(event) => setField('clientRelationship', event.target.value)} className={`mt-1 ${inputCls}`} /></label><label className={labelCls}>看守所<input aria-label="看守所" value={form.detention} onChange={(event) => setField('detention', event.target.value)} className={`mt-1 ${inputCls}`} /></label></>}
            </div></details>}
            {!letterOnly && generationCaseType && <CaseIntakeFeeFields filingEnabled={filingAvailable} allowRisk={generationCaseType === 'civil'} allowPureRisk={!filingAvailable} feeType={form.feeType} feeAmount={form.feeAmount} secondInstanceFee={form.secondInstanceFee} upfrontFee={form.upfrontFee} riskRate={form.riskRate} onChange={updateFeeField} legacyMissingUpfront={progress?.draft?.feeMode === 'risk' && progress.draft.upfrontFeeCents === null} />}
            {generationCaseType && <div className="rounded-lg border border-slate-200 bg-slate-50/60 p-3">
              <div className="flex items-start gap-2">
                <input aria-label="生成后同步案件档案" type="checkbox" disabled={busy || profileSyncing} checked={profileSyncEnabled} onChange={(event) => setProfileSyncEnabled(event.target.checked)} />
                <div>
                  <div className="font-semibold text-slate-800">生成文件后按授权同步案件档案（默认关闭）</div>
                  <div className="mt-0.5 text-[11px] text-slate-500">
                    默认只生成本次文书，绝不改档案；{letterOnly ? '单函抬头只属于本次文书。' : ''}勾选后仅更新下列所选字段，并先核对原档案版本。
                  </div>
                </div>
              </div>
              {profileSyncEnabled && (
                <div className="mt-2 space-y-1.5">
                  {profileSyncDiff.fields.length === 0 && <div className="text-[11px] text-slate-500">当前表单与案件档案一致，无需同步。</div>}
                  {profileSyncDiff.fields.map((field) => {
                    const change = profileSyncDiff.changes.find((item) => item.field === field);
                    return (
                      <label key={field} className="flex items-start gap-2 rounded border border-slate-200 bg-white px-2 py-1.5 text-[11px] text-slate-700">
                        <input
                          aria-label={`同步字段-${field}`}
                          type="checkbox"
                          disabled={busy || profileSyncing}
                          checked={profileSyncSelection[field] !== false}
                          onChange={(event) => setProfileSyncSelection((previous) => ({ ...previous, [field]: event.target.checked }))}
                        />
                        <span>
                          <span className="font-medium">{RETAINER_PROFILE_SYNC_FIELD_LABELS[field]}</span>：
                          {describeRetainerProfileSyncValue(change?.before)} → {describeRetainerProfileSyncValue(change?.after)}
                        </span>
                      </label>
                    );
                  })}
                  {selectedSyncDiff.removedParties.length > 0 && (
                    <div className="rounded border border-amber-200 bg-amber-50 p-2 text-[11px] text-amber-900">
                      将移除当事人（需二次确认）：{selectedSyncDiff.removedParties.map((item) => `${item.field === 'ourParties' ? '我方' : '对方'} ${item.name}`).join('、')}。影响仅限案件资料中的当事人记录，不删除案卷文件、历史日志或已生成文书。
                    </div>
                  )}
                  {activeGenResult?.success && !profileSyncReceipt && selectedSyncDiff.fields.length > 0 && (
                    <button type="button" disabled={busy || profileSyncing} onClick={() => void handleSupplementProfileSync()} className={buttonCls}>
                      仅同步所选档案字段（不重新生成文书）
                    </button>
                  )}
                </div>
              )}
            </div>}
            {generationCaseType && <div className="rounded-lg border border-slate-200 p-3"><div className={labelCls}>委托手续保存位置（必选；默认已填入本案目录）</div><div className="mt-1.5 flex items-start gap-2"><span data-testid="save-target-dir" className="min-w-0 flex-1 break-all rounded border bg-white px-2 py-1.5">{form.saveTargetDir || defaultRetainerTargetDir(created.rootPath)}</span><button type="button" onClick={() => setPickerMode('saveDir')} className={buttonCls}>选择其他文件夹…</button></div><button type="button" disabled={busy} onClick={() => void handleGenerate()} className={`${primaryCls} mt-3`}>{letterOnly ? '生成所函 Word' : '确认保存到上述位置并生成'}</button></div>}
            {!generationCaseType && <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-amber-700">专项非诉暂无委托手续模板，可直接进入下一步。</div>}
            {genError && <div role="alert" className="rounded-lg border border-red-300 bg-red-50 p-3 text-red-800">
              {genError.kind === 'template_slot_missing'
                ? <>
                  <div className="font-semibold">{retainerMissingSlotsTitle(genError)}</div>
                  {genError.missing.length > 0 && <ul className="mt-1 list-disc pl-4">{genError.missing.map((slot) => <li key={slot}>{slot}</li>)}</ul>}
                  <div className="mt-1 break-words text-[11px]">{genError.message}</div>
                </>
                : <>
                  <div className="break-words">{genError.message}</div>
                  {genError.fieldPaths.length > 0 && <ul className="mt-1 list-disc pl-4 text-[12px]">{genError.fieldPaths.map((item, index) => <li key={`${item.field}-${index}`}><span className="font-medium">{item.label || item.field}</span>：{item.message}</li>)}</ul>}
                </>}
            </div>}
            {activeGenResult && <div className={`rounded-lg border p-3 ${activeGenResult.success ? 'border-emerald-200 bg-emerald-50' : 'border-red-200 bg-red-50'}`}>{activeGenResult.success ? <><div>已生成 {activeGenResult.files.length} 份文书</div><div className="mt-1 break-all">完整保存目录：{generatedDirectory(created.rootPath, activeGenResult)}</div><ul className="mt-2 space-y-1">{activeGenResult.files.map((file) => <li key={`${file.relPath}-${file.fileName}`} className="break-all">{file.downloadUrl
                ? <a href={file.downloadUrl} download className="font-medium text-emerald-900 underline underline-offset-2">{file.fileName} · 下载 Word</a>
                : file.fileName}<span className="block text-[10px] text-slate-600">{generatedFilePath(created.rootPath, activeGenResult, file)}</span></li>)}</ul></> : activeGenResult.errors.join('；')}{activeGenResult.traceWarning && <div role="alert" className="mt-2 rounded border border-rose-300 bg-rose-50 p-2 text-rose-800">{activeGenResult.traceWarning}。请保留已生成文件并核对保存位置；修复本机数据库后重新生成以取得留痕记录。</div>}{activeGenResult.pendingItems.length > 0 && <div className="mt-2 rounded border border-amber-200 bg-amber-50 p-2 text-amber-800">签署前需补充（pending）：{activeGenResult.pendingItems.join('；')}</div>}{activeGenResult.success && onPreviewGenerated && <button type="button" disabled={busy} onClick={() => void onPreviewGenerated(created.caseId, activeGenResult)} className={`${primaryCls} mt-3`}>完成并预览</button>}</div>}
            {(profileSyncing || profileSyncReceipt) && (
              <div className={`rounded-lg border p-3 text-[11px] ${profileSyncReceipt?.status === 'applied' || profileSyncReceipt?.status === 'replayed' ? 'border-emerald-200 bg-emerald-50' : profileSyncReceipt?.status === 'conflict' ? 'border-amber-200 bg-amber-50' : 'border-rose-200 bg-rose-50'}`}>
                <div className="font-semibold text-slate-800">档案回执（与文书回执分开记录）</div>
                <div className="mt-1">
                  {profileSyncing && !profileSyncReceipt ? '正在按所选字段同步档案并核实版本…' : null}
                  {profileSyncReceipt?.status === 'applied' && '已更新：'}
                  {profileSyncReceipt?.status === 'replayed' && '已核实原操作：未重复写入。'}
                  {profileSyncReceipt?.status === 'conflict' && '版本冲突：'}
                  {profileSyncReceipt?.status === 'failed' && '同步失败：'}
                  {profileSyncReceipt?.status === 'unknown' && '结果不明，请先核实旧操作：'}
                  {profileSyncReceipt?.message}
                </div>
                {profileSyncReceipt && profileSyncReceipt.changes.length > 0 && (
                  <ul className="mt-1.5 space-y-0.5">
                    {profileSyncReceipt.changes.map((change) => (
                      <li key={change.field}>{change.label}：{describeRetainerProfileSyncValue(change.before)} → {describeRetainerProfileSyncValue(change.after)}</li>
                    ))}
                  </ul>
                )}
                {profileSyncReceipt?.plan?.generatedRecordId && <div className="mt-1 text-slate-500">关联文书留痕：{profileSyncReceipt.plan.generatedRecordId}（档案操作不会重新生成文书）</div>}
                {(profileSyncReceipt?.status === 'conflict' || profileSyncReceipt?.status === 'failed' || profileSyncReceipt?.status === 'unknown') && (
                  <button type="button" disabled={busy || profileSyncing} onClick={() => void handleRetryProfileSync()} className={`${buttonCls} mt-2`}>
                    {profileSyncReceipt.status === 'conflict'
                      ? '核对差异后按最新档案版本重新同步（不重新生成文书）'
                      : '核实并重试旧同步操作（沿用原操作号，不重新生成文书）'}
                  </button>
                )}
              </div>
            )}
            {filingAvailable && <button type="button" disabled={busy} onClick={() => void goToFiling()} className={primaryCls}>{!generationCaseType ? '跳过委托手续，进入金助理立案 →' : activeGenResult?.success ? '进入金助理立案 →' : '暂不生成，进入金助理立案 →'}</button>}
          </>}

          {choiceReady && filingAvailable && !restoring && step === 3 && created && <>
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 bg-slate-50/60 p-3"><span>金助理：{session ? (session.loggedIn ? `已登录 ${session.empName || ''} / ${session.companyName}` : session.message || '待登录') : '尚未检查'}</span><button type="button" disabled={busy} onClick={() => void openKinglex()} className={buttonCls}>打开 / 检查会话</button><button type="button" disabled={busy || !!progress?.inFlight} onClick={() => void handlePrepare()} className={primaryCls}>保存当前完整准备单</button></div>
            {progress?.inFlight && <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-amber-800"><b>已有“{stepTitle(progress.inFlight)}”操作待核对。</b>如果页面结果不明，请先在金助理按本案和项目编号回查，再补录原回执。不要重新保存或申请。<div className="mt-3 border-t border-amber-200 pt-3"><label className="block">明确未执行证明（仅在独立回查确认未执行时填写）<input aria-label="明确未执行证明" value={absenceEvidence} onChange={(event) => setAbsenceEvidence(event.target.value)} placeholder="例如：金助理明确报错且综合查询、我发起的流程均无记录" className={`mt-1 ${inputCls}`} /></label><label className="mt-2 flex items-start gap-2"><input type="checkbox" checked={absenceConfirmed} onChange={(event) => setAbsenceConfirmed(event.target.checked)} />我已独立回查，确认本次线上操作明确未执行（结果不明不得勾选）</label><button type="button" disabled={busy || !absenceConfirmed || !absenceEvidence.trim()} onClick={() => void handleReconcileAbsent()} className={`${buttonCls} mt-2`}>确认未执行并重新核验</button></div></div>}
            <fieldset disabled={filingFactsLocked} className="space-y-4">
            <CaseIntakeFeeFields filingEnabled={filingAvailable} allowRisk={generationCaseType === 'civil'} allowPureRisk={!filingAvailable} feeType={form.feeType} feeAmount={form.feeAmount} secondInstanceFee={form.secondInstanceFee} upfrontFee={form.upfrontFee} riskRate={form.riskRate} onChange={updateFeeField} legacyMissingUpfront={progress?.draft?.feeMode === 'risk' && progress.draft.upfrontFeeCents === null} />
            <div className="rounded-lg border border-slate-200 p-3"><div className="font-semibold text-slate-800">准备单事实信息</div><div className="mt-2 grid grid-cols-2 gap-2">
              <label className={labelCls}>所属团队<input aria-label="所属团队" value={form.team} onChange={(event) => setField('team', event.target.value)} placeholder="打开会话后默认当前账号" className={`mt-1 ${inputCls}`} /><span className="mt-1 block font-normal text-slate-500">{observedTeamLabel ? `真实回读：${observedTeamLabel}；draft.team/teamName=${form.team}` : '团队将在官方表单按当前账号 + 律师团队类型唯选并回读'}</span></label>
              <label className={labelCls}>受理登记日期<input type="date" value={form.acceptDate} onChange={(event) => setField('acceptDate', event.target.value)} className={`mt-1 ${inputCls}`} /></label>
              <label className={labelCls}>类别路径（真实选项）<select aria-label="类别路径（真实选项）" value={form.categoryPath} onChange={(event) => setField('categoryPath', event.target.value)} className={`mt-1 ${inputCls}`}><option value="">请选择金助理真实类别</option>{form.categoryPath && !categoryOptionsFor(form.businessCategory).includes(form.categoryPath) && <option value={form.categoryPath}>历史草稿：{form.categoryPath}（请重新选择）</option>}{categoryOptionsFor(form.businessCategory).map((path) => <option key={path} value={path}>{path}</option>)}</select></label>
              {generationCaseType === 'civil' && <label className={labelCls}>代理权限<select aria-label="代理权限" value={form.proxyPermission} onChange={(event) => setField('proxyPermission', event.target.value as FilingProxyPermission)} className={`mt-1 ${inputCls}`}><option value="">保留人工选择</option><option value="general">一般代理</option><option value="special">特别代理</option></select></label>}
              <label className={labelCls}>业务主管<input value={form.businessSupervisor} onChange={(event) => setField('businessSupervisor', event.target.value)} className={`mt-1 ${inputCls}`} /></label>
              <label className={labelCls}>案源开拓人<input value={form.sourceOriginator} onChange={(event) => setField('sourceOriginator', event.target.value)} className={`mt-1 ${inputCls}`} /></label>
              <label className={labelCls}>标的额（元，可留空并说明）<input value={form.subjectAmount} onChange={(event) => setField('subjectAmount', event.target.value)} className={`mt-1 ${inputCls}`} /></label>
              <label className={labelCls}>无金额原因<input value={form.subjectAmountReason} onChange={(event) => setField('subjectAmountReason', event.target.value)} className={`mt-1 ${inputCls}`} /></label>
              {filingFeeMode === 'fixed' && <label className={labelCls}>付款方式<select aria-label="付款方式" value={form.paymentMethod} onChange={(event) => setField('paymentMethod', event.target.value as 'one_time' | 'installments')} className={`mt-1 ${inputCls}`}><option value="one_time">一次性</option><option value="installments">分期</option></select></label>}
              {filingFeeMode === 'fixed' && form.paymentMethod === 'one_time' && <><label className={labelCls}>一次性收款条件<input aria-label="一次性收款条件" value={form.receivableCondition} onChange={(event) => setField('receivableCondition', event.target.value)} className={`mt-1 ${inputCls}`} /></label>
              <label className={labelCls}>预计收款日期（可留空）<input aria-label="预计收款日期（可留空）" type="date" value={form.receivableExpectedDate} onChange={(event) => setField('receivableExpectedDate', event.target.value)} className={`mt-1 ${inputCls}`} /></label></>}
              <label className={labelCls}>人员分配核对说明<input value={form.allocationReview} onChange={(event) => setField('allocationReview', event.target.value)} className={`mt-1 ${inputCls}`} /></label>
              {!form.oppPartyName && <label className={labelCls}>无对方当事人的原因<input value={form.noOpponentReason} onChange={(event) => setField('noOpponentReason', event.target.value)} className={`mt-1 ${inputCls}`} /></label>}
            </div>
            {generationCaseType === 'civil' && <fieldset className="mt-3"><legend className={labelCls}>代理审级范围（真实多选；新建默认当前阶段“{created.profile.stage || '未设置'}”）</legend><div className="mt-2 flex flex-wrap gap-x-3 gap-y-2">{FILING_PROXY_TRIAL_OPTIONS.map((option) => <label key={option.value} className="flex items-center gap-1 font-normal"><input type="checkbox" aria-label={`代理审级-${option.label}`} checked={form.scopeStages.includes(option.label)} onChange={(event) => toggleScopeStage(option.label, event.target.checked)} />{option.label}</label>)}</div>{created.profile.stage && !FILING_PROXY_TRIAL_OPTIONS.some((option) => option.label === created.profile.stage) && <div className="mt-2 text-amber-700">当前阶段不在本次真实审级选项中，请在官方表单人工核对，不会擅自映射。</div>}</fieldset>}
            <div className="mt-3 rounded bg-slate-50 p-2 text-[11px] text-slate-600">默认审批人：{form.approver.name}（{form.approver.role}）；empId：{form.approver.empId || '待真实审批页面唯选后回读'}。案源开拓、线索获取与合办人员不默认本人。</div>
            <div className="mt-2 flex flex-wrap items-center gap-4 text-[11px]"><label><input type="checkbox" checked={form.foreign} onChange={(event) => setField('foreign', event.target.checked)} /> 是否涉外</label>{(form.businessCategory === 'civil' || form.businessCategory === 'criminal') && <><label>是否公益 <select aria-label="是否公益" value={form.publicInterestKind} onChange={(event) => setField('publicInterestKind', event.target.value as FilingPublicInterestKind)} className="rounded border border-slate-300 bg-white px-2 py-1"><option value="">请选择真实三态</option>{FILING_PUBLIC_INTEREST_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label><label><input type="checkbox" checked={form.legalAid} onChange={(event) => setField('legalAid', event.target.checked)} /> 是否法援</label></>}</div>{(form.businessCategory === 'civil' || form.businessCategory === 'criminal') && <>{legalAidDisabled && <div className="mt-2 rounded border border-amber-200 bg-amber-50 p-2 text-[11px] text-amber-800">禁用不等于非法援：这里只记录官方页面当前禁用状态，不自动生成“否”。</div>}<label className={`${labelCls} mt-2 block`}>法援禁用真实依据（只读）<textarea aria-label="法援禁用真实依据" value={form.legalAidEvidence} readOnly rows={2} placeholder="打开真实表单后从页面提示生成；未禁用则为空" className={`mt-1 ${inputCls}`} /></label></>}</div>
            {form.paymentMethod === 'installments' && form.feeType === 'fixed' && <div className="rounded-lg border border-slate-200 p-3"><div className="mb-2 font-medium">分期应收计划（金额单位：元）</div>{form.feePlans.map((plan, index) => <div className="mb-2 grid grid-cols-4 gap-2" key={index}><input aria-label={`第${index + 1}期金额`} value={form.feePlanAmounts[index] || ''} onChange={(event) => { invalidateObservedForm(); const raw = event.target.value; let amountCents: number | null = null; try { amountCents = parseMoneyToCents(raw); } catch { /* 保存时提示 */ } setForm((previous) => ({ ...previous, feePlanAmounts: previous.feePlanAmounts.map((value, position) => position === index ? raw : value), feePlans: previous.feePlans.map((plan, position) => position === index ? { ...plan, amountCents } : plan) })); }} className={inputCls} /><input aria-label={`第${index + 1}期约定日期`} type="date" value={plan.expectedDate} onChange={(event) => updatePlan(index, { expectedDate: event.target.value })} className={inputCls} /><input aria-label={`第${index + 1}期付款条件`} value={plan.condition} onChange={(event) => updatePlan(index, { condition: event.target.value })} className={inputCls} /><button type="button" onClick={() => { invalidateObservedForm(); setForm((previous) => ({ ...previous, feePlans: previous.feePlans.filter((_, position) => position !== index), feePlanAmounts: previous.feePlanAmounts.filter((_, position) => position !== index) })); }} className={buttonCls}>删除本期</button></div>)}<button type="button" onClick={() => { invalidateObservedForm(); setForm((previous) => ({ ...previous, feePlans: [...previous.feePlans, { category: '委托合同款', name: `第${previous.feePlans.length + 1}期律师费`, amountCents: null, expectedDate: '', condition: '' }], feePlanAmounts: [...previous.feePlanAmounts, ''] })); }} className={buttonCls}>增加一期</button><input aria-label="应收计划差异说明" value={form.planDifferenceReason} onChange={(event) => setField('planDifferenceReason', event.target.value)} placeholder="各期合计与合同金额不一致时，填写核实原因" className={`mt-2 ${inputCls}`} /></div>}
            <div className="rounded-lg border border-slate-200 bg-slate-50/60 p-3">
              <div className="font-semibold text-slate-800">逐人官方档案依据（所有案件类别）</div>
              <div className="mt-1 text-[11px] text-slate-600">自动观察不可用或类别不支持时，可逐人明确补录。每个人都必须分别填写真实来源、官方 ID 和证明；证明须同时包含该姓名与 ID，全局客户档案说明不能替代。</div>
              <div className="mt-2 space-y-2">{currentPartyGroups.map((party) => renderPartyEvidence(party.role, party.name, party.index))}</div>
            </div>
            <div className="rounded-lg border border-slate-200 p-3">
              <div className="flex items-center gap-1.5 font-semibold"><ShieldCheck className="h-4 w-4 text-[#a61e3c]" />真实检查与人工结论</div>
              <div className="mt-2"><button type="button" disabled={busy} onClick={() => void runChecks()} className={buttonCls}>执行核对</button><span className="ml-2 text-[11px] text-slate-500">依次完成利冲与查重；系统只记录事实，不代选结论。</span></div>
              {conflictResult && <pre className="mt-2 max-h-32 overflow-auto whitespace-pre-wrap rounded bg-slate-50 p-2 text-[10px]">{conflictResult}</pre>}
              <label className="mt-2 flex items-start gap-2"><input type="checkbox" checked={form.conflictCleared} onChange={(event) => setField('conflictCleared', event.target.checked)} />本人已核对本案利益冲突检索结果，确认无冲突</label>
              <label className={`${labelCls} mt-2 block`}>利冲核对依据（真实结果只读生成）<textarea aria-label="利冲核对依据" value={form.conflictEvidence} readOnly rows={3} className={`mt-1 ${inputCls}`} /></label>
              <div className="mt-2 text-[11px] text-slate-600">查重对象：{duplicateQuery || '尚未查询'}{dupRecords.length > 0 && <div className="mt-1 max-h-32 overflow-auto">{dupRecords.map((record) => <div key={record.caseId}>· {record.caseName}（编号 {record.caseId}，状态码 {record.caseStatus ?? '未知'}）</div>)}</div>}</div>
              <label className={`${labelCls} mt-2 block`}>查重结论<select aria-label="查重结论" value={form.duplicateOutcome} onChange={(event) => setField('duplicateOutcome', event.target.value as FilingDraft['duplicate']['outcome'])} className={`mt-1 ${inputCls}`}><option value="unchecked">未形成结论</option><option value="checked_clear">已核对，确认不是重复项目</option><option value="resume_existing_draft">续提已选定的原有草稿</option></select></label>
              {form.duplicateOutcome === 'resume_existing_draft' && <label className={`${labelCls} mt-2 block`}>原项目<select value={form.existingProjectId} onChange={(event) => setField('existingProjectId', event.target.value)} className={`mt-1 ${inputCls}`}><option value="">请选择查重返回的原项目</option>{dupRecords.map((record) => <option key={record.caseId} value={record.caseId}>{record.caseName} / {record.caseId}</option>)}</select></label>}
              <label className={`${labelCls} mt-2 block`}>查重核对依据（真实结果只读生成）<textarea aria-label="查重核对依据" value={form.duplicateEvidence} readOnly rows={3} className={`mt-1 ${inputCls}`} /></label>
              <div className="mt-2 grid grid-cols-2 gap-2"><label className={labelCls}>客户档案核对方式<select aria-label="客户档案核对方式" value={form.clientMatch} onChange={(event) => setField('clientMatch', event.target.value as FormState['clientMatch'])} className={`mt-1 ${inputCls}`}><option value="">尚未核对</option><option value="matched">匹配既有客户档案</option><option value="created_and_verified">正式新增并核对</option></select></label><label className={labelCls}>客户档案核对依据<input value={form.clientReference} onChange={(event) => setField('clientReference', event.target.value)} readOnly={Boolean(observedParties?.allMatched)} className={`mt-1 ${inputCls}`} /></label></div>
            </div>
            <div className="rounded-lg border border-slate-200 p-3"><label className="flex items-start gap-2"><input type="checkbox" checked={form.groupConfirmed} onChange={(event) => setField('groupConfirmed', event.target.checked)} />本人确认本案不属于群体性案件（属、疑似或未知须转专项审查）</label><label className="mt-2 flex items-start gap-2"><input type="checkbox" checked={form.formReviewed} onChange={(event) => setField('formReviewed', event.target.checked)} />已核对当前金助理正式表单的必填项</label><label className={`${labelCls} mt-2 block`}>测试或办理备注<input value={form.testNote} onChange={(event) => setField('testNote', event.target.value)} className={`mt-1 ${inputCls}`} /></label></div>
            </fieldset>
            {filingFactsLocked && <div className="rounded border border-amber-200 bg-amber-50 p-2 text-[11px] text-amber-800">准备单已批准或正在持续回查，费用与事实已锁定。任何修订都必须通过新的准备单指纹重新批准；已退回/拒绝/撤回时可新建关联修订，旧 run 保留。</div>}
            {(progress?.status === 'draft' || progress?.status === 'ready' || progress?.status === 'authorized') && !progress.inFlight && <div className="rounded-lg border border-slate-200 bg-slate-50 p-3"><button type="button" disabled={busy} onClick={() => void openActualForm()} className={buttonCls}>打开真实表单核对（不保存）</button>{formMessage && <p className="mt-2 leading-5 text-slate-600">{formMessage}</p>}</div>}
            {prep?.ok && <div className="rounded-lg border border-slate-200 bg-slate-50 p-3"><div>台账待解决项</div>{prep.gates.length ? prep.gates.map((gate) => <div key={gate.id}>· {gate.label}</div>) : <div className="text-emerald-600">全部就绪，可以批准当前完整准备单。</div>}<button type="button" disabled={busy || !!progress?.inFlight} onClick={() => void handleApprove()} className={`${primaryCls} mt-3`}>核对完整内容并批准</button></div>}
            {progress && ['authorized', 'monitoring'].includes(progress.status) && <div className="rounded-lg border border-emerald-200 bg-emerald-50/60 p-3"><div className="font-medium text-emerald-700">已批准 · 当前环节：{stepTitle(progress.nextStep)}</div><div className="mt-1">项目编号：{progress.ids.project || '待保存后登记'}；流程编号：{progress.ids.workflow || '待申请后登记'}</div>{!progress.inFlight && progress.nextStep !== 'verify' && <>{progress.nextStep === 'submit_case' && <div className="mt-2 space-y-2"><label className={`${labelCls} block`}>最终表单真实回读摘要（系统生成，不可手输）<textarea aria-label="最终表单真实回读摘要" value={finalFormSummary} readOnly rows={6} placeholder="缺少表单原文、全部当事人唯一匹配或审批链回读时不可确认" className={`mt-1 ${inputCls}`} /></label>{!finalFormSummary && <div className="rounded border border-amber-200 bg-amber-50 p-2 text-[11px] text-amber-800">缺少真实回读，已阻断最终确认；请重新打开当前真实表单。</div>}<div className="rounded border border-slate-200 bg-white p-2 text-[11px] text-slate-600">默认审批人：{form.approver.name}（{form.approver.role}）<br />审批链回读：{observedRouteSummary || progress.route?.summary || '尚未取得；无唯一姓名+角色或 empId 时停止'}</div><label className="flex items-start gap-2"><input type="checkbox" disabled={!finalFormSummary} checked={form.finalFormConfirmed} onChange={(event) => { const checked = event.target.checked; setField('finalFormConfirmed', checked); setConfirmedFinalFormSummary(checked ? finalFormSummary : ''); }} />本人已逐项核对上述真实回读摘要，确认以此摘要登记最终表单核验</label></div>}<button type="button" disabled={busy} onClick={() => void startStep()} className={`${primaryCls} mt-3`}>{progress.nextStep === 'save_case' ? '通过 API 保存项目' : '通过 API 申请立案'}</button></>}{(progress.inFlight || progress.nextStep === 'verify') && <div className="mt-3 border-t border-emerald-200 pt-3"><div>补录{stepTitle(activeReceiptStep || null)}回执；失败后可使用同一编号重试，不会再次开始线上动作。</div><div className="mt-2 grid grid-cols-2 gap-2"><label>{activeReceiptStep === 'verify' ? '流程编号' : activeReceiptStep === 'save_case' ? '项目编号' : '流程编号'}<input value={recordId} onChange={(event) => setRecordId(event.target.value)} className={`mt-1 ${inputCls}`} /></label><label>关联项目编号<input value={activeReceiptStep === 'save_case' ? recordId : relatedProjectId} readOnly={activeReceiptStep === 'save_case'} onChange={(event) => setRelatedProjectId(event.target.value)} className={`mt-1 ${inputCls}`} /></label><label>金助理实际状态<select value={recordStatus} onChange={(event) => setRecordStatus(event.target.value)} className={`mt-1 ${inputCls}`}>{activeReceiptStep === 'save_case' ? <option value="saved">已保存</option> : <><option value="pending">审批中</option><option value="approved">已通过</option><option value="returned">已退回</option><option value="rejected">已拒绝</option><option value="withdrawn">已撤回</option><option value="other_confirmed">其他已确认状态</option></>}</select></label><label>当前显示含义<input value={receiptStatusLabel(recordStatus)} readOnly className={`mt-1 ${inputCls}`} /></label></div><label className="mt-2 block">真实回执 / 核对依据（必填）<input value={recordNote} onChange={(event) => setRecordNote(event.target.value)} placeholder="抄写金助理页面编号、状态及核对时间" className={`mt-1 ${inputCls}`} /></label><button type="button" disabled={busy} onClick={() => void handleRecord()} className={`${primaryCls} mt-3`}>{progress.nextStep === 'verify' && !progress.inFlight ? '登记独立回查' : '补录本次线上回执'}</button></div>}</div>}
            {progress?.status === 'verified' && <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-emerald-700"><CheckCircle2 className="inline h-4 w-4" /> 已完成独立回查，流程状态：{progress.workflowStatus || '未明确'}。项目 {progress.ids.project}，流程 {progress.ids.workflow}。</div>}
            {progress?.status === 'revision_available' && <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-amber-800">当前流程已{receiptStatusLabel(progress.workflowStatus || '')}，旧 run={progress.runId} 已保留。可修改费用或事实后点击“保存当前完整准备单”新建关联修订；新准备单必须重新批准，不能复用旧审批。</div>}
          </>}
        </div>
        <div className="flex shrink-0 items-center justify-between border-t border-slate-100 px-4 py-3 text-[11px] text-slate-500"><span>{localOnly || !filingAvailable ? '生成后可下载 Word 或在案内预览。' : '关闭后从案件资料继续办理；线上结果不明时先回查，不重复提交。'}</span><div className="space-x-2">{!localOnly && step > 1 && <button type="button" onClick={() => setStep(step - 1)} className={buttonCls}>上一步</button>}<button type="button" onClick={() => void requestClose()} className={buttonCls}>关闭</button></div></div>
      </div>
      {draftPartyRemovalPrompt && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/45 p-4">
          <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-4 shadow-2xl">
            <h3 className="text-sm font-semibold text-[#9f1e3a]">确认移除当事人明细行</h3>
            <p className="mt-2 text-xs leading-6 text-slate-600">
              将移除草稿中的当事人：<b>{draftPartyRemovalPrompt.name}</b>。
            </p>
            <p className="mt-1 text-[11px] leading-5 text-slate-500">
              影响：仅移除本次表单中该行已填写的姓名、证件号 / 信用代码、法定代表人、职务与关系，不会改动已保存的案件档案或案卷文件。取消不会丢失任何字段。
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <button type="button" onClick={() => setDraftPartyRemovalPrompt(null)} className={buttonCls}>取消</button>
              <button type="button" onClick={confirmRemovePartyDraft} className="rounded-md bg-[#9f1e3a] px-3 py-1.5 text-[11px] font-medium text-white cursor-pointer">二次确认移除</button>
            </div>
          </div>
        </div>
      )}
      {syncPartyRemovalPrompt && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/45 p-4">
          <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-4 shadow-2xl">
            <h3 className="text-sm font-semibold text-[#9f1e3a]">二次确认移除档案当事人</h3>
            <p className="mt-2 text-xs leading-6 text-slate-600">本次档案同步将移除以下自然人 / 机构：</p>
            <ul className="mt-2 space-y-1 rounded border border-amber-200 bg-amber-50 p-2 text-xs text-amber-900">
              {syncPartyRemovalPrompt.removed.map((item) => (
                <li key={`${item.field}:${item.name}`}>· {item.field === 'ourParties' ? '我方当事人' : '对方当事人'}：<b>{item.name}</b></li>
              ))}
            </ul>
            <p className="mt-2 text-[11px] leading-5 text-slate-500">
              影响：仅从案件资料移除上述当事人及别名，不删除案卷文件、历史日志或已生成文书；取消不会丢失已填写内容。
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <button type="button" onClick={() => setSyncPartyRemovalPrompt(null)} className={buttonCls}>取消</button>
              <button type="button" onClick={confirmSyncPartyRemoval} className="rounded-md bg-[#9f1e3a] px-3 py-1.5 text-[11px] font-medium text-white cursor-pointer">
                {syncPartyRemovalPrompt.intent === 'generate' ? '确认移除并继续生成' : '确认移除并继续同步档案'}
              </button>
            </div>
          </div>
        </div>
      )}
      <FolderPickerDialog open={pickerMode !== null} mode="single" initialPath={pickerMode === 'caseDir' ? form.caseParentDir || defaultStorageRoot || '' : form.saveTargetDir || (created ? `${created.rootPath}/01_基础信息与代理手续/01_委托合同与授权委托书` : defaultStorageRoot || '')} title={pickerMode === 'saveDir' ? '选择委托手续保存文件夹' : '选择案件文件夹位置'} confirmLabel="选定为保存位置" onConfirm={(paths) => {
        if (pickerMode === 'caseDir') {
          const dir = paths[0] || '';
          setField('caseParentDir', dir);
          rememberCaseParentDir(dir);
        }
        if (pickerMode === 'saveDir') setField('saveTargetDir', paths[0] || '');
        setPickerMode(null);
      }} onClose={() => setPickerMode(null)} />
    </div>
  );
};
