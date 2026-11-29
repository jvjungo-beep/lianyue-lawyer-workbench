import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  FileText,
  Gavel,
  Loader2,
  ShieldCheck,
  X
} from 'lucide-react';
import type {
  CaseBusinessCategory,
  CaseProfile,
  KinglexPrepareResult,
  KinglexSessionStatus,
  LawyerProfile,
  RetainerGenerateResult
} from '@litigation/shared';
import { api } from '../api';
import { FolderPickerDialog } from './FolderPickerDialog';

interface CaseIntakeWizardProps {
  open: boolean;
  onClose: () => void;
  onCaseCreated: (caseId: string) => void | Promise<void>;
  onNotify: (message: string) => void;
  /** 默认存储目录（来自运行时设置），用于展示与选目录初值 */
  defaultStorageRoot?: string;
}

interface CreatedCase {
  caseId: string;
  profile: CaseProfile;
  rootPath: string;
}

const BUSINESS_OPTIONS: Array<{ value: CaseBusinessCategory; label: string }> = [
  { value: 'civil', label: '民事 / 商事诉讼' },
  { value: 'criminal', label: '刑事辩护' },
  { value: 'retainer', label: '常年法律顾问' },
  { value: 'non_litigation', label: '专项非诉' }
];

const STEPS = ['① 建立案件', '② 一键生成委托手续', '③ 金助理立案'];

const inputCls = 'w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-xs';
const labelCls = 'text-[11px] font-medium text-slate-600';

function parseFeeAmount(feeDesc: string): number | null {
  const wan = feeDesc.match(/([\d.]+)\s*万/);
  if (wan) return Math.round(parseFloat(wan[1]) * 10000);
  const yuan = feeDesc.match(/([\d.]+)\s*元/);
  if (yuan) return Math.round(parseFloat(yuan[1]));
  const plain = feeDesc.match(/^[\d.]+$/);
  if (plain) return Math.round(parseFloat(plain[0]));
  return null;
}

