import React, { useEffect, useRef, useState } from 'react';
import { BookOpen, Inbox, Send } from 'lucide-react';
import { localDateString, type CaseLogEntry, type CaseSummary, type CollabOperationState, type CollabScope, type CollabSyncStatus, type DailyCaseLogBatch, type LocalLogDraft } from '@litigation/shared';
import { api, ApiError } from '../api';
import { caseLogDraftId, collabDraftOwnerKey, collabScopeForStatus, isCommittedOperation, newLogOperationId, reuseLogOperation, shouldDiscardSubmittedDraft, type LogOperationInput } from '../caseLogRecovery';
import { SearchableCaseSelect } from './SearchableCaseSelect';
import { UnassignedLogHistoryPanel } from './UnassignedLogHistoryPanel';
import { registerWorkAuthorDirtyGuard, useWorkAuthor } from '../workAuthor';
import { registerAuthorChangeFlush, requestWorkAuthorChange } from '../workAuthorSwitch';
import type { LawyerProfile } from '@litigation/shared';
import { removePendingDailyCaseLogItem } from '../dailyCaseLogPending';
import { classifyUniversalInput, routeUniversalInput, type UniversalIntakeRequest } from '../universalInput';

async function stableTextDigest(text: string): Promise<string> {
  try {
    const bytes = new TextEncoder().encode(text);
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest)).map((byte) => byte.toString(16).padStart(2, '0')).join('');
  } catch {
    return simpleTextDigest(text).padStart(8, '0');
  }
}

function simpleTextDigest(text: string): string {
  let hash = 5381;
  for (let index = 0; index < text.length; index += 1) {
    hash = ((hash << 5) + hash + text.charCodeAt(index)) >>> 0;
  }
  return hash.toString(16);
}

function formatArchivedTime(value?: string): string {
  if (!value) return '时间未知';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '时间未知';
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hour12: false
  }).format(date);
}

interface UnassignedDraftHandoff {
  targetAuthorId: string;
  text: string;
  date: string;
  expiresAt: number;
}
let unassignedDraftHandoff: UnassignedDraftHandoff | null = null;

function stageUnassignedDraftHandoff(targetAuthorId: string, text: string, date: string): void {
  unassignedDraftHandoff = text.trim() ? { targetAuthorId, text, date, expiresAt: Date.now() + 30_000 } : null;
}

function clearStagedUnassignedDraftHandoff(targetAuthorId?: string): void {
  if (!unassignedDraftHandoff) return;
  if (!targetAuthorId || unassignedDraftHandoff.targetAuthorId === targetAuthorId) unassignedDraftHandoff = null;
}

function hasStagedUnassignedDraftHandoff(targetAuthorId?: string): boolean {
  if (!unassignedDraftHandoff) return false;
  if (unassignedDraftHandoff.expiresAt < Date.now()) {
    unassignedDraftHandoff = null;
    return false;
  }
  return !targetAuthorId || unassignedDraftHandoff.targetAuthorId === targetAuthorId;
}

function consumeUnassignedDraftHandoff(authorId: string): { text: string; date: string } | null {
  if (!hasStagedUnassignedDraftHandoff(authorId)) return null;
  const handoff = unassignedDraftHandoff!;
  unassignedDraftHandoff = null;
  return { text: handoff.text, date: handoff.date };
}

const STAGED_TEXT_MARKER_KEY = 'litigation.stagedTextDigests.v1';
const STAGE_OP_KEY_PREFIX = 'litigation.intakeStageOp.v1:';

