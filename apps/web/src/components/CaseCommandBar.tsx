import React, { useEffect, useRef, useState } from 'react';
import { AtSign, Brain, FileText, Loader2, Send, Trash2, X } from 'lucide-react';
import type { CaseDocument, CriminalReviewOperationView, QwenReasoningEffort } from '@litigation/shared';
import type { ExternalFileRef } from '../externalFileRefs';
import { CASE_QUICK_COMMANDS } from '../caseWorkspace';
import { CriminalReviewPanel } from './CriminalReviewPanel';
import {
  clearCommandDraftIfRevision,
  commandCardsKey,
  commandDraftId,
  commandDraftKey,
  commandDraftOwnerKey,
  readCommandDraft,
  readStoredCommandCards,
  writeCommandDraft,
  writeStoredCommandCards,
  type CommandDraft
} from '../commandDraft';
import { api } from '../api';

export interface CommandClientContext {
  caseId: string;
  threadId?: string;
  draftId?: string;
  draftRevision?: number;
  operationId?: string;
  referencedDocIds?: string[];
}

interface CommandCard {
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
  draftKey: string;
  draftId: string;
  draftRevision: number;
  state: 'running' | 'failed' | 'done';
  error?: string;
  verify?: string;
  /** 权威回查确认没有对应任务后才允许换新操作号重发。 */
  verifiedNotFound?: boolean;
  /** 权威回查确认已启动任务：不再重复提交。 */
  taskStarted?: boolean;
  expanded?: boolean;
}

