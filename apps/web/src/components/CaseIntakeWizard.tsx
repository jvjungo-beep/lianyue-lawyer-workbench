import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, FileText, Gavel, Loader2, ShieldCheck, X } from 'lucide-react';
import type {
  CaseBusinessCategory,
  CaseProfile,
  FilingDraft,
  FilingFeePlan,
  KinglexDuplicateRecord,
  KinglexFilingProgress,
  KinglexPrepareResult,
  KinglexSessionStatus,
  KinglexWorkflowStatus,
  LawyerProfile,
  PartyPosition,
  RetainerGenerateResult
} from '@litigation/shared';
import { localDateString, makeFilingDraft, parseMoneyToCents } from '@litigation/shared';
import { api } from '../api';
import { FolderPickerDialog } from './FolderPickerDialog';
import { makeFixedFeePlan, moneyFromCents, receiptStatusLabel, stepTitle } from '../kinglexFiling';

interface CreatedCase { caseId: string; profile: CaseProfile; rootPath: string }
interface WizardProps {
  open: boolean;
  onClose: () => void;
  onCaseCreated: (caseId: string) => void | Promise<void>;
  onNotify: (message: string) => void;
  defaultStorageRoot?: string;
  caseId?: string | null;
}

const BUSINESS_OPTIONS: Array<{ value: CaseBusinessCategory; label: string }> = [
  { value: 'civil', label: '民事 / 商事诉讼' }, { value: 'criminal', label: '刑事辩护' },
  { value: 'retainer', label: '常年法律顾问' }, { value: 'non_litigation', label: '专项非诉' }
];
const STEPS = ['① 建立案件', '② 委托手续', '③ 金助理立案'];
const inputCls = 'w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-xs disabled:bg-slate-50';
const labelCls = 'text-[11px] font-medium text-slate-600';
const buttonCls = 'rounded-md border border-[#e7c9d2] bg-white px-3 py-1.5 text-[11px] font-medium text-[#a61e3c] cursor-pointer hover:bg-[#fdf5f7] disabled:cursor-not-allowed disabled:opacity-50';
const primaryCls = 'brand-primary rounded-md px-4 py-2 text-xs font-medium text-white cursor-pointer disabled:cursor-not-allowed disabled:opacity-50';

function parseParties(value: string) {
  return value.split(/[、;；\n]/).map((name) => name.trim()).filter(Boolean).map((name) => ({ name, aliases: [] }));
}

function initialForm() {
  return {
    caseName: '', businessCategory: 'civil' as CaseBusinessCategory, caseNumber: '', court: '', causeOfAction: '',
    stage: '一审', attorney: '', ourPosition: 'plaintiff' as PartyPosition, ourPartyName: '', oppPartyName: '',
    caseParentDir: '', saveTargetDir: '',
    plaintiff: '', defendant: '', crime: '', feeDesc: '', feeAmount: '', feeType: 'fixed' as 'fixed' | 'semi-risk',
    partyType: 'individual' as 'individual' | 'organization', upfrontFee: '', riskRate: '', counselStart: '', counselEnd: '', counselTerm: '壹年',
    team: '', acceptDate: localDateString(), categoryPath: '', scopeStages: '', foreign: false, publicInterest: false, legalAid: false, legalAidEvidence: '',
    businessSupervisor: '', sourceOriginator: '', allocationReview: '', subjectAmount: '', subjectAmountReason: '',
    paymentMethod: 'one_time' as 'one_time' | 'installments', receivableCondition: '按委托合同约定', receivableExpectedDate: '',
    feePlans: makeFixedFeePlan(null, '按委托合同约定'), feePlanAmounts: [''], planDifferenceReason: '', noOpponentReason: '',
    clientMatch: '' as '' | 'matched' | 'created_and_verified', clientReference: '',
    conflictEvidence: '', conflictCleared: false, duplicateEvidence: '', duplicateOutcome: 'unchecked' as FilingDraft['duplicate']['outcome'], existingProjectId: '',
    groupConfirmed: false, formReviewed: false, testNote: ''
  };
}
type FormState = ReturnType<typeof initialForm>;