function readStagedDigests(): string[] {
  try {
    const raw = JSON.parse(window.localStorage.getItem(STAGED_TEXT_MARKER_KEY) || '[]') as unknown;
    return Array.isArray(raw) ? raw.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

function rememberStagedDigest(text: string): void {
  try {
    const digest = simpleTextDigest(text);
    const next = [digest, ...readStagedDigests().filter((item) => item !== digest)].slice(0, 20);
    window.localStorage.setItem(STAGED_TEXT_MARKER_KEY, JSON.stringify(next));
  } catch { /* ignore */ }
}

interface DailyCaseLogProps {
  cases: CaseSummary[];
  onOpenCase: (caseId: string) => void;
  onOpenIntake?: (request: UniversalIntakeRequest) => void;
  /** 粘贴材料已存本机后打开收件箱定位到该暂存项。 */
  onOpenStagedIntake?: (intakeId: string) => void;
  /** 首页主视觉模式：更宽松的输入体验、顶部红色强调线与精简今日记录预览。 */
  variant?: 'default' | 'hero';
}


/** R3-01：未署名交接冲突尚未处理时切换署名，先在内存中保留新稿；切回原律师时恢复冲突提示，两份原文均不丢失。 */
const pendingAuthorHandoffConflicts = new Map<string, { text: string; date: string }>();
export function DailyCaseLog({ cases, onOpenCase, onOpenIntake, onOpenStagedIntake, variant = 'default' }: DailyCaseLogProps) {
  const isHero = variant === 'hero';
  const author = useWorkAuthor();
  const [text, setText] = useState('');
  const [logs, setLogs] = useState<CaseLogEntry[]>([]);
  const [pending, setPending] = useState<DailyCaseLogBatch[]>([]);
  const [chosenCases, setChosenCases] = useState<Record<string, string>>({});
  const [unengagedItems, setUnengagedItems] = useState<Record<string, boolean>>({});
  const [cancelTarget, setCancelTarget] = useState<{ batchId: string; itemId: string } | null>(null);
  const [working, setWorking] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [draftError, setDraftError] = useState('');
  const [recordDate, setRecordDate] = useState(() => localDateString());
  const [dailyDraft, setDailyDraft] = useState<LocalLogDraft | null>(null);
  const [switchingIdentity, setSwitchingIdentity] = useState(false);
  const [oldDraftRecovery, setOldDraftRecovery] = useState<{ text: string; date: string } | null>(null);
  const [handoffConflict, setHandoffConflict] = useState<{
    draft: LocalLogDraft;
    handoffText: string;
    handoffDate: string;
  } | null>(null);
  const handoffConflictRef = useRef(false);
  const handedOffUnassignedRef = useRef(false);
  const unassignedHandoffActiveRef = useRef(false);
  const draftLoadFailedRef = useRef(false);
  const [collabStatus, setCollabStatus] = useState<CollabSyncStatus>({ mode: 'local', configured: true, degraded: false, stale: false, pendingCount: 0, conflictCount: 0 });
  const [pendingOperationId, setPendingOperationId] = useState('');
  const [pendingState, setPendingState] = useState<CollabOperationState>('unknown');
  const submission = useRef<LogOperationInput | null>(null);
  const stageSubmission = useRef<{ raw: string; operationId: string } | null>(null);
  /** 同步互斥锁：防止按钮点击与快捷键在两个 React 状态更新之间并发双写。 */
  const actionLockRef = useRef(false);
  /** 已转交收件箱、等待受理回调的法院短信原文；等待期间不自动保存为日志草稿。 */
  const handedOffCourtSmsRef = useRef('');
  const [stagingIntake, setStagingIntake] = useState(false);
  const [stageMessage, setStageMessage] = useState('');
  const [stageIntent, setStageIntent] = useState<{
    raw: string; operationId: string; status: 'processing' | 'unknown' | 'failed'; message?: string;
  } | null>(null);
  const [unassignedHistoryOpen, setUnassignedHistoryOpen] = useState(false);
  const [unassignedHistoryLogId, setUnassignedHistoryLogId] = useState<string | null>(null);
  const [authorPanelOpen, setAuthorPanelOpen] = useState(false);
  const [authorLawyers, setAuthorLawyers] = useState<LawyerProfile[]>([]);
  const [authorLoading, setAuthorLoading] = useState(false);
  const [authorPanelError, setAuthorPanelError] = useState('');
  const [newAuthorName, setNewAuthorName] = useState('');
  const [newAuthorPhone, setNewAuthorPhone] = useState('');
  const [newAuthorBusy, setNewAuthorBusy] = useState(false);
  const openAuthorPicker = async () => {
    if (authorPanelOpen) { setAuthorPanelOpen(false); return; }
    setAuthorPanelOpen(true);
    setAuthorPanelError('');
    setAuthorLoading(true);
    try {
      setAuthorLawyers(await api.listLawyers());
    } catch (err) {
      setAuthorPanelError(`律师名册读取失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setAuthorLoading(false);
    }
  };
  const prepareUnassignedHandoff = async (lawyerId: string) => {
    stageUnassignedDraftHandoff(lawyerId, text, recordDate);
    handedOffUnassignedRef.current = true;
    const stale = draftRef.current;
    if (stale && stale.ownerKey === 'local:default') {
      try {
        await api.discardLogDraft(stale.draftId, {
          ownerKey: stale.ownerKey,
          expectedVersion: stale.version,
          operationId: `unassigned-handoff:${lawyerId}:${stale.draftId}:${stale.version}`
        });
        draftRef.current = null;
        setDailyDraft(null);
      } catch {
        // 交接继续进行；新身份不会读取 local:default 槽位，下次自动保存或手动清理可消除残留。
      }
    }
  };
  const chooseAuthor = async (lawyer: LawyerProfile) => {
    if (!author && text.trim()) await prepareUnassignedHandoff(lawyer.id);
    const switched = await requestWorkAuthorChange({ id: lawyer.id, name: lawyer.name }, (message) => setError(message));
    if (!switched) {
      clearStagedUnassignedDraftHandoff(lawyer.id);
      handedOffUnassignedRef.current = false;
      return;
    }
    setAuthorPanelOpen(false);
    setAuthorPanelError('');
    setMessage(`已就地为后续工作日志署名「${lawyer.name}」；当前原文保持不变，可继续记录。`);
  };
  const createAuthor = async () => {
    if (newAuthorBusy) return;
    const name = newAuthorName.trim();
    if (!name) { setAuthorPanelError('请输入律师姓名'); return; }
    setNewAuthorBusy(true);
    setAuthorPanelError('');
    try {
      const lawyer = await api.createLawyer({ name, phone: newAuthorPhone.trim(), title: '律师' });
      setAuthorLawyers((current) => [...current, lawyer]);
      setNewAuthorName('');
      setNewAuthorPhone('');
      if (!author && text.trim()) await prepareUnassignedHandoff(lawyer.id);
      const switched = await requestWorkAuthorChange({ id: lawyer.id, name: lawyer.name }, (message) => setAuthorPanelError(message));
      if (!switched) {
        clearStagedUnassignedDraftHandoff(lawyer.id);
        handedOffUnassignedRef.current = false;
        return;
      }
      setAuthorPanelOpen(false);
      setMessage(`已新增并选择署名律师「${lawyer.name}」；当前原文保持不变，可继续记录。`);
    } catch (err) {
      setAuthorPanelError(err instanceof Error ? err.message : String(err));
    } finally {
      setNewAuthorBusy(false);
    }
  };
  const copyUnassignedHistoryToDraft = (content: string) => {
    setText((previous) => previous.trim() ? `${previous}\n${content}` : content);
    setMessage('已复制到草稿输入区：只进入草稿，未改动正式日志。');
  };
  const reloadDailyAfterHistory = async () => {
    try {
      const data = await api.getDailyCaseLogs(recordDate);
      setLogs(data.logs);
      setPending(data.pending);
    } catch (err) {
      setError(`刷新每日记录失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };
  const openUnassignedHistory = (logId?: string) => {
    setUnassignedHistoryLogId(logId || null);
    setUnassignedHistoryOpen(true);
  };
  const unassignedHistoryPanel = (
    <UnassignedLogHistoryPanel
      open={unassignedHistoryOpen}
      initialLogId={unassignedHistoryLogId}
      draftText={text}
      onClose={() => setUnassignedHistoryOpen(false)}
      onCopyToDraft={copyUnassignedHistoryToDraft}
      onChanged={reloadDailyAfterHistory}
    />
  );
  const draftRef = useRef<LocalLogDraft | null>(null);
  const activeDraftKey = useRef('');
  const draftChain = useRef<Promise<LocalLogDraft | null>>(Promise.resolve(null));
  const latestEditor = useRef({ text: '', date: recordDate });
  latestEditor.current = { text, date: recordDate };
  const identityLoadSeq = useRef(0);
  const editorContextRef = useRef<{
    identityKey: string; authorId: string; ownerKey: string; scope: CollabScope; draftId: string;
    text: string; date: string; draft: LocalLogDraft | null;
  }>({ identityKey: '', authorId: '', ownerKey: '', scope: 'private', draftId: '', text: '', date: '', draft: null });
  const activeCases = cases.filter((entry) => !entry.excluded);
  const activeCaseIds = new Set(activeCases.map((entry) => entry.id));
  const detectedCourtSms = isHero && classifyUniversalInput(text) === 'court_sms';
  const scope = collabScopeForStatus(collabStatus);
  const ownerKey = author ? collabDraftOwnerKey(author.id, collabStatus) : 'local:default';
  const draftId = caseLogDraftId(ownerKey, null);
  activeDraftKey.current = `${ownerKey}:${scope}:${draftId}`;
  const identityKey = `${author?.id || ''}:${ownerKey}:${scope}`;
  if (editorContextRef.current.identityKey === identityKey) {
    editorContextRef.current = {
      ...editorContextRef.current,
      text,
      date: recordDate,
      draft: draftRef.current
    };
  }

  async function persistDailyDraft(snapshot = latestEditor.current): Promise<LocalLogDraft | null> {
    if (!ownerKey || !snapshot.text.trim() || switchingIdentity) return draftRef.current;
    if (handoffConflictRef.current || draftLoadFailedRef.current) return null;
    const operationDraftKey = `${ownerKey}:${scope}:${draftId}`;
    const callIdentityKey = `${author?.id || ''}:${ownerKey}:${scope}`;
    if (editorContextRef.current.identityKey && editorContextRef.current.identityKey !== callIdentityKey) return null;
    const usableDraft = () => draftRef.current?.draftId === draftId && draftRef.current.ownerKey === ownerKey && draftRef.current.scope === scope
      ? draftRef.current
      : null;
    const currentDraft = usableDraft();
    if (currentDraft && currentDraft.content === snapshot.text && currentDraft.date === snapshot.date) return currentDraft;
    draftChain.current = draftChain.current.catch(() => null).then(async () => {
      const existing = usableDraft();
      if (existing && existing.content === snapshot.text && existing.date === snapshot.date) return existing;
      if (editorContextRef.current.identityKey && editorContextRef.current.identityKey !== callIdentityKey) return null;
      const result = await api.saveLogDraft(draftId, {
        ownerKey,
        scope,
        caseId: null,
        date: snapshot.date,
        content: snapshot.text,
        ...(existing ? { expectedVersion: existing.version } : {})
      });
      if (activeDraftKey.current === operationDraftKey) {
        draftRef.current = result.draft;
        setDailyDraft(result.draft);
        if (editorContextRef.current.identityKey === callIdentityKey) {
          editorContextRef.current = { ...editorContextRef.current, draft: result.draft };
        }
      }
      return result.draft;
    });
    return draftChain.current;
  }

  useEffect(() => {
    let active = true;
    api.getDailyCaseLogs().then((data) => {
      if (!active) return;
      setLogs(data.logs);
      setPending(data.pending);
    }).catch((err: Error) => { if (active) setError(`日志读取失败：${err.message}`); });
    api.getCollabStatus().then((status) => { if (active) setCollabStatus(status); }).catch(() => undefined);
    return () => { active = false; };
  }, []);

  // N03：切换署名/模式前先冻结并保存旧稿，清空旧视图后再加载新身份草稿，加载完成前禁止自动保存。
  useEffect(() => {
    const seq = ++identityLoadSeq.current;
    let active = true;
    const previous = editorContextRef.current;
    const nextKey = `${author?.id || ''}:${ownerKey}:${scope}`;
    void (async () => {
      const changedIdentity = Boolean(previous.identityKey) && previous.identityKey !== nextKey;
      setSwitchingIdentity(true);
      if (changedIdentity) {
        const sameAuthorHandoff = previous.authorId === (author?.id || '') && (handoffConflictRef.current || unassignedHandoffActiveRef.current);
        if (previous.text.trim() && previous.ownerKey && !sameAuthorHandoff) {
          const oldDraftId = caseLogDraftId(previous.ownerKey, null);
          try {
            await api.saveLogDraft(oldDraftId, {
              ownerKey: previous.ownerKey,
              scope: previous.scope,
              caseId: null,
              date: previous.date,
              content: previous.text,
              ...(previous.draft ? { expectedVersion: previous.draft.version } : {})
            });
          } catch (err) {
            // 旧稿保存失败时保留可复制原文，绝不把旧身份正文写入新身份草稿。
            setOldDraftRecovery({ text: previous.text, date: previous.date });
            setDraftError(`切换前旧身份草稿保存失败：${err instanceof Error ? err.message : String(err)}；旧稿已保留，可复制后重试，未写入新身份。`);
          }
        }
      }
      if (!active || seq !== identityLoadSeq.current) return;
      const preClearText = latestEditor.current.text;
      const preClearDate = latestEditor.current.date;
      draftRef.current = null;
      setDailyDraft(null);
      handoffConflictRef.current = false;
      setHandoffConflict(null);
      setText('');
      setRecordDate(localDateString());
      setDraftError('');
      if (!ownerKey) {
        editorContextRef.current = {
          identityKey: nextKey, authorId: author?.id || '', ownerKey, scope, draftId: '',
          text: '', date: localDateString(), draft: null
        };
        setSwitchingIdentity(false);
        return;
      }
      try {
        const { drafts } = await api.listLogDrafts({ ownerKey, caseId: null });
        if (!active || seq !== identityLoadSeq.current) return;
        const restored = drafts.find((draft) => draft.caseId === null && !draft.logId && draft.scope === scope);
        const usable = restored && !readStagedDigests().includes(simpleTextDigest(restored.content)) ? restored : null;
        const liveText = latestEditor.current.text.trim() ? latestEditor.current.text : preClearText;
        const liveDate = latestEditor.current.text.trim() ? latestEditor.current.date : preClearDate;
        const currentText = liveText;
        const currentDate = liveDate;
        draftLoadFailedRef.current = false;
        const pendingConflict = author?.id ? pendingAuthorHandoffConflicts.get(author.id) : undefined;
        const conflictSourceText = unassignedHandoffActiveRef.current
          ? currentText
          : (pendingConflict?.text || '');
        const conflictSourceDate = unassignedHandoffActiveRef.current
          ? currentDate
          : (pendingConflict?.date || currentDate);
        if (
          (unassignedHandoffActiveRef.current || Boolean(pendingConflict)) &&
          usable &&
          usable.content.trim() &&
          conflictSourceText.trim() &&
          usable.content.trim() !== conflictSourceText.trim()
        ) {
          if (author?.id) pendingAuthorHandoffConflicts.delete(author.id);
          // R3-01：目标律师已有不同的服务端草稿时绝不自动覆写；保留新稿在输入框，暂停自动保存并展示三选一。
          handoffConflictRef.current = true;
          setHandoffConflict({ draft: usable, handoffText: conflictSourceText, handoffDate: conflictSourceDate || localDateString() });
          draftRef.current = null;
          setDailyDraft(null);
          setText(conflictSourceText);
          setRecordDate(conflictSourceDate || localDateString());
          setMessage('检测到该律师已有未发草稿，已暂停自动保存；请选择合并、覆盖或保留原稿。');
          editorContextRef.current = {
            identityKey: nextKey, authorId: author?.id || '', ownerKey, scope,
            draftId: caseLogDraftId(ownerKey, null), text: conflictSourceText, date: conflictSourceDate || localDateString(), draft: null
          };
          return;
        }
        if (pendingConflict && author?.id) {
          pendingAuthorHandoffConflicts.delete(author.id);
          draftRef.current = usable;
          setDailyDraft(usable);
          const restoredText = pendingConflict.text;
          const restoredDate = pendingConflict.date || localDateString();
          setText(restoredText);
          setRecordDate(restoredDate);
          editorContextRef.current = {
            identityKey: nextKey, authorId: author?.id || '', ownerKey, scope,
            draftId: caseLogDraftId(ownerKey, null), text: restoredText, date: restoredDate, draft: usable
          };
          return;
        }
        const nextText = currentText.trim() ? currentText : (usable?.content || '');
        const nextDate = currentText.trim() ? (currentDate || localDateString()) : (usable?.date || localDateString());
        draftRef.current = usable;
        setDailyDraft(usable);
        setText(nextText);
        setRecordDate(nextDate);
        editorContextRef.current = {
          identityKey: nextKey, authorId: author?.id || '', ownerKey, scope,
          draftId: caseLogDraftId(ownerKey, null), text: nextText, date: nextDate, draft: usable
        };
        if (unassignedHandoffActiveRef.current) unassignedHandoffActiveRef.current = false;
      } catch (err) {
        if (active && seq === identityLoadSeq.current) {
          const preservedText = latestEditor.current.text.trim() ? latestEditor.current.text : preClearText;
          const preservedDate = latestEditor.current.text.trim() ? latestEditor.current.date : preClearDate;
          if (unassignedHandoffActiveRef.current) draftLoadFailedRef.current = true;
          setDraftError(`本机草稿读取失败：${err instanceof Error ? err.message : String(err)}`);
          setText(preservedText);
          setRecordDate(preservedDate || localDateString());
          editorContextRef.current = {
            identityKey: nextKey, authorId: author?.id || '', ownerKey, scope,
            draftId: caseLogDraftId(ownerKey, null), text: preservedText, date: preservedDate || localDateString(), draft: null
          };
        }
      } finally {
        if (active && seq === identityLoadSeq.current) setSwitchingIdentity(false);
      }
    })();
    return () => { active = false; };
    // 只由真实身份/范围切换触发，不随每次输入重置。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [author?.id, ownerKey, scope]);

  const handoffConsumedRef = useRef(false);
  // R2-03：仅允许「未署名 -> 首次就地署名」一次性内存认领当前未提交原文；已有署名 A→B 严格隔离。
  useEffect(() => {
    if (handoffConsumedRef.current || !author?.id) return;
    handoffConsumedRef.current = true;
    const handoff = consumeUnassignedDraftHandoff(author.id);
    if (!handoff) return;
    unassignedHandoffActiveRef.current = true;
    latestEditor.current = { text: handoff.text, date: handoff.date };
    editorContextRef.current = { ...editorContextRef.current, text: handoff.text, date: handoff.date };
    setText(handoff.text);
    setRecordDate(handoff.date);
    setMessage('已保留未署名时输入的原文；请核对后记录。');
  }, [author?.id]);
  const resolveHandoffConflict = (mode: 'merge' | 'overwrite' | 'restore') => {
    const conflict = handoffConflict;
    if (!conflict) return;
    const usable = conflict.draft;
    const currentNewText = latestEditor.current.text.trim() ? latestEditor.current.text : conflict.handoffText;
    handoffConflictRef.current = false;
    unassignedHandoffActiveRef.current = false;
    draftLoadFailedRef.current = false;
    setHandoffConflict(null);
    if (mode === 'restore') {
      draftRef.current = usable;
      setDailyDraft(usable);
      const restoredDate = usable.date || localDateString();
      setText(usable.content);
      setRecordDate(restoredDate);
      editorContextRef.current = { ...editorContextRef.current, text: usable.content, date: restoredDate, draft: usable };
      setMessage('已保留该律师原有草稿；未署名新稿未写入。');
      return;
    }
    const nextText = mode === 'merge'
      ? [usable.content.trimEnd(), currentNewText.trim()].filter(Boolean).join('\n\n')
      : currentNewText;
    const nextDate = conflict.handoffDate || localDateString();
    draftRef.current = usable;
    setDailyDraft(usable);
    setText(nextText);
    setRecordDate(nextDate);
    editorContextRef.current = { ...editorContextRef.current, text: nextText, date: nextDate, draft: usable };
    setMessage(mode === 'merge' ? '已合并原有草稿与未署名原文；将按现有草稿版本保存，请核对。' : '已采用未署名原文；将按现有草稿版本覆盖保存，请核对。');
  };

  useEffect(() => {
    if (!text.trim() || stagingIntake || switchingIdentity || handoffConflict || draftLoadFailedRef.current || handedOffCourtSmsRef.current === text) return;
    const timer = window.setTimeout(() => {
      // 2 秒内已转交法院短信、正在切换署名、存在交接冲突或正在提交业务动作时取消本次自动存草稿。
      if (handedOffCourtSmsRef.current || actionLockRef.current || switchingIdentity || handoffConflictRef.current || draftLoadFailedRef.current) return;
      void persistDailyDraft().then(() => setDraftError('')).catch((err) => setDraftError(`本机草稿保存失败：${err instanceof Error ? err.message : String(err)}`));
    }, 2000);
    return () => window.clearTimeout(timer);
    // persistDailyDraft 读取最新 ref；只由输入和身份变化触发防抖，暂存/转交期间停止自动保存。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, recordDate, author?.id, ownerKey, scope, stagingIntake, switchingIdentity, handoffConflict]);

  useEffect(() => registerWorkAuthorDirtyGuard(() => Boolean(latestEditor.current.text.trim())), []);

  useEffect(() => registerAuthorChangeFlush(async () => {
    const snapshot = latestEditor.current;
    if (handoffConflictRef.current) {
      if (author?.id) pendingAuthorHandoffConflicts.set(author.id, { text: snapshot.text, date: snapshot.date });
      return true;
    }
    if (!snapshot.text.trim()) return true;
    if (!author?.id) {
      if (hasStagedUnassignedDraftHandoff()) return true;
      try {
        const saved = await persistDailyDraft(snapshot);
        if (!saved) {
          setDraftError('切换署名前未署名草稿未能落盘；原文保留在输入框，请重试或改用就地选择署名。');
          return false;
        }
        return true;
      } catch (err) {
        setDraftError(`切换署名前未署名草稿保存失败：${err instanceof Error ? err.message : String(err)}；原文仍保留在输入框。`);
        return false;
      }
    }
    try {
      const saved = await persistDailyDraft(snapshot);
      return Boolean(saved);
    } catch (err) {
      setDraftError(`切换署名前旧身份草稿保存失败：${err instanceof Error ? err.message : String(err)}；原文仍保留在输入框。`);
      return false;
    }
    // persistDailyDraft 读取最新 ref；只在身份/范围变化时重新登记，避免每次输入重复注册。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [author?.id, ownerKey, scope, draftId, switchingIdentity]);

  useEffect(() => () => {
    if (handedOffUnassignedRef.current || hasStagedUnassignedDraftHandoff() || handoffConflictRef.current || draftLoadFailedRef.current) return;
    const frozen = editorContextRef.current;
    if (!frozen.text.trim() || !frozen.ownerKey) return;
    void api.saveLogDraft(caseLogDraftId(frozen.ownerKey, null), {
      ownerKey: frozen.ownerKey,
      scope: frozen.scope,
      caseId: null,
      date: frozen.date,
      content: frozen.text,
      ...(frozen.draft ? { expectedVersion: frozen.draft.version } : {})
    }).catch(() => undefined);
  }, []);

  function applyBatch(batch: DailyCaseLogBatch) {
    const records = batch.items.flatMap((item) => item.log?.date === localDateString() ? [item.log] : []);
    setLogs((current) => [...records, ...current.filter((entry) => !records.some((record) => record.id === entry.id))]);
    setPending((current) => {
      const remaining = current.filter((item) => item.id !== batch.id);
      return batch.items.some((item) => item.status === 'pending') ? [batch, ...remaining] : remaining;
    });
  }

  async function finishDailyOperation(operation: LogOperationInput, batch?: DailyCaseLogBatch) {
    let resolved = batch;
    if (!resolved) {
      const data = await api.getDailyCaseLogs(operation.date);
      setLogs(data.logs);
      setPending(data.pending);
    } else {
      applyBatch(resolved);
    }
    let cleanupError = '';
    const latestDraft = draftRef.current;
    if (latestDraft && shouldDiscardSubmittedDraft({
      draftId: latestDraft.draftId,
      draftVersion: latestDraft.version,
      date: operation.date,
      content: operation.content
    }, latestDraft)) {
      try {
        const result = await api.discardLogDraft(latestDraft.draftId, {
          ownerKey: latestDraft.ownerKey, expectedVersion: latestDraft.version, operationId: operation.operationId
        });
        if (result.ok) {
          draftRef.current = null;
          setDailyDraft(null);
        }
      } catch (err) {
        cleanupError = `正式记录已完成，但对应草稿清理失败：${err instanceof Error ? err.message : String(err)}；原稿仍保留。`;
      }
    }
    setPendingOperationId('');
    if (latestEditor.current.text === operation.content && latestEditor.current.date === operation.date && !cleanupError) {
      setText('');
      setRecordDate(localDateString());
      submission.current = null;
    }
    if (resolved) {
      const saved = resolved.items.filter((item) => item.status === 'logged').length;
      const waiting = resolved.items.length - saved;
      setMessage(resolved.mode === 'manual'
        ? '已保留原文，请选择要归入的案件，或勾选未委托记入团队任务。'
        : [saved && `已归档 ${saved} 条`, waiting && `${waiting} 条需选择案件或勾选未委托`].filter(Boolean).join('，'));
    } else {
      setMessage('原操作已确认，已重新读取每日记录。');
    }
    if (collabStatus.mode === 'remote') setMessage((current) => `${current} 当前每日接口未返回中央回执，不标记“已同步”。`);
    if (cleanupError) setError(cleanupError);
  }

  async function checkDailyOperation() {
    if (!pendingOperationId || working) return;
    setWorking(true);
    setError('');
    try {
      const result = await api.getCollabOperation(pendingOperationId);
      setPendingState(result.state || 'unknown');
      if (isCommittedOperation(result) && submission.current?.operationId === pendingOperationId) {
        await finishDailyOperation(submission.current);
      } else {
        setMessage(result.state === 'not_found'
          ? '权威回查未找到原记录；可重新提交完全相同的原文，仍复用原操作号。'
          : `原记录状态为 ${result.state || 'unknown'}，未自动重发，原文和草稿仍保留。`);
      }
    } catch (err) {
      setError(`原操作回查失败：${err instanceof Error ? err.message : String(err)}；继续保留待核实状态。`);
    } finally {
      setWorking(false);
    }
  }

  async function clearHandedOffCourtSms(raw: string): Promise<void> {
    handedOffCourtSmsRef.current = '';
    setText((current) => (current === raw ? '' : current));
    rememberStagedDigest(raw);
    setMessage('法院短信已由收件箱受理，原文已从记日志输入框移除。');
    const draft = draftRef.current;
    if (draft && draft.content.trim() === raw.trim()) {
      try {
        await api.discardLogDraft(draft.draftId, {
          ownerKey: draft.ownerKey,
          expectedVersion: draft.version,
          operationId: `court-sms-handoff:${simpleTextDigest(raw)}`
        });
        draftRef.current = null;
        setDailyDraft(null);
      } catch (err) {
        setDraftError(`法院短信已受理，但对应日志草稿清理失败：${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  async function record(event: React.FormEvent) {
    event.preventDefault();
    const raw = text;
    if (handoffConflictRef.current) { setError('请先处理未署名原文与当前律师已有草稿的冲突。'); return; }
    if (!raw.trim() || working || stagingIntake || switchingIdentity || actionLockRef.current) return;
    actionLockRef.current = true;
    try {
      const route = routeUniversalInput(raw, Boolean(author));
      if (route.kind === 'intake' && onOpenIntake) {
        // 路由判空可使用 trim，但交给收件链的必须是用户原文（含 CRLF 与首尾空白）。
        // 不在此处立即清空输入：保留到收件箱明确受理回调，避免先清空后丢稿；等待期间不自动存草稿。
        submission.current = null;
        handedOffCourtSmsRef.current = raw;
        onOpenIntake({
          ...route.request,
          text: raw,
          onAccepted: () => { void clearHandedOffCourtSms(raw); }
        });
        setError('');
        setMessage('已识别为法院短信，正在收件箱中处理；确认受理后自动清空输入，原文不会重复写入工作日志。');
        return;
      }
      if (!author) return;
      const operation = reuseLogOperation(submission.current, {
        date: recordDate,
        content: raw,
        authorId: author.id
      }, () => newLogOperationId('daily'));
      if (pendingOperationId === operation.operationId && !['not_found', 'rejected'].includes(pendingState)) {
        setError('该原文已有操作待核实，请先回查原操作号；修改后的新输入会生成独立操作。');
        return;
      }
      submission.current = operation;
      setWorking(true);
      setError('');
      setMessage('');
      try {
        const draft = await persistDailyDraft({ text: raw, date: operation.date });
        if (!draft) throw new Error('提交前本机草稿未能落盘');
        const batch = await api.recordDailyCaseLog({
          date: operation.date,
          text: operation.content,
          operationId: operation.operationId,
          authorId: operation.authorId
        });
        await finishDailyOperation(operation, batch);
      } catch (err) {
        const uncertain = !(err instanceof ApiError) || err.status === 0 || err.status >= 500;
        if (uncertain) {
          setPendingOperationId(operation.operationId);
          setPendingState('unknown');
          setError(`记录结果待核实：${err instanceof Error ? err.message : String(err)}；原文和固定操作号已保留，请先回查，不会自动重发。`);
        } else {
          if (pendingOperationId === operation.operationId) setPendingOperationId('');
          setError(`记录失败：${err instanceof Error ? err.message : String(err)}；原文与草稿仍保留。`);
        }
      } finally {
        setWorking(false);
      }
    } finally {
      actionLockRef.current = false;
    }
  }

  /**
   * 作为材料收件：先把原文按原字节暂存本机并回读校验，收到可读回执后才清空提交版本。
   * 期间新输入不被清空；写盘失败或回读失败保留原输入；同一原文重试复用原操作号。
   */
  async function sendMaterial() {
    const raw = text;
    if (!raw.trim() || working || stagingIntake || switchingIdentity || actionLockRef.current || (!onOpenIntake && !onOpenStagedIntake)) return;
    actionLockRef.current = true;
    const digest = await stableTextDigest(raw);
    const prior = stageSubmission.current;
    let operationId = prior && prior.raw === raw ? prior.operationId : '';
    if (!operationId) {
      try {
        const stored = window.localStorage.getItem(`${STAGE_OP_KEY_PREFIX}${digest}`);
        if (stored) operationId = stored;
      } catch { /* ignore */ }
    }
    if (!operationId) operationId = `intake-stage:${ownerKey}:${digest.slice(0, 32)}`;
    try { window.localStorage.setItem(`${STAGE_OP_KEY_PREFIX}${digest}`, operationId); } catch { /* ignore */ }
    stageSubmission.current = { raw, operationId };
    submission.current = null;
    setStagingIntake(true);
    setError('');
    setStageMessage('正在保存…');
    setStageIntent({ raw, operationId, status: 'processing' });
    try {
      const result = await api.stageIntakeText({ text: raw, operationId });
      // 只清空「仍等于本次提交原文」的编辑框；等待期间的新输入原样保留。
      setText((current) => (current === raw ? '' : current));
      setStageMessage('已存本机，待分析');
      setMessage(`已存本机，待分析：${result.originalFileName}`);
      setError('');
      rememberStagedDigest(raw);
      setStageIntent(null);
      try { window.localStorage.removeItem(`${STAGE_OP_KEY_PREFIX}${digest}`); } catch { /* ignore */ }
      stageSubmission.current = null;
      // 作为材料收件成功后同步清理服务端日志草稿，避免刷新后同一原文又作为日志草稿恢复。
      const draft = draftRef.current;
      if (draft && (draft.content === raw || draft.content.trim() === raw.trim())) {
        try {
          await api.discardLogDraft(draft.draftId, {
            ownerKey: draft.ownerKey,
            expectedVersion: draft.version,
            operationId: result.operationId || operationId
          });
          draftRef.current = null;
          setDailyDraft(null);
        } catch (err) {
          setDraftError(`材料已存本机，但对应日志草稿清理失败：${err instanceof Error ? err.message : String(err)}`);
        }
      }
      if (onOpenStagedIntake) onOpenStagedIntake(result.intakeId);
    } catch (err) {
      setStageMessage('');
      const message = err instanceof Error ? err.message : String(err);
      // 原件指纹变化属于旧操作号作废：清除本地暂存操作号，允许同一原文重新生成新操作号提交。
      if (err instanceof ApiError && err.code === 'INTAKE_ORIGINAL_CHANGED') {
        try { window.localStorage.removeItem(`${STAGE_OP_KEY_PREFIX}${digest}`); } catch { /* ignore */ }
        stageSubmission.current = null;
        setStageIntent({ raw, operationId, status: 'failed', message });
      } else {
        setStageIntent({ raw, operationId, status: 'unknown', message });
      }
      setError(`收件保存失败：${message}；原文仍保留在输入框，可复制或核对后重试保存。`);
    } finally {
      setStagingIntake(false);
      actionLockRef.current = false;
    }
  }

  async function verifyStageIntent() {
    const target = stageIntent;
    if (!target || stagingIntake || working || actionLockRef.current) return;
    actionLockRef.current = true;
    setStagingIntake(true);
    setStageIntent({ ...target, status: 'processing' });
    try {
      const result = await api.stageIntakeText({ text: target.raw, operationId: target.operationId });
      rememberStagedDigest(target.raw);
      setText((current) => (current === target.raw ? '' : current));
      setStageIntent(null);
      setStageMessage('已存本机，待分析');
      setMessage(`已核实并找回暂存材料：${result.originalFileName}`);
      setError('');
      stageSubmission.current = null;
      const draft = draftRef.current;
      if (draft && (draft.content === target.raw || draft.content.trim() === target.raw.trim())) {
        try {
          await api.discardLogDraft(draft.draftId, {
            ownerKey: draft.ownerKey, expectedVersion: draft.version, operationId: result.operationId || target.operationId
          });
          draftRef.current = null;
          setDailyDraft(null);
        } catch { /* 草稿保留 */ }
      }
      if (onOpenStagedIntake) onOpenStagedIntake(result.intakeId);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setStageIntent({ ...target, status: 'unknown', message });
      setError(`暂存结果仍未核实：${message}；原文保留在本卡片，可复制，不会重复暂存。`);
    } finally {
      setStagingIntake(false);
      actionLockRef.current = false;
    }
  }

  function restoreStageIntentToInput() {
    if (!stageIntent) return;
    if (latestEditor.current.text.trim() && latestEditor.current.text !== stageIntent.raw) {
      setMessage('当前编辑框已有其他文字，未覆盖；请先复制旧稿或另开空白稿后再恢复。');
      return;
    }
    setText(stageIntent.raw);
    setRecordDate(localDateString());
  }

  async function assign(batchId: string, itemId: string) {
    const unengaged = unengagedItems[itemId] === true;
    const caseId = chosenCases[itemId];
    if ((!unengaged && !caseId) || working) return;
    setWorking(true);
    setError('');
    const operationId = `daily-assign:${batchId}:${itemId}:${unengaged ? 'unengaged' : caseId}`;
    try {
      applyBatch(await api.assignDailyCaseLog(unengaged
        ? { batchId, itemId, unengaged: true, operationId }
        : { batchId, itemId, caseId, operationId }));
      setMessage(unengaged ? '已记为未委托事项，并计入团队任务。' : '已归入所选案件。');
    } catch (err) {
      setError(`归档失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setWorking(false);
    }
  }

  async function cancelPending(content: string) {
    if (!cancelTarget || working) return;
    const target = cancelTarget;
    setWorking(true);
    setError('');
    setMessage('');
    try {
      await api.cancelDailyCaseLog(target);
      setPending((current) => removePendingDailyCaseLogItem(current, target.batchId, target.itemId));
      setChosenCases((current) => {
        const next = { ...current };
        delete next[target.itemId];
        return next;
      });
      setUnengagedItems((current) => {
        const next = { ...current };
        delete next[target.itemId];
        return next;
      });
      setText((current) => current ? `${current}\n${content}` : content);
      submission.current = null;
      setCancelTarget(null);
      setMessage('已撤销，原文已放回编辑框，可以继续修改或记录其他工作。');
    } catch (err) {
      setError(`撤销失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setWorking(false);
    }
  }

  const sortedLogs = [...logs].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const pendingItems = pending.flatMap((batch) =>
    batch.items.filter((item) => item.status === 'pending').map((item) => ({ batch, item }))
  );
  const currentOperationPending = Boolean(submission.current
    && submission.current.date === recordDate
    && submission.current.content === text
    && submission.current.operationId === pendingOperationId
    && !['not_found', 'rejected'].includes(pendingState));
  const copyOldDraft = async () => {
    if (!oldDraftRecovery) return;
    try {
      await navigator.clipboard.writeText(oldDraftRecovery.text);
      setMessage('已复制切换前旧稿，可粘贴到需要的位置。');
    } catch {
      setMessage('剪贴板不可用：请从旧稿提示中手工选中复制。');
    }
  };
  const stageIntentCard = stageIntent ? (
    <div role="status" className="mt-2 rounded-md border border-amber-200 bg-amber-50 p-2 text-[11px] text-amber-900 space-y-1">
      <div className="font-medium">材料收件暂存：{stageIntent.status === 'processing' ? '正在保存…' : stageIntent.status === 'failed' ? '保存未完成（原文已保留）' : '结果待核实（可能已落盘）'}</div>
      <div className="text-[10px] text-amber-800">操作号：{stageIntent.operationId} · 摘要：{simpleTextDigest(stageIntent.raw)}</div>
      {stageIntent.message && <div>原因：{stageIntent.message}</div>}
      <pre className="max-h-28 overflow-auto whitespace-pre-wrap break-all rounded bg-white p-1.5 text-slate-700">{stageIntent.raw}</pre>
      <div className="flex flex-wrap gap-2">
        {stageIntent.status !== 'processing' && (
          <button type="button" disabled={stagingIntake} onClick={() => void verifyStageIntent()} className="rounded border border-amber-300 bg-white px-2 py-0.5 cursor-pointer disabled:opacity-50">核验暂存结果</button>
        )}
        <button type="button" onClick={() => void navigator.clipboard.writeText(stageIntent.raw).catch(() => undefined)} className="rounded border border-slate-300 bg-white px-2 py-0.5 text-slate-700 cursor-pointer">复制原文</button>
        <button type="button" onClick={restoreStageIntentToInput} className="rounded border border-slate-300 bg-white px-2 py-0.5 text-slate-700 cursor-pointer">恢复到空白稿</button>
      </div>
    </div>
  ) : null;
  const identitySwitchNotice = (
    <>
      {switchingIdentity && <p role="status" className="mt-2 text-xs text-amber-700">正在保存旧身份草稿并切换署名，加载完成前不会自动保存新内容…</p>}
      {oldDraftRecovery && (
        <div role="alert" className="mt-2 rounded-md border border-rose-200 bg-rose-50 p-2 text-[11px] text-rose-800 space-y-1">
          <div>切换前旧稿未能保存（{oldDraftRecovery.date}）。旧稿已保留，绝不会写入新身份草稿：</div>
          <pre className="max-h-32 overflow-auto whitespace-pre-wrap break-all rounded bg-white p-1.5 text-slate-700">{oldDraftRecovery.text}</pre>
          <div className="flex gap-2">
            <button type="button" onClick={() => void copyOldDraft()} className="rounded border border-rose-300 bg-white px-2 py-0.5 cursor-pointer">复制旧稿</button>
            <button type="button" onClick={() => setOldDraftRecovery(null)} className="rounded border border-slate-300 bg-white px-2 py-0.5 text-slate-600 cursor-pointer">知道了</button>
          </div>
        </div>
      )}
    </>
  );
  const inlineAuthorPanel = authorPanelOpen ? (
    <div className="mt-2 rounded-lg border border-[#e3bac4] bg-[#fdf5f7] p-3 text-[11px]" data-testid="daily-inline-author-panel">
      <div className="flex items-center justify-between gap-2">
        <strong className="text-slate-800">就地选择或新增署名律师</strong>
        <button type="button" onClick={() => setAuthorPanelOpen(false)} className="rounded border border-slate-200 bg-white px-2 py-0.5 text-slate-500 cursor-pointer">关闭（保留原稿）</button>
      </div>
      <p className="mt-1 text-slate-500">复用律师名册；同名按稳定 ID（末位编号）区分。选择或关闭都不会清空当前输入框原文。</p>
      {authorLoading && <p className="mt-2 text-slate-500">正在读取律师名册…</p>}
      <div className="mt-2 flex flex-wrap gap-1.5">
        {authorLawyers.map((lawyer) => (
          <button key={lawyer.id} type="button" onClick={() => void chooseAuthor(lawyer)} className={`rounded border px-2 py-1 cursor-pointer ${author?.id === lawyer.id ? 'border-[#a61e3c] bg-white text-[#9f1e3a]' : 'border-slate-300 bg-white text-slate-700'}`}>
            {lawyer.name} · {lawyer.title} · #{lawyer.id.slice(-6)}
          </button>
        ))}
        {!authorLoading && authorLawyers.length === 0 && <span className="text-slate-500">名册暂无律师，可在右侧新增。</span>}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <input aria-label="新增署名律师姓名" value={newAuthorName} onChange={(event) => setNewAuthorName(event.target.value)} placeholder="新增律师姓名" className="field-control min-w-32 px-2 py-1 text-[11px]" />
        <input aria-label="新增署名律师电话" value={newAuthorPhone} onChange={(event) => setNewAuthorPhone(event.target.value)} placeholder="电话（可选）" className="field-control min-w-28 px-2 py-1 text-[11px]" />
        <button type="button" disabled={newAuthorBusy} onClick={() => void createAuthor()} className="btn-secondary px-2.5 py-1 text-[11px] cursor-pointer disabled:opacity-50">{newAuthorBusy ? '新增中…' : '新增并设为署名'}</button>
      </div>
      {authorPanelError && <p role="alert" className="mt-1 text-rose-700">{authorPanelError}</p>}
    </div>
  ) : null;
  const recoveryStatus = <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px]" data-testid="daily-log-recovery-status">
    {dailyDraft && <span role="status" className="rounded border border-blue-200 bg-blue-50 px-2 py-0.5 text-blue-800">本机草稿 v{dailyDraft.version} · {new Date(dailyDraft.updatedAt).toLocaleString('zh-CN')} · 仅本机，提交状态需核对</span>}
    {pendingOperationId && <span role="status" className="rounded border border-amber-300 bg-amber-50 px-2 py-0.5 text-amber-900">待核实（{pendingState}） · {pendingOperationId}</span>}
    {pendingOperationId && <button type="button" disabled={working} onClick={() => void checkDailyOperation()} className="btn-secondary px-2 py-0.5 cursor-pointer">回查原操作</button>}
    {draftError && <span role="alert" className="text-rose-700">{draftError}</span>}
  </div>;

  const handoffConflictPanel = handoffConflict ? (
    <div role="alert" data-testid="daily-handoff-conflict" className="mb-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-[11px] text-amber-950 space-y-2">
      <div className="font-semibold">该律师已有未发出的工作日志草稿，已暂停自动保存，避免覆盖原稿。</div>
      <div className="grid gap-2 md:grid-cols-2">
        <div>
          <div className="font-medium text-slate-700">律师原有草稿（v{handoffConflict.draft.version}）</div>
          <pre className="mt-1 max-h-28 overflow-auto whitespace-pre-wrap break-all rounded bg-white p-1.5 text-slate-700">{handoffConflict.draft.content}</pre>
        </div>
        <div>
          <div className="font-medium text-slate-700">未署名时输入的新稿</div>
          <pre className="mt-1 max-h-28 overflow-auto whitespace-pre-wrap break-all rounded bg-white p-1.5 text-slate-700">{handoffConflict.handoffText}</pre>
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={() => resolveHandoffConflict('merge')} className="rounded bg-[#b42343] px-2.5 py-1 font-medium text-white cursor-pointer">合并两份内容</button>
        <button type="button" onClick={() => resolveHandoffConflict('overwrite')} className="rounded border border-amber-300 bg-white px-2.5 py-1 text-amber-900 cursor-pointer">使用未署名原文覆盖</button>
        <button type="button" onClick={() => resolveHandoffConflict('restore')} className="rounded border border-slate-300 bg-white px-2.5 py-1 text-slate-700 cursor-pointer">保留律师原稿</button>
      </div>
      <div className="text-[10.5px] text-amber-800">选择前不会自动保存，也不会改写服务端原有草稿。</div>
    </div>
  ) : null;

  if (isHero) {
    const previewLogs = sortedLogs.slice(0, 2);
    return (
      <section
        className="flex flex-col gap-3.5 rounded-2xl border border-[#e6e9f0] border-t-[3px] border-t-[#b42343] bg-white px-6 pb-4 pt-5 shadow-[0_6px_24px_rgba(180,35,67,0.06),0_1px_3px_rgba(23,36,58,0.04)]"
        aria-label="万能工作入口"
      >
        <div className="flex flex-col">
          <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#f9edf0] text-[#b42343]">
                <Inbox className="h-[18px] w-[18px]" />
              </div>
              <div>
                <h2 className="text-[18px] font-semibold tracking-[-0.02em] text-[#17243a]">万能工作入口</h2>
                <p className="mt-0.5 text-[12px] text-slate-500">记录工作、粘贴法院短信或材料原文；法院通知会自动转入收件箱</p>
              </div>
            </div>
            <button type="button" onClick={() => void openAuthorPicker()} className={`shrink-0 rounded-full border px-3 py-1 text-[12px] cursor-pointer ${author ? 'border-[#e6eaf0] bg-[#f5f7fa] text-[#526071]' : 'border-amber-200 bg-amber-50 text-amber-800'}`}>
              记录人：{author?.name || '未设置'} · 就地设置
            </button>
          </div>

          <form onSubmit={(event) => void record(event)} className="flex flex-none flex-col rounded-xl border border-[#e2c5ce] bg-[#fafbfc] px-4 py-3.5 transition-colors focus-within:bg-white">
            {handoffConflictPanel}
            <textarea
              aria-label="工作日志、法院短信或材料原文"
              value={text}
              disabled={working || switchingIdentity}
              onChange={(event) => setText(event.target.value)}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
                  event.preventDefault();
                  if (text.trim() && (author || detectedCourtSms) && !working) {
                    event.currentTarget.form?.requestSubmit();
                  }
                }
              }}
              rows={3}
              maxLength={20000}
              placeholder="记录工作、粘贴法院短信或材料原文；法院短信会自动进入收件箱…"
              className="hero-log-textarea h-[118px] min-h-[118px] max-h-[118px] w-full flex-none resize-none bg-transparent text-[14px] leading-7 text-slate-800 outline-none placeholder:text-slate-400"
            />
            <div className="mt-3 flex shrink-0 flex-wrap items-center justify-between gap-2.5 border-t border-[#eef0f4] pt-3">
              <div className="flex flex-wrap items-center gap-2 text-[12px] text-slate-400">
                <span className={`rounded border px-2 py-0.5 ${detectedCourtSms ? 'border-[#e7c9d2] bg-[#fdf6f8] font-medium text-[#9f1e3a]' : 'border-[#e5e8ef] bg-white text-[#526071]'}`}>
                  {detectedCourtSms ? '已识别：法院短信 → 收件箱' : '工作日志支持多案混记'}
                </span>
                <span className="rounded border border-[#e5e8ef] bg-white px-2 py-0.5 text-[#526071]">其他文本可手动收件</span>
                <span className="hidden sm:inline">⌘ / Ctrl + Enter</span>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {onOpenIntake && (
                  <button
                    type="button"
                    disabled={working || stagingIntake || switchingIdentity || !text.trim()}
                    onClick={() => void sendMaterial()}
                    className="btn-secondary flex h-9 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-[12px] font-medium disabled:opacity-50"
                  >
                    <Inbox className="h-3.5 w-3.5" />
                    {stagingIntake ? '正在保存…' : '作为材料收件'}
                  </button>
                )}
                <button
                  type="submit"
                  disabled={working || stagingIntake || switchingIdentity || Boolean(handoffConflict) || !text.trim() || currentOperationPending || (!author && !detectedCourtSms) || (detectedCourtSms && !onOpenIntake)}
                  className="brand-primary flex h-9 cursor-pointer items-center gap-1.5 rounded-lg px-4 text-[13px] font-semibold text-white shadow-[0_3px_10px_rgba(180,35,67,0.22)] disabled:opacity-50"
                >
                  <Send className="h-3.5 w-3.5" />
                  {working ? '处理中…' : detectedCourtSms ? '转入收件箱' : '识别并记录'}
                </button>
              </div>
            </div>
          </form>

          {!author && !authorPanelOpen && <p className="mt-2 text-[11px] text-amber-700">保存工作日志前请选择署名（可就地选择或新增，无需离开本页）；法院短信和材料收件无需署名。<button type="button" onClick={() => void openAuthorPicker()} className="ml-1 underline cursor-pointer">就地选择或新增署名</button></p>}
          {inlineAuthorPanel}
          {identitySwitchNotice}
          {stageIntentCard}
          {recoveryStatus}
          {stageMessage && <p role="status" className="mt-2 text-xs text-slate-600">{stageMessage === '正在保存…' ? '正在保存…' : '已存本机，待分析'}</p>}
          {message && <p role="status" className="mt-2 text-xs text-slate-600">{message}</p>}
          {error && <p role="alert" className="mt-2 text-xs text-rose-700">{error}</p>}

          {pendingItems.map(({ batch, item }) => {
            const suggested = new Set(item.candidates.map((candidate) => candidate.caseId));
            const ordered = [...activeCases.filter((entry) => suggested.has(entry.id)), ...activeCases.filter((entry) => !suggested.has(entry.id))];
            return (
              <div key={item.id} className="mt-3 rounded-lg border border-amber-200 bg-amber-50/70 p-3 text-xs">
                <div className="flex items-center justify-between gap-3">
                  <h3 className="font-medium text-slate-800">待确认归口：这条记录归到哪个案件？</h3>
                  <button
                    type="button"
                    aria-label={`撤销此条：${item.content.slice(0, 30)}`}
                    disabled={working}
                    onClick={() => setCancelTarget({ batchId: batch.id, itemId: item.id })}
                    className="shrink-0 cursor-pointer rounded-md border border-slate-300 bg-white px-2.5 py-1 text-[11px] text-slate-600 hover:border-rose-300 hover:text-rose-700 disabled:opacity-50"
                  >
                    撤销此条
                  </button>
                </div>
                <p className="mt-1 whitespace-pre-wrap break-words text-slate-700">{item.content}</p>
                {suggested.size > 0 && <p className="mt-1 text-slate-500">候选案件：{item.candidates.map((candidate) => candidate.caseName).join('、')}</p>}
                {cancelTarget?.itemId === item.id && (
                  <div className="mt-2 rounded-md border border-rose-200 bg-white p-2.5" aria-label="撤销确认">
                    <p className="text-[11px] leading-5 text-slate-600">确定撤销这条待归口记录吗？原文会追加回上方编辑框；已保存的案件日志和团队任务不受影响。</p>
                    <div className="mt-2 flex gap-2">
                      <button
                        type="button"
                        aria-label={`确认撤销：${item.content.slice(0, 30)}`}
                        disabled={working}
                        onClick={() => void cancelPending(item.content)}
                        className="cursor-pointer rounded-md border border-rose-300 bg-rose-50 px-3 py-1.5 text-[11px] text-rose-700 disabled:opacity-50"
                      >
                        {working ? '撤销中…' : '确认撤销'}
                      </button>
                      <button
                        type="button"
                        disabled={working}
                        onClick={() => setCancelTarget(null)}
                        className="btn-secondary cursor-pointer px-3 py-1.5 text-[11px] disabled:opacity-50"
                      >
                        保留记录
                      </button>
                    </div>
                  </div>
                )}
                <label className="mt-2 flex w-fit cursor-pointer items-center gap-1.5 text-[11px] text-slate-600">
                  <input
                    type="checkbox"
                    aria-label={`未委托事项：${item.content.slice(0, 30)}`}
                    checked={unengagedItems[item.id] === true}
                    disabled={working}
                    onChange={(event) => setUnengagedItems((current) => ({ ...current, [item.id]: event.target.checked }))}
                  />
                  未委托事项（不归入案件，记入团队任务）
                </label>
                <div className="mt-2 flex items-start gap-2">
                  {unengagedItems[item.id] === true
                    ? <p className="min-w-0 flex-1 rounded-md border border-slate-200 bg-white px-3 py-2 text-[11px] text-slate-500">不归入案件；保存后出现在团队任务面板你的分栏，可办结、可改派。</p>
                    : <div className="min-w-0 flex-1"><SearchableCaseSelect cases={ordered} value={chosenCases[item.id] || ''} onChange={(value) => setChosenCases((current) => ({ ...current, [item.id]: value }))} /></div>}
                  <button
                    type="button"
                    disabled={working || (unengagedItems[item.id] !== true && !chosenCases[item.id])}
                    onClick={() => void assign(batch.id, item.id)}
                    className="btn-secondary shrink-0 cursor-pointer px-3 py-2 disabled:opacity-50"
                  >
                    {unengagedItems[item.id] === true ? '记入任务' : '归入此案'}
                  </button>
                </div>
              </div>
            );
          })}
        </div>

        <div className="shrink-0 border-t border-[#eff2f6] pt-3">
          <div className="mb-2 flex justify-end">
            <button type="button" onClick={() => openUnassignedHistory()} className="rounded border border-[#e3bac4] bg-[#fdf5f7] px-2 py-0.5 text-[11px] text-[#9f1e3a] cursor-pointer">
              未委托日志历史／已删（空列表也可找回）
            </button>
          </div>
          {sortedLogs.length === 0 ? (
            <div className="flex items-center justify-between text-[12px] text-slate-400">
              <span>今日最近记录</span>
              <span>暂无记录，输入上方文字即可开始</span>
            </div>
          ) : (
            <details className="group text-xs">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-[12px] text-slate-400 hover:text-slate-600">
                <span>今日最近记录（共 {sortedLogs.length} 条）</span>
                <span className="text-[#9f1e3a]">展开全部 →</span>
              </summary>
              <ul className="mt-2 max-h-60 divide-y divide-slate-100 overflow-y-auto thin-scroll pr-1">
                {sortedLogs.map((entry) => (
                  <li key={entry.id} className="py-2">
                    <div className="flex items-center justify-between gap-2">
                      {entry.caseId && activeCaseIds.has(entry.caseId)
                        ? <button type="button" onClick={() => onOpenCase(entry.caseId as string)} className="cursor-pointer font-medium text-[#9f1e3a] hover:underline">{entry.caseName}</button>
                        : <span className="font-medium text-slate-600">{entry.caseName}</span>}
                      <span className="flex items-center gap-2 text-[11px] text-slate-400">
                        {entry.authorName || '未署名'}
                        {entry.caseId === null && (
                          <button type="button" onClick={() => openUnassignedHistory(entry.id)} className="rounded border border-[#e3bac4] px-1.5 py-0.5 text-[#9f1e3a] cursor-pointer">历史／已删</button>
                        )}
                      </span>
                    </div>
                    {entry.caseRemoved && <span className="text-[11px] text-slate-500">原案件已移出</span>}
                    <p className="mt-1 whitespace-pre-wrap break-words text-slate-700">{entry.content}</p>
                  </li>
                ))}
              </ul>
            </details>
          )}
          {previewLogs.length > 0 && (
            <div className="mt-1.5 divide-y divide-dashed divide-[#edf0f5]">
              {previewLogs.map((entry) => (
                <div key={`pv-${entry.id}`} className="flex items-center justify-between gap-3 py-2 text-[12.5px]">
                  <div className="flex min-w-0 flex-1 items-center gap-2">
                    <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-600" />
                    {entry.caseId && activeCaseIds.has(entry.caseId)
                      ? <button type="button" onClick={() => onOpenCase(entry.caseId as string)} className="shrink-0 cursor-pointer font-medium text-[#17243a] hover:text-[#9f1e3a]">{entry.caseName}</button>
                      : <span className="shrink-0 font-medium text-slate-600">{entry.caseName}</span>}
                    <span className="truncate text-slate-500">{entry.content}</span>
                  </div>
                  <span className="shrink-0 text-[11.5px] text-slate-400 tabular-nums">
                    {formatArchivedTime(entry.createdAt)} · 已归档
                  </span>
                </div>
              ))}
            </div>
          )}
          {unassignedHistoryPanel}
        </div>
      </section>
    );
  }

  return (
    <section className="rounded-lg border border-slate-200 bg-white p-4" aria-label="记录日志">
      <div className="flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-[13px] font-semibold text-[#17243a]"><BookOpen className="h-4 w-4 text-[#a61e3c]" />记录日志</h2>
        <button type="button" onClick={() => openUnassignedHistory()} className="rounded border border-[#e3bac4] bg-[#fdf5f7] px-2 py-0.5 text-[11px] text-[#9f1e3a] cursor-pointer">未委托日志历史／已删</button>
      </div>
      <form onSubmit={(event) => void record(event)} className="mt-3 space-y-2">
        {handoffConflictPanel}
        <textarea aria-label="今天做了什么" value={text} disabled={working || switchingIdentity} onChange={(event) => setText(event.target.value)} rows={3} maxLength={20000} placeholder="今天做了什么？一段话可以记录多个案件，写上案名、案号或双方当事人更容易归类。" className="field-control w-full px-3 py-2 text-xs" />
        <div className="flex flex-wrap items-center gap-3">
          <button type="submit" disabled={working || stagingIntake || switchingIdentity || Boolean(handoffConflict) || !text.trim() || !author || currentOperationPending} className="brand-primary cursor-pointer px-3 py-1.5 text-xs text-white disabled:opacity-50">{working ? '处理中…' : currentOperationPending ? '待核实' : '识别并记录'}</button>
          {(onOpenIntake || onOpenStagedIntake) && (
            <button
              type="button"
              disabled={working || stagingIntake || switchingIdentity || !text.trim()}
              onClick={() => void sendMaterial()}
              className="btn-secondary cursor-pointer px-3 py-1.5 text-xs disabled:opacity-50"
            >
              {stagingIntake ? '正在保存…' : '作为材料收件'}
            </button>
          )}
          <span className="text-[11px] text-slate-500">记录人：<strong className={`font-medium ${author ? 'text-slate-800' : 'text-amber-700'}`}>{author?.name || '未设置'}</strong></span>
          {!author && !authorPanelOpen && <button type="button" onClick={() => void openAuthorPicker()} className="text-[11px] text-amber-700 underline cursor-pointer">就地选择或新增署名</button>}
          {message && <p role="status" className="text-xs text-slate-600">{message}</p>}
        </div>
        {error && <p role="alert" className="text-xs text-rose-700">{error}</p>}
        {identitySwitchNotice}
        {stageIntentCard}
        {recoveryStatus}
        {inlineAuthorPanel}
      </form>
      {pending.flatMap((batch) => batch.items.filter((item) => item.status === 'pending').map((item) => {
        const suggested = new Set(item.candidates.map((candidate) => candidate.caseId));
        const ordered = [...activeCases.filter((entry) => suggested.has(entry.id)), ...activeCases.filter((entry) => !suggested.has(entry.id))];
        return (
          <div key={item.id} className="mt-3 rounded-md border border-amber-200 bg-amber-50/60 p-3 text-xs">
            <div className="flex items-center justify-between gap-3">
              <h3 className="font-medium text-slate-800">这条记录归到哪个案件？</h3>
              <button
                type="button"
                aria-label={`撤销此条：${item.content.slice(0, 30)}`}
                disabled={working}
                onClick={() => setCancelTarget({ batchId: batch.id, itemId: item.id })}
                className="shrink-0 cursor-pointer rounded-md border border-slate-300 bg-white px-2.5 py-1 text-[11px] text-slate-600 hover:border-rose-300 hover:text-rose-700 disabled:opacity-50"
              >
                撤销此条
              </button>
            </div>
            <p className="mt-1 whitespace-pre-wrap break-words text-slate-700">{item.content}</p>
            {suggested.size > 0 && <p className="mt-1 text-slate-500">候选案件：{item.candidates.map((candidate) => candidate.caseName).join('、')}</p>}
            {cancelTarget?.itemId === item.id && (
              <div className="mt-2 rounded-md border border-rose-200 bg-white p-2.5" aria-label="撤销确认">
                <p className="text-[11px] leading-5 text-slate-600">确定撤销这条待归口记录吗？原文会追加回上方编辑框；已保存的案件日志和团队任务不受影响。</p>
                <div className="mt-2 flex gap-2">
                  <button
                    type="button"
                    aria-label={`确认撤销：${item.content.slice(0, 30)}`}
                    disabled={working}
                    onClick={() => void cancelPending(item.content)}
                    className="cursor-pointer rounded-md border border-rose-300 bg-rose-50 px-3 py-1.5 text-[11px] text-rose-700 disabled:opacity-50"
                  >
                    {working ? '撤销中…' : '确认撤销'}
                  </button>
                  <button
                    type="button"
                    disabled={working}
                    onClick={() => setCancelTarget(null)}
                    className="btn-secondary cursor-pointer px-3 py-1.5 text-[11px] disabled:opacity-50"
                  >
                    保留记录
                  </button>
                </div>
              </div>
            )}
            <label className="mt-2 flex w-fit items-center gap-1.5 text-[11px] text-slate-600 cursor-pointer">
              <input
                type="checkbox"
                aria-label={`未委托事项：${item.content.slice(0, 30)}`}
                checked={unengagedItems[item.id] === true}
                disabled={working}
                onChange={(event) => setUnengagedItems((current) => ({ ...current, [item.id]: event.target.checked }))}
              />
              未委托事项（不归入案件，记入团队任务）
            </label>
            <div className="mt-2 flex items-start gap-2">
              {unengagedItems[item.id] === true
                ? <p className="min-w-0 flex-1 rounded-md border border-slate-200 bg-white px-3 py-2 text-[11px] text-slate-500">不归入案件；保存后出现在团队任务面板你的分栏，可办结、可改派。</p>
                : <div className="min-w-0 flex-1"><SearchableCaseSelect cases={ordered} value={chosenCases[item.id] || ''} onChange={(value) => setChosenCases((current) => ({ ...current, [item.id]: value }))} /></div>}
              <button
                type="button"
                disabled={working || (unengagedItems[item.id] !== true && !chosenCases[item.id])}
                onClick={() => void assign(batch.id, item.id)}
                className="btn-secondary shrink-0 cursor-pointer px-3 py-2 disabled:opacity-50"
              >
                {unengagedItems[item.id] === true ? '记入任务' : '归入此案'}
              </button>
            </div>
          </div>
        );
      }))}
      {logs.length > 0 && (
        <details className="mt-3 border-t border-slate-100 pt-2 text-xs">
          <summary className="cursor-pointer font-medium text-slate-700">今日已记录（{logs.length}）</summary>
          <ul className="mt-1 divide-y divide-slate-100">
            {[...logs].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map((entry) => (
              <li key={entry.id} className="py-2">
                {entry.caseId && activeCaseIds.has(entry.caseId) ? <button type="button" onClick={() => onOpenCase(entry.caseId as string)} className="cursor-pointer font-medium text-[#9f1e3a] hover:underline">{entry.caseName}</button> : <span className="font-medium text-slate-600">{entry.caseName}</span>}
                {entry.caseRemoved && <span className="ml-2 text-slate-500">原案件已移出</span>}
                <p className="mt-1 whitespace-pre-wrap break-words text-slate-700">{entry.content}</p>
                <p className="mt-1 flex items-center gap-2 text-[11px] text-slate-400">
                  {entry.authorName || '未署名'}
                  {entry.caseId === null && (
                    <button type="button" onClick={() => openUnassignedHistory(entry.id)} className="rounded border border-[#e3bac4] px-1.5 py-0.5 text-[#9f1e3a] cursor-pointer">历史／已删</button>
                  )}
                </p>
              </li>
            ))}
          </ul>
        </details>
      )}
      {unassignedHistoryPanel}
    </section>
  );
}
