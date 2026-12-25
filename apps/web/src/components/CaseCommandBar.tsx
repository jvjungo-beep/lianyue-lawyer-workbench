import React, { useEffect, useRef, useState } from 'react';
import { AtSign, Brain, FileText, Loader2, Send, Trash2, X } from 'lucide-react';
import type { CaseDocument, CriminalReviewOperationView, QwenReasoningEffort } from '@litigation/shared';
import type { ExternalFileRef } from '../externalFileRefs';
import { CASE_QUICK_COMMANDS } from '../caseWorkspace';
import { CriminalReviewPanel } from './CriminalReviewPanel';

export const CaseCommandBar: React.FC<{
  caseId: string;
  onCommand: (text: string, options?: { referencedDocIds?: string[]; reasoningEffort?: QwenReasoningEffort }) => Promise<void>;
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
  const [clearing, setClearing] = useState(false);
  const [confirmClearChat, setConfirmClearChat] = useState(false);
  const [clearError, setClearError] = useState('');
  const [dragging, setDragging] = useState(false);
  const [attachDoc, setAttachDoc] = useState(false);
  const [deepThinking, setDeepThinking] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const commandSequence = useRef(0);
  const reviewBusy = ['preflight', 'ocr', 'running'].includes(reviewOperation?.status || 'idle');

  useEffect(() => {
    commandSequence.current += 1;
    setInput('');
    setAttachDoc(false);
    setRunning(false);
    setConfirmClearChat(false);
    setClearError('');
  }, [caseId]);
  useEffect(() => setAttachDoc(false), [selectedDoc?.id]);
  useEffect(() => {
    if (!prefillRequest?.text) return;
    setInput(prefillRequest.text);
    window.requestAnimationFrame(() => inputRef.current?.focus());
  }, [prefillRequest?.nonce]);

  const submit = async () => {
    const text = input.trim();
    if (!text || running || reviewBusy) return;
    const sequence = ++commandSequence.current;
    setRunning(true);
    try {
      const refs = attachDoc && selectedDoc ? [selectedDoc.id] : [];
      const reasoningEffort: QwenReasoningEffort = deepThinking ? 'high' : 'off';
      await onCommand(text, { ...(refs.length ? { referencedDocIds: refs } : {}), reasoningEffort });
      if (sequence !== commandSequence.current) return;
      setInput('');
      setAttachDoc(false);
    } finally {
      if (sequence === commandSequence.current) setRunning(false);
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
            onChange={(event) => setInput(event.target.value)}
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