export const CaseIntakeWizard: React.FC<WizardProps> = ({ open, onClose, onCaseCreated, onNotify, defaultStorageRoot, caseId }) => {
  const [step, setStep] = useState(1);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState<FormState>(initialForm);
  const [created, setCreated] = useState<CreatedCase | null>(null);
  const [lawyers, setLawyers] = useState<LawyerProfile[]>([]);
  const [selectedLawyerIds, setSelectedLawyerIds] = useState<string[]>([]);
  const [genResult, setGenResult] = useState<RetainerGenerateResult | null>(null);
  const [session, setSession] = useState<KinglexSessionStatus | null>(null);
  const [prep, setPrep] = useState<KinglexPrepareResult | null>(null);
  const [progress, setProgress] = useState<KinglexFilingProgress | null>(null);
  const [reviewedFingerprint, setReviewedFingerprint] = useState('');
  const [formMessage, setFormMessage] = useState('');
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
  const [finalFormEvidence, setFinalFormEvidence] = useState('');
  const [routeSummary, setRouteSummary] = useState('');
  const [pickerMode, setPickerMode] = useState<null | 'caseDir' | 'saveDir'>(null);
  const [restoring, setRestoring] = useState(Boolean(caseId));

  const setField = useCallback(<K extends keyof FormState>(key: K, value: FormState[K]) => {
    setForm((previous) => ({ ...previous, [key]: value }));
  }, []);
  const parties = useCallback(() => ({
    clients: parseParties(form.ourPartyName || form.plaintiff), opponents: parseParties(form.oppPartyName || form.defendant)
  }), [form.ourPartyName, form.plaintiff, form.oppPartyName, form.defendant]);
  const allPartyNames = useCallback(() => {
    const list = parties();
    return [...list.clients, ...list.opponents].map((party) => party.name);
  }, [parties]);

  const applyDraft = useCallback((draft: FilingDraft, profile: CaseProfile) => {
    setForm((previous) => ({
      ...previous, attorney: profile.attorney || previous.attorney,
      caseName: profile.caseName, businessCategory: profile.businessCategory || 'civil', caseNumber: profile.caseNumber,
      court: profile.court, causeOfAction: profile.causeOfAction, stage: profile.stage, ourPosition: profile.ourPosition,
      ourPartyName: profile.ourParties.map((party) => party.name).join('、'),
      oppPartyName: profile.opponentParties.map((party) => party.name).join('、'),
      plaintiff: profile.ourParties.map((party) => party.name).join('、'),
      defendant: profile.opponentParties.map((party) => party.name).join('、'),
      team: draft.team, acceptDate: draft.acceptDate || localDateString(), categoryPath: draft.categoryPath.join('/'), scopeStages: draft.scopeStages.join('、'),
      foreign: draft.caseFlags.foreign, publicInterest: draft.caseFlags.publicInterest, legalAid: draft.caseFlags.legalAid, legalAidEvidence: draft.caseFlags.legalAidDisabledEvidence,
      businessSupervisor: draft.businessSupervisor, sourceOriginator: draft.sourceOriginator, allocationReview: draft.allocationReview,
      subjectAmount: moneyFromCents(draft.subjectAmountCents), subjectAmountReason: draft.subjectAmountReason,
      feeType: draft.feeMode === 'risk' ? 'semi-risk' : 'fixed', feeAmount: moneyFromCents(draft.feeAmountCents), riskRate: draft.riskPercent === null ? '' : String(draft.riskPercent),
      paymentMethod: draft.paymentMethod || 'one_time', receivableExpectedDate: draft.feePlans[0]?.expectedDate || '', feePlans: draft.feePlans, feePlanAmounts: draft.feePlans.map((plan) => moneyFromCents(plan.amountCents)), planDifferenceReason: draft.planDifferenceReason,
      noOpponentReason: draft.noOpponentReason, clientMatch: draft.clientMatch, clientReference: draft.clientReference,
      conflictCleared: draft.conflict.cleared, conflictEvidence: draft.conflict.evidence,
      duplicateOutcome: draft.duplicate.outcome, duplicateEvidence: draft.duplicate.evidence, existingProjectId: draft.duplicate.existingProjectId,
      groupConfirmed: draft.groupCase.confirmedNotGroup, formReviewed: draft.formReview.reviewed, testNote: draft.testNote
    }));
  }, []);

  useEffect(() => {
    if (!open) return;
    setStep(1); setBusy(false); setForm(initialForm()); setCreated(null); setLawyers([]); setSelectedLawyerIds([]);
    setGenResult(null); setSession(null); setPrep(null); setProgress(null); setReviewedFingerprint(''); setFormMessage(''); setConflictResult(''); setCheckedConflictParties('');
    setDupRecords([]); setDuplicateQuery(''); setRecordId(''); setRelatedProjectId(''); setRecordStatus('saved'); setRecordNote('');
    setFinalFormEvidence(''); setRouteSummary(''); setPickerMode(null); setRestoring(false);
    setAbsenceEvidence(''); setAbsenceConfirmed(false);
    if (!caseId) return;
    setRestoring(true);
    void (async () => {
      try {
        const detail = await api.getCase(caseId);
        setCreated({ caseId, profile: detail.profile, rootPath: detail.rootPath });
        const latest = await api.kinglexLatestFiling(caseId);
        setProgress(latest);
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
      } catch (error) { onNotify(`恢复立案进度失败：${error instanceof Error ? error.message : String(error)}`); }
      finally { setRestoring(false); }
    })();
  }, [open, caseId, applyDraft, onNotify]);

  useEffect(() => {
    if (!open || step < 2) return;
    api.listLawyers().then((list) => {
      setLawyers(list);
      setSelectedLawyerIds((previous) => previous.length ? previous : list.filter((lawyer) => lawyer.isDefault).map((lawyer) => lawyer.id).slice(0, 1));
    }).catch((error) => onNotify(`律师名册加载失败：${error instanceof Error ? error.message : String(error)}`));
  }, [open, step, onNotify]);

  useEffect(() => {
    if (!progress) return;
    setRelatedProjectId(progress.ids.project || '');
    if (progress.inFlight === 'save_case') setRecordStatus('saved');
    else if (progress.inFlight === 'submit_case' || progress.nextStep === 'verify') setRecordStatus('pending');
  }, [progress?.inFlight, progress?.nextStep, progress?.ids.project]);

  const generationCaseType = form.businessCategory === 'civil' ? 'civil' : form.businessCategory === 'criminal' ? 'criminal' : form.businessCategory === 'retainer' ? 'legal_counsel' : null;

  const handleCreateCase = async () => {
    if (created) { setStep(2); return; }
    if (busy || !form.caseName.trim()) { if (!form.caseName.trim()) onNotify('请填写案件名称'); return; }
    setBusy(true);
    try {
      const result = await api.createCase({
        caseName: form.caseName.trim(), caseNumber: form.caseNumber.trim(), court: form.court.trim(), causeOfAction: form.causeOfAction.trim(),
        stage: form.stage.trim(), attorney: form.attorney.trim(), businessCategory: form.businessCategory, ourPosition: form.ourPosition,
        parentDir: form.caseParentDir.trim() || undefined, ourParties: parseParties(form.ourPartyName), opponentParties: parseParties(form.oppPartyName)
      });
      const next = { caseId: result.profile.caseId, profile: result.profile, rootPath: result.rootPath };
      setCreated(next);
      setForm((previous) => ({ ...previous, plaintiff: parseParties(previous.ourPartyName).map((party) => party.name).join('、'), defendant: parseParties(previous.oppPartyName).map((party) => party.name).join('、') }));
      setStep(2);
      await onCaseCreated(result.profile.caseId);
      onNotify('案件已建立；返回上一步不会重复建案');
    } catch (error) { onNotify(`建立案件失败：${error instanceof Error ? error.message : String(error)}`); }
    finally { setBusy(false); }
  };

  const toggleLawyer = (id: string) => {
    setSelectedLawyerIds((previous) => {
      if (previous.includes(id)) return previous.filter((item) => item !== id);
      if (previous.length >= 2) { onNotify('模板最多支持两名律师'); return previous; }
      return [...previous, id];
    });
  };

  const handleGenerate = async () => {
    if (!created || busy) return;
    if (!selectedLawyerIds.length || !form.plaintiff.trim()) { onNotify('请勾选承办律师并填写委托方'); return; }
    if (!form.feeDesc.trim()) { onNotify('请填写委托文书中的律师费表述'); return; }
    if (generationCaseType === 'legal_counsel' && (!form.counselStart || !form.counselEnd)) { onNotify('请填写顾问服务起止日期'); return; }
    setBusy(true);
    try {
      // 委托手续中的人工更正先回写案件资料，后续准备单与利冲检索使用同一份名单。
      const updated = await api.updateCaseProfile(created.caseId, {
        ourParties: parseParties(form.plaintiff), opponentParties: parseParties(form.defendant), attorney: form.attorney.trim()
      });
      const next = { ...created, profile: updated.profile };
      setCreated(next);
      setForm((previous) => ({ ...previous, ourPartyName: updated.profile.ourParties.map((party) => party.name).join('、'), oppPartyName: updated.profile.opponentParties.map((party) => party.name).join('、') }));
      const result = await api.generateRetainerDocuments(created.caseId, {
        lawyerIds: selectedLawyerIds, targetDir: form.saveTargetDir.trim() || undefined, caseType: generationCaseType!,
        partyType: generationCaseType === 'civil' ? form.partyType : undefined, feeType: generationCaseType === 'civil' ? form.feeType : undefined,
        upfrontFee: form.feeType === 'semi-risk' ? form.upfrontFee : undefined, riskRate: form.feeType === 'semi-risk' ? form.riskRate : undefined,
        plaintiff: form.plaintiff.trim(), defendant: form.defendant.trim(), crime: form.crime.trim() || undefined,
        cause: created.profile.causeOfAction || undefined, feeDesc: form.feeDesc.trim(), stage: created.profile.stage || '一审', court: created.profile.court || undefined,
        counselStartDate: generationCaseType === 'legal_counsel' ? form.counselStart : undefined, counselEndDate: generationCaseType === 'legal_counsel' ? form.counselEnd : undefined,
        counselTerm: generationCaseType === 'legal_counsel' ? form.counselTerm : undefined
      });
      setGenResult(result);
      onNotify(result.success ? `已生成 ${result.files.length} 份委托手续` : '生成未成功，请核对错误');
    } catch (error) { onNotify(`生成失败：${error instanceof Error ? error.message : String(error)}`); }
    finally { setBusy(false); }
  };

  const goToFiling = async () => {
    if (!created || busy) return;
    setBusy(true);
    try {
      const updated = await api.updateCaseProfile(created.caseId, {
        ourParties: parseParties(form.plaintiff), opponentParties: parseParties(form.defendant), attorney: form.attorney.trim()
      });
      setCreated({ ...created, profile: updated.profile });
      setForm((previous) => ({ ...previous, ourPartyName: updated.profile.ourParties.map((party) => party.name).join('、'), oppPartyName: updated.profile.opponentParties.map((party) => party.name).join('、') }));
      setStep(3);
    } catch (error) { onNotify(`同步当事人失败：${error instanceof Error ? error.message : String(error)}`); }
    finally { setBusy(false); }
  };

  const openKinglex = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const status = await api.kinglexOpenSession(); setSession(status);
      onNotify(status.loggedIn ? `已核对金助理登录机构：${status.companyName}` : status.message || '请在托管浏览器登录');
    } catch (error) { onNotify(`打开会话失败：${error instanceof Error ? error.message : String(error)}`); }
    finally { setBusy(false); }
  };

  const currentDraft = (reviewer: string): FilingDraft => {
    if (!created) throw new Error('请先建立或恢复案件');
    const profile = created.profile;
    return makeFilingDraft({
      applicant: profile.attorney || session?.empName || '', leadLawyer: lawyers.find((lawyer) => lawyer.id === selectedLawyerIds[0])?.name || profile.attorney || '',
      category: form.businessCategory, caseTitle: profile.caseName, causeOfAction: profile.causeOfAction, stage: profile.stage,
      position: profile.ourPosition, attorney: profile.attorney || '', reviewer,
      team: form.team, acceptDate: form.acceptDate, categoryPath: form.categoryPath, scopeStages: form.scopeStages,
      businessSupervisor: form.businessSupervisor, sourceOriginator: form.sourceOriginator, allocationReview: form.allocationReview,
      subjectAmount: form.subjectAmount, subjectAmountReason: form.subjectAmountReason,
      feeMode: generationCaseType === 'civil' && form.feeType === 'semi-risk' ? 'risk' : 'fixed', feeAmount: form.feeAmount,
      upfrontFee: form.upfrontFee, riskRate: form.riskRate, paymentMethod: form.paymentMethod,
      receivableCondition: form.receivableCondition,
      feePlans: form.paymentMethod === 'installments' ? form.feePlans.map((plan, index) => {
        if (plan.amountCents === null && form.feePlanAmounts[index]?.trim()) throw new Error(`第 ${index + 1} 期金额无法完整识别`);
        return plan;
      }) : generationCaseType === 'civil' && form.feeType === 'semi-risk' ? [] : makeFixedFeePlan(parseMoneyToCents(form.feeAmount), form.receivableCondition).map((plan) => ({ ...plan, expectedDate: form.receivableExpectedDate })),
      planDifferenceReason: form.planDifferenceReason, foreign: form.foreign, publicInterest: form.publicInterest, legalAid: form.legalAid, legalAidDisabledEvidence: form.legalAidEvidence,
      ...parties(), noOpponentReason: form.noOpponentReason, clientMatch: form.clientMatch, clientReference: form.clientReference,
      conflictCleared: form.conflictCleared, conflictEvidence: form.conflictEvidence,
      duplicateOutcome: form.duplicateOutcome, duplicateEvidence: form.duplicateEvidence, existingProjectId: form.existingProjectId,
      groupConfirmed: form.groupConfirmed, formReviewed: form.formReviewed, localDate: localDateString(), testNote: form.testNote
    });
  };

  const openActualForm = async () => {
    if (!created || !progress || busy) return;
    setBusy(true);
    try {
      const result = await api.kinglexOpenFilingForm(created.caseId);
      setReviewedFingerprint(result.fingerprint); setFormMessage(result.message);
      setSession(await api.kinglexSessionStatus());
      onNotify('真实表单已打开；本次仅填写可识别字段，尚未保存项目或申请立案');
    } catch (error) { onNotify(`打开真实表单失败：${error instanceof Error ? error.message : String(error)}`); }
    finally { setBusy(false); }
  };

  const handlePrepare = async () => {
    if (!created || busy) return;
    if (progress?.inFlight) { onNotify('有未决线上操作，请先回查，不可重新生成准备单'); return; }
    setBusy(true);
    try {
      const liveSession = await api.kinglexSessionStatus(); setSession(liveSession);
      const result = await api.kinglexPrepareFiling({ caseId: created.caseId, draft: currentDraft(liveSession.empName || created.profile.attorney || '') });
      setPrep(result);
      if (result.ok) {
        const latest = await api.kinglexLatestFiling(created.caseId); setProgress(latest);
        onNotify(result.gates.length ? `准备单已保存，尚有 ${result.gates.length} 项待核对` : '准备单已完整保存，可以核对并批准');
      } else onNotify(result.message || '准备单生成失败');
    } catch (error) { onNotify(`准备单失败：${error instanceof Error ? error.message : String(error)}`); }
    finally { setBusy(false); }
  };

  const runConflict = async () => {
    if (!created || busy) return;
    setBusy(true); setForm((previous) => ({ ...previous, conflictCleared: false }));
    try {
      const result = await api.kinglexConflictCheck(allPartyNames());
      setConflictResult(result.resultText || result.message || '未取得检索结果');
      setCheckedConflictParties(result.ok ? allPartyNames().join('\n') : '');
      onNotify(result.ok ? '已取得本案检索结果，请核对后填写真实结论' : result.message || '检索失败');
    } catch (error) { setConflictResult(''); setCheckedConflictParties(''); onNotify(`冲突检索失败：${error instanceof Error ? error.message : String(error)}`); }
    finally { setBusy(false); }
  };

  const runDuplicate = async () => {
    if (!created || busy) return;
    setBusy(true); setDupRecords([]); setDuplicateQuery(''); setForm((previous) => ({ ...previous, duplicateOutcome: 'unchecked', existingProjectId: '' }));
    try {
      const result = await api.kinglexDuplicateCheck(created.profile.caseName);
      if (result.ok) { setDupRecords(result.records || []); setDuplicateQuery(created.profile.caseName); }
      onNotify(result.ok ? `查重返回 ${result.total ?? 0} 条，请选择明确结论` : result.message || '查重失败');
    } catch (error) { onNotify(`查重失败：${error instanceof Error ? error.message : String(error)}`); }
    finally { setBusy(false); }
  };

  const handleApprove = async () => {
    if (!created || !prep?.ok || busy) return;
    if (!form.conflictCleared || !checkedConflictParties || checkedConflictParties !== allPartyNames().join('\n') || !form.conflictEvidence.trim()) { onNotify('请对当前当事人实际执行利冲检索，并填写核对依据'); return; }
    if (!form.groupConfirmed || !form.formReviewed || !form.clientMatch || !form.clientReference.trim()) { onNotify('请完成本人声明、正式表单和客户档案核对'); return; }
    if (!duplicateQuery || form.duplicateOutcome === 'unchecked' || !form.duplicateEvidence.trim()) { onNotify('请先实际查重，再选择明确结论并填写依据'); return; }
    const restoredDuplicateId = String((progress?.preparation?.duplicate as { existing_project_id?: unknown } | undefined)?.existing_project_id || '');
    const duplicateSelectionVerified = dupRecords.some((record) => record.caseId === form.existingProjectId) || (!!restoredDuplicateId && form.existingProjectId === restoredDuplicateId);
    if (form.duplicateOutcome === 'resume_existing_draft' && !duplicateSelectionVerified) { onNotify('续提时必须选择查重返回的原项目编号'); return; }
    setBusy(true);
    try {
      const result = await api.kinglexPrepareFiling({ caseId: created.caseId, draft: currentDraft(session?.empName || created.profile.attorney || '') });
      setPrep(result);
      if (!result.ok || result.gates.length) { onNotify(result.message || `仍有 ${result.gates.length} 项待解决：${result.gates[0]?.label || ''}`); return; }
      if (created.profile.businessCategory === 'civil' && reviewedFingerprint !== result.fingerprint) {
        setProgress(await api.kinglexLatestFiling(created.caseId));
        onNotify('请先打开当前指纹对应的真实表单核对；内容变化后须重新核对'); return;
      }
      const next = await api.kinglexApproveFiling(created.caseId, result.fingerprint!);
      setProgress(next);
      onNotify('准备单已批准；线上保存前请先登记“开始保存项目”');
    } catch (error) { onNotify(`批准失败：${error instanceof Error ? error.message : String(error)}`); }
    finally { setBusy(false); }
  };

  const startStep = async () => {
    if (!created || !progress || progress.status !== 'authorized' || busy) return;
    const next = progress.nextStep;
    if (next !== 'save_case' && next !== 'submit_case') return;
    setBusy(true);
    try {
      if (next === 'submit_case' && (!finalFormEvidence.trim() || !routeSummary.trim())) { onNotify('请填写最终表单核验依据和实际审批链'); return; }
      const liveSession = await api.kinglexOpenSession();
      setSession(liveSession);
      if (!liveSession.loggedIn) throw new Error('请先登录并核对律师事务所，再登记线上动作');
      if (next === 'save_case') {
        const formResult = await api.kinglexOpenFilingForm(created.caseId);
        setReviewedFingerprint(formResult.fingerprint); setFormMessage(formResult.message);
      }
      if (next === 'submit_case') {
        await api.kinglexConfirmFinalForm(created.caseId, finalFormEvidence.trim());
        await api.kinglexConfirmRoute(created.caseId, routeSummary.trim());
      }
      const nextProgress = await api.kinglexBeginStep(created.caseId, next);
      setProgress(nextProgress); setRecordId(''); setRecordNote('');
      onNotify(next === 'save_case' ? '已登记保存项目开始标记，请在托管浏览器办理；未取得回执前不要重复操作' : '已登记申请立案开始标记，请核对最终表单后提交；如结果不明先回查');
    } catch (error) { onNotify(`开始步骤失败：${error instanceof Error ? error.message : String(error)}`); }
    finally { setBusy(false); }
  };

  const handleReconcileAbsent = async () => {
    if (!created || !progress?.inFlight || busy) return;
    if (!absenceConfirmed || !absenceEvidence.trim()) { onNotify('只有独立回查明确证明线上未执行，才能填写证明并解除未决状态'); return; }
    setBusy(true);
    try {
      const next = await api.kinglexReconcileAbsent(created.caseId, absenceEvidence.trim());
      setProgress(next); setRecordId(''); setRecordNote(''); setAbsenceEvidence(''); setAbsenceConfirmed(false);
      if (progress.inFlight === 'submit_case') setFinalFormEvidence('');
      onNotify('已记录明确未执行证明；请重新核对当前表单后再开始，不会新建案件');
    } catch (error) { onNotify(`未执行恢复失败：${error instanceof Error ? error.message : String(error)}`); }
    finally { setBusy(false); }
  };

  const handleRecord = async () => {
    if (!created || !progress || busy) return;
    const receiptStep = progress.inFlight || progress.nextStep;
    if (!receiptStep || (receiptStep !== 'verify' && !progress.inFlight)) { onNotify('请先登记对应线上动作的开始标记'); return; }
    if (!recordId.trim() || !recordNote.trim() || !relatedProjectId.trim()) { onNotify('请填写线上编号、关联项目编号和真实回执依据'); return; }
    setBusy(true);
    try {
      const next = await api.kinglexRecordStep({
        caseId: created.caseId, step: receiptStep, id: recordId.trim(), status: recordStatus,
        relatedId: relatedProjectId.trim(), evidence: recordNote.trim()
      });
      setProgress(next); setRecordNote(''); setRecordId('');
      onNotify(receiptStep === 'verify' ? '独立回查已登记' : '回执已登记，可继续下一步；如失败可保留编号补录');
    } catch (error) { onNotify(`登记失败：${error instanceof Error ? error.message : String(error)}；请保留编号，先回查后再补录`); }
    finally { setBusy(false); }
  };

  const updatePlan = (index: number, patch: Partial<FilingFeePlan>) => {
    setForm((previous) => ({ ...previous, feePlans: previous.feePlans.map((plan, position) => position === index ? { ...plan, ...patch } : plan) }));
  };

  if (!open) return null;
  const activeReceiptStep = progress?.inFlight || progress?.nextStep;
  return (
    <div className="modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="flex h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xl">
        <div className="flex shrink-0 items-center justify-between border-b border-slate-100 px-4 py-3">
          <div><h3 className="flex items-center gap-2 text-sm font-semibold text-slate-900"><Gavel className="h-4 w-4 text-[#a61e3c]" />立案向导</h3><p className="mt-0.5 text-[11px] text-slate-500">{created ? created.profile.caseName : '建立案件 → 委托手续 → 金助理立案'}</p></div>
          <button type="button" aria-label="关闭立案向导" onClick={onClose} className="cursor-pointer p-1 text-slate-400 hover:text-slate-700"><X className="h-4 w-4" /></button>
        </div>
        <div className="flex shrink-0 gap-2 border-b border-slate-100 bg-slate-50/60 px-4 py-2">
          {STEPS.map((label, index) => <span key={label} className={`rounded-full px-2.5 py-1 text-[11px] ${step === index + 1 ? 'bg-[#a61e3c] text-white' : 'bg-slate-100 text-slate-500'}`}>{step > index + 1 ? '✓ ' : ''}{label}</span>)}
        </div>
        <div className="thin-scroll flex-1 space-y-4 overflow-y-auto p-5 text-xs">
          {restoring && <div className="text-slate-500">正在恢复本案的立案记录…</div>}
          {!restoring && step === 1 && <>
            {created && <div className="rounded-md border border-emerald-200 bg-emerald-50 p-3 text-emerald-700">本案已建立，编号 {created.caseId}。已保留原目录；更正当事人请在第二步进行。</div>}
            <div className="grid grid-cols-2 gap-3">
              <label className={labelCls}>案件名称 *<input aria-label="案件名称" disabled={!!created} value={form.caseName} onChange={(event) => setField('caseName', event.target.value)} className={`mt-1 ${inputCls}`} /></label>
              <label className={labelCls}>业务类别 *<select aria-label="业务类别" disabled={!!created} value={form.businessCategory} onChange={(event) => setField('businessCategory', event.target.value as CaseBusinessCategory)} className={`mt-1 ${inputCls}`}>{BUSINESS_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
              <label className={labelCls}>案号（可后补）<input disabled={!!created} value={form.caseNumber} onChange={(event) => setField('caseNumber', event.target.value)} className={`mt-1 ${inputCls}`} /></label>
              <label className={labelCls}>管辖法院 / 受理机关<input disabled={!!created} value={form.court} onChange={(event) => setField('court', event.target.value)} className={`mt-1 ${inputCls}`} /></label>
              <label className={labelCls}>案由<input disabled={!!created} value={form.causeOfAction} onChange={(event) => setField('causeOfAction', event.target.value)} className={`mt-1 ${inputCls}`} /></label>
              <label className={labelCls}>当前阶段<input disabled={!!created} value={form.stage} onChange={(event) => setField('stage', event.target.value)} className={`mt-1 ${inputCls}`} /></label>
              <label className={labelCls}>承办律师<input disabled={!!created} value={form.attorney} onChange={(event) => setField('attorney', event.target.value)} className={`mt-1 ${inputCls}`} /></label>
              <label className={labelCls}>我方诉讼地位<select aria-label="我方诉讼地位" disabled={!!created} value={form.ourPosition} onChange={(event) => setField('ourPosition', event.target.value as PartyPosition)} className={`mt-1 ${inputCls}`}><option value="plaintiff">原告 / 申请人方</option><option value="defendant">被告 / 被申请人方</option><option value="third_party">第三人</option></select></label>
              <label className={labelCls}>委托方（多人用顿号分隔）<input disabled={!!created} value={form.ourPartyName} onChange={(event) => setField('ourPartyName', event.target.value)} className={`mt-1 ${inputCls}`} /></label>
              <label className={labelCls}>对方当事人（可多人）<input disabled={!!created} value={form.oppPartyName} onChange={(event) => setField('oppPartyName', event.target.value)} className={`mt-1 ${inputCls}`} /></label>
            </div>
            {!created && <div className="rounded-lg border border-slate-200 bg-slate-50/60 p-3"><div className={labelCls}>案件文件夹位置（只选父目录，不移动已有案卷）</div><div className="mt-1.5 flex gap-2"><span className="min-w-0 flex-1 truncate rounded-md border bg-white px-2 py-1.5">{form.caseParentDir || defaultStorageRoot || '默认存储目录'}</span><button type="button" onClick={() => setPickerMode('caseDir')} className={buttonCls}>选择文件夹…</button></div></div>}
            <button type="button" disabled={busy} onClick={() => void handleCreateCase()} className={primaryCls}>{created ? '继续办理委托手续 →' : '建立案件并初始化目录 →'}</button>
          </>}

          {!restoring && step === 2 && created && <>
            <div className="rounded-lg border border-slate-200 bg-slate-50/60 p-3"><div className="font-semibold text-slate-800">勾选承办律师（顺序即律师1、律师2）</div><div className="mt-2 flex flex-wrap gap-2">{lawyers.map((lawyer) => <label key={lawyer.id} className="flex items-center gap-1.5 rounded-full border border-slate-200 px-3 py-1.5"><input type="checkbox" checked={selectedLawyerIds.includes(lawyer.id)} onChange={() => toggleLawyer(lawyer.id)} />{lawyer.name}·{lawyer.title}</label>)}</div></div>
            <div className="grid grid-cols-2 gap-3">
              <label className={labelCls}>委托方 / 签约方<input value={form.plaintiff} onChange={(event) => setField('plaintiff', event.target.value)} className={`mt-1 ${inputCls}`} /></label>
              <label className={labelCls}>对方当事人 / 刑事被告人<input value={form.defendant} onChange={(event) => setField('defendant', event.target.value)} className={`mt-1 ${inputCls}`} /></label>
              {generationCaseType === 'criminal' && <label className={labelCls}>罪名<input value={form.crime} onChange={(event) => setField('crime', event.target.value)} className={`mt-1 ${inputCls}`} /></label>}
              {generationCaseType === 'civil' && <label className={labelCls}>主体类型<select value={form.partyType} onChange={(event) => setField('partyType', event.target.value as 'individual' | 'organization')} className={`mt-1 ${inputCls}`}><option value="individual">个人</option><option value="organization">公司 / 组织</option></select></label>}
              {generationCaseType === 'legal_counsel' && <><label className={labelCls}>顾问服务开始日<input type="date" value={form.counselStart} onChange={(event) => setField('counselStart', event.target.value)} className={`mt-1 ${inputCls}`} /></label><label className={labelCls}>顾问服务结束日<input type="date" value={form.counselEnd} onChange={(event) => setField('counselEnd', event.target.value)} className={`mt-1 ${inputCls}`} /></label></>}
              {generationCaseType && <label className={labelCls}>委托文书中的律师费表述<input value={form.feeDesc} onChange={(event) => setField('feeDesc', event.target.value)} placeholder="如：80,000.00元" className={`mt-1 ${inputCls}`} /></label>}
            </div>
            {generationCaseType && <div className="rounded-lg border border-slate-200 p-3"><div className={labelCls}>委托手续保存位置（默认写入本案委托手续目录，不移动案卷）</div><div className="mt-1.5 flex gap-2"><span className="min-w-0 flex-1 truncate rounded border bg-white px-2 py-1.5">{form.saveTargetDir || '本案 01_基础信息与代理手续/01_委托合同与授权委托书'}</span><button type="button" onClick={() => setPickerMode('saveDir')} className={buttonCls}>选择其他文件夹…</button></div><button type="button" disabled={busy} onClick={() => void handleGenerate()} className={`${primaryCls} mt-3`}>按勾选律师生成委托手续</button></div>}
            {!generationCaseType && <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-amber-700">专项非诉暂无委托手续模板，可直接进入下一步。</div>}
            {genResult && <div className={`rounded-lg border p-3 ${genResult.success ? 'border-emerald-200 bg-emerald-50' : 'border-red-200 bg-red-50'}`}>{genResult.success ? `已生成 ${genResult.files.length} 份文书` : genResult.errors.join('；')}{genResult.pendingItems.length > 0 && <div className="mt-1">签署前需补充：{genResult.pendingItems.join('；')}</div>}</div>}
            <button type="button" disabled={busy} onClick={() => void goToFiling()} className={primaryCls}>{generationCaseType ? '进入金助理立案 →' : '跳过委托手续，进入金助理立案 →'}</button>
          </>}

          {!restoring && step === 3 && created && <>
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 bg-slate-50/60 p-3"><span>金助理：{session ? (session.loggedIn ? `已登录 ${session.empName || ''} / ${session.companyName}` : session.message || '待登录') : '尚未检查'}</span><button type="button" disabled={busy} onClick={() => void openKinglex()} className={buttonCls}>打开 / 检查会话</button><button type="button" disabled={busy || !!progress?.inFlight} onClick={() => void handlePrepare()} className={primaryCls}>保存当前完整准备单</button></div>
            {progress?.inFlight && <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-amber-800"><b>已有“{stepTitle(progress.inFlight)}”操作待核对。</b>如果页面结果不明，请先在金助理按本案和项目编号回查，再补录原回执。不要重新保存或申请。<div className="mt-3 border-t border-amber-200 pt-3"><label className="block">明确未执行证明（仅在独立回查确认未执行时填写）<input aria-label="明确未执行证明" value={absenceEvidence} onChange={(event) => setAbsenceEvidence(event.target.value)} placeholder="例如：金助理明确报错且综合查询、我发起的流程均无记录" className={`mt-1 ${inputCls}`} /></label><label className="mt-2 flex items-start gap-2"><input type="checkbox" checked={absenceConfirmed} onChange={(event) => setAbsenceConfirmed(event.target.checked)} />我已独立回查，确认本次线上操作明确未执行（结果不明不得勾选）</label><button type="button" disabled={busy || !absenceConfirmed || !absenceEvidence.trim()} onClick={() => void handleReconcileAbsent()} className={`${buttonCls} mt-2`}>确认未执行并重新核验</button></div></div>}
            <div className="rounded-lg border border-slate-200 p-3"><div className="font-semibold text-slate-800">准备单事实信息</div><div className="mt-2 grid grid-cols-2 gap-2">
              <label className={labelCls}>所属团队<input value={form.team} onChange={(event) => setField('team', event.target.value)} className={`mt-1 ${inputCls}`} /></label>
              <label className={labelCls}>受理登记日期<input type="date" value={form.acceptDate} onChange={(event) => setField('acceptDate', event.target.value)} className={`mt-1 ${inputCls}`} /></label>
              <label className={labelCls}>类别路径（/ 分隔）<input value={form.categoryPath} onChange={(event) => setField('categoryPath', event.target.value)} placeholder="民事/合同纠纷/买卖合同纠纷" className={`mt-1 ${inputCls}`} /></label>
              <label className={labelCls}>代理审级范围（顿号分隔）<input value={form.scopeStages} onChange={(event) => setField('scopeStages', event.target.value)} placeholder={created.profile.stage} className={`mt-1 ${inputCls}`} /></label>
              <label className={labelCls}>业务主管<input value={form.businessSupervisor} onChange={(event) => setField('businessSupervisor', event.target.value)} className={`mt-1 ${inputCls}`} /></label>
              <label className={labelCls}>案源开拓人<input value={form.sourceOriginator} onChange={(event) => setField('sourceOriginator', event.target.value)} className={`mt-1 ${inputCls}`} /></label>
              <label className={labelCls}>标的额（元，可留空并说明）<input value={form.subjectAmount} onChange={(event) => setField('subjectAmount', event.target.value)} className={`mt-1 ${inputCls}`} /></label>
              <label className={labelCls}>无金额原因<input value={form.subjectAmountReason} onChange={(event) => setField('subjectAmountReason', event.target.value)} className={`mt-1 ${inputCls}`} /></label>
              <label className={labelCls}>律师费总额（元）<input value={form.feeAmount} onChange={(event) => setField('feeAmount', event.target.value)} placeholder="如 80,000.00" className={`mt-1 ${inputCls}`} /></label>
              {generationCaseType === 'civil' && <label className={labelCls}>收费类型<select value={form.feeType} onChange={(event) => setField('feeType', event.target.value as 'fixed' | 'semi-risk')} className={`mt-1 ${inputCls}`}><option value="fixed">固定收费</option><option value="semi-risk">半风险收费</option></select></label>}
              {form.feeType === 'semi-risk' && generationCaseType === 'civil' && <><label className={labelCls}>风险比例<input value={form.riskRate} onChange={(event) => setField('riskRate', event.target.value)} placeholder="如 5%" className={`mt-1 ${inputCls}`} /></label><label className={labelCls}>前期费用表述<input value={form.upfrontFee} onChange={(event) => setField('upfrontFee', event.target.value)} className={`mt-1 ${inputCls}`} /></label></>}
              <label className={labelCls}>付款方式<select aria-label="付款方式" value={form.paymentMethod} onChange={(event) => setField('paymentMethod', event.target.value as 'one_time' | 'installments')} className={`mt-1 ${inputCls}`}><option value="one_time">一次性</option><option value="installments">分期</option></select></label>
              <label className={labelCls}>一次性收款条件<input value={form.receivableCondition} onChange={(event) => setField('receivableCondition', event.target.value)} className={`mt-1 ${inputCls}`} /></label>
              <label className={labelCls}>预计收款日期（可留空）<input type="date" value={form.receivableExpectedDate} onChange={(event) => setField('receivableExpectedDate', event.target.value)} className={`mt-1 ${inputCls}`} /></label>
              <label className={labelCls}>人员分配核对说明<input value={form.allocationReview} onChange={(event) => setField('allocationReview', event.target.value)} className={`mt-1 ${inputCls}`} /></label>
              {!form.oppPartyName && !form.defendant && <label className={labelCls}>无对方当事人的原因<input value={form.noOpponentReason} onChange={(event) => setField('noOpponentReason', event.target.value)} className={`mt-1 ${inputCls}`} /></label>}
            </div>
            <div className="mt-2 flex flex-wrap gap-4 text-[11px]"><label><input type="checkbox" checked={form.foreign} onChange={(event) => setField('foreign', event.target.checked)} /> 是否涉外</label><label><input type="checkbox" checked={form.publicInterest} onChange={(event) => setField('publicInterest', event.target.checked)} /> 是否公益</label><label><input type="checkbox" checked={form.legalAid} onChange={(event) => setField('legalAid', event.target.checked)} /> 是否法援</label></div><label className={`${labelCls} mt-2 block`}>若金助理法援项被禁用，请填写页面依据<input value={form.legalAidEvidence} onChange={(event) => setField('legalAidEvidence', event.target.value)} placeholder="按真实页面提示填写；不禁用可留空" className={`mt-1 ${inputCls}`} /></label></div>
            {form.paymentMethod === 'installments' && form.feeType === 'fixed' && <div className="rounded-lg border border-slate-200 p-3"><div className="mb-2 font-medium">分期应收计划（金额单位：元）</div>{form.feePlans.map((plan, index) => <div className="mb-2 grid grid-cols-4 gap-2" key={index}><input aria-label={`第${index + 1}期金额`} value={form.feePlanAmounts[index] || ''} onChange={(event) => { const raw = event.target.value; let amountCents: number | null = null; try { amountCents = parseMoneyToCents(raw); } catch { /* 保存时提示 */ } setForm((previous) => ({ ...previous, feePlanAmounts: previous.feePlanAmounts.map((value, position) => position === index ? raw : value), feePlans: previous.feePlans.map((plan, position) => position === index ? { ...plan, amountCents } : plan) })); }} className={inputCls} /><input aria-label={`第${index + 1}期约定日期`} type="date" value={plan.expectedDate} onChange={(event) => updatePlan(index, { expectedDate: event.target.value })} className={inputCls} /><input aria-label={`第${index + 1}期付款条件`} value={plan.condition} onChange={(event) => updatePlan(index, { condition: event.target.value })} className={inputCls} /><button type="button" onClick={() => setForm((previous) => ({ ...previous, feePlans: previous.feePlans.filter((_, position) => position !== index), feePlanAmounts: previous.feePlanAmounts.filter((_, position) => position !== index) }))} className={buttonCls}>删除本期</button></div>)}<button type="button" onClick={() => setForm((previous) => ({ ...previous, feePlans: [...previous.feePlans, { category: '委托合同款', name: `第${previous.feePlans.length + 1}期律师费`, amountCents: null, expectedDate: '', condition: '' }], feePlanAmounts: [...previous.feePlanAmounts, ''] }))} className={buttonCls}>增加一期</button><input aria-label="应收计划差异说明" value={form.planDifferenceReason} onChange={(event) => setField('planDifferenceReason', event.target.value)} placeholder="各期合计与合同金额不一致时，填写核实原因" className={`mt-2 ${inputCls}`} /></div>}
            <div className="rounded-lg border border-slate-200 p-3"><div className="flex items-center gap-1.5 font-semibold"><ShieldCheck className="h-4 w-4 text-[#a61e3c]" />真实检查与人工结论</div><div className="mt-2 flex gap-2"><button type="button" disabled={busy} onClick={() => void runConflict()} className={buttonCls}>执行利益冲突检索</button><button type="button" disabled={busy} onClick={() => void runDuplicate()} className={buttonCls}>重复项目核对</button></div>{conflictResult && <pre className="mt-2 max-h-32 overflow-auto whitespace-pre-wrap rounded bg-slate-50 p-2 text-[10px]">{conflictResult}</pre>}<label className="mt-2 flex items-start gap-2"><input type="checkbox" checked={form.conflictCleared} onChange={(event) => setField('conflictCleared', event.target.checked)} />本人已核对本案利益冲突检索结果，确认无冲突</label><label className={`${labelCls} mt-2 block`}>利冲核对依据（必填）<input value={form.conflictEvidence} onChange={(event) => setField('conflictEvidence', event.target.value)} className={`mt-1 ${inputCls}`} /></label><div className="mt-2 text-[11px] text-slate-600">查重对象：{duplicateQuery || '尚未查询'}{dupRecords.length > 0 && <div className="mt-1 max-h-32 overflow-auto">{dupRecords.map((record) => <div key={record.caseId}>· {record.caseName}（编号 {record.caseId}，状态码 {record.caseStatus ?? '未知'}）</div>)}</div>}</div><label className={`${labelCls} mt-2 block`}>查重结论<select aria-label="查重结论" value={form.duplicateOutcome} onChange={(event) => setField('duplicateOutcome', event.target.value as FilingDraft['duplicate']['outcome'])} className={`mt-1 ${inputCls}`}><option value="unchecked">未形成结论</option><option value="checked_clear">已核对，确认不是重复项目</option><option value="resume_existing_draft">续提已选定的原有草稿</option></select></label>{form.duplicateOutcome === 'resume_existing_draft' && <label className={`${labelCls} mt-2 block`}>原项目<select value={form.existingProjectId} onChange={(event) => setField('existingProjectId', event.target.value)} className={`mt-1 ${inputCls}`}><option value="">请选择查重返回的原项目</option>{dupRecords.map((record) => <option key={record.caseId} value={record.caseId}>{record.caseName} / {record.caseId}</option>)}</select></label>}<label className={`${labelCls} mt-2 block`}>查重核对依据（必填，不自动生成“0 条”结论）<input value={form.duplicateEvidence} onChange={(event) => setField('duplicateEvidence', event.target.value)} className={`mt-1 ${inputCls}`} /></label><div className="mt-2 grid grid-cols-2 gap-2"><label className={labelCls}>客户档案核对方式<select aria-label="客户档案核对方式" value={form.clientMatch} onChange={(event) => setField('clientMatch', event.target.value as FormState['clientMatch'])} className={`mt-1 ${inputCls}`}><option value="">尚未核对</option><option value="matched">匹配既有客户档案</option><option value="created_and_verified">正式新增并核对</option></select></label><label className={labelCls}>客户档案核对依据<input value={form.clientReference} onChange={(event) => setField('clientReference', event.target.value)} className={`mt-1 ${inputCls}`} /></label></div></div>
            <div className="rounded-lg border border-slate-200 p-3"><label className="flex items-start gap-2"><input type="checkbox" checked={form.groupConfirmed} onChange={(event) => setField('groupConfirmed', event.target.checked)} />本人确认本案不属于群体性案件（属、疑似或未知须转专项审查）</label><label className="mt-2 flex items-start gap-2"><input type="checkbox" checked={form.formReviewed} onChange={(event) => setField('formReviewed', event.target.checked)} />已核对当前金助理正式表单的必填项</label><label className={`${labelCls} mt-2 block`}>测试或办理备注<input value={form.testNote} onChange={(event) => setField('testNote', event.target.value)} className={`mt-1 ${inputCls}`} /></label></div>
            {(progress?.status === 'draft' || progress?.status === 'ready' || progress?.status === 'authorized') && !progress.inFlight && <div className="rounded-lg border border-slate-200 bg-slate-50 p-3"><button type="button" disabled={busy} onClick={() => void openActualForm()} className={buttonCls}>打开真实表单核对（不保存）</button>{formMessage && <p className="mt-2 leading-5 text-slate-600">{formMessage}</p>}</div>}
            {prep?.ok && <div className="rounded-lg border border-slate-200 bg-slate-50 p-3"><div>台账待解决项</div>{prep.gates.length ? prep.gates.map((gate) => <div key={gate.id}>· {gate.label}</div>) : <div className="text-emerald-600">全部就绪，可以批准当前完整准备单。</div>}<button type="button" disabled={busy || !!progress?.inFlight} onClick={() => void handleApprove()} className={`${primaryCls} mt-3`}>核对完整内容并批准</button></div>}
            {progress?.status === 'authorized' && <div className="rounded-lg border border-emerald-200 bg-emerald-50/60 p-3"><div className="font-medium text-emerald-700">已批准 · 当前环节：{stepTitle(progress.nextStep)}</div><div className="mt-1">项目编号：{progress.ids.project || '待保存后登记'}；流程编号：{progress.ids.workflow || '待申请后登记'}</div>{!progress.inFlight && progress.nextStep !== 'verify' && <>{progress.nextStep === 'submit_case' && <div className="mt-2 grid grid-cols-2 gap-2"><label>最终表单核验依据<input value={finalFormEvidence} onChange={(event) => setFinalFormEvidence(event.target.value)} className={`mt-1 ${inputCls}`} /></label><label>实际审批链摘要<input value={routeSummary} onChange={(event) => setRouteSummary(event.target.value)} className={`mt-1 ${inputCls}`} /></label></div>}<button type="button" disabled={busy} onClick={() => void startStep()} className={`${primaryCls} mt-3`}>{progress.nextStep === 'save_case' ? '开始保存项目（先写未决标记）' : '开始申请立案（先核验表单和审批链）'}</button></>}{(progress.inFlight || progress.nextStep === 'verify') && <div className="mt-3 border-t border-emerald-200 pt-3"><div>补录{stepTitle(activeReceiptStep || null)}回执；失败后可使用同一编号重试，不会再次开始线上动作。</div><div className="mt-2 grid grid-cols-2 gap-2"><label>{activeReceiptStep === 'verify' ? '流程编号' : activeReceiptStep === 'save_case' ? '项目编号' : '流程编号'}<input value={recordId} onChange={(event) => setRecordId(event.target.value)} className={`mt-1 ${inputCls}`} /></label><label>关联项目编号<input value={relatedProjectId} onChange={(event) => setRelatedProjectId(event.target.value)} className={`mt-1 ${inputCls}`} /></label><label>金助理实际状态<select value={recordStatus} onChange={(event) => setRecordStatus(event.target.value)} className={`mt-1 ${inputCls}`}>{activeReceiptStep === 'save_case' ? <option value="saved">已保存</option> : <><option value="pending">审批中</option><option value="approved">已通过</option><option value="returned">已退回</option><option value="rejected">已拒绝</option><option value="withdrawn">已撤回</option><option value="other_confirmed">其他已确认状态</option></>}</select></label><label>当前显示含义<input value={receiptStatusLabel(recordStatus)} readOnly className={`mt-1 ${inputCls}`} /></label></div><label className="mt-2 block">真实回执 / 核对依据（必填）<input value={recordNote} onChange={(event) => setRecordNote(event.target.value)} placeholder="抄写金助理页面编号、状态及核对时间" className={`mt-1 ${inputCls}`} /></label><button type="button" disabled={busy} onClick={() => void handleRecord()} className={`${primaryCls} mt-3`}>{progress.nextStep === 'verify' && !progress.inFlight ? '登记独立回查' : '补录本次线上回执'}</button></div>}</div>}
            {progress?.status === 'verified' && <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-emerald-700"><CheckCircle2 className="inline h-4 w-4" /> 已完成独立回查，流程状态：{progress.workflowStatus || '未明确'}。项目 {progress.ids.project}，流程 {progress.ids.workflow}。</div>}
          </>}
        </div>
        <div className="flex shrink-0 items-center justify-between border-t border-slate-100 px-4 py-3 text-[11px] text-slate-500"><span>关闭后从案件资料继续办理；线上结果不明时先回查，不重复提交。</span><div className="space-x-2">{step > 1 && <button type="button" onClick={() => setStep(step - 1)} className={buttonCls}>上一步</button>}<button type="button" onClick={onClose} className={buttonCls}>关闭</button></div></div>
      </div>
      <FolderPickerDialog open={pickerMode !== null} mode="single" initialPath={pickerMode === 'caseDir' ? form.caseParentDir || defaultStorageRoot || '' : form.saveTargetDir || (created ? `${created.rootPath}/01_基础信息与代理手续/01_委托合同与授权委托书` : defaultStorageRoot || '')} title={pickerMode === 'saveDir' ? '选择委托手续保存文件夹' : '选择案件文件夹位置'} confirmLabel="选定为保存位置" onConfirm={(paths) => { if (pickerMode === 'caseDir') setField('caseParentDir', paths[0] || ''); if (pickerMode === 'saveDir') setField('saveTargetDir', paths[0] || ''); setPickerMode(null); }} onClose={() => setPickerMode(null)} />
    </div>
  );
};