/** 三步立案向导：建立案件（含目录骨架）→ 勾选律师一键生成委托手续 → 金助理立案 */
export const CaseIntakeWizard: React.FC<CaseIntakeWizardProps> = ({ open, onClose, onCaseCreated, onNotify, defaultStorageRoot }) => {
  const [step, setStep] = useState(1);
  const [busy, setBusy] = useState(false);

  // 步骤①：建立案件
  const [caseName, setCaseName] = useState('');
  const [businessCategory, setBusinessCategory] = useState<CaseBusinessCategory>('civil');
  const [caseNumber, setCaseNumber] = useState('');
  const [court, setCourt] = useState('');
  const [causeOfAction, setCauseOfAction] = useState('');
  const [stage, setStage] = useState('一审');
  const [attorney, setAttorney] = useState('');
  const [ourPosition, setOurPosition] = useState<'plaintiff' | 'defendant' | 'third_party'>('plaintiff');
  const [ourPartyName, setOurPartyName] = useState('');
  const [oppPartyName, setOppPartyName] = useState('');
  const [created, setCreated] = useState<CreatedCase | null>(null);

  // 步骤②：委托手续
  const [lawyers, setLawyers] = useState<LawyerProfile[]>([]);
  const [selectedLawyerIds, setSelectedLawyerIds] = useState<string[]>([]);
  const [plaintiff, setPlaintiff] = useState('');
  const [defendant, setDefendant] = useState('');
  const [crime, setCrime] = useState('');
  const [feeDesc, setFeeDesc] = useState('');
  const [feeType, setFeeType] = useState<'fixed' | 'semi-risk'>('fixed');
  const [partyType, setPartyType] = useState<'individual' | 'organization'>('individual');
  const [upfrontFee, setUpfrontFee] = useState('');
  const [riskRate, setRiskRate] = useState('');
  const [counselStart, setCounselStart] = useState('');
  const [counselEnd, setCounselEnd] = useState('');
  const [counselTerm, setCounselTerm] = useState('壹年');
  const [genResult, setGenResult] = useState<RetainerGenerateResult | null>(null);

  // 步骤③：金助理
  const [session, setSession] = useState<KinglexSessionStatus | null>(null);
  const [prep, setPrep] = useState<KinglexPrepareResult | null>(null);
  const [conflictResult, setConflictResult] = useState<string>('');
  const [dupTotal, setDupTotal] = useState<number | null>(null);
  const [approved, setApproved] = useState(false);
  const [recordStepSel, setRecordStepSel] = useState<'save_case' | 'submit_case' | 'verify'>('save_case');
  const [recordId, setRecordId] = useState('');
  const [recordStatus, setRecordStatus] = useState('saved');
  const [recordNote, setRecordNote] = useState('');
  const [ledgerStatus, setLedgerStatus] = useState('');
  const [caseParentDir, setCaseParentDir] = useState<string>('');
  const [saveTargetDir, setSaveTargetDir] = useState<string>('');
  const [pickerMode, setPickerMode] = useState<null | 'caseDir' | 'saveDir'>(null);

  // 步骤③ 确认表单（对应台账校验字段，全部由人工核对后填写）
  const [team, setTeam] = useState('');
  const [acceptDate, setAcceptDate] = useState(new Date().toISOString().slice(0, 10));
  const [categoryPath, setCategoryPath] = useState('');
  const [scopeStages, setScopeStages] = useState('');
  const [flagForeign, setFlagForeign] = useState(false);
  const [flagPublicInterest, setFlagPublicInterest] = useState(false);
  const [flagLegalAid, setFlagLegalAid] = useState(false);
  const [businessSupervisor, setBusinessSupervisor] = useState('');
  const [sourceOriginator, setSourceOriginator] = useState('');
  const [allocationReview, setAllocationReview] = useState('');
  const [subjectAmount, setSubjectAmount] = useState('');
  const [paymentMethod, setPaymentMethod] = useState<'one_time' | 'installments'>('one_time');
  const [receivableCondition, setReceivableCondition] = useState('按委托合同约定');
  const [conflictEvidence, setConflictEvidence] = useState('');
  const [conflictCleared, setConflictCleared] = useState(false);
  const [duplicateEvidence, setDuplicateEvidence] = useState('');
  const [duplicateCleared, setDuplicateCleared] = useState(false);
  const [clientMatch, setClientMatch] = useState<'matched' | 'created_and_verified'>('matched');
  const [clientReference, setClientReference] = useState('');
  const [groupConfirmed, setGroupConfirmed] = useState(false);
  const [formReviewed, setFormReviewed] = useState(false);

  const generationCaseType: 'civil' | 'criminal' | 'legal_counsel' | null =
    businessCategory === 'civil' ? 'civil'
      : businessCategory === 'criminal' ? 'criminal'
        : businessCategory === 'retainer' ? 'legal_counsel'
          : null;

  const resetAll = useCallback(() => {
    setStep(1); setBusy(false);
    setCaseName(''); setBusinessCategory('civil'); setCaseNumber(''); setCourt('');
    setCauseOfAction(''); setStage('一审'); setAttorney(''); setOurPosition('plaintiff');
    setOurPartyName(''); setOppPartyName('');
    setCreated(null); setLawyers([]); setSelectedLawyerIds([]);
    setPlaintiff(''); setDefendant(''); setCrime(''); setFeeDesc(''); setFeeType('fixed');
    setPartyType('individual'); setUpfrontFee(''); setRiskRate('');
    setCounselStart(''); setCounselEnd(''); setCounselTerm('壹年');
    setGenResult(null); setSession(null); setPrep(null);
    setConflictResult(''); setDupTotal(null); setApproved(false);
    setRecordStepSel('save_case'); setRecordId(''); setRecordStatus('saved'); setRecordNote('');
    setLedgerStatus('');
    setCaseParentDir(''); setSaveTargetDir(''); setPickerMode(null);
    setTeam(''); setAcceptDate(new Date().toISOString().slice(0, 10)); setCategoryPath('');
    setScopeStages(''); setFlagForeign(false); setFlagPublicInterest(false); setFlagLegalAid(false);
    setBusinessSupervisor(''); setSourceOriginator(''); setAllocationReview('');
    setSubjectAmount(''); setPaymentMethod('one_time'); setReceivableCondition('按委托合同约定');
    setConflictEvidence(''); setConflictCleared(false);
    setDuplicateEvidence(''); setDuplicateCleared(false);
    setClientMatch('matched'); setClientReference('');
    setGroupConfirmed(false); setFormReviewed(false);
  }, []);

  useEffect(() => {
    if (open) resetAll();
  }, [open, resetAll]);

  useEffect(() => {
    if (!open || step < 2) return;
    api.listLawyers().then((list) => {
      setLawyers(list);
      const def = list.filter((l) => l.isDefault).map((l) => l.id);
      setSelectedLawyerIds((prev) => (prev.length ? prev : def.slice(0, 1)));
    }).catch(() => { /* 名册加载失败不阻塞 */ });
  }, [open, step]);

  const handleCreateCase = async () => {
    if (!caseName.trim()) { onNotify('请填写案件名称'); return; }
    setBusy(true);
    try {
      const res = await api.createCase({
        caseName: caseName.trim(),
        caseNumber: caseNumber.trim(),
        court: court.trim(),
        causeOfAction: causeOfAction.trim(),
        stage: stage.trim(),
        attorney: attorney.trim(),
        businessCategory,
        ourPosition,
        parentDir: caseParentDir.trim() || undefined,
        ourParties: ourPartyName.trim() ? [{ name: ourPartyName.trim(), aliases: [] }] : [],
        opponentParties: oppPartyName.trim() ? [{ name: oppPartyName.trim(), aliases: [] }] : []
      });
      const createdCase: CreatedCase = { caseId: res.profile.caseId, profile: res.profile, rootPath: res.rootPath };
      setCreated(createdCase);
      setPlaintiff(res.profile.ourParties[0]?.name || res.profile.caseName);
      setDefendant(res.profile.opponentParties[0]?.name || '');
      await onCaseCreated(res.profile.caseId);
      onNotify('案件已建立，6 大标准目录已初始化');
      setStep(2);
    } catch (err) {
      onNotify(`建立案件失败：${err instanceof Error ? err.message : String(err)}`);
    } finally { setBusy(false); }
  };

  const toggleLawyer = (id: string) => {
    setSelectedLawyerIds((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      if (prev.length >= 2) { onNotify('模板最多支持两名律师，先取消一名再勾选'); return prev; }
      return [...prev, id];
    });
  };

  const handleGenerate = async () => {
    if (!created) return;
    if (!selectedLawyerIds.length) { onNotify('请先勾选承办律师（设置 → 委托手续档案中维护名册）'); return; }
    if (!plaintiff.trim()) { onNotify('委托方不能为空'); return; }
    if (generationCaseType !== 'legal_counsel' && !feeDesc.trim()) { onNotify('请填写律师费'); return; }
    if (generationCaseType === 'legal_counsel' && (!counselStart || !counselEnd)) { onNotify('请填写顾问服务起止日期'); return; }
    setBusy(true);
    try {
      const result = await api.generateRetainerDocuments(created.caseId, {
        lawyerIds: selectedLawyerIds,
        targetDir: saveTargetDir.trim() || undefined,
        caseType: generationCaseType!,
        partyType: generationCaseType === 'civil' ? partyType : undefined,
        feeType: generationCaseType === 'civil' ? feeType : undefined,
        upfrontFee: feeType === 'semi-risk' ? upfrontFee : undefined,
        riskRate: feeType === 'semi-risk' ? riskRate : undefined,
        plaintiff: plaintiff.trim(),
        defendant: defendant.trim(),
        crime: crime.trim() || undefined,
        cause: created.profile.causeOfAction || undefined,
        feeDesc: generationCaseType === 'legal_counsel' ? feeDesc.trim() : feeDesc.trim(),
        stage: created.profile.stage || '一审',
        court: created.profile.court || undefined,
        counselStartDate: generationCaseType === 'legal_counsel' ? counselStart : undefined,
        counselEndDate: generationCaseType === 'legal_counsel' ? counselEnd : undefined,
        counselTerm: generationCaseType === 'legal_counsel' ? counselTerm : undefined
      });
      setGenResult(result);
      onNotify(result.success ? `委托手续已生成，保存位置：${result.batchDirRelPath}` : '生成未成功，请查看错误');
    } catch (err) {
      onNotify(`生成失败：${err instanceof Error ? err.message : String(err)}`);
    } finally { setBusy(false); }
  };

  const openKinglex = async () => {
    setBusy(true);
    try {
      const status = await api.kinglexOpenSession();
      setSession(status);
      onNotify(status.loggedIn ? `金助理会话有效：${status.empName || ''}` : '托管浏览器已打开，请在窗口中登录金助理');
    } catch (err) {
      onNotify(`打开会话失败：${err instanceof Error ? err.message : String(err)}`);
    } finally { setBusy(false); }
  };

  const refreshSession = async () => {
    try { setSession(await api.kinglexSessionStatus()); } catch { /* ignore */ }
  };

  const allParties = (): string[] => {
    if (!prep) return [];
    const clients = ((prep.preparation?.clients as Array<{ name?: string }> | undefined) || []).map((c) => (c.name || '').trim());
    const opponents = ((prep.preparation?.opponents as Array<{ name?: string }> | undefined) || []).map((o) => (o.name || '').trim());
    return [...clients, ...opponents].filter(Boolean);
  };

  const handlePrepare = async () => {
    if (!created) return;
    setBusy(true);
    try {
      await refreshSession();
      const result = await api.kinglexPrepareFiling({
        caseId: created.caseId,
        overrides: {
          applicant: created.profile.attorney || session?.empName || '',
          lead_lawyer: lawyers.find((l) => l.id === selectedLawyerIds[0])?.name || created.profile.attorney || '',
          case_title: created.profile.caseName,
          team,
          accept_date: acceptDate,
          stage: created.profile.stage || stage,
          position: created.profile.ourPosition === 'plaintiff' ? '原告' : created.profile.ourPosition === 'defendant' ? '被告' : '第三人',
          scope_stages: (scopeStages || created.profile.stage || '一审').split(/[,，、]/).map((s) => s.trim()).filter(Boolean),
          category_path: categoryPath.split(/[/／、]/).map((s) => s.trim()).filter(Boolean),
          engagement_basis: generationCaseType === 'criminal' ? '刑事辩护委托合同' : generationCaseType === 'legal_counsel' ? '常年法律顾问服务合同' : '委托代理合同',
          other_roles: {
            lead_acquirer: created.profile.attorney || '',
            business_supervisor: businessSupervisor,
            source_originator: sourceOriginator
          },
          allocation_review: allocationReview,
          subject_amount: subjectAmount.trim() ? Number(subjectAmount) : null,
          subject_amount_reason: subjectAmount.trim() ? '' : '标的额待核对，由承办人在正式表单确认',
          case_flags: {
            foreign: flagForeign,
            public_interest: flagPublicInterest,
            legal_aid: flagLegalAid,
            legal_aid_disabled_evidence: ''
          },
          fee: {
            mode: feeType === 'semi-risk' ? 'risk' : 'fixed',
            amount: generationCaseType === 'legal_counsel' ? parseFeeAmount(feeDesc) : parseFeeAmount(feeDesc),
            risk_percent: feeType === 'semi-risk' ? parseFloat(riskRate.replace('%', '')) || null : null,
            unit: '',
            terms: feeType === 'semi-risk' ? `前期${upfrontFee}，回款${riskRate}` : '',
            payment_method: feeType === 'semi-risk' ? '' : paymentMethod,
            receivables: feeType === 'fixed' || generationCaseType === 'legal_counsel'
              ? [{ category: '委托合同款', name: '律师费', amount: parseFeeAmount(feeDesc), expected_date: '', condition: receivableCondition }]
              : [],
            plan_difference_reason: ''
          }
        }
      });
      if (result.ok) {
        setPrep(result);
        setApproved(false);
        setCategoryPath((prev) => prev || (generationCaseType === 'civil' ? `民事/合同纠纷/${created.profile.causeOfAction || ''}` : ''));
        onNotify('立案准备单已生成，请逐项完成确认卡与真实核对');
      } else {
        onNotify(result.message || '准备单生成失败');
      }
    } catch (err) {
      onNotify(`准备单失败：${err instanceof Error ? err.message : String(err)}`);
    } finally { setBusy(false); }
  };

  const runConflict = async () => {
    if (!created || !prep) return;
    setBusy(true);
    try {
      const result = await api.kinglexConflictCheck(allParties());
      setConflictResult(result.resultText || result.message || '未取到检索结果，请在托管浏览器中确认');
      onNotify(result.ok ? '利益冲突检索已执行，请人工核对结果后勾选确认' : (result.message || '检索失败'));
    } catch (err) {
      onNotify(`冲突检索失败：${err instanceof Error ? err.message : String(err)}`);
    } finally { setBusy(false); }
  };

  const runDuplicate = async () => {
    if (!created) return;
    setBusy(true);
    try {
      const result = await api.kinglexDuplicateCheck(created.profile.caseName);
      setDupTotal(result.total ?? null);
      onNotify(result.ok ? `重复项目核对完成：命中 ${result.total ?? 0} 条，请人工核对后勾选确认` : (result.message || '核对失败'));
    } catch (err) {
      onNotify(`重复核对失败：${err instanceof Error ? err.message : String(err)}`);
    } finally { setBusy(false); }
  };

  const buildFinalOverrides = (): Record<string, unknown> | null => {
    if (!prep) return null;
    const parties = allParties();
    const dateNow = new Date().toISOString().slice(0, 10);
    const confirmer = session?.empName || created?.profile.attorney || '';
    const clientList = ((prep.preparation?.clients as Array<{ name?: string }> | undefined) || []).map((c) => ({
      name: c.name,
      match_status: clientMatch,
      reference: clientReference || '已按金助理客户档案核对'
    }));
    const opponentList = ((prep.preparation?.opponents as Array<{ name?: string }> | undefined) || []).map((o) => ({
      name: o.name,
      match_status: clientMatch,
      reference: clientReference || '已按金助理客户档案核对'
    }));
    return {
      team,
      accept_date: acceptDate,
      category_path: categoryPath.split(/[/／、]/).map((s) => s.trim()).filter(Boolean),
      scope_stages: (scopeStages || created?.profile.stage || '一审').split(/[,，、]/).map((s) => s.trim()).filter(Boolean),
      clients: clientList,
      opponents: opponentList,
      conflict: {
        status: conflictCleared ? 'cleared' : 'unresolved',
        checked_parties: parties,
        reviewer: conflictCleared ? confirmer : '',
        evidence: conflictEvidence || (conflictCleared ? '检索结果经承办人核对' : ''),
        checked_at: conflictCleared ? dateNow : ''
      },
      duplicate: {
        status: duplicateCleared ? 'checked_clear' : 'unresolved',
        evidence: duplicateEvidence || (duplicateCleared ? `综合查询命中 ${dupTotal ?? 0} 条，经承办人核对非重复项目` : ''),
        existing_project_id: ''
      },
      group_case: {
        status: groupConfirmed ? 'confirmed_not_group_case' : 'unresolved',
        confirmed_by: groupConfirmed ? confirmer : '',
        confirmed_at: groupConfirmed ? dateNow : '',
        basis: groupConfirmed ? '承办人本人在工作台明确确认' : ''
      },
      form_review: {
        status: formReviewed ? 'initial_reviewed' : 'unresolved',
        source: formReviewed ? 'product_ui' : '',
        checked_at: formReviewed ? dateNow : '',
        items: []
      },
      approval_route: { status: 'confirm_after_save', summary: '', source: '' }
    };
  };

  const handleFinalPrepareAndApprove = async () => {
    if (!created || !prep) return;
    if (!groupConfirmed) { onNotify('群体性案件声明必须由承办人本人勾选确认'); return; }
    if (!conflictCleared) { onNotify('利益冲突检索须真实执行并核对后再确认'); return; }
    if (!duplicateCleared) { onNotify('重复项目核对完成后请勾选确认'); return; }
    if (!formReviewed) { onNotify('请在金助理真实表单核对必填项后勾选「已核对正式表单」'); return; }
    const overrides = buildFinalOverrides();
    setBusy(true);
    try {
      const finalPrep = await api.kinglexPrepareFiling({ caseId: created.caseId, overrides: overrides ?? undefined });
      if (!finalPrep.ok) { onNotify(finalPrep.message || '重新生成准备单失败'); return; }
      setPrep(finalPrep);
      if ((finalPrep.gates || []).length > 0) {
        onNotify(`仍有 ${(finalPrep.gates || []).length} 项待解决：${(finalPrep.gates || [])[0]?.label || ''}…`);
        return;
      }
      await api.kinglexApproveFiling(finalPrep.runDir!, finalPrep.fingerprint!);
      setApproved(true);
      onNotify('准备单已批准。请在托管浏览器中按准备单保存项目并发起正式立案申请');
    } catch (err) {
      onNotify(`批准失败：${err instanceof Error ? err.message : String(err)}`);
    } finally { setBusy(false); }
  };

  const handleRecord = async () => {
    if (!prep?.runDir || !recordId.trim()) { onNotify('请填写金助理回执编号（项目编号或流程编号）'); return; }
    setBusy(true);
    try {
      if (recordStepSel === 'submit_case') {
        // 专线纪律：正式申请立案前必须登记最终表单核验与真实审批链
        await api.kinglexConfirmFinalForm(prep.runDir, prep.fingerprint!, recordNote.trim() || '已在金助理真实表单核对必填项与人工声明');
        await api.kinglexConfirmRoute(prep.runDir, prep.fingerprint!, recordNote.trim() || '已核对保存后显示的真实审批链');
      }
      if (recordStepSel !== 'verify') await api.kinglexBeginStep(prep.runDir, recordStepSel);
      const result = await api.kinglexRecordStep({
        runDir: prep.runDir,
        step: recordStepSel,
        id: recordId.trim(),
        status: recordStatus,
        evidence: recordNote.trim() || undefined,
        source: 'product_ui'
      });
      setLedgerStatus(`状态=${result.status}；下一步=${result.nextStep}`);
      onNotify('回执已登记本地台账');
    } catch (err) {
      onNotify(`登记失败：${err instanceof Error ? err.message : String(err)}`);
    } finally { setBusy(false); }
  };

  if (!open) return null;

  return (
    <div className="modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="flex h-[86vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xl">
        <div className="flex shrink-0 items-center justify-between border-b border-slate-100 px-4 py-3">
          <div>
            <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-900"><Gavel className="h-4 w-4 text-[#a61e3c]" />立案向导</h3>
            <p className="mt-0.5 text-[11px] text-slate-500">{STEPS.join('　→　')}</p>
          </div>
          <button type="button" onClick={onClose} className="cursor-pointer p-1 text-slate-400 hover:text-slate-700"><X className="h-4 w-4" /></button>
        </div>

        <div className="flex items-center gap-2 border-b border-slate-100 bg-slate-50/60 px-4 py-2">
          {STEPS.map((label, index) => (
            <span key={label} className={`rounded-full px-2.5 py-1 text-[11px] font-medium ${step === index + 1 ? 'bg-[#a61e3c] text-white' : step > index + 1 ? 'bg-[#f7e8eb] text-[#a61e3c]' : 'bg-slate-100 text-slate-400'}`}>
              {step > index + 1 ? '✓ ' : ''}{label}
            </span>
          ))}
        </div>

        <div className="thin-scroll flex-1 space-y-4 overflow-y-auto p-5 text-xs">
          {step === 1 && (
            <>
              <div className="grid grid-cols-2 gap-3">
                <label className={labelCls}>案件名称 *
                  <input value={caseName} onChange={(e) => setCaseName(e.target.value)} placeholder="如：张三诉李四公司买卖合同纠纷" className={`mt-1 ${inputCls}`} />
                </label>
                <label className={labelCls}>业务类别 *
                  <select value={businessCategory} onChange={(e) => setBusinessCategory(e.target.value as CaseBusinessCategory)} className={`select-control mt-1 ${inputCls}`}>
                    {BUSINESS_OPTIONS.map((opt) => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
                  </select>
                </label>
                <label className={labelCls}>案号（可后补）
                  <input value={caseNumber} onChange={(e) => setCaseNumber(e.target.value)} placeholder="（2026）粤0304民初XXXX号" className={`mt-1 ${inputCls}`} />
                </label>
                <label className={labelCls}>管辖法院 / 受理机关
                  <input value={court} onChange={(e) => setCourt(e.target.value)} placeholder="深圳市福田区人民法院" className={`mt-1 ${inputCls}`} />
                </label>
                <label className={labelCls}>案由
                  <input value={causeOfAction} onChange={(e) => setCauseOfAction(e.target.value)} placeholder="买卖合同纠纷" className={`mt-1 ${inputCls}`} />
                </label>
                <label className={labelCls}>当前阶段
                  <input value={stage} onChange={(e) => setStage(e.target.value)} className={`mt-1 ${inputCls}`} />
                </label>
                <label className={labelCls}>承办律师
                  <input value={attorney} onChange={(e) => setAttorney(e.target.value)} className={`mt-1 ${inputCls}`} />
                </label>
                <label className={labelCls}>我方诉讼地位
                  <select value={ourPosition} onChange={(e) => setOurPosition(e.target.value as 'plaintiff' | 'defendant' | 'third_party')} className={`select-control mt-1 ${inputCls}`}>
                    <option value="plaintiff">原告 / 申请人方</option>
                    <option value="defendant">被告 / 被申请人方</option>
                    <option value="third_party">第三人</option>
                  </select>
                </label>
                <label className={labelCls}>委托方（我方当事人）
                  <input value={ourPartyName} onChange={(e) => setOurPartyName(e.target.value)} placeholder="与案件名称一致的主体" className={`mt-1 ${inputCls}`} />
                </label>
                <label className={labelCls}>对方当事人
                  <input value={oppPartyName} onChange={(e) => setOppPartyName(e.target.value)} className={`mt-1 ${inputCls}`} />
                </label>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50/60 p-3">
                <div className={labelCls}>案件文件夹位置（跟不同律师合作可放不同坚果云同步文件夹）</div>
                <div className="mt-1.5 flex items-center gap-2">
                  <span className="min-w-0 flex-1 truncate rounded-md border border-slate-200 bg-white px-2 py-1.5 text-[11px] text-slate-600">
                    {caseParentDir || `${defaultStorageRoot || '默认存储目录'}（默认）`}
                  </span>
                  <button type="button" onClick={() => setPickerMode('caseDir')} className="shrink-0 rounded-md border border-[#e7c9d2] bg-white px-3 py-1.5 text-[11px] font-medium text-[#a61e3c] cursor-pointer hover:bg-[#fdf5f7]">
                    选择文件夹…
                  </button>
                </div>
              </div>
              <button type="button" disabled={busy} onClick={() => void handleCreateCase()} className="brand-primary flex items-center gap-2 rounded-md px-4 py-2 text-xs font-medium text-white cursor-pointer disabled:opacity-50">
                {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FileText className="h-3.5 w-3.5" />}
                建立案件并初始化目录 →
              </button>
            </>
          )}

          {step === 2 && created && (
            <>
              <div className="rounded-lg border border-slate-200 bg-slate-50/60 p-3">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-slate-800">勾选承办律师（顺序即律师1、律师2）</span>
                  <span className="text-[11px] text-slate-400">在 设置 → 委托手续档案 中维护名册</span>
                </div>
                <div className="mt-2 flex flex-wrap gap-2">
                  {lawyers.length === 0 && <span className="text-[11px] text-amber-600">名册为空，请先到设置中添加律师</span>}
                  {lawyers.map((lawyer) => (
                    <label key={lawyer.id} className={`flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-[11px] cursor-pointer ${selectedLawyerIds.includes(lawyer.id) ? 'border-[#a61e3c] bg-[#f9edf0] text-[#9f1e3a]' : 'border-slate-200 bg-white text-slate-600'}`}>
                      <input type="checkbox" checked={selectedLawyerIds.includes(lawyer.id)} onChange={() => toggleLawyer(lawyer.id)} />
                      {lawyer.name}·{lawyer.title}
                    </label>
                  ))}
                </div>
              </div>

              {businessCategory === 'non_litigation' && (
                <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-[11px] text-amber-700">专项非诉暂无委托手续模板，本步骤可跳过，直接进入步骤③。</div>
              )}

              {generationCaseType && (
                <div className="grid grid-cols-2 gap-3">
                  <label className={labelCls}>委托方（签约方）*
                    <input value={plaintiff} onChange={(e) => setPlaintiff(e.target.value)} className={`mt-1 ${inputCls}`} />
                  </label>
                  {generationCaseType === 'civil' && (
                    <label className={labelCls}>对方当事人
                      <input value={defendant} onChange={(e) => setDefendant(e.target.value)} className={`mt-1 ${inputCls}`} />
                    </label>
                  )}
                  {generationCaseType === 'criminal' && (
                    <>
                      <label className={labelCls}>犯罪嫌疑人 / 被告人
                        <input value={defendant} onChange={(e) => setDefendant(e.target.value)} className={`mt-1 ${inputCls}`} />
                      </label>
                      <label className={labelCls}>罪名
                        <input value={crime} onChange={(e) => setCrime(e.target.value)} placeholder="如：集资诈骗（自动补“罪”）" className={`mt-1 ${inputCls}`} />
                      </label>
                    </>
                  )}
                  {generationCaseType === 'civil' && (
                    <>
                      <label className={labelCls}>主体类型
                        <select value={partyType} onChange={(e) => setPartyType(e.target.value as 'individual' | 'organization')} className={`select-control mt-1 ${inputCls}`}>
                          <option value="individual">个人</option>
                          <option value="organization">公司 / 组织</option>
                        </select>
                      </label>
                      <label className={labelCls}>收费类型
                        <select value={feeType} onChange={(e) => setFeeType(e.target.value as 'fixed' | 'semi-risk')} className={`select-control mt-1 ${inputCls}`}>
                          <option value="fixed">固定收费</option>
                          <option value="semi-risk">半风险收费</option>
                        </select>
                      </label>
                    </>
                  )}
                  {generationCaseType === 'legal_counsel' && (
                    <>
                      <label className={labelCls}>顾问服务开始日 *
                        <input type="date" value={counselStart} onChange={(e) => setCounselStart(e.target.value)} className={`mt-1 ${inputCls}`} />
                      </label>
                      <label className={labelCls}>顾问服务结束日 *
                        <input type="date" value={counselEnd} onChange={(e) => setCounselEnd(e.target.value)} className={`mt-1 ${inputCls}`} />
                      </label>
                      <label className={labelCls}>顾问期限文字
                        <input value={counselTerm} onChange={(e) => setCounselTerm(e.target.value)} className={`mt-1 ${inputCls}`} />
                      </label>
                    </>
                  )}
                  <label className={labelCls}>{generationCaseType === 'legal_counsel' ? '年度顾问费 *' : '律师费 *'}
                    <input value={feeDesc} onChange={(e) => setFeeDesc(e.target.value)} placeholder={generationCaseType === 'legal_counsel' ? '如：30000元' : '如：8万元 / 前期3万元加回款5%'} className={`mt-1 ${inputCls}`} />
                  </label>
                  {generationCaseType === 'civil' && feeType === 'semi-risk' && (
                    <>
                      <label className={labelCls}>前期费用 *
                        <input value={upfrontFee} onChange={(e) => setUpfrontFee(e.target.value)} placeholder="如：3万元" className={`mt-1 ${inputCls}`} />
                      </label>
                      <label className={labelCls}>风险比例 *
                        <input value={riskRate} onChange={(e) => setRiskRate(e.target.value)} placeholder="如：5%" className={`mt-1 ${inputCls}`} />
                      </label>
                    </>
                  )}
                </div>
              )}

              {generationCaseType && (
                <>
                  <div className="rounded-lg border border-slate-200 bg-slate-50/60 p-3">
                    <div className={labelCls}>委托手续保存位置（默认进本案骨架「01_委托合同与授权委托书」，可换成任意文件夹）</div>
                    <div className="mt-1.5 flex items-center gap-2">
                      <span className="min-w-0 flex-1 truncate rounded-md border border-slate-200 bg-white px-2 py-1.5 text-[11px] text-slate-600">
                        {saveTargetDir || '本案 01_基础信息与代理手续/01_委托合同与授权委托书（默认）'}
                      </span>
                      <button type="button" onClick={() => setPickerMode('saveDir')} className="shrink-0 rounded-md border border-[#e7c9d2] bg-white px-3 py-1.5 text-[11px] font-medium text-[#a61e3c] cursor-pointer hover:bg-[#fdf5f7]">
                        选择其他文件夹…
                      </button>
                      {saveTargetDir && (
                        <button type="button" onClick={() => setSaveTargetDir('')} className="shrink-0 rounded-md border border-slate-200 bg-white px-2 py-1.5 text-[11px] text-slate-500 cursor-pointer hover:bg-slate-50">
                          恢复默认
                        </button>
                      )}
                    </div>
                  </div>
                  <button type="button" disabled={busy} onClick={() => void handleGenerate()} className="brand-primary flex items-center gap-2 rounded-md px-4 py-2 text-xs font-medium text-white cursor-pointer disabled:opacity-50">
                    {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FileText className="h-3.5 w-3.5" />}
                    一键生成委托手续（按勾选律师）
                  </button>
                </>
              )}

              {genResult && (
                <div className={`rounded-lg border p-3 ${genResult.success ? 'border-emerald-200 bg-emerald-50/60' : 'border-red-200 bg-red-50/60'}`}>
                  <div className="flex items-center gap-1.5 font-semibold text-slate-800">
                    <CheckCircle2 className={`h-4 w-4 ${genResult.success ? 'text-emerald-500' : 'text-red-400'}`} />
                    {genResult.success ? `已生成 ${genResult.files.length} 份文书，保存位置：${genResult.batchDirRelPath}` : '生成未成功'}
                  </div>
                  {genResult.success && (
                    <ul className="mt-2 space-y-1 text-[11px] text-slate-600">
                      {genResult.files.map((file) => (
                        <li key={file.fileName}>· {file.fileName}（{file.role}）</li>
                      ))}
                    </ul>
                  )}
                  {genResult.pendingItems.length > 0 && (
                    <div className="mt-2 rounded border border-amber-200 bg-amber-50 p-2 text-[11px] text-amber-700">
                      <div className="font-medium">签署前需补充：</div>
                      <ul className="mt-1 space-y-0.5">{genResult.pendingItems.map((item) => <li key={item}>· {item}</li>)}</ul>
                    </div>
                  )}
                  {genResult.errors.length > 0 && (
                    <div className="mt-2 text-[11px] text-red-600">{genResult.errors.join('；')}</div>
                  )}
                  {genResult.success && (
                    <button type="button" onClick={() => setStep(3)} className="mt-3 rounded-md border border-[#e7c9d2] bg-white px-3 py-1.5 text-[11px] font-medium text-[#a61e3c] cursor-pointer hover:bg-[#fdf5f7]">
                      下一步：金助理立案 →
                    </button>
                  )}
                </div>
              )}
            </>
          )}

          {step === 3 && created && (
            <>
              <div className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 bg-slate-50/60 p-3">
                <span className="text-[11px] text-slate-600">
                  金助理会话：{session ? (session.loggedIn ? `已登录（${session.empName || ''}）` : '浏览器已打开，待登录') : '未打开'}
                </span>
                <button type="button" disabled={busy} onClick={() => void openKinglex()} className="rounded-md border border-[#e7c9d2] bg-white px-3 py-1.5 text-[11px] font-medium text-[#a61e3c] cursor-pointer hover:bg-[#fdf5f7]">打开 / 检查会话</button>
                <button type="button" disabled={busy} onClick={() => void handlePrepare()} className="brand-primary rounded-md px-3 py-1.5 text-[11px] font-medium text-white cursor-pointer disabled:opacity-50">{prep ? '重新生成准备单（基础信息）' : '生成立案准备单'}</button>
              </div>

              {prep?.ok && (
                <>
                  <div className="rounded-lg border border-slate-200 p-3">
                    <div className="font-semibold text-slate-800">准备单基础信息（对照金助理真实表单核对）</div>
                    <div className="mt-2 grid grid-cols-2 gap-2">
                      <label className={labelCls}>所属团队
                        <input value={team} onChange={(e) => setTeam(e.target.value)} placeholder="金助理团队名称" className={`mt-1 ${inputCls}`} />
                      </label>
                      <label className={labelCls}>受理登记日期
                        <input type="date" value={acceptDate} onChange={(e) => setAcceptDate(e.target.value)} className={`mt-1 ${inputCls}`} />
                      </label>
                      <label className={labelCls}>类别路径（/ 分隔）
                        <input value={categoryPath} onChange={(e) => setCategoryPath(e.target.value)} placeholder="民事/合同纠纷/买卖合同纠纷" className={`mt-1 ${inputCls}`} />
                      </label>
                      <label className={labelCls}>代理审级范围（顿号分隔）
                        <input value={scopeStages} onChange={(e) => setScopeStages(e.target.value)} placeholder="一审、二审" className={`mt-1 ${inputCls}`} />
                      </label>
                      <label className={labelCls}>业务主管
                        <input value={businessSupervisor} onChange={(e) => setBusinessSupervisor(e.target.value)} className={`mt-1 ${inputCls}`} />
                      </label>
                      <label className={labelCls}>案源开拓人
                        <input value={sourceOriginator} onChange={(e) => setSourceOriginator(e.target.value)} className={`mt-1 ${inputCls}`} />
                      </label>
                      <label className={labelCls}>标的额（元，可空）
                        <input value={subjectAmount} onChange={(e) => setSubjectAmount(e.target.value)} placeholder="确无金额请留空并注明原因" className={`mt-1 ${inputCls}`} />
                      </label>
                      <label className={labelCls}>付款方式（固定收费）
                        <select value={paymentMethod} onChange={(e) => setPaymentMethod(e.target.value as 'one_time' | 'installments')} className={`select-control mt-1 ${inputCls}`}>
                          <option value="one_time">一次性</option>
                          <option value="installments">分期</option>
                        </select>
                      </label>
                      <label className={labelCls}>应收款条件 / 预计时间
                        <input value={receivableCondition} onChange={(e) => setReceivableCondition(e.target.value)} className={`mt-1 ${inputCls}`} />
                      </label>
                      <label className={labelCls}>人员分配说明（无另行分配时填核对说明）
                        <input value={allocationReview} onChange={(e) => setAllocationReview(e.target.value)} placeholder="已按实际表单核对，主办=勾选律师" className={`mt-1 ${inputCls}`} />
                      </label>
                    </div>
                    <div className="mt-2 flex flex-wrap gap-4 text-[11px] text-slate-600">
                      <label className="flex items-center gap-1.5"><input type="checkbox" checked={flagForeign} onChange={(e) => setFlagForeign(e.target.checked)} />是否涉外</label>
                      <label className="flex items-center gap-1.5"><input type="checkbox" checked={flagPublicInterest} onChange={(e) => setFlagPublicInterest(e.target.checked)} />是否公益</label>
                      <label className="flex items-center gap-1.5"><input type="checkbox" checked={flagLegalAid} onChange={(e) => setFlagLegalAid(e.target.checked)} />是否法援</label>
                    </div>
                  </div>

                  <div className="rounded-lg border border-slate-200 p-3">
                    <div className="flex items-center gap-1.5 font-semibold text-slate-800"><ShieldCheck className="h-4 w-4 text-[#a61e3c]" />系统检查项（真实执行，不代检）</div>
                    <div className="mt-2 flex flex-wrap gap-2">
                      <button type="button" disabled={busy} onClick={() => void runConflict()} className="rounded border border-slate-300 bg-white px-2.5 py-1 text-[11px] text-slate-600 cursor-pointer hover:bg-slate-50">执行利益冲突检索</button>
                      <button type="button" disabled={busy} onClick={() => void runDuplicate()} className="rounded border border-slate-300 bg-white px-2.5 py-1 text-[11px] text-slate-600 cursor-pointer hover:bg-slate-50">重复项目核对</button>
                    </div>
                    {conflictResult && <pre className="mt-2 max-h-40 overflow-auto rounded bg-slate-50 p-2 text-[10px] whitespace-pre-wrap text-slate-600">{conflictResult}</pre>}
                    {dupTotal !== null && <div className="mt-1.5 text-[11px] text-slate-600">综合查询命中 {dupTotal} 条，同名项目请人工判断。</div>}
                    <div className="mt-2 space-y-2">
                      <label className="flex items-start gap-2 text-[11px] text-slate-700">
                        <input type="checkbox" checked={conflictCleared} onChange={(e) => setConflictCleared(e.target.checked)} className="mt-0.5" />
                        <span>利益冲突检索结果经本人核对：<b>无冲突</b>（发现冲突或疑似冲突时不得勾选，转风控处理）</span>
                      </label>
                      <label className={labelCls}>冲突核对结论备注
                        <input value={conflictEvidence} onChange={(e) => setConflictEvidence(e.target.value)} placeholder="如：检索无冲突记录（2026-11-29）" className={`mt-1 ${inputCls}`} />
                      </label>
                      <label className="flex items-start gap-2 text-[11px] text-slate-700">
                        <input type="checkbox" checked={duplicateCleared} onChange={(e) => setDuplicateCleared(e.target.checked)} className="mt-0.5" />
                        <span>重复项目已核对：确认非重复 / 明确续提草稿</span>
                      </label>
                      <label className={labelCls}>重复核对结论备注
                        <input value={duplicateEvidence} onChange={(e) => setDuplicateEvidence(e.target.value)} className={`mt-1 ${inputCls}`} />
                      </label>
                      <div className="grid grid-cols-2 gap-2">
                        <label className={labelCls}>委托人 / 对方档案匹配方式
                          <select value={clientMatch} onChange={(e) => setClientMatch(e.target.value as 'matched' | 'created_and_verified')} className={`select-control mt-1 ${inputCls}`}>
                            <option value="matched">匹配既有客户档案</option>
                            <option value="created_and_verified">正式新增并核对</option>
                          </select>
                        </label>
                        <label className={labelCls}>核对依据
                          <input value={clientReference} onChange={(e) => setClientReference(e.target.value)} placeholder="如：金助理客户档案已核对" className={`mt-1 ${inputCls}`} />
                        </label>
                      </div>
                    </div>
                  </div>

                  <div className="rounded-lg border border-slate-200 p-3">
                    <div className="flex items-center gap-1.5 font-semibold text-slate-800"><ShieldCheck className="h-4 w-4 text-[#a61e3c]" />本人声明与表单核对</div>
                    <div className="mt-2 space-y-2">
                      <label className="flex items-start gap-2 rounded border border-amber-200 bg-amber-50 p-2 text-[11px] text-amber-800 cursor-pointer">
                        <input type="checkbox" checked={groupConfirmed} onChange={(e) => setGroupConfirmed(e.target.checked)} className="mt-0.5" />
                        <span>本人确认：本案<b>不属于群体性案件</b>（属 / 疑似 / 未知必须转专项审查，不得勾选；此为承办人本人声明，不可代答）</span>
                      </label>
                      <label className="flex items-start gap-2 text-[11px] text-slate-700 cursor-pointer">
                        <input type="checkbox" checked={formReviewed} onChange={(e) => setFormReviewed(e.target.checked)} className="mt-0.5" />
                        <span>已在金助理真实表单核对当前全部必填项（保存项目后如出现新必填项，须回来重新确认）</span>
                      </label>
                    </div>
                  </div>

                  <div className="rounded-lg border border-slate-200 bg-slate-50/60 p-3 text-[11px] text-slate-600">
                    <div className="font-medium text-slate-700">台账待解决项（重新生成后应清零）</div>
                    <div className="mt-1 space-y-0.5">
                      {(prep.gates || []).length === 0 ? <div className="text-emerald-600">全部就绪，可批准。</div> : prep.gates.map((g) => <div key={g.id}>· {g.label}</div>)}
                    </div>
                  </div>

                  <button type="button" disabled={busy} onClick={() => void handleFinalPrepareAndApprove()} className="brand-primary rounded-md px-4 py-2 text-xs font-medium text-white cursor-pointer disabled:opacity-50">
                    合并确认 → 重新生成准备单并批准
                  </button>

                  {approved && (
                    <div className="rounded-lg border border-emerald-200 bg-emerald-50/60 p-3 text-[11px] text-slate-700">
                      <div className="font-medium text-emerald-700">准备单已批准。请在托管浏览器中按准备单办理：</div>
                      <ol className="mt-1 list-decimal space-y-0.5 pl-5">
                        <li>项目 → 合同阶段 → 业务项目：按准备单核对并「保存项目」（save_case）</li>
                        <li>保存后核对真实审批链 → 发起「正式申请立案」（submit_case）</li>
                        <li>回到此处登记回执编号，工作台写入台账并可回查</li>
                      </ol>
                      <div className="mt-3 grid grid-cols-2 gap-2">
                        <label>节点
                          <select value={recordStepSel} onChange={(e) => setRecordStepSel(e.target.value as 'save_case' | 'submit_case' | 'verify')} className={`select-control mt-1 ${inputCls}`}>
                            <option value="save_case">save_case（保存项目）</option>
                            <option value="submit_case">submit_case（申请立案）</option>
                            <option value="verify">verify（独立回查）</option>
                          </select>
                        </label>
                        <label>回执编号 / 状态
                          <div className="mt-1 flex gap-2">
                            <input value={recordId} onChange={(e) => setRecordId(e.target.value)} placeholder="项目编号或流程编号" className={inputCls} />
                            <input value={recordStatus} onChange={(e) => setRecordStatus(e.target.value)} placeholder="如 saved/pending/approved" className={inputCls} />
                          </div>
                        </label>
                      </div>
                      <label className="mt-2 block">核验依据 / 备注
                        <input value={recordNote} onChange={(e) => setRecordNote(e.target.value)} placeholder="如：页面显示流程编号 XXX，状态审批中" className={`mt-1 ${inputCls}`} />
                      </label>
                      <button type="button" disabled={busy} onClick={() => void handleRecord()} className="mt-2 rounded-md border border-emerald-300 bg-white px-3 py-1.5 font-medium text-emerald-700 cursor-pointer hover:bg-emerald-50">登记回执</button>
                      {ledgerStatus && <div className="mt-2 font-medium text-emerald-700">{ledgerStatus}</div>}
                    </div>
                  )}
                </>
              )}
            </>
          )}
        </div>

        <div className="flex shrink-0 items-center justify-between border-t border-slate-100 px-4 py-3 text-[11px] text-slate-400">
          <span>生成与提交全程本地台账留痕；金助理写操作仅在托管浏览器内由你确认执行。</span>
          <div className="space-x-2">
            {step > 1 && <button type="button" onClick={() => setStep(step - 1)} className="cursor-pointer rounded-md border border-slate-200 bg-white px-3 py-1.5 text-slate-600 hover:bg-slate-50">上一步</button>}
            <button type="button" onClick={onClose} className="cursor-pointer rounded-md border border-slate-200 bg-white px-3 py-1.5 text-slate-600 hover:bg-slate-50">关闭</button>
          </div>
        </div>
      </div>

      <FolderPickerDialog
        open={pickerMode !== null}
        mode="single"
        initialPath={pickerMode === 'caseDir' ? (caseParentDir || defaultStorageRoot || '') : (saveTargetDir || (created ? `${created.rootPath}/01_基础信息与代理手续/01_委托合同与授权委托书` : defaultStorageRoot || ''))}
        title={pickerMode === 'saveDir' ? '选择委托手续保存文件夹' : '选择案件文件夹位置'}
        subtitle={pickerMode === 'saveDir' ? '生成的委托手续将平铺保存到该文件夹' : '案件文件夹（含 6 大标准目录骨架）将创建在该位置下'}
        confirmLabel="选定为保存位置"
        onConfirm={(paths) => {
          const chosen = paths[0] || '';
          if (pickerMode === 'caseDir') setCaseParentDir(chosen);
          if (pickerMode === 'saveDir') setSaveTargetDir(chosen);
          setPickerMode(null);
        }}
        onClose={() => setPickerMode(null)}
      />
    </div>
  );
};
