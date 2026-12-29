import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Loader2, Send, ShieldAlert, X } from 'lucide-react';
import type { CaseLogEntry, ChatMessageRecord, ChatThreadRecord, LogExportPreview } from '@litigation/shared';
import type { CaseLogView } from '../caseLogTeam';
import { api } from '../api';
import { renderMarkdownWithCitationsHtml } from '../chatMarkdown';
import { resetChatStreaming } from '../chatStreamLifecycle';
import { requestChatCancellation } from '../chatCancellation';
import { useWorkAuthor } from '../workAuthor';
import { chooseInitialThread, readLastThread, rememberLastThread } from '../lastThread';
import { commandDraftOwnerKey } from '../commandDraft';
import { useProtectedDraft } from '../useProtectedDraft';
import { draftSubjectKey } from '../privateDrafts';
import { AiThinkingIndicator } from './AiThinkingIndicator';
import { CaseLogPanel } from './CaseLogPanel';
import { ChatThreadBar } from './ChatThreadBar';
import { ApprovalTargetReview } from './ApprovalTargetReview';

const QUICK_LOG_PROMPTS = [
  { id: 'polish-logs', label: '润色工作日志', prompt: '检查本案已有工作日志，在不改变事实和日期的前提下优化表述，使其更适合客户版工作日志交付。' },
  { id: 'merge-logs', label: '按日期合并整理', prompt: '查看本案同一日期的工作日志，提出合并优化建议，如需清理旧记录请先发起二次确认。' },
  { id: 'done-to-log', label: '已办结待办补记', prompt: '把本案所有已办结但尚未转为工作日志的待办事项，批量转为本案工作日志。' }
] as const;

interface CaseLogsViewProps {
  caseId: string;
  visible: boolean;
  refreshKey?: number;
  focusTaskId?: string;
  onDocumentsChanged: () => Promise<void>;
  onPreviewDocument: (docId: string) => void;
  onDataChanged: () => void;
  onLogsLoaded?: (logs: CaseLogEntry[], view: CaseLogView) => void;
  onNotify: (message: string) => void;
  initialClientExportPlan?: LogExportPreview | null;
  onClientExportPlanConsumed?: () => void;
}

