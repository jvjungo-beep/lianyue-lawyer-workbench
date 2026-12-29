import React, { useEffect, useRef, useState } from 'react';
import { AtSign, Brain, FileText, Loader2, Send, Trash2, X } from 'lucide-react';
import type { CaseDocument, CriminalReviewOperationView, QwenReasoningEffort } from '@litigation/shared';
import type { ExternalFileRef } from '../externalFileRefs';
import { CASE_QUICK_COMMANDS } from '../caseWorkspace';
import { CriminalReviewPanel } from './CriminalReviewPanel';
import { commandDraftKey, commandDraftOwnerKey, readCommandDraft } from '../commandDraft';
import { type FrozenCard, phaseLabel } from '../caseCommandController';
import { cardEvent, createFrozenWriter, loadCards } from '../frozenDraft';
import { api } from '../api';
import { applyCommandPrefill, resolveCommandPrefill, type CommandPrefillRequest } from '../commandPrefill';
import { useProtectedDraft } from '../useProtectedDraft';
import { draftSubjectKey } from '../privateDrafts';
import { verifyCommandReceipt, type EvidenceReceipt, type EvidenceRequestBody } from '../commandReceipt';
import { EvidenceReceiptActions } from './EvidenceReceiptActions';

export interface CommandOptions {
  referencedDocIds?: string[];
  externalReferences?: ExternalFileRef[];
  reasoningEffort?: QwenReasoningEffort;
  activationEpoch: number;
  sourceVersions?: Record<string, string>;
  retryEvidence?: boolean;
  clientContext: { caseId: string; threadId: string; draftId: string; draftRevision: number; operationId: string; referencedDocIds: string[] };
  write: ReturnType<typeof createFrozenWriter>;
  onAccepted: (taskId: string) => void;
}

interface CommandCard {
  phase: FrozenCard['phase'];
  sourceVersions?: Record<string, string>;
  reselectFiles?: boolean;
  id: string;
  key: string;
  caseId: string;
  threadId: string;
  rawInput: string;
  text: string;
  refs: string[];
  /** 冻结本次提交时附带的外部文件引用，失败重试不丢失也不改吃当前最新引用。 */
  externalRefs?: ExternalFileRef[];
  reasoningEffort: QwenReasoningEffort;
  operationId: string;
  kind?: 'assistant' | 'evidence-list' | 'case-create';
  draftKey: string;
  draftId: string;
  draftRevision: number;
  state: 'running' | 'failed' | 'done';
  error?: string;
  verify?: string;
  /** 权威回查未找到也只能保持待核实，不能据此自动重发。 */
  verifiedNotFound?: boolean;
  notApplied?: boolean;
  /** 权威回查确认已启动任务：不再重复提交。 */
  taskStarted?: boolean;
  expanded?: boolean;
  requestBody?: EvidenceRequestBody;
  receipt?: EvidenceReceipt;
  refreshState?: 'failed' | 'ready';
}

