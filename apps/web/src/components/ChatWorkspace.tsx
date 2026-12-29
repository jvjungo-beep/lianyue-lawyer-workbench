import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  CircleX,
  FileUp,
  FolderArchive,
  Loader2,
  RotateCcw,
  Sparkles,
  Square,
  Trash2,
  Wrench,
  X
} from 'lucide-react';
import {
  getAllValidFolderPaths,
  type ArchiveProposalItem,
  type ChatMessageRecord,
  type LitigationTemplateKey,
  type SkillInfo
} from '@litigation/shared';
import { resolveChatRunView } from '../chatRunStatus';
import { renderMarkdownWithCitationsHtml } from '../chatMarkdown';
import { AiThinkingIndicator } from './AiThinkingIndicator';

interface ChatWorkspaceProps {
  templateKey: LitigationTemplateKey;
  messages: ChatMessageRecord[];
  skills: SkillInfo[];
  uploading: boolean;
  uploadStatusText: string;
  focusTaskId?: string;
  conversationIssue?: { label: string; detail: string; part: string } | null;
  onRetryRead?: () => void;
  isPreparing?: boolean;
  preparingStatus?: string;
  preparingStartedAt?: number | null;
  streamingText: string;
  streamingStatus: string;
  streamingTools: Array<{ name: string; status: string; summary?: string }>;
  isStreaming: boolean;
  streamingStartedAt?: number | null;
  streamingError?: string | null;
  onStop?: () => void | Promise<void>;
  onReferenceFiles: (files: File[], transfer: DataTransfer) => void;
  onRemoveIngestedDocuments: (docIds: string[], messageId: string) => Promise<void>;
  onConfirmProposal: (messageId: string, docId: string, targetFolderPath: string, newFileName: string) => Promise<void>;
  onRevertBatch: (batchId: string, messageId: string) => Promise<void>;
  onJumpCitation: (docId: string, pageNumber: number) => void;
  previousThread?: { id: string; title: string; rounds: number } | null;
  onSwitchThread?: (threadId: string) => void;
  onStartNewThread?: () => void;
  onPrefillPrompt?: (prompt: string) => void;
  showLongContextHint?: boolean;
}