export const CaseLogsView: React.FC<CaseLogsViewProps> = ({
  caseId,
  visible,
  refreshKey = 0,
  focusTaskId,
  onDocumentsChanged,
  onPreviewDocument,
  onDataChanged,
  onLogsLoaded,
  onNotify,
  initialClientExportPlan,
  onClientExportPlanConsumed
}) => {
  const author = useWorkAuthor();
  const [localRefresh, setLocalRefresh] = useState(0);
  const [threads, setThreads] = useState<ChatThreadRecord[]>([]);
  const [activeThreadId, setActiveThreadState] = useState<string>('default');
  const activeThreadRef = useRef(activeThreadId);
  activeThreadRef.current = activeThreadId;
  const setActiveThread = useCallback((threadId: string) => {
    activeThreadRef.current = threadId;
    setActiveThreadState(threadId);
  }, []);
  const [messages, setMessages] = useState<ChatMessageRecord[]>([]);
  const [input, setInput] = useState('');
  const [isStreaming, setIsStreaming] = useState(false);
  const [stopRequested, setStopRequested] = useState(false);
  const [streamingStartedAt, setStreamingStartedAt] = useState<number | null>(null);
  const [streamingStatus, setStreamingStatus] = useState('');
  const [streamingText, setStreamingText] = useState('');
  const [streamingTools, setStreamingTools] = useState<Array<{ name: string; status: string; summary?: string }>>([]);
  const [streamingError, setStreamingError] = useState<string | null>(null);
  const [activeTaskId, setActiveTaskId] = useState<string | null>(null);
  const [approvalStates, setApprovalStates] = useState<Record<string, 'approving' | 'approved' | 'rejecting' | 'rejected'>>({});
  const editorIdRef = useRef(`logs-${crypto.randomUUID()}`);
  const aiDraft = useProtectedDraft({
    kind: 'logs-ai', subjectKey: draftSubjectKey({ caseId, channel: 'todos_logs', threadId: activeThreadId, originTab: 'logs' }),
    editorId: editorIdRef.current, initialPayload: { text: '' }
  });
  useEffect(() => {
    if (aiDraft.state.localRevision === 0 && typeof aiDraft.payload.text === 'string') setInput(aiDraft.payload.text);
  }, [aiDraft.payload]);

  const activeCaseRef = useRef(caseId);
  const seqRef = useRef(0);
  const threadSelectionRef = useRef(0);
  const threadReadSeqRef = useRef(0);
  const threadMutationRef = useRef(false);
  const threadSwitchingRef = useRef<Promise<void> | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [loadError, setLoadError] = useState('');

  const loadThreadsAndMessages = useCallback(async (preferredThreadId?: string) => {
    const readToken = ++threadReadSeqRef.current;
    setLoadError('');
    try {
      const { threads: list } = await api.listChatThreads(caseId, 'todos_logs');
      if (activeCaseRef.current !== caseId || readToken !== threadReadSeqRef.current) return;
      setThreads(list);
      const remembered = readLastThread({ ownerKey: commandDraftOwnerKey(), caseId, channel: 'todos_logs' });
      const targetId = chooseInitialThread({
        explicitThreadId: preferredThreadId,
        rememberedThreadId: remembered?.threadId,
        availableThreadIds: list.map((thread) => thread.id)
      });
      const { messages: msgs } = await api.listMessages(caseId, 'todos_logs', targetId);
      if (activeCaseRef.current !== caseId || readToken !== threadReadSeqRef.current) return;
      setActiveThread(targetId);
      rememberLastThread({ ownerKey: commandDraftOwnerKey(), caseId, channel: 'todos_logs', threadId: targetId });
      setMessages(msgs.filter((m) => m.caseId === caseId));
      void api.listTasks(caseId).then(({ tasks }) => {
        if (activeCaseRef.current !== caseId || readToken !== threadReadSeqRef.current) return;
        const running = tasks.find((task) => task.channel === 'todos_logs' && (task.threadId || 'default') === targetId && ['running', 'queued'].includes(task.status));
        if (!running) return;
        setActiveTaskId(running.id);
        setStreamingStartedAt(Date.parse(running.createdAt) || Date.now());
        setStreamingStatus(running.phase || '正在恢复日志任务');
        setIsStreaming(true);
      }).catch(() => undefined);
    } catch (error) {
      if (activeCaseRef.current === caseId && readToken === threadReadSeqRef.current) {
        setLoadError(error instanceof Error ? error.message : String(error));
      }
    }
  }, [caseId]);

  useEffect(() => {
    activeCaseRef.current = caseId;
    seqRef.current += 1;
    threadSelectionRef.current += 1;
    threadReadSeqRef.current += 1;
    threadMutationRef.current = false;
    threadSwitchingRef.current = null;
    resetChatStreaming({
      abortRef,
      setIsStreaming,
      setStopRequested,
      setStreamingStartedAt,
      setStreamingStatus,
      setStreamingText,
      setStreamingTools,
      setActiveTaskId
    });
    setMessages([]);
    setThreads([]);
    setActiveThread('default');
    setInput('');
    setStreamingError(null);
    setApprovalStates({});
  }, [caseId]);

  useEffect(() => {
    if (visible) void loadThreadsAndMessages();
  }, [caseId, visible, loadThreadsAndMessages]);

  useEffect(() => {
    if (!visible || !focusTaskId) return;
    void api.getTaskProgress(focusTaskId).then(async (progress) => {
      if (activeCaseRef.current !== caseId || progress.task.caseId !== caseId || progress.task.channel !== 'todos_logs') return;
      const threadId = progress.task.threadId || 'default';
      await loadThreadsAndMessages(threadId);
      setActiveTaskId(focusTaskId);
      setStreamingStartedAt(Date.parse(progress.startedAt) || Date.now());
      setStreamingStatus(progress.phase);
      setStreamingText(progress.partialText || '');
      setIsStreaming(['running', 'queued'].includes(progress.task.status));
    }).catch((error) => onNotify(`原会话已删除或不可用：${error instanceof Error ? error.message : String(error)}`));
  }, [caseId, focusTaskId, visible, loadThreadsAndMessages]);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length, streamingText, isStreaming]);

  const handleSelectThread = async (threadId: string) => {
    if (isStreaming || threadMutationRef.current) return;
    const selection = ++threadSelectionRef.current;
    const readToken = ++threadReadSeqRef.current;
    const operation = (async () => {
      try {
        const { messages: msgs } = await api.listMessages(caseId, 'todos_logs', threadId);
        if (activeCaseRef.current === caseId && selection === threadSelectionRef.current && readToken === threadReadSeqRef.current) {
          setActiveThread(threadId);
          rememberLastThread({ ownerKey: commandDraftOwnerKey(), caseId, channel: 'todos_logs', threadId });
          setMessages(msgs.filter((m) => m.caseId === caseId));
        }
      } catch (error) {
        if (activeCaseRef.current === caseId && selection === threadSelectionRef.current && readToken === threadReadSeqRef.current) {
          onNotify(`切换对话失败：${error instanceof Error ? error.message : String(error)}`);
        }
      }
    })();
    threadSwitchingRef.current = operation;
    try {
      await operation;
    } finally {
      if (threadSwitchingRef.current === operation) threadSwitchingRef.current = null;
    }
  };

  const handleNewThread = async () => {
    if (isStreaming || threadMutationRef.current || threadSwitchingRef.current) return;
    threadMutationRef.current = true;
    threadReadSeqRef.current += 1;
    const selection = ++threadSelectionRef.current;
    try {
      const { thread } = await api.createChatThread(caseId, { channel: 'todos_logs' });
      if (activeCaseRef.current !== caseId || selection !== threadSelectionRef.current) return;
      setThreads((prev) => [thread, ...prev]);
      setActiveThread(thread.id);
      rememberLastThread({ ownerKey: commandDraftOwnerKey(), caseId, channel: 'todos_logs', threadId: thread.id });
      setMessages([]);
      onNotify('已开启新的日志助手对话，旧对话已保留在历史中');
    } finally {
      threadMutationRef.current = false;
    }
  };

  const handleRenameThread = async (threadId: string, title: string) => {
    if (isStreaming || threadMutationRef.current || threadSwitchingRef.current) return;
    threadMutationRef.current = true;
    try {
      const { thread } = await api.renameChatThread(caseId, threadId, { channel: 'todos_logs', title });
      if (activeCaseRef.current !== caseId) return;
      setThreads((prev) => prev.map((t) => (t.id === threadId ? thread : t)));
    } finally {
      threadMutationRef.current = false;
    }
  };

  const handleClearThread = async (threadId: string) => {
    if (isStreaming || threadMutationRef.current || threadSwitchingRef.current) return;
    threadMutationRef.current = true;
    threadReadSeqRef.current += 1;
    const selection = ++threadSelectionRef.current;
    try {
      await api.clearMessages(caseId, 'todos_logs', threadId);
      if (activeCaseRef.current !== caseId || selection !== threadSelectionRef.current) return;
      setMessages([]);
      await loadThreadsAndMessages(threadId);
      onNotify('已清空本条对话');
    } finally {
      threadMutationRef.current = false;
    }
  };

  const handleDeleteThread = async (threadId: string) => {
    if (isStreaming || threadMutationRef.current || threadSwitchingRef.current) return;
    threadMutationRef.current = true;
    threadReadSeqRef.current += 1;
    const selection = ++threadSelectionRef.current;
    try {
      await api.deleteChatThread(caseId, threadId, 'todos_logs');
      if (activeCaseRef.current !== caseId || selection !== threadSelectionRef.current) return;
      await loadThreadsAndMessages();
      onNotify('已删除该条对话');
    } finally {
      threadMutationRef.current = false;
    }
  };

  const handleSend = async (customText?: string) => {
    if (threadSwitchingRef.current) await threadSwitchingRef.current;
    const text = (customText ?? input).trim();
    if (!text || isStreaming) return;
    const seq = ++seqRef.current;
    const targetCaseId = caseId;
    const targetThreadId = activeThreadRef.current;
    const operationId = `logs:${crypto.randomUUID()}`;
    const controller = new AbortController();
    abortRef.current = controller;
    const isCurrent = () => seqRef.current === seq && activeCaseRef.current === targetCaseId;

    if (!customText) setInput('');
    setMessages((prev) => [
      ...prev,
      { id: `tmp_lg_${Date.now()}`, caseId: targetCaseId, channel: 'todos_logs', threadId: targetThreadId, role: 'user', content: text, createdAt: new Date().toISOString() }
    ]);
    setIsStreaming(true);
    setStopRequested(false);
    setStreamingStartedAt(Date.now());
    setStreamingStatus('AI 副驾驶正在整理本案日志…');
    setStreamingText('');
    setStreamingTools([]);
    setStreamingError(null);
    setActiveTaskId(null);

    try {
      await api.streamChat(
        targetCaseId,
        { message: text, channel: 'todos_logs', threadId: targetThreadId, defaultAuthorId: author?.id ?? null, operationId, originTab: 'logs' },
        {
          onStart: (taskId) => { if (isCurrent()) setActiveTaskId(taskId); },
          onStatus: (status) => { if (isCurrent()) setStreamingStatus(status); },
          onTool: (tool) => {
            if (!isCurrent()) return;
            setStreamingTools((prev) => [...prev.filter((i) => !(i.name === tool.name && i.status === 'running')), tool]);
          },
          onDelta: (delta) => { if (isCurrent()) setStreamingText((prev) => prev + delta); },
          onDone: async () => {
            if (!isCurrent()) return;
            await loadThreadsAndMessages(targetThreadId);
            setLocalRefresh((n) => n + 1);
            onDataChanged();
          },
          onCancelled: (message) => { if (isCurrent()) onNotify(message || '已停止本次处理'); },
          onError: (err) => { if (isCurrent()) { setStreamingError(err); onNotify(`AI 副驾驶失败：${err}`); } }
        },
        controller.signal
      );
    } finally {
      resetChatStreaming({
        abortRef,
        controller,
        setIsStreaming,
        setStopRequested,
        setStreamingStartedAt,
        setStreamingStatus,
        setStreamingText,
        setStreamingTools,
        setActiveTaskId
      });
    }
  };

  const handleStop = async () => {
    if (!isStreaming || stopRequested) return;
    setStopRequested(true);
    try {
      await requestChatCancellation(activeTaskId, api.cancelTask);
    } catch (error) {
      setStopRequested(false);
      onNotify(`停止未被确认：${error instanceof Error ? error.message : String(error)}。可重试或到任务记录核对`);
    }
  };

  const handleApprove = async (approvalId: string) => {
    setApprovalStates((prev) => ({ ...prev, [approvalId]: 'approving' }));
    try {
      await api.approveAgentApproval(approvalId, author?.name || '律师');
      setApprovalStates((prev) => ({ ...prev, [approvalId]: 'approved' }));
      setLocalRefresh((n) => n + 1);
      onDataChanged();
      onNotify('已确认删除并更新本案日志');
    } catch (err) {
      setApprovalStates((prev) => { const c = { ...prev }; delete c[approvalId]; return c; });
      onNotify(`删除失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleReject = async (approvalId: string) => {
    setApprovalStates((prev) => ({ ...prev, [approvalId]: 'rejecting' }));
    try {
      await api.rejectAgentApproval(approvalId, '律师取消删除', author?.name || '律师');
      setApprovalStates((prev) => ({ ...prev, [approvalId]: 'rejected' }));
      onNotify('已取消删除');
    } catch (err) {
      setApprovalStates((prev) => { const c = { ...prev }; delete c[approvalId]; return c; });
      onNotify(`取消失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const activeThread = threads.find((t) => t.id === activeThreadId);

  return (
    <div className="flex h-full min-h-0 overflow-hidden bg-white">
      {/* 左：扁平办案日志时间线 */}
      <CaseLogPanel
        key={`log-sb-${caseId}`}
        caseId={caseId}
        visible={visible}
        timelineSidebar
        refreshKey={refreshKey + localRefresh}
        onDocumentsChanged={onDocumentsChanged}
        onPreviewDocument={onPreviewDocument}
        onLogsLoaded={onLogsLoaded}
        onDataChanged={() => {
          setLocalRefresh((n) => n + 1);
          onDataChanged();
        }}
        onNotify={onNotify}
        initialClientExportPlan={initialClientExportPlan}
        onClientExportPlanConsumed={onClientExportPlanConsumed}
      />

      {/* 中（C位）：AI 副驾驶（本案日志隔离通道） */}
      <main className="flex min-h-0 min-w-0 flex-1 flex-col bg-white overflow-hidden">
        <ChatThreadBar
          title={activeThread?.title || 'AI 副驾驶'}
          scopeBadge="仅限本案日志"
          threads={threads}
          activeThreadId={activeThreadId}
          messageCount={messages.length}
          disabled={isStreaming}
          onSelectThread={(id) => void handleSelectThread(id)}
          onNewThread={() => void handleNewThread()}
          onRenameThread={handleRenameThread}
          onClearThread={handleClearThread}
          onDeleteThread={handleDeleteThread}
        />

        {aiDraft.state.memoryOnly && <div role="alert" className="border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-800">只保留在当前窗口，离开可能丢失；草稿保存失败：{aiDraft.state.error}</div>}
        {loadError && (
          <div role="alert" className="flex items-center justify-between gap-3 border-b border-rose-200 bg-rose-50 px-4 py-2 text-xs text-rose-800">
            <span>对话读取失败：{loadError}</span>
            <button type="button" onClick={() => void loadThreadsAndMessages()} className="shrink-0 rounded border border-rose-300 bg-white px-2 py-1 cursor-pointer">重试</button>
          </div>
        )}

        <div ref={scrollRef} className="flex-1 space-y-3.5 overflow-y-auto thin-scroll bg-[#fafbfc] px-5 py-4 text-xs">
          {messages.length === 0 && !isStreaming ? (
            <div className="flex h-full min-h-[240px] flex-col items-center justify-center text-center text-slate-400">
              <p className="text-sm font-semibold text-[#17243a]">在中间 AI 副驾驶批量整理工作日志</p>
              <p className="mt-1.5 max-w-sm text-xs leading-6 text-slate-500">
                可润色表述以导出客户版、按日期合并优化或补记已办结待办；删除操作一律触发二次确认。
              </p>
            </div>
          ) : (
            messages.map((m) => (
              m.role === 'user' ? (
                <div key={m.id} className="flex justify-end">
                  <div className="max-w-[85%] rounded-xl rounded-tr-sm bg-[#eceff4] px-3.5 py-2 leading-6 text-[#17243a] whitespace-pre-wrap">{m.content}</div>
                </div>
              ) : (
                <div key={m.id} className="space-y-2 rounded-xl border border-[#e4e8ee] bg-white px-4 py-3">
                  <div className="legal-md text-xs leading-6 text-slate-700" dangerouslySetInnerHTML={{ __html: renderMarkdownWithCitationsHtml(m.content) }} />
                  {(m.metadata?.pendingApprovals || []).map((approval) => {
                    const state = approvalStates[approval.approvalId];
                    return (
                      <div key={approval.approvalId} data-testid={`inline-approval-${approval.approvalId}`} className="space-y-2 rounded-lg border border-rose-200 bg-rose-50/70 p-2.5">
                        <div className="flex items-center gap-1.5 font-semibold text-rose-800">
                          <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
                          删除二次确认（审批单 {approval.approvalId}）
                        </div>
                        <p className="text-[11px] text-rose-700">{approval.summary}</p>
                        <div className="flex justify-end gap-2">
                          {state === 'approved' ? <span className="text-emerald-700">已确认并删除</span>
                            : state === 'rejected' ? <span className="text-slate-500">已取消</span>
                              : (
                                <>
                                  <button type="button" onClick={() => void handleReject(approval.approvalId)} className="btn-secondary flex cursor-pointer items-center gap-1 px-2.5 py-1 text-[11px]"><X className="h-3 w-3" />取消</button>
                                  <ApprovalTargetReview approvalId={approval.approvalId} decidedBy={author?.name || '律师'} onDecided={async () => {
                                    setApprovalStates((prev) => ({ ...prev, [approval.approvalId]: 'approved' }));
                                    setLocalRefresh((n) => n + 1);
                                    onDataChanged();
                                    onNotify('已确认删除并更新本案日志');
                                  }} />
                                </>
                              )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )
            ))
          )}
          {isStreaming && (
            <AiThinkingIndicator
              compact
              testId="todos-logs-ai-thinking"
              status={streamingStatus || 'AI 副驾驶正在思考…'}
              startedAt={streamingStartedAt}
              tools={streamingTools}
              stopping={stopRequested}
              canStop={!stopRequested}
              onStop={handleStop}
            />
          )}
          {isStreaming && streamingText && (
            <div className="legal-md rounded-xl border border-[#e4e8ee] bg-white px-4 py-3 text-xs leading-6 text-slate-700" dangerouslySetInnerHTML={{ __html: renderMarkdownWithCitationsHtml(streamingText) }} />
          )}
          {!isStreaming && streamingError && <p role="alert" className="text-rose-700">{streamingError}</p>}
        </div>

        <div className="shrink-0 border-t border-[#e2e7ee] bg-white px-4 py-3">
          <div className="mb-2 flex flex-wrap gap-1.5">
            {QUICK_LOG_PROMPTS.map((item) => (
              <button
                key={item.id}
                type="button"
                disabled={isStreaming}
                onClick={() => setInput(item.prompt)}
                className="cursor-pointer rounded-md border border-[#e4e8ee] bg-[#f5f6f8] px-2.5 py-1 text-[11.5px] text-slate-600 hover:bg-slate-100 disabled:opacity-40"
              >
                {item.label}
              </button>
            ))}
          </div>
          <div className="flex items-end gap-2 rounded-lg border border-slate-300 bg-[#fafbfc] px-3 py-2 focus-within:border-[#b42343] focus-within:bg-white">
            <textarea
              rows={2}
              value={input}
              onChange={(e) => { setInput(e.target.value); aiDraft.update({ text: e.target.value }); }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void handleSend(); }
              }}
              placeholder="在中间 AI 副驾驶批量整理、润色或合并本案日志（Enter 发送）…"
              className="min-w-0 flex-1 resize-none bg-transparent text-xs leading-5 text-slate-800 outline-none placeholder:text-slate-400"
            />
            <button
              type="button"
              disabled={!input.trim() || isStreaming}
              onClick={() => void handleSend()}
              className="brand-primary flex h-7 shrink-0 cursor-pointer items-center gap-1 px-3 text-xs font-medium text-white disabled:opacity-40"
            >
              {isStreaming ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
              发送
            </button>
          </div>
        </div>
      </main>
    </div>
  );
};
