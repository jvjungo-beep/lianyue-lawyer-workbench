import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Loader2,
  Lock,
  Send,
  ShieldAlert,
  Sparkles,
  Trash2,
  X
} from 'lucide-react';
import type {
  CaseLogEntry,
  ChatMessageRecord,
  DeadlineParseResult,
  DeadlineRecord
} from '@litigation/shared';
import { api } from '../api';
import { renderMarkdownWithCitationsHtml } from '../chatMarkdown';
import { useWorkAuthor } from '../workAuthor';
import { AiThinkingIndicator } from './AiThinkingIndicator';
import { CaseLogPanel } from './CaseLogPanel';
import { DeadlinesPanel } from './DeadlinesPanel';
import { ToLogConfirmDialog } from './ToLogConfirmDialog';

const AUTO_COMPLETE_STORAGE_KEY = 'litigation.todos-logs.auto-complete-on-drop.v1';

function readAutoCompletePref(): boolean {
  if (typeof window === 'undefined') return true;
  const raw = window.localStorage.getItem(AUTO_COMPLETE_STORAGE_KEY);
  return raw === null ? true : raw !== '0';
}

const QUICK_BATCH_PROMPTS = [
  {
    id: 'batch-done-to-log',
    label: '已办结待办转日志',
    prompt: '把本案所有已办结但尚未转为工作日志的待办事项，批量转为本案工作日志。'
  },
  {
    id: 'audit-case-todos',
    label: '核对材料补全待办',
    prompt: '核对本案已有案卷材料与当前待办列表，列出漏记的重要时间节点或需要补充的待办事项；如日期明确可直接批量补充。'
  },
  {
    id: 'polish-logs',
    label: '润色工作日志',
    prompt: '检查本案已有工作日志，在不改变事实和日期的前提下优化表述，使其更适合客户版工作日志交付。'
  }
] as const;

interface CaseTodosLogsWorkspaceProps {
  caseId: string;
  caseName: string;
  visible: boolean;
  focusDeadlineId?: string;
  refreshKey?: number;
  deadlineCommandRequest?: { text: string; nonce: number; result?: DeadlineParseResult };
  onOpenSource: (docId: string, pageNumber: number) => void;
  onDocumentsChanged: () => Promise<void>;
  onPreviewDocument: (docId: string) => void;
  onNotify: (message: string) => void;
}