export const CaseCommandBar: React.FC<{
  caseId: string;
  /** 当前会话线程：草稿与迟到结果按 案件 + 会话 隔离。 */
  threadId?: string;
  blocked?: boolean;
  onCancelRouting?: (operationId: string) => boolean;
  onCommand: (text: string, options: CommandOptions) => Promise<'done' | 'accepted' | 'review'>;
  selectedDoc?: CaseDocument | null;
  externalRefs?: ExternalFileRef[];
  onReferenceFiles?: (files: File[], transfer: DataTransfer) => void;
  onRemoveExternalRef?: (id: string) => void;
  messageCount?: number;
  onClearChat?: () => Promise<void>;
  hideClearButton?: boolean;
  prefillRequest?: CommandPrefillRequest;
  onPrefillConsumed?: (nonce: number) => void;
  currentActivationEpoch?: number;
  criminalReviewEnabled?: boolean;
  reviewSelectedPaths?: string[];
  reviewOperation?: CriminalReviewOperationView;
  onRunCriminalReview?: () => Promise<void>;
  onRemoveReviewFile?: (path: string) => void;
  onClearReviewFiles?: () => void;
  onStartReadableCriminalReview?: (reasoningEffort?: QwenReasoningEffort) => Promise<void>;
  onConfirmCriminalReviewOcr?: (paths: string[], retryFailed?: boolean) => Promise<void>;
  onCancelCriminalReview?: () => Promise<void>;
  onAbandonCriminalReview?: () => Promise<void>;
  onResumeCriminalReview?: (reasoningEffort?: QwenReasoningEffort) => Promise<void>;
  onDocumentsUpdated?: (documents: CaseDocument[]) => void;
  onOpenDocument?: (documentId: string) => void | Promise<void>;
}> = ({
  caseId,
  threadId,
  onCommand, blocked = false, onCancelRouting,
  selectedDoc,
  externalRefs = [],
  onReferenceFiles,
  onRemoveExternalRef,
  messageCount = 0,
  onClearChat,
  hideClearButton = false,
  prefillRequest,
  onPrefillConsumed,
  currentActivationEpoch,
  criminalReviewEnabled = false,
  reviewSelectedPaths = [],
  reviewOperation,
  onRunCriminalReview,
  onRemoveReviewFile,
  onClearReviewFiles,
  onStartReadableCriminalReview,
  onConfirmCriminalReviewOcr,
  onCancelCriminalReview,
  onAbandonCriminalReview,
  onResumeCriminalReview,
  onDocumentsUpdated,
  onOpenDocument
}) => {
  const [undo, setUndo] = useState<string>();
  const [running, setRunning] = useState(false);
  const [verifyingId, setVerifyingId] = useState<string | null>(null);
  const [cards, setCards] = useState<CommandCard[]>([]);
  const [confirmCloseCardId, setConfirmCloseCardId] = useState<string | null>(null);
  const [cardStorageError, setCardStorageError] = useState('');
  const [clearing, setClearing] = useState(false);
  const [confirmClearChat, setConfirmClearChat] = useState(false);
  const [clearError, setClearError] = useState('');
  const [dragging, setDragging] = useState(false);
  const [pendingPrefill, setPendingPrefill] = useState<CommandPrefillRequest | null>(null);
  const [attachDoc, setAttachDoc] = useState(false);
  const [deepThinking, setDeepThinking] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const sending = useRef(false);
  const currentKeyRef = useRef('');
  const writers = useRef(new Map<string, ReturnType<typeof createFrozenWriter>>());
  const ownerKey = commandDraftOwnerKey();
  const activeKey = commandDraftKey(ownerKey, caseId, threadId);
  currentKeyRef.current = activeKey;
  const protectedDraft = useProtectedDraft({
    kind: 'command', subjectKey: draftSubjectKey({ ownerKey, caseId, channel: 'assistant', threadId: threadId || 'default', originTab: 'assistant' }),
    editorId: 'case-command-bar', initialPayload: { text: '' }
  });
  const input = typeof protectedDraft.payload.text === 'string' ? protectedDraft.payload.text : '';
  const persistDraft = (value: string) => protectedDraft.update({ text: value });
  const legacy = readCommandDraft(activeKey);
  const importable = ownerKey !== 'unattributed' && legacy && legacy.ownerKey === ownerKey && legacy.caseId === caseId &&
    legacy.threadId === (threadId || 'default') && legacy.text.trim() && legacy.revision > 0;
  const reviewBusy = ['preflight', 'ocr', 'running'].includes(reviewOperation?.status || 'idle');
  const [localPrefill, setLocalPrefill] = useState<CommandPrefillRequest>();
  const target = { scopeKey: ownerKey, caseId, threadId: threadId || 'default', channel: 'assistant' as const,
    originTab: 'assistant' as const, activationEpoch: currentActivationEpoch ?? -1 };
  const queuePrefill = (text: string, doc?: CaseDocument) => setLocalPrefill({ ...target, text, nonce: Date.now(),
    ...(doc ? { docId: doc.id, sourceSha: doc.sha256 } : {}) });
  const request = localPrefill || prefillRequest;
  const prefillHandledRef = useRef<number | null>(null);
  const consume = (nonce: number) => {
    if (localPrefill?.nonce === nonce) setLocalPrefill(undefined);
    onPrefillConsumed?.(nonce);
    setPendingPrefill(null);
  };
  const matchesDocument = (item: CommandPrefillRequest) => !item.docId ||
    (selectedDoc?.caseId === caseId && selectedDoc.id === item.docId && selectedDoc.sha256 === item.sourceSha);
  useEffect(() => {
    if (!request?.text || !protectedDraft.loaded || protectedDraft.state.memoryOnly || prefillHandledRef.current === request.nonce) return;
    const resolution = resolveCommandPrefill(request, { ...target, input, revision: protectedDraft.state.localRevision });
    prefillHandledRef.current = request.nonce;
    if (resolution === 'wrong_target' || !matchesDocument(request)) { consume(request.nonce); return; }
    if (resolution === 'preview') { setPendingPrefill(request); return; }
    persistDraft(request.text);
    if (request.docId) setAttachDoc(true);
    consume(request.nonce);
    window.requestAnimationFrame(() => inputRef.current?.focus());
  }, [request?.nonce, protectedDraft.loaded, activeKey, currentActivationEpoch, protectedDraft.state.memoryOnly]);
  useEffect(() => { setAttachDoc(false); }, [selectedDoc?.id, selectedDoc?.sha256]);
  const applyPrefill = (action: 'insert' | 'replace') => {
    if (!pendingPrefill || !protectedDraft.loaded) return;
    if (!matchesDocument(pendingPrefill) || resolveCommandPrefill(pendingPrefill, { ...target, input, revision: protectedDraft.state.localRevision }) === 'wrong_target') {
      consume(pendingPrefill.nonce);
      return;
    }
    if (action === 'replace' && !window.confirm('确认替换当前原文？可撤回这次替换。')) return;
    const result = applyCommandPrefill({ input, revision: protectedDraft.state.localRevision,
      selectionStart: inputRef.current?.selectionStart, selectionEnd: inputRef.current?.selectionEnd }, pendingPrefill.text, action, true);
    if (action === 'replace') setUndo(result.previousText);
    if (pendingPrefill.docId) setAttachDoc(true);
    persistDraft(result.text);
    consume(pendingPrefill.nonce);
  };

  // 切案或切会话只读取本分区的冻结卡。刷新时只查回执，不自动发送。
  useEffect(() => {
    let alive = true;
    const renderCard = (card: FrozenCard, restored: boolean) => {
      if (!alive || card.caseId !== caseId || card.threadId !== target.threadId || card.originTab !== 'assistant') return;
      const next: CommandCard = {
        id: card.operationId, key: activeKey, caseId, threadId: card.threadId, text: card.text, rawInput: card.rawInput,
        refs: card.referencedDocIds, operationId: card.operationId, draftKey: activeKey, draftId: card.draftId,
        draftRevision: card.draftVersion, reasoningEffort: card.reasoningEffort === 'high' ? 'high' : 'off',
        phase: card.phase, kind: card.kind === 'evidence-list' ? 'evidence-list' : 'assistant',
        sourceVersions: card.sourceVersions, reselectFiles: card.reselectFiles,
        requestBody: card.requestBody, receipt: card.receipt, refreshState: card.refreshState,
        state: !restored && ['routing','routed','submitting'].includes(card.phase)
          ? 'running' : card.kind === 'evidence-list' && card.receipt ? 'done' : 'failed',
        error: card.kind === 'evidence-list' && card.receipt ? undefined : card.error || phaseLabel(card.phase, restored)
      };
      setCards(prev => {
        const rest = prev.filter(item => item.id !== next.id);
        return card.phase === 'done' ? rest : [next, ...rest];
      });
      if (restored && ['accepted','submitting','pending_verification'].includes(card.phase)) void verifyAndRetry(next);
    };
    const changed = new Set<string>();
    const listener = (event: Event) => {
      const card = (event as CustomEvent<FrozenCard>).detail;
      changed.add(card.operationId);
      renderCard(card, false);
    };
    window.addEventListener(cardEvent, listener);
    void loadCards(target).then(list => list.forEach(card => {
      if (!changed.has(card.operationId)) renderCard(card, true);
    })).catch(() => { if (alive) setCardStorageError('未读到上次请求，请先核对任务记录'); });
    return () => { alive = false; window.removeEventListener(cardEvent, listener); };
  }, [activeKey]);

  const runCard = async (card: CommandCard, resumeFrozen = false) => {
    if (sending.current || blocked || !protectedDraft.loaded) return;
    sending.current = true;
    setRunning(true);
    const revision = protectedDraft.getState().localRevision;
    try {
      if (!card.notApplied) {
        protectedDraft.setOperationId(card.operationId);
        const saved = await protectedDraft.flush();
        if (saved.dirty || saved.memoryOnly) throw new Error('草稿保存失败，尚未提交');
        card.draftId = saved.draftId;
        card.draftRevision = saved.savedVersion;
      }
      const write = writers.current.get(card.id) || createFrozenWriter({
        ...target, phase: 'routing', operationId: card.operationId, rawInput: card.rawInput, text: card.text,
        draftId: card.draftId, draftVersion: card.draftRevision, referencedDocIds: card.refs,
        reasoningEffort: card.reasoningEffort, reselectFiles: Boolean(card.externalRefs?.length),
        kind: card.kind, sourceVersions: card.sourceVersions, requestBody: card.requestBody,
        receipt: card.receipt, refreshState: card.refreshState
      }, resumeFrozen && !writers.current.has(card.id));
      writers.current.set(card.id, write);
      const outcome = await onCommand(card.text, {
        write, activationEpoch: target.activationEpoch, referencedDocIds: card.refs.length ? card.refs : undefined,
        externalReferences: card.externalRefs, reasoningEffort: card.reasoningEffort, sourceVersions: card.sourceVersions,
        retryEvidence: card.notApplied && card.kind === 'evidence-list',
        clientContext: { caseId, threadId: card.threadId, draftId: card.draftId, draftRevision: card.draftRevision,
          operationId: card.operationId, referencedDocIds: card.refs },
        onAccepted: taskId => {
          void write({ phase: 'accepted', taskId }).catch(() => setCardStorageError('接单回执待核实'));
          if (!card.notApplied) void protectedDraft.submitted(revision).catch(() => setCardStorageError('原稿版本待核实，未清除新输入'));
          setAttachDoc(false);
        }
      });
      if (outcome !== 'accepted') await write({ phase: outcome });
      if (outcome === 'done') writers.current.delete(card.id);
      setCardStorageError('');
    } catch (err) {
      if (currentKeyRef.current === card.key) setCardStorageError((err instanceof Error ? err.message : String(err)) + '。原稿或冻结卡已保留。');
    } finally {
      sending.current = false;
      if (currentKeyRef.current === card.key) setRunning(false);
    }
  };
  const submit = async () => {
    if (!input.trim() || blocked || running || reviewBusy || clearing || !protectedDraft.loaded) return;
    const operationId = `cmd:${crypto.randomUUID()}`;
    await runCard({
      id: operationId, key: activeKey, caseId, threadId: target.threadId, text: input.trim(), rawInput: input,
      refs: attachDoc && selectedDoc?.caseId === caseId ? [selectedDoc.id] : [],
      externalRefs: externalRefs.map(ref => ({ ...ref })), reasoningEffort: deepThinking ? 'high' : 'off',
      operationId, draftKey: activeKey, draftId: protectedDraft.state.draftId,
      draftRevision: protectedDraft.state.savedVersion, state: 'running', phase: 'routing'
    });
  };
  /** 关闭即持久化结算冻结卡；保存失败不静默隐藏，提示重试。 */
  const removeCard = async (card: CommandCard): Promise<boolean> => {
    try {
      await writerFor(card)({ phase: 'done' });
      setCards(prev => prev.filter(item => item.id !== card.id));
      setConfirmCloseCardId(null);
      setCardStorageError('');
      return true;
    } catch (err) {
      setCardStorageError(`关闭状态保存失败，请重试：${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
  };
  const writerFor = (card: CommandCard) => {
    const existing = writers.current.get(card.id);
    if (existing) return existing;
    const create = createFrozenWriter({
      ...target, phase: card.phase, operationId: card.operationId, rawInput: card.rawInput, text: card.text,
      draftId: card.draftId, draftVersion: card.draftRevision, referencedDocIds: card.refs,
      reasoningEffort: card.reasoningEffort, reselectFiles: Boolean(card.externalRefs?.length),
      kind: card.kind, sourceVersions: card.sourceVersions, requestBody: card.requestBody,
      receipt: card.receipt, refreshState: card.refreshState
    }, true);
    writers.current.set(card.id, create);
    return create;
  };
  const updateCard = (card: CommandCard, patch: Partial<CommandCard>) => {
    setCards(prev => prev.map(item => item.id === card.id ? { ...item, ...patch } : item));
    const frozenPatch: Partial<FrozenCard> = { phase: patch.phase ?? 'review' };
    if (patch.receipt) frozenPatch.receipt = patch.receipt;
    if (patch.refreshState) frozenPatch.refreshState = patch.refreshState;
    void writerFor(card)(frozenPatch).catch(() => setCardStorageError('回执保存失败，原卡已保留'));
  };

  const copyCard = async (card: CommandCard) => {
    try {
      await navigator.clipboard.writeText(card.text);
    } catch {
      // 浏览器禁用剪贴板时保留卡片文本供手工复制
    }
  };

  /** 核实只读原操作；未找到不等于未执行，禁止自动换号或重写。 */
  const verifyAndRetry = async (card: CommandCard) => {
    if (running || verifyingId) return;
    const stillCurrent = () => currentKeyRef.current === card.key;
    setVerifyingId(card.id);
    try {
      const receipt = await verifyCommandReceipt({
        kind: card.kind || 'assistant', caseId: card.caseId, operationId: card.operationId,
        ...(card.requestBody ? { requestBody: card.requestBody } : {})
      }, {
        getTask: async () => {
          const { task } = await api.getTaskByOperation(card.operationId);
          return task?.caseId === caseId && task.operationId === card.operationId && (!task.threadId || task.threadId === target.threadId) ? task : null;
        },
        getEvidence: (caseId, operationId) => api.getEvidenceListOperation(caseId, operationId),
        getCaseCreate: (operationId) => api.getCaseCreateOperation(operationId)
      });
      if (!stillCurrent()) return;
      const recoveredEvidence = card.kind === 'evidence-list' && receipt.state === 'committed' && receipt.receipt
        && typeof (receipt.receipt as { documentId?: unknown }).documentId === 'string'
        ? receipt.receipt as EvidenceReceipt : undefined;
      if (recoveredEvidence) {
        let refreshState: 'ready' | 'failed' = 'ready';
        let documents: CaseDocument[] | undefined;
        try {
          const res = await api.listDocuments(card.caseId);
          if (!stillCurrent()) return;
          documents = res.documents.filter(doc => doc.caseId === card.caseId);
        } catch {
          refreshState = 'failed';
        }
        if (!stillCurrent()) return;
        if (documents) onDocumentsUpdated?.(documents);
        updateCard(card, {
          phase: 'review', receipt: recoveredEvidence, state: 'done', error: undefined, refreshState
        });
        return;
      }
      if (['done','committed'].includes(receipt.state)) { await removeCard(card); return; }
      if (receipt.state !== 'unknown' && receipt.state !== 'not_applied') {
        setCards((prev) => prev.map((item) => (item.id === card.id
          ? { ...item, verify: `原请求状态 ${receipt.state}${receipt.taskId ? `（任务 ${receipt.taskId}）` : ''}；不会重复执行。`, verifiedNotFound: false, taskStarted: true }
          : item)));
        return;
      }
      setCards((prev) => prev.map((item) => (item.id === card.id
        ? { ...item, verify: receipt.state === 'not_applied' ? '服务端确证原请求未应用，可按原号原载荷重试。' : '暂未查到原任务；空结果不能证明未执行，已保持待核实且未重发。',
          verifiedNotFound: receipt.state !== 'not_applied', notApplied: receipt.state === 'not_applied', taskStarted: false }
        : item)));
    } catch (err) {
      if (!stillCurrent()) return;
      setCards((prev) => prev.map((item) => (item.id === card.id
        ? { ...item, verify: `核实失败：${err instanceof Error ? err.message : String(err)}；未重发，请稍后再试。`, verifiedNotFound: false }
        : item)));
    } finally {
      if (stillCurrent()) setVerifyingId(null);
    }
  };

  const retryOriginal = async (card: CommandCard) => {
    if (!card.notApplied || running) return;
    await runCard({ ...card, operationId: card.operationId, state: 'running', error: undefined, verify: '仅按原操作号与原载荷重试，不换号。' }, true);
  };

  const clearChat = async () => {
    if (!onClearChat || clearing) return;
    setClearing(true);
    setClearError('');
    try {
      await onClearChat();
      setConfirmClearChat(false);
    } catch (err) {
      setClearError(`清空失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setClearing(false);
    }
  };

  return (
    <div
      onDragOver={(event) => {
        if (!onReferenceFiles) return;
        if (event.dataTransfer.types.includes('Files')) {
          event.preventDefault();
          setDragging(true);
        }
      }}
      onDragLeave={(event) => {
        if (event.currentTarget.contains(event.relatedTarget as Node)) return;
        setDragging(false);
      }}
      onDrop={(event) => {
        // Dropping a file into the command box only references it. It is never
        // uploaded, copied into the case folder, parsed or indexed here.
        if (!onReferenceFiles) return;
        event.preventDefault();
        setDragging(false);
        onReferenceFiles(Array.from(event.dataTransfer.files), event.dataTransfer);
      }}
      className={`shrink-0 border-t border-slate-200 px-5 py-3 ${dragging ? 'bg-[#fdf4f6] outline-2 outline-dashed outline-[#b42343] -outline-offset-2' : 'bg-white'}`}
    >
      <div className="mx-auto max-w-4xl">
        {criminalReviewEnabled && (
          <CriminalReviewPanel
            selectedPaths={reviewSelectedPaths}
            operation={reviewOperation}
            onRun={onRunCriminalReview || (async () => {})}
            onRemoveFile={onRemoveReviewFile || (() => {})}
            onClear={onClearReviewFiles || (() => {})}
            onStartReadable={onStartReadableCriminalReview || (async () => {})}
            onConfirmOcr={onConfirmCriminalReviewOcr || (async () => {})}
            onCancel={onCancelCriminalReview || (async () => {})}
            onAbandon={onAbandonCriminalReview || onCancelCriminalReview}
            onResume={onResumeCriminalReview || (async () => {})}
          />
        )}
        <div className="mb-2 flex flex-wrap items-center gap-1.5" aria-label="常用办案工作">
          <span className="mr-1 text-xs font-medium text-slate-400">常用工作</span>
          {CASE_QUICK_COMMANDS.map((item) => (
            <button
              key={item.id}
              type="button"
              disabled={reviewBusy || ('requireDoc' in item && item.requireDoc && !selectedDoc)}
              title={'requireDoc' in item && item.requireDoc && !selectedDoc ? '请先在左侧选择并预览一份材料' : '填入输入框，确认后再发送'}
              onClick={() => {
                queuePrefill(item.prompt, 'requireDoc' in item && item.requireDoc ? selectedDoc || undefined : undefined);
                inputRef.current?.focus();
              }}
              className="rounded-md border border-[#dfe4eb] bg-[#fafbfc] px-2.5 py-1.5 text-xs text-[#52647c] hover:border-[#e2bdc8] hover:bg-[#f9edf0] hover:text-[#9f1e3a] disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer"
            >
              {item.label}
            </button>
          ))}
          {selectedDoc && (
            <button
              type="button"
              onClick={() => setAttachDoc((value) => !value)}
              aria-pressed={attachDoc}
              title="将右侧正在预览的文件附带到本次指令"
              className={`flex items-center gap-1 rounded-md border px-2.5 py-1.5 text-xs cursor-pointer ${
                attachDoc
                  ? 'border-[#e2bdc8] bg-[#f9edf0] font-medium text-[#9f1e3a]'
                  : 'border-slate-200 bg-white text-slate-500 hover:bg-slate-50'
              }`}
            >
              <AtSign className="h-3.5 w-3.5" />
              {attachDoc ? '已引用当前文件' : '引用当前文件'}
            </button>
          )}
          <button
            type="button"
            data-testid="chat-deep-thinking-toggle"
            aria-pressed={deepThinking}
            disabled={running || reviewBusy}
            onClick={() => setDeepThinking((value) => !value)}
            title="默认关闭思考以快速响应；推演复杂策略或核对疑难证据时可开启深度思考（高）"
            className={`flex items-center gap-1 rounded-md border px-2.5 py-1.5 text-xs transition-colors disabled:opacity-40 cursor-pointer ${
              deepThinking
                ? 'border-[#e2bdc8] bg-[#f9edf0] font-medium text-[#9f1e3a]'
                : 'border-slate-200 bg-white text-slate-500 hover:bg-slate-50'
            }`}
          >
            <Brain className="h-3.5 w-3.5" />
            深度思考：{deepThinking ? '高' : '关'}
          </button>
          {messageCount > 0 && onClearChat && !hideClearButton && (
            confirmClearChat ? (
              <span className="ml-auto flex items-center gap-1.5 text-xs">
                <span className="text-rose-700">确认清空当前对话？</span>
                <button
                  type="button"
                  disabled={clearing}
                  onClick={() => setConfirmClearChat(false)}
                  className="rounded border border-slate-300 bg-white px-2 py-1 text-slate-600 cursor-pointer"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={clearing || running || reviewBusy}
                  onClick={() => void clearChat()}
                  className="rounded bg-rose-700 px-2 py-1 font-medium text-white disabled:opacity-40 cursor-pointer"
                >
                  {clearing ? '正在清空…' : '确认清空'}
                </button>
              </span>
            ) : (
              <button
                type="button"
                disabled={clearing || running || reviewBusy}
                onClick={() => setConfirmClearChat(true)}
                className="ml-auto flex items-center gap-1 rounded px-2 py-1.5 text-xs text-slate-400 hover:bg-[#f9edf0] hover:text-[#a61e3c] disabled:opacity-40 cursor-pointer"
              >
                <Trash2 className="h-3.5 w-3.5" />
                清空对话
              </button>
            )
          )}
        </div>
        {clearError && <p className="mb-2 text-xs text-rose-700">{clearError}</p>}
        {cardStorageError && <p role="alert" className="mb-2 text-xs text-amber-800">{cardStorageError}</p>}

        {protectedDraft.state.memoryOnly && <p role="alert" className="mb-2 text-xs text-amber-800">只保留在当前窗口：{protectedDraft.state.error}</p>}
        {importable && <button className="text-xs underline" onClick={() => queuePrefill(legacy.text)}>导入旧草稿</button>}
        {undo !== undefined && <button className="text-xs underline" onClick={() => { persistDraft(undo); setUndo(undefined); }}>撤回替换</button>}
        {pendingPrefill && (
          <div className="mb-2 rounded-md border border-amber-200 bg-amber-50 p-2 text-xs text-amber-950" data-testid="command-prefill-preview">
            <div className="mb-1 whitespace-pre-wrap">当前输入非空，快捷内容预览：{pendingPrefill.text}</div>
            <div className="flex gap-1.5">
              <button type="button" onClick={() => applyPrefill('insert')}>插入光标处</button>
              <button type="button" onClick={() => applyPrefill('replace')}>替换原文</button>
              <button type="button" onClick={() => consume(pendingPrefill.nonce)}>取消</button>
            </div>
          </div>
        )}
        {cards.length > 0 && (
          <div className="mb-2 max-h-36 overflow-auto space-y-1.5" aria-label="已提交的请求">
            {cards.map((card) => (
              <div
                key={card.id}
                className={`rounded-md border px-2.5 py-2 text-xs ${
                  card.state === 'failed'
                    ? 'border-rose-200 bg-rose-50 text-rose-800'
                    : card.state === 'done'
                      ? 'border-emerald-200 bg-emerald-50/60 text-slate-700'
                      : 'border-slate-200 bg-slate-50 text-slate-600'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="min-w-0 truncate">
                    {card.state === 'running' ? phaseLabel(card.phase) : card.state === 'done' ? '证据清单已生成' : card.error || '本次请求未完成'} ·
                    {card.expanded ? card.text : card.text.slice(0, 80)}
                  </span>
                  <span className="flex shrink-0 items-center gap-1.5">
                    <button type="button" onClick={() => setCards((prev) => prev.map((item) => item.id === card.id ? { ...item, expanded: !item.expanded } : item))} className="rounded border border-slate-300 bg-white px-1.5 py-0.5 cursor-pointer">{card.expanded ? '收起' : '展开'}</button>
                    <button type="button" onClick={() => void copyCard(card)} className="rounded border border-slate-300 bg-white px-1.5 py-0.5 cursor-pointer">复制</button>
                    {card.state === 'running' && card.phase === 'routing' && <button onClick={() => {
                      if (onCancelRouting?.(card.operationId)) {
                        void writers.current.get(card.id)?.({ phase: 'cancelled' }).catch(() => setCardStorageError('取消状态未保存'));
                        setRunning(false);
                      }
                    }}>取消识别</button>}
                    {card.state === 'failed' && (card.kind !== 'evidence-list' || (!card.requestBody && !card.receipt)) && (
                      <>
                        <button disabled={running} onClick={() => {
                          if (card.reselectFiles) setCardStorageError('请重新选择原外部文件');
                          if (input !== card.rawInput) queuePrefill(card.rawInput);
                          inputRef.current?.focus();
                        }}>继续编辑</button>
                        {!card.taskStarted && (
                          <button type="button" disabled={running || verifyingId === card.id} onClick={() => void verifyAndRetry(card)} className="rounded border border-[#e2bdc8] bg-[#f9edf0] px-1.5 py-0.5 font-medium text-[#9f1e3a] cursor-pointer disabled:opacity-45">{verifyingId === card.id ? '核实中…' : '核实结果'}</button>
                        )}
                        {(card.verifiedNotFound || card.notApplied) && (
                          <button type="button" disabled={!card.notApplied || running} title="只有服务端确证原请求未应用时才可按原号重试" onClick={() => void retryOriginal(card)} className="rounded border border-slate-300 bg-white px-1.5 py-0.5 cursor-pointer disabled:opacity-45">按原请求重试</button>
                        )}
                        {confirmCloseCardId === card.id ? (
                          <span className="flex items-center gap-1 text-[11px]">
                            <span className="text-rose-700">确认放弃原卡片？</span>
                            <button
                              type="button"
                              disabled={running}
                              onClick={() => { void removeCard(card); }}
                              className="rounded bg-rose-700 px-1.5 py-0.5 font-medium text-white cursor-pointer disabled:opacity-45"
                            >
                              确认放弃
                            </button>
                            <button type="button" disabled={running} onClick={() => setConfirmCloseCardId(null)} className="rounded border border-slate-300 bg-white px-1.5 py-0.5 cursor-pointer disabled:opacity-45">保留</button>
                          </span>
                        ) : (
                          <button
                            type="button"
                            disabled={running || card.phase === 'pending_verification'}
                            title={card.phase === 'pending_verification' ? '待核实请求不能直接放弃，请先核实结果' : '关闭前需再次确认'}
                            onClick={() => setConfirmCloseCardId(card.id)}
                            className="rounded border border-slate-300 bg-white px-1.5 py-0.5 cursor-pointer disabled:opacity-45"
                          >
                            关闭
                          </button>
                        )}
                      </>
                    )}
                    {card.kind === 'evidence-list' && card.receipt && card.state !== 'running' && (
                      <button
                        type="button"
                        disabled={running}
                        title="收起此回执卡（不删除已生成的证据文件）"
                        onClick={() => void removeCard(card)}
                        className="rounded border border-slate-300 bg-white px-1.5 py-0.5 cursor-pointer disabled:opacity-45"
                      >
                        关闭
                      </button>
                    )}
                  </span>
                </div>
                {card.state === 'failed' && card.error && <div role="alert" className="mt-1 text-rose-700">{card.error}</div>}
                {card.kind === 'evidence-list' && card.state !== 'running' && (card.requestBody || card.receipt) && (
                  <div className="mt-1.5">
                    <EvidenceReceiptActions
                      card={{
                        ownerKey, caseId: card.caseId, operationId: card.operationId,
                        requestBody: card.requestBody, receipt: card.receipt, refreshState: card.refreshState
                      }}
                      activeCaseId={caseId}
                      onReceipt={(receipt) => updateCard(card, { receipt, refreshState: 'ready', state: 'done', error: undefined })}
                      onDocuments={(documents) => {
                        onDocumentsUpdated?.(documents);
                        updateCard(card, { refreshState: 'ready' });
                      }}
                      onOpen={async (documentId) => { await onOpenDocument?.(documentId); }}
                    />
                  </div>
                )}
                {card.expanded && (
                  <div className="mt-1 space-y-0.5 border-t border-slate-200 pt-1 text-[11px] text-slate-500">
                    <div>引用文件：{card.refs.length ? card.refs.join('、') : '无'}</div>
                    <div>思考档位：{card.reasoningEffort === 'high' ? '高' : '关'}</div>
                    <div className="font-mono">操作号：{card.operationId} · 草稿版本：{card.draftRevision}</div>
                    <div className="whitespace-pre-wrap break-words text-slate-700">{card.text}</div>
                  </div>
                )}
                {card.verify && <div className="mt-1 text-[11px] text-slate-600">{card.verify}</div>}
              </div>
            ))}
          </div>
        )}

        {externalRefs.length > 0 && (
          <div className="mb-2 flex flex-wrap items-center gap-1.5" aria-label="引用的外部文件">
            <span className="shrink-0 text-xs font-medium text-[#9f1e3a]">仅引用 · 未入卷 · 未解析</span>
            {externalRefs.map((ref) => (
              <span
                key={ref.id}
                title={ref.path ? `引用路径：${ref.path}` : '浏览器未提供本地路径，可在输入框粘贴完整路径'}
                className="inline-flex max-w-[320px] items-center gap-1 rounded border border-[#d5e0ee] bg-[#f2f6fc] px-2 py-1 text-xs text-[#365778]"
              >
                <FileText className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">{ref.name}</span>
                <button
                  type="button"
                  onClick={() => onRemoveExternalRef?.(ref.id)}
                  title="移除此引用"
                  className="shrink-0 text-slate-400 hover:text-[#a61e3c] cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </span>
            ))}
          </div>
        )}

        <div className="flex items-end gap-3 rounded-lg border border-slate-300 bg-[#fafbfc] px-3 py-2 transition-colors focus-within:border-[#b42343] focus-within:bg-white">
          <textarea
            ref={inputRef}
            value={input}
            rows={2}
            onChange={(event) => {
              const value = event.target.value;
              persistDraft(value);
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                void submit();
              }
            }}
            onBlur={() => void protectedDraft.onBlur()}
            disabled={reviewBusy || !protectedDraft.loaded}
            aria-label="直接说出要办理的事项"
            placeholder="直接说要办什么；Enter 发送，Shift+Enter 换行"
            className="min-w-0 flex-1 resize-none bg-transparent py-1 text-[13px] leading-6 text-slate-800 outline-none placeholder:text-slate-400"
          />
          <button
            type="button"
            onClick={() => void submit()}
            disabled={!input.trim() || blocked || running || clearing || reviewBusy || !protectedDraft.loaded}
            className="brand-primary flex shrink-0 items-center gap-1.5 px-4 py-2 text-xs font-medium text-white disabled:opacity-40 cursor-pointer"
          >
            {running ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
            {running ? '办理中…' : '发送'}
          </button>
        </div>
        <p className="mt-1.5 text-xs text-slate-400">
          {dragging ? '松开仅引用文件，不会解析或加入案卷' : '拖入文件仅引用；要收录进案卷请点右上角「收材料」'}
        </p>
      </div>
    </div>
  );
};