export const CaseCommandBar: React.FC<{
  caseId: string;
  /** 当前会话线程：草稿与迟到结果按 案件 + 会话 隔离。 */
  threadId?: string;
  onCommand: (text: string, options?: {
    referencedDocIds?: string[];
    externalReferences?: ExternalFileRef[];
    reasoningEffort?: QwenReasoningEffort;
    clientContext?: CommandClientContext;
  }) => Promise<void>;
  selectedDoc?: CaseDocument | null;
  externalRefs?: ExternalFileRef[];
  onReferenceFiles?: (files: File[], transfer: DataTransfer) => void;
  onRemoveExternalRef?: (id: string) => void;
  messageCount?: number;
  onClearChat?: () => Promise<void>;
  hideClearButton?: boolean;
  prefillRequest?: { text: string; nonce: number };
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
}> = ({
  caseId,
  threadId,
  onCommand,
  selectedDoc,
  externalRefs = [],
  onReferenceFiles,
  onRemoveExternalRef,
  messageCount = 0,
  onClearChat,
  hideClearButton = false,
  prefillRequest,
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
  onResumeCriminalReview
}) => {
  const [input, setInput] = useState('');
  const [running, setRunning] = useState(false);
  const [verifyingId, setVerifyingId] = useState<string | null>(null);
  const [cards, setCards] = useState<CommandCard[]>([]);
  const [cardStorageError, setCardStorageError] = useState('');
  /** 卡片实际归属键：切案首轮渲染时 activeKey 已变而 cards 仍是旧案，禁止把旧卡写入新案键。 */
  const [cardsKey, setCardsKey] = useState('');
  const [clearing, setClearing] = useState(false);
  const [confirmClearChat, setConfirmClearChat] = useState(false);
  const [clearError, setClearError] = useState('');
  const [dragging, setDragging] = useState(false);
  const [attachDoc, setAttachDoc] = useState(false);
  const [deepThinking, setDeepThinking] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const commandSequence = useRef(0);
  const draftRef = useRef<CommandDraft | null>(null);
  const currentKeyRef = useRef('');
  const latestInputRef = useRef('');
  latestInputRef.current = input;
  const ownerKey = commandDraftOwnerKey();
  const activeKey = commandDraftKey(ownerKey, caseId, threadId);
  currentKeyRef.current = activeKey;
  const reviewBusy = ['preflight', 'ocr', 'running'].includes(reviewOperation?.status || 'idle');

  const persistDraft = (value: string): CommandDraft | null => {
    const saved = writeCommandDraft({
      key: activeKey,
      draftId: commandDraftId(ownerKey, caseId, threadId),
      ownerKey,
      caseId,
      threadId,
      text: value,
      previous: draftRef.current
    });
    draftRef.current = saved;
    return saved;
  };

  useEffect(() => {
    commandSequence.current += 1;
    // 切案或切会话：恢复该 案件+会话 自己的草稿；不串用其他会话输入或迟到结果。
    const restored = readCommandDraft(activeKey);
    draftRef.current = restored;
    setInput(restored?.text || '');
    setAttachDoc(false);
    setRunning(false);
    // 恢复该会话的未决/失败卡片；缺主体/错案/错线程的历史卡不得混入当前会话。
    const storedCards = readStoredCommandCards<CommandCard>(commandCardsKey(activeKey))
      .filter((card) => card &&
        typeof card.id === 'string' &&
        typeof card.operationId === 'string' &&
        typeof card.text === 'string' &&
        card.key === activeKey &&
        card.caseId === caseId &&
        (card.threadId || 'default') === (threadId || 'default'))
      .map((card) =>
        card.state === 'running'
          ? { ...card, state: 'failed' as const, error: '页面已切换或刷新，原请求结果待核实；请点「核实并重试」' }
          : card);
    setCardsKey(activeKey);
    setCards(storedCards);
    setCardStorageError('');
    setConfirmClearChat(false);
    setClearError('');
  }, [caseId, threadId, activeKey]);
  useEffect(() => {
    if (!cardsKey || cardsKey !== activeKey) return;
    writeStoredCommandCards(commandCardsKey(cardsKey), cards);
  }, [cards, cardsKey, activeKey]);
  useEffect(() => setAttachDoc(false), [selectedDoc?.id]);
  useEffect(() => {
    if (!prefillRequest?.text) return;
    setInput(prefillRequest.text);
    persistDraft(prefillRequest.text);
    window.requestAnimationFrame(() => inputRef.current?.focus());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefillRequest?.nonce]);

  const runCard = async (card: CommandCard) => {
    setRunning(true);
    setCards((prev) => prev.map((item) => (item.id === card.id ? { ...item, state: 'running', error: undefined } : item)));
    try {
      await onCommand(card.text, {
        ...(card.refs.length ? { referencedDocIds: card.refs } : {}),
        ...(card.externalRefs?.length ? { externalReferences: card.externalRefs } : {}),
        reasoningEffort: card.reasoningEffort,
        clientContext: {
          caseId: card.caseId,
          threadId: card.threadId,
          draftId: card.draftId,
          draftRevision: card.draftRevision,
          operationId: card.operationId,
          referencedDocIds: card.refs
        }
      });
      if (currentKeyRef.current !== card.key) return;
      // 提交时已为下一段开启独立草稿；迟到结果只移除本卡片，绝不清空当前输入。
      setCards((prev) => {
        const next = prev.filter((item) => item.id !== card.id);
        writeStoredCommandCards(commandCardsKey(card.key), next);
        return next;
      });
      if (latestInputRef.current === card.rawInput) {
        clearCommandDraftIfRevision(card.key, card.draftRevision, card.rawInput);
        if (draftRef.current?.text === card.rawInput) draftRef.current = null;
        setInput((current) => (current === card.rawInput ? '' : current));
      }
      setCardStorageError('');
    } catch (err) {
      if (currentKeyRef.current !== card.key) return;
      const message = err instanceof Error ? err.message : String(err);
      setCards((prev) => {
        const next = prev.map((item) => (item.id === card.id
          ? { ...item, state: 'failed' as const, error: message }
          : item));
        const saved = writeStoredCommandCards(commandCardsKey(card.key), next);
        if (!saved) {
          setCardStorageError('失败卡未能写入本机存储：原稿仍保留在输入框或当前卡片中，可复制保存。');
          // 原键没有留下可恢复卡片时，尽量把原文放回空白输入框，绝不覆盖用户已输入的新段落。
          if (!latestInputRef.current.trim()) {
            setInput(card.rawInput);
            persistDraft(card.rawInput);
          }
        }
        return next;
      });
    } finally {
      if (currentKeyRef.current === card.key) setRunning(false);
    }
  };

  const submit = async () => {
    const raw = input;
    const text = raw.trim();
    if (!text || running || reviewBusy) return;
    commandSequence.current += 1;
    const persisted = persistDraft(raw) || draftRef.current;
    const draftRevision = persisted?.revision ?? 0;
    const draftId = persisted?.draftId || commandDraftId(ownerKey, caseId, threadId);
    const refs = attachDoc && selectedDoc ? [selectedDoc.id] : [];
    const reasoningEffort: QwenReasoningEffort = deepThinking ? 'high' : 'off';
    const card: CommandCard = {
      id: `cmd-card-${crypto.randomUUID()}`,
      key: activeKey,
      caseId,
      threadId: threadId || 'default',
      rawInput: raw,
      text,
      refs,
      ...(externalRefs.length ? { externalRefs: externalRefs.map((ref) => ({ ...ref })) } : {}),
      reasoningEffort,
      operationId: `cmd:${crypto.randomUUID()}`,
      draftKey: activeKey,
      draftId,
      draftRevision,
      state: 'running'
    };
    // 先持久化冻结卡片并读回确认，再只清对应版本的草稿与输入；存储失败时保留原稿可复制。
    const nextCards = [...cards, card];
    const cardSaved = writeStoredCommandCards(commandCardsKey(activeKey), nextCards);
    setAttachDoc(false);
    setCards(nextCards);
    setCardStorageError(cardSaved ? '' : '卡片未能写入本机存储：原稿继续保留在输入框，不会丢失。');
    if (cardSaved && latestInputRef.current === raw) {
      clearCommandDraftIfRevision(activeKey, draftRevision, raw);
      draftRef.current = null;
      setInput('');
    }
    await runCard(card);
  };

  const removeCard = (cardId: string) => {
    setCards((prev) => prev.filter((item) => item.id !== cardId));
  };

  const copyCard = async (card: CommandCard) => {
    try {
      await navigator.clipboard.writeText(card.text);
    } catch {
      // 浏览器禁用剪贴板时保留卡片文本供手工复制
    }
  };

  /** 失败卡一键「核实并重试」：先按原操作号权威回查任务；未启动才换新操作号重发，已启动不重复执行。 */
  const verifyAndRetry = async (card: CommandCard) => {
    if (running || verifyingId) return;
    const stillCurrent = () => currentKeyRef.current === card.key;
    setVerifyingId(card.id);
    try {
      // 命令卡回执以任务表为准，按操作号精确回查；不先走团队协作操作查询（远程模式会 403）。
      const { task } = await api.getTaskByOperation(card.operationId);
      if (!stillCurrent()) return;
      if (task) {
        setCards((prev) => prev.map((item) => (item.id === card.id
          ? { ...item, verify: `已启动任务 ${task.id}（${task.status}），结果以任务记录为准；不会重复执行。`, verifiedNotFound: false, taskStarted: true }
          : item)));
        return;
      }
      const next: CommandCard = {
        ...card,
        operationId: `cmd:${crypto.randomUUID()}`,
        state: 'running',
        error: undefined,
        verify: '原操作号未启动任务，已换新操作号重试同一段文字。',
        verifiedNotFound: undefined,
        taskStarted: undefined
      };
      setCards((prev) => prev.map((item) => (item.id === card.id ? next : item)));
      await runCard(next);
    } catch (err) {
      if (!stillCurrent()) return;
      setCards((prev) => prev.map((item) => (item.id === card.id
        ? { ...item, verify: `核实失败：${err instanceof Error ? err.message : String(err)}；未重发，请稍后再试。`, verifiedNotFound: false }
        : item)));
    } finally {
      if (stillCurrent()) setVerifyingId(null);
    }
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
                if ('requireDoc' in item && item.requireDoc && selectedDoc) setAttachDoc(true);
                setInput(item.prompt);
                persistDraft(item.prompt);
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

        {cards.length > 0 && (
          <div className="mb-2 space-y-1.5" aria-label="已提交的请求">
            {cards.map((card) => (
              <div
                key={card.id}
                className={`rounded-md border px-2.5 py-2 text-xs ${card.state === 'failed' ? 'border-rose-200 bg-rose-50 text-rose-800' : 'border-slate-200 bg-slate-50 text-slate-600'}`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="min-w-0 truncate">
                    {card.state === 'failed' ? '本次请求未完成：' : '正在办理：'}
                    {card.expanded ? card.text : card.text.slice(0, 80)}
                  </span>
                  <span className="flex shrink-0 items-center gap-1.5">
                    <button type="button" onClick={() => setCards((prev) => prev.map((item) => item.id === card.id ? { ...item, expanded: !item.expanded } : item))} className="rounded border border-slate-300 bg-white px-1.5 py-0.5 cursor-pointer">{card.expanded ? '收起' : '展开'}</button>
                    <button type="button" onClick={() => void copyCard(card)} className="rounded border border-slate-300 bg-white px-1.5 py-0.5 cursor-pointer">复制</button>
                    {card.state === 'failed' && (
                      <>
                        {!card.taskStarted && (
                          <button type="button" disabled={running || verifyingId === card.id} onClick={() => void verifyAndRetry(card)} className="rounded border border-[#e2bdc8] bg-[#f9edf0] px-1.5 py-0.5 font-medium text-[#9f1e3a] cursor-pointer disabled:opacity-45">{verifyingId === card.id ? '核实中…' : '核实并重试'}</button>
                        )}
                        <button type="button" disabled={running} onClick={() => removeCard(card.id)} className="rounded border border-slate-300 bg-white px-1.5 py-0.5 cursor-pointer disabled:opacity-45">关闭</button>
                      </>
                    )}
                  </span>
                </div>
                {card.state === 'failed' && card.error && <div role="alert" className="mt-1 text-rose-700">{card.error}</div>}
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
              setInput(value);
              persistDraft(value);
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                void submit();
              }
            }}
            disabled={reviewBusy}
            aria-label="直接说出要办理的事项"
            placeholder="直接说要办什么；Enter 发送，Shift+Enter 换行"
            className="min-w-0 flex-1 resize-none bg-transparent py-1 text-[13px] leading-6 text-slate-800 outline-none placeholder:text-slate-400"
          />
          <button
            type="button"
            onClick={() => void submit()}
            disabled={!input.trim() || running || clearing || reviewBusy}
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
