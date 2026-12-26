import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, Loader2, RotateCcw, Sparkles } from 'lucide-react';
import { api } from '../api';
import { PROFILE_FIELD_LABELS, type CaseDismissalImpact, type CaseProfile, type CaseWorkStatus, type DeadlineRecord, type PartyPosition, type ProfileCandidate, type ProfileConflict } from '@litigation/shared';
import { ProfileCandidateReview, RejectedCandidatesToggle, type CandidateOverwritePrompt } from './ProfileCandidateReview';
import {
  acceptCandidateAndRefresh,
  candidateErrorMessage,
  groupCandidatesForReview,
  rejectCandidateAndRefresh,
  type CandidateReviewDeps
} from '../profileCandidateReview';
import {
  AutoSaveRequestGuard,
  buildProfilePatch,
  isProfileFieldDirty,
  makeCaseProfileDraft,
  mergeProfileIntoDraft,
  partyText,
  removedPartyNamesFromPatch
} from '../caseProfileAutoSave';
import type { CaseProfileDraft, ProfileEditableField } from '../caseProfileAutoSave';

const FIELD_LABELS: Record<string, string> = {
  caseNumber: '案号', court: '法院', causeOfAction: '案由', ourParties: '我方当事人', opponentParties: '对方当事人', thirdParties: '第三人'
};
const STATUS_LABELS: Record<Exclude<CaseWorkStatus, 'archived'>, string> = { active: '在办', preparing: '准备立案', pending_archive: '结案待归档' };
const INPUT_CLASS = 'field-control mt-1 w-full rounded-md border border-slate-200 bg-white px-2.5 py-2 text-[13px] text-slate-800 focus:border-slate-400 focus:outline-none';
type SaveState = 'idle' | 'pending' | 'saving' | 'saved' | 'error';