const MarkdownMessage: React.FC<{
  text: string;
  onJumpCitation: (docId: string, pageNumber: number) => void;
  previousThread?: { id: string; title: string; rounds: number } | null;
  onSwitchThread?: (threadId: string) => void;
  onStartNewThread?: () => void;
  onPrefillPrompt?: (prompt: string) => void;
  showLongContextHint?: boolean;
}> = ({ text, onJumpCitation }) => {
  const html = useMemo(() => renderMarkdownWithCitationsHtml(text), [text]);
  return (
    <div
      className="legal-md text-sm leading-7 text-slate-700"
      onClick={(event) => {
        const target = (event.target as HTMLElement).closest('button[data-cite-doc]') as HTMLButtonElement | null;
        if (!target) return;
        const docId = target.getAttribute('data-cite-doc');
        const page = Number(target.getAttribute('data-cite-page') || 1);
        if (docId) onJumpCitation(docId, page);
      }}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
};

export const ChatWorkspace: React.FC<ChatWorkspaceProps> = ({
  templateKey,
  messages,
  skills,
  uploading,
  uploadStatusText,
  conversationIssue, onRetryRead, focusTaskId,
  isPreparing = false,
  preparingStatus = '',
  preparingStartedAt = null,
  streamingText,
  streamingStatus,
  streamingTools,
  isStreaming,
  streamingStartedAt,
  streamingError,
  onStop,
  onReferenceFiles,
  onRemoveIngestedDocuments,
  onConfirmProposal,
  onRevertBatch,
  onJumpCitation,
  previousThread,
  onSwitchThread,
  onStartNewThread,
  onPrefillPrompt,
  showLongContextHint = false
}) => {
  const [isDraggingOver, setIsDraggingOver] = useState(false);
  const [proposalEdits, setProposalEdits] = useState<Record<string, { folder: string; name: string }>>({});
  const [openProposalEditors, setOpenProposalEditors] = useState<Record<string, boolean>>({});
  const [processMessageId, setProcessMessageId] = useState<string | null>(null);
  const [stopRequested, setStopRequested] = useState(false);
  const [cancelled, setCancelled] = useState(false);
  const [stopError, setStopError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const wasStreamingRef = useRef(false);
  const startedAtRef = useRef<number | null>(streamingStartedAt ?? null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const scrollEndRef = useRef<HTMLDivElement>(null);
  const validFolders = useMemo(() => getAllValidFolderPaths(templateKey), [templateKey]);
  const processMessage = messages.find((message) => message.id === processMessageId);
  const runView = resolveChatRunView({
    isStreaming,
    stopRequested,
    cancelled,
    error: isStreaming || streamingError === '已停止本次处理' ? null : streamingError,
    status: streamingStatus,
    startedAt: streamingStartedAt ?? startedAtRef.current,
    now
  });

  useEffect(() => {
    setNow(Date.now());
    if (!isStreaming) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [isStreaming, streamingStartedAt]);

  useEffect(() => {
    if (isStreaming) {
      if (!wasStreamingRef.current) {
        startedAtRef.current = streamingStartedAt ?? Date.now();
        setStopRequested(false);
        setCancelled(false);
        setStopError(null);
      } else if (streamingStartedAt != null) {
        startedAtRef.current = streamingStartedAt;
      }
    } else if (wasStreamingRef.current && stopRequested) {
      setCancelled(streamingError === '已停止本次处理');
      setStopRequested(false);
    }
    wasStreamingRef.current = isStreaming;
    setNow(Date.now());
  }, [isStreaming, stopRequested, streamingStartedAt]);

  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container || (focusTaskId && !isStreaming)) return;
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    container.scrollTo({ top: container.scrollHeight, behavior: reducedMotion ? 'auto' : 'smooth' });
  }, [messages.length, streamingText, uploading, isStreaming, isPreparing, cancelled, streamingError]);

  useEffect(() => {
    if (!processMessageId) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setProcessMessageId(null);
    };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [processMessageId]);

  const getProposalEdit = (proposal: ArchiveProposalItem) =>
    proposalEdits[proposal.docId] || { folder: proposal.targetFolderPath, name: proposal.suggestedFileName };

  const folderLabel = (path: string) => validFolders.find((folder) => folder.path === path)?.label || path;

  const handleStop = async () => {
    if (!onStop || stopRequested) return;
    setStopRequested(true);
    setCancelled(false);
    setStopError(null);
    try {
      await onStop();
    } catch (error) {
      // The parent may still be streaming, so do not falsely claim cancellation.
      setStopRequested(false);
      setStopError(error instanceof Error ? error.message : String(error));
    }
  };

  return (
    <main
      className="chat-workspace relative flex min-h-0 min-w-0 flex-1 flex-col bg-[#f7f8fa]"
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes('Files')) {
          event.preventDefault();
          setIsDraggingOver(true);
        }
      }}
      onDragLeave={(event) => {
        if (event.currentTarget.contains(event.relatedTarget as Node)) return;
        setIsDraggingOver(false);
      }}
      onDrop={(event) => {
        if (!event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        setIsDraggingOver(false);
        if (event.dataTransfer.files.length > 0) {
          onReferenceFiles(Array.from(event.dataTransfer.files), event.dataTransfer);
        }
      }}
    >
      {isDraggingOver && (
        <div className="pointer-events-none absolute inset-3 z-30 flex flex-col items-center justify-center gap-3 rounded-xl border-2 border-dashed border-[#b42343] bg-white/95 backdrop-blur-sm">
          <div className="flex h-14 w-14 items-center justify-center rounded-full bg-[#f9edf0] text-[#b42343]">
            <FileUp className="h-7 w-7" />
          </div>
          <div className="text-sm font-semibold text-[#17243a]">松开仅引用文件，不会解析或加入案卷</div>
          <div className="text-xs text-slate-500">需要收录并解析时，请使用右上角「收材料」</div>
        </div>
      )}

      <div ref={scrollContainerRef} className="flex-1 overflow-y-auto thin-scroll" aria-live="polite">
        <div className="mx-auto w-full max-w-4xl px-5 py-6">
          {uploading && (
            <div className="mb-5 flex items-center gap-2 rounded-lg border border-[#ead8de] bg-white px-4 py-3 text-[13px] text-[#64283a]">
              <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[#b42343]" />
              <span>{uploadStatusText || '正在解析与智能归档…'}</span>
            </div>
          )}

          {conversationIssue && <div role={conversationIssue.detail ? 'alert' : 'status'} className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm">
            {conversationIssue.label} {conversationIssue.detail}
            {conversationIssue.part !== 'loading' && <button onClick={onRetryRead} className="ml-3 underline">重新读取</button>}
          </div>}
          {!conversationIssue && messages.length === 0 && !runView.visible && !isPreparing && !uploading ? (
            <div className="flex min-h-[340px] flex-col items-center justify-center text-center">
              <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-[#1e293b] text-white">
                <Sparkles className="h-5 w-5" />
              </div>
              <h2 className="mt-4 text-base font-semibold text-[#17243a]">
                {previousThread ? '已开启新对话，上下文从零开始' : '直接说，要办什么'}
              </h2>
              <p className="mt-2 max-w-md text-[13px] leading-6 text-slate-500">
                {previousThread
                  ? '不会受到上一轮长对话的干扰，仍可随时读取本案全部原件与右侧正在预览的文档。'
                  : '问材料、读文件、记节点或生成文书，都可以直接输入；也可以从下方卡片开始。'}
              </p>
              {previousThread && onSwitchThread && (
                <div className="mt-3 inline-flex flex-wrap items-center gap-2 rounded-lg border border-[#dfe5ee] bg-white px-3 py-1.5 text-xs text-slate-600">
                  <span>
                    已自动保存上一条：<strong className="text-[#17243a]">{previousThread.title}</strong>
                    {previousThread.rounds > 0 ? `（${previousThread.rounds} 轮）` : ''}
                  </span>
                  <button
                    type="button"
                    onClick={() => onSwitchThread(previousThread.id)}
                    className="cursor-pointer font-semibold text-[#334c6d] underline underline-offset-2"
                  >
                    切回查看
                  </button>
                </div>
              )}
              {onPrefillPrompt && (
                <div className="mt-5 grid w-full max-w-xl grid-cols-2 gap-2.5 text-left">
                  {[
                    { title: '核对证据与举证说明', desc: '围绕右侧文档提炼证明目的与页码出处', prompt: '精读当前预览的材料，提取关键内容、日期、金额、形式瑕疵和举证要点' },
                    { title: '梳理本案事实时间轴', desc: '按日期串联关键行为与合同/转账节点', prompt: '梳理本案已有材料，按时间顺序整理关键事实时间轴并标注原件出处' },
                    { title: '计算本金、利息与违约金', desc: '按新话题独立推演，避免旧对话口径混淆', prompt: '结合本案材料核对本金、利息或违约金的计算基数与起算日期' },
                    { title: '生成证据目录草稿', desc: '基于已核验档案生成 Word 交付草稿', prompt: '整理我方现有证据并生成证据目录' }
                  ].map((card) => (
                    <button
                      key={card.title}
                      type="button"
                      onClick={() => onPrefillPrompt(card.prompt)}
                      className="cursor-pointer rounded-lg border border-[#e2e7ee] bg-white px-3.5 py-3 text-left transition-colors hover:border-[#cbd5e1] hover:bg-slate-50"
                    >
                      <div className="text-xs font-semibold text-[#17243a]">{card.title}</div>
                      <div className="mt-1 text-[11px] text-slate-500">{card.desc}</div>
                    </button>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-5">
              {messages.map((message) => {
                if (message.role === 'user') {
                  return (
                    <div key={message.id} data-message-id={message.id} data-origin="assistant" className="flex justify-end">
                      <div className="max-w-[85%] rounded-xl rounded-tr-sm border border-[#ead8de] bg-[#f9edf0] px-4 py-3 text-[13px] leading-6 text-[#64283a]">
                        {message.skillId && message.skillId !== 'case-qa' && (
                          <span className="mr-2 inline-block rounded-sm border border-[#e7c9d2] bg-white/70 px-1.5 py-0.5 text-xs text-[#9f1e3a]">
                            {skills.find((skill) => skill.id === message.skillId)?.displayName || message.skillId}
                          </span>
                        )}
                        <span className="whitespace-pre-wrap">{message.content}</span>
                      </div>
                    </div>
                  );
                }

                if (message.metadata?.type === 'archive_batch' && message.metadata.proposals) {
                  const batchId = message.metadata.batchId || '';
                  const proposals = message.metadata.proposals;
                  const hasAutoApplied = proposals.some((proposal) =>
                    proposal.autoApplied && !['reverted', 'removed'].includes(proposal.status)
                  );
                  const removableDocIds = proposals
                    .filter((proposal) => proposal.docId && !['duplicate', 'error', 'removed'].includes(proposal.status))
                    .map((proposal) => proposal.docId);
                  const removeIngested = async (docIds: string[]) => {
                    if (docIds.length === 0) return;
                    if (!confirm('确定撤销本次收录？这些文件会从案卷移入本机回收站（可恢复），并清除本次解析索引。')) return;
                    await onRemoveIngestedDocuments(docIds, message.id);
                  };

                  return (
                    <section key={message.id} data-message-id={message.id} data-origin="assistant" className="overflow-hidden rounded-lg border border-[#d7dde7] bg-white shadow-[0_2px_10px_rgba(19,35,62,0.035)]">
                      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-[#edf0f4] px-4 py-3">
                        <div className="flex min-w-0 items-center gap-2 text-[13px] font-semibold text-[#17243a]">
                          <FolderArchive className="h-4 w-4 shrink-0 text-[#a61e3c]" />
                          <span>{message.content}</span>
                        </div>
                        <div className="flex shrink-0 items-center gap-3 text-xs">
                          {hasAutoApplied && batchId && (
                            <button
                              type="button"
                              onClick={() => void onRevertBatch(batchId, message.id)}
                              className="flex items-center gap-1 text-slate-500 hover:text-[#a61e3c] cursor-pointer"
                            >
                              <RotateCcw className="h-3.5 w-3.5" />
                              撤销自动归档
                            </button>
                          )}
                          {removableDocIds.length > 0 && (
                            <button
                              type="button"
                              onClick={() => void removeIngested(removableDocIds)}
                              title="文件移入本机回收站并清除本次解析索引"
                              className="flex items-center gap-1 font-medium text-rose-700 hover:text-rose-900 cursor-pointer"
                            >
                              <RotateCcw className="h-3.5 w-3.5" />
                              撤销本次收录
                            </button>
                          )}
                        </div>
                      </header>

                      <div className="divide-y divide-slate-100">
                        {proposals.map((proposal) => {
                          const edit = getProposalEdit(proposal);
                          const editorOpen = Boolean(openProposalEditors[proposal.docId]);
                          const terminal = ['duplicate', 'error', 'removed'].includes(proposal.status);
                          return (
                            <article key={proposal.docId + proposal.originalFileName} className="px-4 py-3">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <button
                                  type="button"
                                  disabled={!proposal.docId || proposal.status === 'removed'}
                                  onClick={() => onJumpCitation(proposal.docId, 1)}
                                  className="min-w-0 truncate text-left text-[13px] font-medium text-slate-700 hover:text-[#a61e3c] hover:underline disabled:hover:no-underline cursor-pointer"
                                  title="点击在右侧预览此文件"
                                >
                                  {proposal.originalFileName}
                                </button>
                                <div className="flex shrink-0 items-center gap-1.5 text-xs">
                                  <span className="rounded-sm border border-[#dfe4eb] bg-white px-1.5 py-0.5 text-slate-600">{proposal.docType}</span>
                                  {proposal.status === 'duplicate' ? (
                                    <span className="rounded-sm bg-slate-100 px-1.5 py-0.5 text-slate-600">重复跳过</span>
                                  ) : proposal.status === 'error' ? (
                                    <span className="rounded-sm bg-rose-100 px-1.5 py-0.5 text-rose-700">解析失败</span>
                                  ) : proposal.status === 'removed' ? (
                                    <span className="rounded-sm bg-slate-100 px-1.5 py-0.5 text-slate-500">已撤销收录</span>
                                  ) : (
                                    <span className={`rounded-sm px-1.5 py-0.5 ${proposal.needsReview ? 'bg-amber-100 text-amber-800' : 'bg-emerald-100 text-emerald-800'}`}>
                                      {proposal.needsReview ? '需要确认' : proposal.status === 'confirmed' ? '已确认归档' : '可确认归档'}
                                    </span>
                                  )}
                                </div>
                              </div>

                              {terminal ? (
                                proposal.status === 'error' && proposal.errorMessage && (
                                  <p className="mt-2 text-xs leading-5 text-rose-700">{proposal.errorMessage}</p>
                                )
                              ) : (
                                <>
                                  <div className="mt-2 text-xs leading-5 text-slate-500">
                                    <p className="truncate text-slate-700">{edit.name}</p>
                                    <p className="mt-0.5">{proposal.status === 'confirmed' ? '归档位置' : '拟归档至'}：{folderLabel(edit.folder)}</p>
                                  </div>

                                  {editorOpen && (
                                    <div className="mt-3 space-y-3 rounded-md bg-[#f7f8fa] p-3">
                                      <label className="block text-xs text-slate-500">
                                        规范名
                                        <input
                                          value={edit.name}
                                          onChange={(event) => setProposalEdits((current) => ({
                                            ...current,
                                            [proposal.docId]: { ...edit, name: event.target.value }
                                          }))}
                                          className="form-input mt-1 w-full px-2.5 py-2 text-[13px] font-medium"
                                        />
                                      </label>
                                      <label className="block text-xs text-slate-500">
                                        归档目录
                                        <select
                                          value={edit.folder}
                                          onChange={(event) => setProposalEdits((current) => ({
                                            ...current,
                                            [proposal.docId]: { ...edit, folder: event.target.value }
                                          }))}
                                          className="form-input mt-1 w-full px-2.5 py-2 text-[13px]"
                                        >
                                          {validFolders.map((folder) => <option key={folder.path} value={folder.path}>{folder.label}</option>)}
                                        </select>
                                      </label>
                                      <p className="text-xs leading-5 text-slate-500">
                                        归档依据：{proposal.reason}{proposal.visualNotes ? ` · ${proposal.visualNotes}` : ''}
                                      </p>
                                    </div>
                                  )}

                                  <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
                                    {(proposal.status !== 'confirmed' || editorOpen) && (
                                      <button
                                        type="button"
                                        onClick={() => void onConfirmProposal(message.id, proposal.docId, edit.folder, edit.name)}
                                        className="brand-primary flex items-center gap-1 px-3 py-1.5 font-medium text-white cursor-pointer"
                                      >
                                        <Check className="h-3.5 w-3.5" />
                                        {proposal.status === 'confirmed' ? '保存修改' : '确认归档'}
                                      </button>
                                    )}
                                    <button
                                      type="button"
                                      aria-expanded={editorOpen}
                                      onClick={() => setOpenProposalEditors((current) => ({
                                        ...current,
                                        [proposal.docId]: !editorOpen
                                      }))}
                                      className="rounded-md border border-slate-200 bg-white px-3 py-1.5 text-slate-600 hover:border-[#d8adb9] hover:text-[#9f1e3a] cursor-pointer"
                                    >
                                      {editorOpen ? '收起修改' : proposal.status === 'confirmed' ? '修改目录 / 名称' : '修改'}
                                    </button>
                                    {proposal.docId && (
                                      <button
                                        type="button"
                                        onClick={() => void removeIngested([proposal.docId])}
                                        title="撤销这一份的收录：移入本机回收站并清除解析索引"
                                        className="ml-auto flex items-center gap-1 rounded px-2 py-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-700 cursor-pointer"
                                      >
                                        <Trash2 className="h-3.5 w-3.5" />
                                        撤销收录
                                      </button>
                                    )}
                                  </div>
                                </>
                              )}
                            </article>
                          );
                        })}
                      </div>
                    </section>
                  );
                }

                const toolTrace = message.metadata?.toolTrace || [];
                return (
                  <article key={message.id} data-message-id={message.id} data-origin="assistant" className="border-b border-slate-200/80 pb-5">
                    <div className="mb-2 flex items-center gap-1.5 text-xs font-medium text-slate-400">
                      <Sparkles className="h-3.5 w-3.5 text-[#a61e3c]" />
                      {skills.find((skill) => skill.id === message.skillId)?.displayName || '案卷溯源问答'}
                    </div>
                    <MarkdownMessage text={message.content} onJumpCitation={onJumpCitation} />
                    {toolTrace.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setProcessMessageId(message.id)}
                        className="mt-3 text-xs text-slate-400 hover:text-[#a61e3c] cursor-pointer"
                      >
                        处理过程（{toolTrace.length}）
                      </button>
                    )}
                  </article>
                );
              })}

              {isPreparing && !isStreaming && (
                <div role="status" className="rounded border bg-white p-3 text-sm">{preparingStatus || '正在识别指令'}</div>
              )}

              {(runView.visible || stopError) && (
                <section
                  data-run-phase={runView.phase}
                  className={`rounded-lg border bg-white p-4 text-[13px] shadow-[0_2px_10px_rgba(19,35,62,0.035)] ${
                    runView.phase === 'failed' ? 'border-rose-200' : runView.phase === 'cancelled' ? 'border-slate-300' : 'border-[#d7dde7]'
                  }`}
                >
                  {(runView.phase === 'running' || runView.phase === 'stopping') && !streamingText ? (
                    <AiThinkingIndicator
                      testId="assistant-ai-thinking"
                      status={runView.statusText}
                      startedAt={streamingStartedAt ?? startedAtRef.current}
                      now={now}
                      tools={streamingTools}
                      stopping={runView.phase === 'stopping'}
                      canStop={runView.canStop}
                      onStop={onStop ? handleStop : undefined}
                    />
                  ) : (
                    <>
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="flex min-w-0 flex-wrap items-center gap-2 text-[#42526a]">
                          {runView.showSpinner ? (
                            <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[#b42343]" />
                          ) : (
                            <CircleX className={`h-4 w-4 shrink-0 ${runView.phase === 'failed' ? 'text-rose-600' : 'text-slate-500'}`} />
                          )}
                          <span className={runView.phase === 'failed' ? 'font-medium text-rose-700' : ''}>{runView.statusText}</span>
                          <span className="shrink-0 text-xs tabular-nums text-slate-400">{runView.elapsedLabel}</span>
                        </div>
                        {runView.showStop && (
                          <button
                            type="button"
                            onClick={() => void handleStop()}
                            disabled={!onStop || !runView.canStop}
                            className="flex shrink-0 items-center gap-1.5 rounded-md border border-[#d8adb9] bg-white px-3 py-1.5 text-xs font-medium text-[#9f1e3a] hover:bg-[#f9edf0] disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
                            title={onStop ? '停止本次办案处理' : '停止入口正在连接'}
                          >
                            <Square className="h-3 w-3 fill-current" />
                            {runView.phase === 'stopping' ? '停止中' : '停止'}
                          </button>
                        )}
                      </div>
                      {streamingTools.length > 0 && (
                        <div className="mt-3 flex items-center gap-1.5 text-xs text-[#83561f]">
                          <Wrench className="h-3.5 w-3.5" />
                          已执行 {streamingTools.filter((tool) => tool.status !== 'running').length}/{streamingTools.length} 项
                          <span className="truncate text-slate-500">· {streamingTools.at(-1)?.summary || streamingTools.at(-1)?.name}</span>
                        </div>
                      )}
                    </>
                  )}
                  {stopError && (
                    <p role="alert" className="mt-2 text-xs leading-5 text-rose-700">停止未被确认：{stopError}。可重试或到任务记录核对。</p>
                  )}
                  {runView.phase === 'failed' && runView.errorText && (
                    <p role="alert" className="mt-2 text-xs leading-5 text-rose-700">{runView.errorText}</p>
                  )}
                  {runView.phase === 'cancelled' && (
                    <p className="mt-2 text-xs leading-5 text-slate-500">本次处理已停止，不会继续调用模型或工具；请核对处理记录后再发起新任务。</p>
                  )}
                  {streamingText && <div className="mt-3"><MarkdownMessage text={streamingText} onJumpCitation={onJumpCitation} /></div>}
                </section>
              )}
            </div>
          )}
          <div ref={scrollEndRef} />
        </div>
      </div>

      {showLongContextHint && onStartNewThread && (
        <div className="shrink-0 border-t border-[#dbe3ee] bg-[#f4f7fb] px-5 py-2">
          <div className="mx-auto flex max-w-4xl items-center justify-between gap-3 text-xs text-[#334c6d]">
            <span>当前对话较长（{Math.ceil(messages.length / 2)} 轮），切换话题建议开启新对话，避免早期细节稀释</span>
            <button
              type="button"
              onClick={onStartNewThread}
              className="shrink-0 cursor-pointer font-semibold text-[#9f1e3a] hover:underline"
            >
              + 新对话
            </button>
          </div>
        </div>
      )}

      {processMessage && (
        <div className="absolute inset-0 z-40 flex items-center justify-center bg-slate-900/20 p-5" onClick={() => setProcessMessageId(null)}>
          <section
            role="dialog"
            aria-modal="true"
            aria-label="处理过程"
            className="max-h-[80%] w-full max-w-lg overflow-y-auto rounded-xl border border-slate-200 bg-white p-5 shadow-2xl"
            onClick={(event) => event.stopPropagation()}
          >
            <header className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h2 className="text-sm font-semibold text-[#17243a]">处理过程</h2>
              <button type="button" aria-label="关闭处理过程" onClick={() => setProcessMessageId(null)} className="rounded p-1 text-slate-400 hover:bg-slate-50 hover:text-slate-700 cursor-pointer">
                <X className="h-4 w-4" />
              </button>
            </header>
            <ol className="mt-4 space-y-2">
              {(processMessage.metadata?.toolTrace || []).map((tool, index) => (
                <li key={`${tool.name}-${index}`} className="flex gap-3 rounded-md bg-[#f7f8fa] px-3 py-2.5 text-xs leading-5 text-slate-600">
                  <span className="font-mono text-slate-400">{String(index + 1).padStart(2, '0')}</span>
                  <span>{tool.summary || tool.name}</span>
                </li>
              ))}
            </ol>
          </section>
        </div>
      )}
    </main>
  );
};