export const CaseTodosLogsWorkspace: React.FC<CaseTodosLogsWorkspaceProps> = ({
  caseId,
  caseName,
  visible,
  focusDeadlineId,
  refreshKey = 0,
  deadlineCommandRequest,
  onOpenSource,
  onDocumentsChanged,
  onPreviewDocument,
  onNotify
}) => {
  const author = useWorkAuthor();
  const [localRefreshKey, setLocalRefreshKey] = useState(0);
  const [loadedLogs, setLoadedLogs] = useState<CaseLogEntry[]>([]);
  const [autoCompleteOnDrop, setAutoCompleteOnDrop] = useState<boolean>(readAutoCompletePref);
  const [toLogTarget, setToLogTarget] = useState<DeadlineRecord | null>(null);

  // Top-level AI supervisor dialog state (strictly isolated to channel = 'todos_logs')
  const [messages, setMessages] = useState<ChatMessageRecord[]>([]);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [input, setInput] = useState('');
  const [isStreaming, setIsStreaming] = useState(false);
  const [stopRequested, setStopRequested] = useState(false);
  const [streamingStartedAt, setStreamingStartedAt] = useState<number | null>(null);
  const [streamingStatus, setStreamingStatus] = useState('');
  const [streamingText, setStreamingText] = useState('');
  const [streamingTools, setStreamingTools] = useState<Array<{ name: string; status: string; summary?: string }>>([]);
  const [streamingError, setStreamingError] = useState<string | null>(null);
  const [activeTaskId, setActiveTaskId] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [approvalStates, setApprovalStates] = useState<Record<string, 'approving' | 'approved' | 'rejecting' | 'rejected'>>({});

  const requestSeqRef = useRef(0);
  const activeCaseRef = useRef(caseId);
  const abortRef = useRef<AbortController | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const messagesScrollRef = useRef<HTMLDivElement>(null);

  const combinedRefreshKey = refreshKey + localRefreshKey;
  const triggerBothRefresh = useCallback(() => {
    setLocalRefreshKey((n) => n + 1);
  }, []);

  const toggleAutoCompleteOnDrop = (next: boolean) => {
    setAutoCompleteOnDrop(next);
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(AUTO_COMPLETE_STORAGE_KEY, next ? '1' : '0');
    }
  };

  useEffect(() => {
    activeCaseRef.current = caseId;
    requestSeqRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    setMessages([]);
    setInput('');
    setIsStreaming(false);
    setStopRequested(false);
    setStreamingStartedAt(null);
    setStreamingStatus('');
    setStreamingText('');
    setStreamingTools([]);
    setStreamingError(null);
    setActiveTaskId(null);
    setConfirmClear(false);
    setApprovalStates({});
    setDrawerOpen(false);
  }, [caseId]);

  useEffect(() => {
    if (!visible) return;
    let active = true;
    setLoadingMessages(true);
    api.listMessages(caseId, 'todos_logs')
      .then((res) => {
        if (!active || activeCaseRef.current !== caseId) return;
        const list = res.messages.filter((m) => m.caseId === caseId);
        setMessages(list);
        if (list.length > 0) setDrawerOpen(true);
      })
      .catch(() => {})
      .finally(() => {
        if (active) setLoadingMessages(false);
      });
    return () => { active = false; };
  }, [caseId, visible]);

  useEffect(() => {
    const el = messagesScrollRef.current;
    if (!el || !drawerOpen) return;
    el.scrollTop = el.scrollHeight;
  }, [messages.length, streamingText, isStreaming, drawerOpen]);

  const convertedDeadlineIds = useMemo(() => {
    const set = new Set<string>();
    for (const log of loadedLogs) {
      if (log.sourceDeadlineId) set.add(log.sourceDeadlineId);
    }
    return set;
  }, [loadedLogs]);

  // 首次点击/拖放只打开确认：明确日期、内容、署名、来源与是否同时办结。
  const handleConvertButton = useCallback((deadline: DeadlineRecord) => {
    setToLogTarget(deadline);
  }, []);

  const handleDropDeadline = useCallback(async (deadlineId: string) => {
    try {
      const snapshot = await api.getTodosLogsSnapshot(caseId);
      const target = snapshot.deadlines.find((item) => item.id === deadlineId);
      if (target) setToLogTarget(target);
      else onNotify('未找到该待办，请刷新后重试');
    } catch (err) {
      onNotify(`读取待办失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }, [caseId, onNotify]);

  const handleSend = async (customText?: string) => {
    const text = (customText ?? input).trim();
    if (!text || isStreaming) return;
    const seq = ++requestSeqRef.current;
    const targetCaseId = caseId;
    const controller = new AbortController();
    abortRef.current = controller;
    const isCurrent = () => requestSeqRef.current === seq && activeCaseRef.current === targetCaseId;

    const optimisticUser: ChatMessageRecord = {
      id: `tmp_tl_${Date.now()}`,
      caseId: targetCaseId,
      channel: 'todos_logs',
      role: 'user',
      content: text,
      createdAt: new Date().toISOString()
    };

    if (!customText) setInput('');
    setDrawerOpen(true);
    setMessages((prev) => [...prev, optimisticUser]);
    setIsStreaming(true);
    setStopRequested(false);
    setStreamingStartedAt(Date.now());
    setStreamingStatus('AI 正在思考本案待办与日志事务…');
    setStreamingText('');
    setStreamingTools([]);
    setStreamingError(null);
    setActiveTaskId(null);

    try {
      await api.streamChat(
        targetCaseId,
        {
          message: text,
          channel: 'todos_logs',
          defaultAuthorId: author?.id ?? null
        },
        {
          onStart: (taskId) => { if (isCurrent()) setActiveTaskId(taskId); },
          onStatus: (status) => { if (isCurrent()) setStreamingStatus(status); },
          onTool: (tool) => {
            if (!isCurrent()) return;
            setStreamingTools((prev) => {
              const idx = prev.findIndex((item) => item.name === tool.name && item.status === 'running');
              if (idx >= 0) {
                const copy = [...prev];
                copy[idx] = tool;
                return copy;
              }
              return [...prev, tool];
            });
          },
          onDelta: (delta) => { if (isCurrent()) setStreamingText((prev) => prev + delta); },
          onDone: async () => {
            const res = await api.listMessages(targetCaseId, 'todos_logs');
            if (!isCurrent()) return;
            setMessages(res.messages.filter((m) => m.caseId === targetCaseId));
            triggerBothRefresh();
          },
          onCancelled: (message) => {
            if (isCurrent()) onNotify(message || '已停止本次处理');
          },
          onError: (err) => {
            if (!isCurrent()) return;
            setStreamingError(err);
            onNotify(`AI 主控处理失败：${err}`);
          }
        },
        controller.signal
      );
    } finally {
      if (isCurrent()) {
        setIsStreaming(false);
        setStopRequested(false);
        setStreamingStartedAt(null);
        setStreamingStatus('');
        setStreamingText('');
        setStreamingTools([]);
        setActiveTaskId(null);
        abortRef.current = null;
      }
    }
  };

  const handleStop = async () => {
    if (!isStreaming || stopRequested) return;
    setStopRequested(true);
    setStreamingStatus('正在停止 AI 主控处理…');
    try {
      if (activeTaskId) await api.cancelTask(activeTaskId);
    } catch {
      // ignore cancel network error and still abort local stream
    } finally {
      abortRef.current?.abort();
    }
  };

  const handleClearChat = async () => {
    if (clearing || isStreaming) return;
    setClearing(true);
    try {
      await api.clearMessages(caseId, 'todos_logs');
      if (activeCaseRef.current !== caseId) return;
      setMessages([]);
      setConfirmClear(false);
      setDrawerOpen(false);
      onNotify('已清空本案待办与日志主控对话');
    } catch (err) {
      onNotify(`清空失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setClearing(false);
    }
  };

  const handleApproveDelete = async (approvalId: string) => {
    setApprovalStates((prev) => ({ ...prev, [approvalId]: 'approving' }));
    try {
      await api.approveAgentApproval(approvalId, author?.name || '律师');
      setApprovalStates((prev) => ({ ...prev, [approvalId]: 'approved' }));
      triggerBothRefresh();
      onNotify('已确认删除并同步更新本案待办与日志');
    } catch (err) {
      setApprovalStates((prev) => {
        const copy = { ...prev };
        delete copy[approvalId];
        return copy;
      });
      onNotify(`删除执行失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleRejectDelete = async (approvalId: string) => {
    setApprovalStates((prev) => ({ ...prev, [approvalId]: 'rejecting' }));
    try {
      await api.rejectAgentApproval(approvalId, '律师在待办与日志页面取消删除', author?.name || '律师');
      setApprovalStates((prev) => ({ ...prev, [approvalId]: 'rejected' }));
      onNotify('已取消删除操作');
    } catch (err) {
      setApprovalStates((prev) => {
        const copy = { ...prev };
        delete copy[approvalId];
        return copy;
      });
      onNotify(`取消失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-[#f5f6f8] p-4 gap-3.5 overflow-hidden">
      {/* 顶层：本案待办与日志最高级 AI 事务主控对话框 */}
      <section
        aria-label="待办与日志 AI 最高级主控对话框"
        data-testid="todos-logs-ai-commander"
        className="shrink-0 rounded-xl border border-[#e2c6cf] bg-white shadow-[0_2px_12px_rgba(180,35,67,0.06)] overflow-hidden"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#f0e4e8] bg-gradient-to-r from-[#fdf7f8] via-white to-[#fdf7f8] px-4 py-2.5">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-[#b42343] text-white">
              <Sparkles className="h-3.5 w-3.5" />
            </span>
            <h2 className="text-xs font-semibold text-[#17243a]">本案待办与日志 · AI 最高级事务主控</h2>
            <span
              data-testid="todos-logs-case-scope-badge"
              className="inline-flex items-center gap-1 rounded-full border border-[#e7c9d2] bg-[#f9edf0] px-2.5 py-0.5 text-[11px] font-medium text-[#9f1e3a]"
              title="当前 AI 对话仅锁定在本案空间内操作，绝不访问或修改其他案件"
            >
              <Lock className="h-3 w-3" />
              仅限本案：{caseName} · 禁止跨案
            </span>
          </div>

          <div className="flex items-center gap-2">
            {(messages.length > 0 || isStreaming || streamingError) && (
              <button
                type="button"
                onClick={() => setDrawerOpen((v) => !v)}
                className="flex items-center gap-1 rounded border border-slate-200 bg-white px-2.5 py-1 text-[11px] text-slate-600 hover:bg-slate-50 cursor-pointer"
              >
                {drawerOpen ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                {drawerOpen ? '收起记录' : `展开记录 (${messages.length})`}
              </button>
            )}

            {messages.length > 0 && (
              confirmClear ? (
                <span className="flex items-center gap-1.5 text-[11px]">
                  <span className="text-rose-700">确认清空主控对话？</span>
                  <button
                    type="button"
                    disabled={clearing}
                    onClick={() => setConfirmClear(false)}
                    className="rounded border border-slate-300 bg-white px-2 py-0.5 text-slate-600 cursor-pointer"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    disabled={clearing || isStreaming}
                    onClick={() => void handleClearChat()}
                    className="rounded bg-rose-700 px-2 py-0.5 font-medium text-white disabled:opacity-40 cursor-pointer"
                  >
                    {clearing ? '清空中…' : '确认清空'}
                  </button>
                </span>
              ) : (
                <button
                  type="button"
                  disabled={isStreaming}
                  onClick={() => setConfirmClear(true)}
                  className="flex items-center gap-1 rounded px-2 py-1 text-[11px] text-slate-400 hover:bg-[#f9edf0] hover:text-[#a61e3c] disabled:opacity-40 cursor-pointer"
                >
                  <Trash2 className="h-3 w-3" />
                  清空对话
                </button>
              )
            )}
          </div>
        </div>

        {drawerOpen && (
          <div
            ref={messagesScrollRef}
            className="max-h-60 overflow-y-auto thin-scroll border-b border-slate-100 bg-[#fafbfc] px-4 py-3 space-y-3"
          >
            {loadingMessages && messages.length === 0 && (
              <div className="text-xs text-slate-400">正在加载本案待办与日志主控对话…</div>
            )}

            {messages.map((message) => {
              if (message.role === 'user') {
                return (
                  <div key={message.id} className="flex justify-end">
                    <div className="max-w-[85%] rounded-lg rounded-tr-sm border border-[#ead8de] bg-[#f9edf0] px-3 py-2 text-xs leading-5 text-[#64283a] whitespace-pre-wrap">
                      {message.content}
                    </div>
                  </div>
                );
              }
              const pendingApprovals = message.metadata?.pendingApprovals || [];
              return (
                <div key={message.id} className="rounded-lg border border-slate-200 bg-white px-3.5 py-2.5 text-xs space-y-2">
                  <div
                    className="legal-md text-xs leading-6 text-slate-700"
                    dangerouslySetInnerHTML={{ __html: renderMarkdownWithCitationsHtml(message.content) }}
                  />
                  {pendingApprovals.map((approval) => {
                    const state = approvalStates[approval.approvalId];
                    return (
                      <div
                        key={approval.approvalId}
                        data-testid={`inline-approval-${approval.approvalId}`}
                        className="rounded-lg border border-rose-200 bg-rose-50/70 p-3 space-y-2"
                      >
                        <div className="flex items-center gap-1.5 text-xs font-semibold text-rose-800">
                          <ShieldAlert className="h-4 w-4 shrink-0" />
                          <span>删除二次确认（审批单 {approval.approvalId}）</span>
                        </div>
                        <p className="text-[11px] text-rose-700">{approval.summary}</p>
                        {approval.items.length > 0 && (
                          <ul className="max-h-28 overflow-y-auto space-y-1 text-[11px] text-slate-700">
                            {approval.items.map((item) => (
                              <li key={`${item.kind}-${item.id}`} className="flex items-center gap-2 rounded bg-white/80 px-2 py-1 border border-rose-100">
                                <span className="shrink-0 rounded bg-rose-100 px-1.5 py-0.5 text-[10px] font-medium text-rose-800">
                                  {item.kind === 'deadline' ? '待办' : '日志'}
                                </span>
                                {item.date && <span className="shrink-0 text-slate-500">{item.date}</span>}
                                <span className="truncate">{item.title}</span>
                              </li>
                            ))}
                          </ul>
                        )}
                        <div className="flex items-center justify-end gap-2 pt-1">
                          {state === 'approved' ? (
                            <span className="text-[11px] font-medium text-emerald-700">已确认并完成删除</span>
                          ) : state === 'rejected' ? (
                            <span className="text-[11px] text-slate-500">已取消本次删除</span>
                          ) : (
                            <>
                              <button
                                type="button"
                                disabled={state === 'approving' || state === 'rejecting'}
                                onClick={() => void handleRejectDelete(approval.approvalId)}
                                className="btn-secondary flex items-center gap-1 px-2.5 py-1 text-[11px] cursor-pointer disabled:opacity-50"
                              >
                                <X className="h-3 w-3" />取消
                              </button>
                              <button
                                type="button"
                                disabled={state === 'approving' || state === 'rejecting'}
                                onClick={() => void handleApproveDelete(approval.approvalId)}
                                className="flex items-center gap-1 rounded bg-rose-700 px-3 py-1 text-[11px] font-medium text-white hover:bg-rose-800 disabled:opacity-50 cursor-pointer"
                              >
                                <Check className="h-3 w-3" />
                                {state === 'approving' ? '删除中…' : '确认删除'}
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              );
            })}

            {isStreaming && !streamingText && (
              <AiThinkingIndicator
                compact
                testId="todos-logs-ai-thinking"
                status={streamingStatus || 'AI 正在思考本案待办与日志事务…'}
                startedAt={streamingStartedAt}
                tools={streamingTools}
                stopping={stopRequested}
                canStop={!stopRequested}
                onStop={handleStop}
              />
            )}

            {isStreaming && streamingText && (
              <div className="rounded-lg border border-[#e7c9d2] bg-white px-3.5 py-2.5 space-y-2">
                <AiThinkingIndicator
                  compact
                  testId="todos-logs-ai-thinking"
                  status={streamingStatus || 'AI 正在输出处理结果…'}
                  startedAt={streamingStartedAt}
                  tools={streamingTools}
                  stopping={stopRequested}
                  canStop={!stopRequested}
                  onStop={handleStop}
                />
                <div
                  className="legal-md text-xs leading-6 text-slate-700"
                  dangerouslySetInnerHTML={{ __html: renderMarkdownWithCitationsHtml(streamingText) }}
                />
              </div>
            )}

            {!isStreaming && streamingError && (
              <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
                {streamingError}
              </p>
            )}
          </div>
        )}

        <div className="px-4 py-2.5 space-y-2 bg-white">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] font-medium text-slate-400 mr-1">批量指令</span>
            {QUICK_BATCH_PROMPTS.map((item) => (
              <button
                key={item.id}
                type="button"
                disabled={isStreaming}
                onClick={() => {
                  setInput(item.prompt);
                  inputRef.current?.focus();
                }}
                className="rounded-md border border-[#dfe4eb] bg-[#fafbfc] px-2.5 py-1 text-[11px] text-[#52647c] hover:border-[#e2bdc8] hover:bg-[#f9edf0] hover:text-[#9f1e3a] disabled:opacity-40 cursor-pointer"
              >
                {item.label}
              </button>
            ))}
          </div>

          <div className="flex items-end gap-2.5 rounded-lg border border-slate-300 bg-[#fafbfc] px-3 py-1.5 transition-colors focus-within:border-[#b42343] focus-within:bg-white">
            <textarea
              ref={inputRef}
              rows={2}
              value={input}
              onChange={(event) => setInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault();
                  void handleSend();
                }
              }}
              aria-label="向本案待办与日志 AI 主控发送指令"
              placeholder="输入批量处理指令（仅限当前案件，例如：批量新增待办、把已完成待办转为日志、整理修改工作日志）；Enter 发送"
              className="min-w-0 flex-1 resize-none bg-transparent py-1 text-xs leading-5 text-slate-800 outline-none placeholder:text-slate-400"
            />
            <button
              type="button"
              disabled={!input.trim() || isStreaming}
              onClick={() => void handleSend()}
              className="brand-primary flex shrink-0 items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white disabled:opacity-40 cursor-pointer"
            >
              {isStreaming ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
              {isStreaming ? '思考中…' : '发送指令'}
            </button>
          </div>
        </div>
      </section>

      {/* 下层：桌面端左右双栏（左：模块化可拖拉待办；右：可拖放接收的工作日志） */}
      <div className="grid min-h-0 flex-1 grid-cols-2 gap-3.5 overflow-hidden">
        <DeadlinesPanel
          key={`dl-${caseId}`}
          caseId={caseId}
          embedded
          compactColumn
          focusId={focusDeadlineId}
          refreshKey={combinedRefreshKey}
          commandRequest={deadlineCommandRequest}
          convertedDeadlineIds={convertedDeadlineIds}
          onOpenSource={onOpenSource}
          onConvertToLog={handleConvertButton}
          onDataChanged={triggerBothRefresh}
          onNotify={onNotify}
        />

        <CaseLogPanel
          key={`log-${caseId}`}
          caseId={caseId}
          visible={visible}
          compactColumn
          refreshKey={combinedRefreshKey}
          onDocumentsChanged={onDocumentsChanged}
          onPreviewDocument={onPreviewDocument}
          onDropDeadlineId={(deadlineId) => handleDropDeadline(deadlineId)}
          autoCompleteOnDrop={autoCompleteOnDrop}
          onToggleAutoCompleteOnDrop={toggleAutoCompleteOnDrop}
          onLogsLoaded={setLoadedLogs}
          onDataChanged={triggerBothRefresh}
          onNotify={onNotify}
        />
      </div>
      {toLogTarget && (
        <ToLogConfirmDialog
          caseId={caseId}
          caseName={caseName}
          deadline={toLogTarget}
          author={author}
          converted={convertedDeadlineIds.has(toLogTarget.id)}
          existingLogs={loadedLogs.filter((log) => log.sourceDeadlineId === toLogTarget.id)}
          onClose={() => setToLogTarget(null)}
          onCompleted={() => triggerBothRefresh()}
          onRefreshed={() => triggerBothRefresh()}
          onNotify={onNotify}
        />
      )}

    </div>
  );
};