export const CaseInfoPanel: React.FC<{
  profile: CaseProfile;
  rootPath: string;
  documentCount: number;
  onProfileUpdated: (profile: CaseProfile) => void;
  onStatusChange: (status: CaseWorkStatus) => Promise<void>;
  /** 人工确认「这不是案件」：带影响清单摘要执行移出，物理文件夹零改动 */
  onDismissCase: () => Promise<void>;
  onOpenFiling: () => void;
  kinglexEnabled?: boolean;
  onGenerateRetainer: () => void;
  onGenerateLetter: (authority: string) => void;
  embedded?: boolean;
}> = ({ profile, rootPath, documentCount, onProfileUpdated, onStatusChange, onDismissCase, onOpenFiling, kinglexEnabled = false, onGenerateRetainer, onGenerateLetter, embedded = false }) => {
  const [items, setItems] = useState<DeadlineRecord[]>([]);
  const [copied, setCopied] = useState('');
  const [error, setError] = useState(false);
  const [extracting, setExtracting] = useState(false);
  const [extractionMessage, setExtractionMessage] = useState('');
  const [candidates, setCandidates] = useState<ProfileCandidate[]>([]);
  const [conflicts, setConflicts] = useState<ProfileConflict[]>([]);
  const [candidateBusyId, setCandidateBusyId] = useState<string | null>(null);
  const [candidateError, setCandidateError] = useState('');
  const [overwritePrompt, setOverwritePrompt] = useState<CandidateOverwritePrompt | null>(null);
  const [candidateHistory, setCandidateHistory] = useState(false);
  const [statusSaving, setStatusSaving] = useState(false);
  const [dismissOpen, setDismissOpen] = useState(false);
  const [dismissing, setDismissing] = useState(false);
  const [dismissImpact, setDismissImpact] = useState<CaseDismissalImpact | null>(null);
  const [dismissLoading, setDismissLoading] = useState(false);
  const [dismissError, setDismissError] = useState('');
  const [editMessage, setEditMessage] = useState('');
  const [draft, setDraft] = useState<CaseProfileDraft>(() => makeCaseProfileDraft(profile));
  const [saveState, setSaveState] = useState<SaveState>('idle');
  const [saveError, setSaveError] = useState('');
  const [partyRemovalPrompt, setPartyRemovalPrompt] = useState<{
    fields: ProfileEditableField[];
    removed: Array<{ field: 'ourParties' | 'opponentParties'; name: string }>;
  } | null>(null);

  const draftRef = useRef(draft);
  const baselineRef = useRef(profile);
  const dirtyFieldsRef = useRef<Set<ProfileEditableField>>(new Set());
  const queuedFieldsRef = useRef<Set<ProfileEditableField>>(new Set());
  const inFlightRef = useRef(false);
  const guardRef = useRef(new AutoSaveRequestGuard());
  const activeCaseId = useRef(profile.caseId);
  const notesTimerRef = useRef<number | null>(null);
  const onProfileUpdatedRef = useRef(onProfileUpdated);
  const confirmedRemovalRef = useRef<{ caseId: string; signature: string } | null>(null);
  const mountedRef = useRef(true);
  activeCaseId.current = profile.caseId;
  onProfileUpdatedRef.current = onProfileUpdated;

  const loadPendingCandidates = useCallback(async (requestCaseId: string): Promise<void> => {
    try {
      const result = await api.listProfileCandidates(requestCaseId, { status: 'pending' });
      if (!mountedRef.current || activeCaseId.current !== requestCaseId) return;
      const list = result.candidates ?? [];
      setCandidates(list);
      setCandidateError('');
      if (list.length > 0) {
        setCandidateHistory(true);
      } else {
        // 待确认空了也要让「已忽略候选 · 可恢复」入口可见，否则误驳后无法恢复。
        const rejected = await api.listProfileCandidates(requestCaseId, { status: 'rejected' });
        if (!mountedRef.current || activeCaseId.current !== requestCaseId) return;
        if ((rejected.candidates ?? []).length > 0) setCandidateHistory(true);
      }
    } catch (err) {
      if (!mountedRef.current || activeCaseId.current !== requestCaseId) return;
      setCandidateError(candidateErrorMessage(err));
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    activeCaseId.current = profile.caseId;
    guardRef.current.activateCase(profile.caseId);
    baselineRef.current = profile;
    const nextDraft = makeCaseProfileDraft(profile);
    draftRef.current = nextDraft;
    setDraft(nextDraft);
    dirtyFieldsRef.current = new Set();
    queuedFieldsRef.current = new Set();
    inFlightRef.current = false;
    if (notesTimerRef.current !== null) window.clearTimeout(notesTimerRef.current);
    notesTimerRef.current = null;
    setSaveState('idle');
    setSaveError('');
    setPartyRemovalPrompt(null);
    confirmedRemovalRef.current = null;
    setEditMessage('');
    setExtracting(false);
    setExtractionMessage('');
    setCandidates([]);
    setConflicts([]);
    setCandidateBusyId(null);
    setCandidateError('');
    setOverwritePrompt(null);
    setCandidateHistory(false);
    return () => {
      mountedRef.current = false;
      guardRef.current.invalidate();
      if (notesTimerRef.current !== null) window.clearTimeout(notesTimerRef.current);
    };
  }, [profile.caseId]);

  useEffect(() => {
    activeCaseId.current = profile.caseId;
    void loadPendingCandidates(profile.caseId);
  }, [profile.caseId, loadPendingCandidates]);

  // 自己的保存回包、状态切换或案卷提取都会更新 updatedAt；只合并非脏字段，绝不重置正在输入的内容。
  useEffect(() => {
    if (activeCaseId.current !== profile.caseId) return;
    baselineRef.current = profile;
    const merged = mergeProfileIntoDraft(profile, draftRef.current, dirtyFieldsRef.current);
    draftRef.current = merged;
    setDraft(merged);
  }, [profile.caseId, profile.updatedAt]);

  useEffect(() => {
    let active = true;
    setCopied(''); setItems([]); setError(false);
    api.listDeadlines(profile.caseId).then((result) => { if (active) setItems(result.deadlines); }).catch(() => { if (active) setError(true); });
    return () => { active = false; };
  }, [profile.caseId]);

  const pumpAutoSave = async () => {
    if (inFlightRef.current || queuedFieldsRef.current.size === 0) return;
    const caseId = activeCaseId.current;
    const requested = Array.from(queuedFieldsRef.current);
    queuedFieldsRef.current.clear();
    const fields = requested.filter((field) => dirtyFieldsRef.current.has(field) && isProfileFieldDirty(field, draftRef.current, baselineRef.current));
    if (!fields.length) {
      setSaveState(dirtyFieldsRef.current.size ? 'pending' : 'saved');
      return;
    }
    if (fields.includes('caseName') && !draftRef.current.caseName.trim()) {
      for (const field of fields) queuedFieldsRef.current.add(field);
      setSaveState('error');
      setSaveError('案件名称不能为空，请修正后重试');
      return;
    }

    const submittedDraft = { ...draftRef.current };
    const patch = buildProfilePatch(fields, submittedDraft, baselineRef.current);
    if (!Object.keys(patch).length) {
      for (const field of fields) dirtyFieldsRef.current.delete(field);
      setSaveState(dirtyFieldsRef.current.size ? 'pending' : 'saved');
      return;
    }

    const removedParties = removedPartyNamesFromPatch(baselineRef.current, patch);
    const removalSignature = removedParties.map((item) => `${item.field}:${item.name}`).sort().join('|');
    const removalConfirmed = removedParties.length > 0 &&
      confirmedRemovalRef.current?.caseId === caseId &&
      confirmedRemovalRef.current.signature === removalSignature;
    if (removedParties.length > 0 && !removalConfirmed) {
      // 先停止保存并展示当事人姓名与影响；取消不会改动已保存档案。
      setPartyRemovalPrompt({ fields, removed: removedParties });
      setSaveState('pending');
      setSaveError('');
      return;
    }
    const confirmRemovedParties = removedParties.length > 0
      ? Array.from(new Set(removedParties.map((item) => item.name)))
      : undefined;

    const token = guardRef.current.begin(caseId);
    const isCurrent = () => activeCaseId.current === token.caseId && guardRef.current.isCurrent(token);
    let failed = false;
    inFlightRef.current = true;
    setSaveState('saving');
    setSaveError('');
    try {
      const result = await api.updateCaseProfile(
        caseId,
        patch,
        confirmRemovedParties ? { confirmRemovedParties } : undefined
      );
      if (!isCurrent()) return;
      baselineRef.current = result.profile;
      for (const field of fields) {
        // 请求期间又改了同一字段：保留脏标记，等待下一次 blur/防抖，不用旧提交值覆盖新输入。
        if (draftRef.current[field] === submittedDraft[field]) dirtyFieldsRef.current.delete(field);
        else dirtyFieldsRef.current.add(field);
      }
      onProfileUpdatedRef.current(result.profile);
      confirmedRemovalRef.current = null;
      setPartyRemovalPrompt(null);
      setSaveState(dirtyFieldsRef.current.size ? 'pending' : 'saved');
    } catch (err) {
      if (!isCurrent()) return;
      failed = true;
      for (const field of fields) {
        if (dirtyFieldsRef.current.has(field)) queuedFieldsRef.current.add(field);
      }
      setSaveState('error');
      setSaveError(err instanceof Error ? err.message : String(err));
    } finally {
      if (isCurrent()) {
        inFlightRef.current = false;
        // 串行发送队列中的后续修改，避免同字段慢响应在服务端倒序覆盖。
        if (!failed && queuedFieldsRef.current.size) void pumpAutoSave();
      }
    }
  };

  const requestSave = (fields: ProfileEditableField[]) => {
    for (const field of fields) {
      if (dirtyFieldsRef.current.has(field)) queuedFieldsRef.current.add(field);
    }
    if (queuedFieldsRef.current.size) void pumpAutoSave();
  };

  const updateField = <K extends ProfileEditableField>(field: K, value: CaseProfileDraft[K], immediate = false) => {
    const nextDraft = { ...draftRef.current, [field]: value };
    draftRef.current = nextDraft;
    setDraft(nextDraft);
    if (isProfileFieldDirty(field, nextDraft, baselineRef.current)) dirtyFieldsRef.current.add(field);
    else {
      dirtyFieldsRef.current.delete(field);
      queuedFieldsRef.current.delete(field);
    }
    setSaveState('pending');
    setSaveError('');
    if (immediate) requestSave([field]);
    else if (!dirtyFieldsRef.current.size) setSaveState('saved');
  };

  const changeNotes = (value: string) => {
    updateField('notes', value);
    if (notesTimerRef.current !== null) window.clearTimeout(notesTimerRef.current);
    notesTimerRef.current = window.setTimeout(() => {
      notesTimerRef.current = null;
      requestSave(['notes']);
    }, 800);
  };

  const flushNotes = () => {
    if (notesTimerRef.current !== null) window.clearTimeout(notesTimerRef.current);
    notesTimerRef.current = null;
    requestSave(['notes']);
  };

  const confirmPartyRemoval = () => {
    const prompt = partyRemovalPrompt;
    if (!prompt) return;
    const caseId = activeCaseId.current;
    const signature = prompt.removed.map((item) => `${item.field}:${item.name}`).sort().join('|');
    confirmedRemovalRef.current = { caseId, signature };
    for (const field of prompt.fields) {
      if (dirtyFieldsRef.current.has(field)) queuedFieldsRef.current.add(field);
    }
    setPartyRemovalPrompt(null);
    void pumpAutoSave();
  };

  const cancelPartyRemoval = () => {
    const prompt = partyRemovalPrompt;
    if (!prompt) return;
    const partyFields = new Set<'ourParties' | 'opponentParties'>(prompt.removed.map((item) => item.field));
    const nextDraft = { ...draftRef.current };
    for (const field of partyFields) {
      nextDraft[field] = partyText(baselineRef.current, field);
      dirtyFieldsRef.current.delete(field);
      queuedFieldsRef.current.delete(field);
    }
    draftRef.current = nextDraft;
    setDraft(nextDraft);
    for (const field of prompt.fields) {
      if (!((field === 'ourParties' || field === 'opponentParties') && partyFields.has(field)) && dirtyFieldsRef.current.has(field)) queuedFieldsRef.current.add(field);
    }
    setPartyRemovalPrompt(null);
    if (queuedFieldsRef.current.size) void pumpAutoSave();
    else setSaveState(dirtyFieldsRef.current.size ? 'pending' : 'saved');
  };

  const retrySave = () => requestSave(Array.from(dirtyFieldsRef.current));

  const runExtraction = useCallback(async () => {
    if (extracting) return;
    const requestCaseId = profile.caseId;
    setExtracting(true);
    setExtractionMessage('正在读取案卷并核对概况字段，原有人工填写内容不会被覆盖…');
    try {
      const result = await api.extractCaseProfile(requestCaseId);
      if (!mountedRef.current || activeCaseId.current !== requestCaseId) return;
      onProfileUpdatedRef.current(result.profile);
      setConflicts(result.conflicts ?? []);
      setCandidates(result.candidates ?? []);
      setCandidateError('');
      setOverwritePrompt(null);
      if ((result.candidates ?? []).length > 0 || (result.conflicts ?? []).length > 0) setCandidateHistory(true);
      const changed = result.updatedFields.map((field) => FIELD_LABELS[field] || field).join('、');
      setExtractionMessage(`${result.message}${changed ? `：${changed}` : ''}（读取 ${result.sourceDocumentCount} 份，本地补读 ${result.diskReadCount} 份）`);
    } catch (err) {
      if (mountedRef.current && activeCaseId.current === requestCaseId) setExtractionMessage(`自动提取失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      if (mountedRef.current && activeCaseId.current === requestCaseId) setExtracting(false);
    }
  }, [extracting, profile.caseId]);

  const candidateDeps = (): CandidateReviewDeps => ({
    accept: (caseId, candidateId, options) => api.acceptProfileCandidate(caseId, candidateId, options),
    reject: (caseId, candidateId) => api.rejectProfileCandidate(caseId, candidateId),
    listPending: async (caseId) => (await api.listProfileCandidates(caseId, { status: 'pending' })).candidates ?? []
  });

  const acceptCandidate = async (candidateId: string, overwriteManual = false) => {
    if (candidateBusyId) return;
    const requestCaseId = activeCaseId.current;
    setCandidateBusyId(candidateId);
    setCandidateError('');
    setOverwritePrompt(null);
    try {
      const outcome = await acceptCandidateAndRefresh(candidateDeps(), requestCaseId, candidateId, { overwriteManual });
      if (!mountedRef.current || activeCaseId.current !== requestCaseId) return;
      if (outcome.outcome === 'accepted') {
        setCandidates(outcome.candidates);
        if (outcome.profile) onProfileUpdatedRef.current(outcome.profile);
      } else if (outcome.outcome === 'manual_conflict') {
        setOverwritePrompt({
          candidateId,
          fieldLabel: outcome.field ? PROFILE_FIELD_LABELS[outcome.field] : undefined,
          backendMessage: outcome.backendMessage
        });
      } else {
        setCandidateError(outcome.message);
      }
    } catch (err) {
      if (mountedRef.current && activeCaseId.current === requestCaseId) setCandidateError(candidateErrorMessage(err));
    } finally {
      if (mountedRef.current && activeCaseId.current === requestCaseId) setCandidateBusyId(null);
    }
  };

  const rejectCandidate = async (candidateId: string) => {
    if (candidateBusyId) return;
    const requestCaseId = activeCaseId.current;
    setCandidateBusyId(candidateId);
    setCandidateError('');
    setOverwritePrompt(null);
    try {
      const outcome = await rejectCandidateAndRefresh(candidateDeps(), requestCaseId, candidateId);
      if (!mountedRef.current || activeCaseId.current !== requestCaseId) return;
      if (outcome.outcome === 'rejected') {
        setCandidates(outcome.candidates);
        setCandidateHistory(true);
      } else {
        setCandidateError(outcome.message);
      }
    } catch (err) {
      if (mountedRef.current && activeCaseId.current === requestCaseId) setCandidateError(candidateErrorMessage(err));
    } finally {
      if (mountedRef.current && activeCaseId.current === requestCaseId) setCandidateBusyId(null);
    }
  };

  const changeStatus = async (choice: Exclude<CaseWorkStatus, 'archived'>) => {
    setStatusSaving(true); setEditMessage('');
    try {
      await onStatusChange(choice);
      setEditMessage(choice === 'pending_archive'
        ? '状态已更新为「结案待归档」，仅案件文件夹 JSON 已标记，目录位置保持不变'
        : `状态已更新为「${STATUS_LABELS[choice]}」，摘要与索引已同步，目录位置保持不变`);
    } catch (err) {
      setEditMessage(`状态更新失败：${err instanceof Error ? err.message : String(err)}`);
    } finally { setStatusSaving(false); }
  };

  /** 打开移出前先取影响清单；清单摘要随确认一起提交，状态变化即失效。 */
  const openDismissImpact = async () => {
    setDismissLoading(true);
    setDismissError('');
    try {
      const impact = await api.previewDismissImpact(profile.caseId);
      setDismissImpact(impact);
      setDismissOpen(true);
    } catch (err) {
      setDismissError(`读取移出影响失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setDismissLoading(false);
    }
  };

  const confirmDismiss = async () => {
    if (!dismissImpact) return;
    setDismissing(true);
    setDismissError('');
    try {
      await onDismissCase();
      setDismissOpen(false);
    } catch (err) {
      setDismissError(`移出失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setDismissing(false);
    }
  };

  const last = items.filter((deadline) => deadline.status === 'done').sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
  const next = items.find((deadline) => deadline.status === 'pending' && deadline.eventDate);
  const candidateGroups = groupCandidatesForReview(candidates, conflicts);
  const textProps = (field: ProfileEditableField) => ({
    value: draft[field] as string,
    onChange: (event: React.ChangeEvent<HTMLInputElement>) => updateField(field, event.target.value),
    onBlur: () => requestSave([field])
  });

  return (
    <main className={embedded ? 'bg-[#f6f7f9] px-6 py-5' : 'flex-1 min-w-[380px] overflow-y-auto thin-scroll bg-[#f6f7f9] p-5'}>
      <div className="mx-auto grid max-w-5xl grid-cols-1 gap-4 lg:grid-cols-[1.15fr_0.85fr] lg:items-start">
        <section className="rounded-xl border border-[#e2e7ee] bg-white p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-[#17243a]">基本资料</h2>
              <p className="mt-1 text-xs text-slate-400">字段始终可编辑；文本失焦保存，备注输入停止 800ms 后保存</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <select aria-label="案件状态" value={profile.workStatus || 'active'} disabled={statusSaving} onChange={(event) => void changeStatus(event.target.value as Exclude<CaseWorkStatus, 'archived'>)} className="select-control rounded-md border border-slate-300 bg-white px-2.5 py-2 text-xs text-slate-700">
                {Object.entries(STATUS_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
              {profile.businessCategory !== 'non_litigation' && <button type="button" onClick={onGenerateRetainer} className="brand-primary px-3 py-2 text-xs text-white cursor-pointer">生成委托手续</button>}
              {kinglexEnabled && <button type="button" onClick={onOpenFiling} className="rounded-md border border-[#e7c9d2] bg-white px-3 py-2 text-xs font-medium text-[#a61e3c] hover:bg-[#fdf5f7] cursor-pointer">金助理立案 / 继续办理</button>}
              <button type="button" onClick={() => void runExtraction()} disabled={extracting} className="flex items-center gap-1.5 rounded-md border border-slate-300 px-3 py-2 text-xs font-medium text-slate-700 hover:border-[#a61e3c] hover:text-[#a61e3c] disabled:opacity-50 cursor-pointer">
                {extracting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}{extracting ? '正在提取' : '从案卷更新概况'}
              </button>
            </div>
          </div>

          <div className="mt-3 flex min-h-7 items-center gap-2 text-[11px]" aria-live="polite">
            {saveState === 'pending' && <span className="text-amber-700">待保存</span>}
            {saveState === 'saving' && <span className="flex items-center gap-1 text-slate-500"><Loader2 className="h-3 w-3 animate-spin" />保存中</span>}
            {saveState === 'saved' && <span className="flex items-center gap-1 text-emerald-700"><CheckCircle2 className="h-3 w-3" />已自动保存</span>}
            {saveState === 'idle' && <span className="text-slate-400">修改后自动保存，并同步案件摘要</span>}
            {saveState === 'error' && (
              <span className="flex flex-wrap items-center gap-2 text-rose-700">
                <span className="flex items-center gap-1"><AlertCircle className="h-3 w-3" />保存失败：{saveError}；输入已保留，可重试</span>
                <button type="button" onClick={retrySave} className="flex items-center gap-1 rounded border border-rose-200 bg-white px-2 py-1 font-medium text-[#9f1e3a] cursor-pointer"><RotateCcw className="h-3 w-3" />重试保存</button>
              </span>
            )}
          </div>

          <div className="mt-3 grid grid-cols-1 gap-4 border-t border-slate-100 pt-5 text-xs sm:grid-cols-2">
            <label className="sm:col-span-2"><span className="text-slate-500">案件真实名称</span><input aria-label="案件真实名称" className={INPUT_CLASS} {...textProps('caseName')} /></label>
            <label><span className="text-slate-500">案号</span><input aria-label="案号" className={INPUT_CLASS} {...textProps('caseNumber')} placeholder="未填写" /></label>
            <div>
              <label><span className="text-slate-500">办案机关</span><input aria-label="办案机关" className={INPUT_CLASS} {...textProps('court')} placeholder="填写法院或其他办案机关全称" /></label>
              {(!profile.businessCategory || profile.businessCategory === 'civil') &&
                <button type="button" onClick={() => onGenerateLetter(draft.court.trim())} className="mt-2 text-xs font-medium text-[#a61e3c] underline underline-offset-2">生成律师事务所函</button>}
            </div>
            <label><span className="text-slate-500">结案时间</span><input aria-label="结案时间" type="date" className={INPUT_CLASS} value={draft.closedDate} onChange={(event) => updateField('closedDate', event.target.value, true)} /></label>
            <label><span className="text-slate-500">案由</span><input aria-label="案由" className={INPUT_CLASS} {...textProps('causeOfAction')} placeholder="未填写" /></label>
            <label><span className="text-slate-500">阶段</span><input aria-label="阶段" className={INPUT_CLASS} {...textProps('stage')} /></label>
            <label><span className="text-slate-500">我方诉讼地位</span><select aria-label="我方诉讼地位" className={INPUT_CLASS} value={draft.ourPosition} onChange={(event) => updateField('ourPosition', event.target.value as PartyPosition, true)}><option value="plaintiff">原告</option><option value="defendant">被告</option><option value="appellant">上诉人</option><option value="appellee">被上诉人</option><option value="third_party">第三人</option></select></label>
            <label><span className="text-slate-500">承办人</span><input aria-label="承办人" className={INPUT_CLASS} {...textProps('attorney')} placeholder="未指定" /></label>
            <label className="block"><span className="text-slate-500">委托人（多人用顿号分隔）</span><input aria-label="委托人" className={INPUT_CLASS} {...textProps('ourParties')} placeholder="未填写" /></label>
            <label className="block"><span className="text-slate-500">对方当事人（多人用顿号分隔）</span><input aria-label="对方当事人" className={INPUT_CLASS} {...textProps('opponentParties')} placeholder="未填写" /></label>
            <label className="block sm:col-span-2"><span className="text-slate-500">办案备注</span><textarea aria-label="办案备注" rows={3} className={INPUT_CLASS} value={draft.notes} onChange={(event) => changeNotes(event.target.value)} onBlur={flushNotes} placeholder="补充核心案情、诉请要点或特别提示" /></label>
            <div><span className="text-slate-500">已入库材料</span><div className="mt-2 text-[13px] font-medium text-slate-700">{documentCount} 份</div></div>
            <div className="sm:col-span-2"><span className="text-slate-500">本地案卷</span><div className="mt-1 break-all font-mono text-xs leading-5 text-slate-500">{rootPath}</div></div>
          </div>

          {(editMessage || extractionMessage) && (
            <div className="mt-4 space-y-1 rounded-md bg-stone-50 px-3 py-2 text-xs leading-5 text-slate-500">
              {editMessage && <p role="status">{editMessage}</p>}
              {extractionMessage && <p>{extractionMessage}</p>}
            </div>
          )}
        </section>

        <div className="space-y-4">
          <section className="rounded-xl border border-[#e2e7ee] bg-white p-5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-[#17243a]">AI 识别候选与核对</h2>
              <span className="text-[11px] text-slate-400">确认后才写入档案</span>
            </div>
            {candidateGroups.length === 0 && !candidateError && !candidateHistory && (
              <p className="mt-3 text-xs leading-6 text-slate-400">
                当前没有待核对候选。点击左侧「从案卷更新概况」，AI 会提取案号、法院、当事人等线索供您逐条核对。
              </p>
            )}
            {candidateGroups.length > 0 && (
              <ProfileCandidateReview
                groups={candidateGroups}
                busyId={candidateBusyId}
                errorMessage={candidateError}
                overwritePrompt={overwritePrompt}
                onAccept={(entryId) => void acceptCandidate(entryId, false)}
                onReject={(entryId) => void rejectCandidate(entryId)}
                onConfirmOverwrite={() => {
                  if (overwritePrompt) void acceptCandidate(overwritePrompt.candidateId, true);
                }}
                onCancelOverwrite={() => setOverwritePrompt(null)}
              />
            )}
            {candidateError && candidateGroups.length === 0 && (
              <p role="alert" className="mt-3 rounded-md bg-rose-50 px-2.5 py-2 text-[11px] leading-5 text-rose-700">{candidateError}</p>
            )}
            {(candidateGroups.length > 0 || candidateHistory) && (
              <RejectedCandidatesToggle
                key={profile.caseId}
                caseId={profile.caseId}
                onRestored={() => void loadPendingCandidates(profile.caseId)}
              />
            )}
          </section>

          <section className="rounded-xl border border-[#e2e7ee] bg-white p-5 text-[13px] text-slate-700">
            <h2 className="text-sm font-semibold text-[#17243a]">办案进展</h2>
            {error ? <p className="mt-3 text-slate-500">节点读取失败，请在待办事项页签刷新</p> : (
              <div className="mt-3 space-y-2 leading-6">
                <p><span className="text-slate-400">上次办结</span> · {last ? (last.result || `${last.title}（已办结）`) : '尚无已办结记录'}</p>
                <p><span className="text-slate-400">待办节点</span> · {next ? `${next.eventDate} ${next.title}` : '暂无'}</p>
                {last && <button type="button" className="text-xs font-medium text-[#9f1e3a] hover:underline cursor-pointer" onClick={async () => {
                  const content = [profile.caseName + '办理进展', last.result || `${last.title}（已办结）`, next && `下一步：${next.eventDate} ${next.title}`].filter(Boolean).join('\n');
                  try { await navigator.clipboard.writeText(content); setCopied('已复制'); } catch { setCopied(content); }
                }}>复制客户进展说明</button>}
                {copied && <p className="select-all whitespace-pre-line text-xs text-slate-500">{copied}</p>}
              </div>
            )}
          </section>

          <section className="rounded-xl border border-[#e3bac4] bg-[#fdf5f7] p-5 text-[13px] text-slate-700">
            <h2 className="text-sm font-semibold text-[#9f1e3a]">这不是案件？</h2>
            <p className="mt-2 text-xs leading-6 text-slate-600">
              如果本目录只是某个案件里的参考资料或子文件夹，可以把本案件从平台移出。平台会清理本案件的登记、材料索引和待办，保留历史工作日志，
              案卷材料原件<b className="text-slate-800">不删除、不移动</b>；会在案卷根目录写入可跨机同步的排除标记，另一台电脑扫描时也会跳过。
            </p>
            <button type="button" onClick={() => void openDismissImpact()} disabled={dismissLoading} className="mt-3 rounded-md border border-[#c98899] bg-white px-3 py-2 text-xs font-medium text-[#9f1e3a] cursor-pointer hover:bg-[#f7e8eb] disabled:opacity-50">{dismissLoading ? '正在读取影响清单…' : '这不是案件，移出平台'}</button>
            {dismissError && !dismissOpen && <p className="mt-2 text-xs text-rose-700">{dismissError}</p>}
          </section>
        </div>
      </div>

      {partyRemovalPrompt && (
        <div className="modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="w-full max-w-lg rounded-xl border border-slate-200 bg-white p-5 shadow-2xl">
            <h3 className="text-sm font-semibold text-[#9f1e3a]">确认移除当事人</h3>
            <p className="mt-2 text-xs leading-6 text-slate-600">
              本次保存会从案件档案移除以下当事人，请核对姓名与影响后再二次确认：
            </p>
            <ul className="mt-2 space-y-1 rounded-md border border-amber-200 bg-amber-50/60 p-3 text-xs text-amber-900">
              {partyRemovalPrompt.removed.map((item) => (
                <li key={`${item.field}:${item.name}`}>· {item.field === 'ourParties' ? '我方当事人' : '对方当事人'}：<b>{item.name}</b></li>
              ))}
            </ul>
            <p className="mt-2 text-xs leading-6 text-slate-600">
              影响：仅移除案件资料中的当事人记录及其别名；不会删除案卷文件、历史日志或已生成文书。取消将保留原名单并丢弃本次未保存的当事人修改。
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <button type="button" onClick={cancelPartyRemoval} className="rounded-md border border-slate-300 bg-white px-3 py-2 text-xs text-slate-600 cursor-pointer">取消（保留原名单）</button>
              <button type="button" onClick={confirmPartyRemoval} className="rounded-md bg-[#9f1e3a] px-3 py-2 text-xs font-medium text-white cursor-pointer">二次确认移除并保存</button>
            </div>
          </div>
        </div>
      )}

      {dismissOpen && dismissImpact && (
        <div className="modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="w-full max-w-lg rounded-xl border border-slate-200 bg-white p-5 shadow-2xl">
            <h3 className="text-sm font-semibold text-[#9f1e3a]">
              确认移出平台
            </h3>
            <div className="mt-3 space-y-2 rounded-md bg-stone-50 p-3 text-xs leading-6 text-slate-600">
              <p><span className="text-slate-400">案件</span> · {dismissImpact.caseName}</p>
              <p><span className="text-slate-400">案号</span> · {dismissImpact.caseNumber || '未填写'}</p>
              <p className="break-all"><span className="text-slate-400">目录</span> · {dismissImpact.rootPath}</p>
              <p>
                <span className="text-slate-400">关联数量</span> · 材料 {dismissImpact.counts.documents} 份 · 待办/节点 {dismissImpact.counts.deadlines} 条 · 日志 {dismissImpact.counts.logs} 条 · 对话 {dismissImpact.counts.chatMessages} 条 · 任务 {dismissImpact.counts.tasks} 条
              </p>
              <p>
                <span className="text-slate-400">是否改名</span> · {dismissImpact.willRename ? `会改名为「${dismissImpact.newFolderName}」` : '不会改名'}
              </p>
            </div>
            <div className="mt-3 space-y-1 text-xs leading-6">
              {dismissImpact.effects.map((effect) => (
                <p key={effect} className="text-slate-700">· {effect}</p>
              ))}
              <p className="text-slate-500">移出后该目录进入「已排除目录」，本机和同步坚果云的另一台电脑扫描时都会跳过；可在设置中恢复。</p>
            </div>
            {dismissError && <p className="mt-2 text-xs text-rose-700">{dismissError}</p>}
            <div className="mt-4 flex justify-end gap-2">
              <button type="button" onClick={() => setDismissOpen(false)} disabled={dismissing} className="rounded-md border border-slate-300 bg-white px-3 py-2 text-xs text-slate-600 cursor-pointer disabled:opacity-50">取消</button>
              <button type="button" onClick={() => void confirmDismiss()} disabled={dismissing} className="rounded-md bg-[#9f1e3a] px-3 py-2 text-xs font-medium text-white cursor-pointer disabled:opacity-50">{dismissing ? '正在移出…' : '确认移出平台'}</button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
};
