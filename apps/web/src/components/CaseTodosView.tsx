import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, ChevronUp, Loader2, Send, ShieldAlert, Sparkles, X } from 'lucide-react';
import type { CaseLogEntry, ChatMessageRecord, DeadlineParseResult, DeadlineRecord } from '@litigation/shared';
import { api } from '../api';
import { renderMarkdownWithCitationsHtml } from '../chatMarkdown';
import { resetChatStreaming } from '../chatStreamLifecycle';
import { requestChatCancellation } from '../chatCancellation';
import { useWorkAuthor } from '../workAuthor';
import { useProtectedDraft } from '../useProtectedDraft';
import { draftSubjectKey } from '../privateDrafts';
import { AiThinkingIndicator } from './AiThinkingIndicator';
import { DeadlinesPanel } from './DeadlinesPanel';
import { ToLogConfirmDialog } from './ToLogConfirmDialog';
import { FolderCollabPanel } from './FolderCollabPanel';
import { ApprovalTargetReview } from './ApprovalTargetReview';

const QUICK_TODO_PROMPTS = [
  { id: 'audit-case-todos', label: '核对材料补全待办', prompt: '核对本案已有案卷材料与当前待办列表，列出漏记的重要时间节点或需要补充的待办事项；如日期明确可直接批量补充。' },
  { id: 'batch-done-to-log', label: '已办结转日志', prompt: '把本案所有已办结但尚未转为工作日志的待办事项，批量转为本案工作日志。' },
  { id: 'cleanup-drafts', label: '梳理重复待办', prompt: '检查本案现有待办是否存在重复或过期事项，列出清理建议；如需删除请先发起二次确认。' }
] as const;

interface CaseTodosViewProps {
  caseId: string;
  caseName: string;
  visible: boolean;
  focusDeadlineId?: string;
  focusTaskId?: string;
  refreshKey?: number;
  deadlineCommandRequest?: { text: string; nonce: number; result?: DeadlineParseResult };
  onOpenSource: (docId: string, pageNumber: number) => void;
  onDataChanged: () => void;
  onNotify: (message: string) => void;
}

export const CaseTodosView: React.FC<CaseTodosViewProps> = ({
  caseId,
  caseName,
  visible,
  focusDeadlineId,
  focusTaskId,
  refreshKey = 0,
  deadlineCommandRequest,
  onOpenSource,
  onDataChanged,
  onNotify
}) => {
  const author = useWorkAuthor();
  const [localRefresh, setLocalRefresh] = useState(0);
  const [convertedIds, setConvertedIds] = useState<Set<string>>(new Set());
  const [caseLogs, setCaseLogs] = useState<CaseLogEntry[]>([]);
  const [toLogTarget, setToLogTarget] = useState<DeadlineRecord | null>(null);
  const [messages, setMessages] = useState<ChatMessageRecord[]>([]);
  const [input, setInput] = useState('');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [quickOpen, setQuickOpen] = useState(false);
  const [isStreaming, setIsStreaming] = useState(false);
  const [stopRequested, setStopRequested] = useState(false);
  const [streamingStartedAt, setStreamingStartedAt] = useState<number | null>(null);
  const [streamingStatus, setStreamingStatus] = useState('');
  const [streamingText, setStreamingText] = useState('');
  const [streamingTools, setStreamingTools] = useState<Array<{ name: string; status: string; summary?: string }>>([]);
  const [streamingError, setStreamingError] = useState<string | null>(null);
  const [activeTaskId, setActiveTaskId] = useState<string | null>(null);
  const [approvalStates, setApprovalStates] = useState<Record<string, 'approving' | 'approved' | 'rejecting' | 'rejected'>>({});
  const [collabOpen, setCollabOpen] = useState(false);
  const editorIdRef = useRef(`todos-${crypto.randomUUID()}`);
  const aiDraft = useProtectedDraft({
    kind: 'todos-ai', subjectKey: draftSubjectKey({ caseId, channel: 'todos_logs', threadId: 'default', originTab: 'todos' }),
    editorId: editorIdRef.current, initialPayload: { text: '' }
  });
  useEffect(() => {
    if (aiDraft.state.localRevision === 0 && typeof aiDraft.payload.text === 'string') setInput(aiDraft.payload.text);
  }, [aiDraft.payload]);

  const activeCaseRef = useRef(caseId);
  const requestSeqRef = useRef(0);
  const metaReadSeqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [metaError, setMetaError] = useState('');

  const loadMeta = useCallback(async () => {
    const readToken = ++metaReadSeqRef.current;
    setMetaError('');
    try {
      const [logsRes, msgRes] = await Promise.all([
        api.listCaseLogs(caseId),
        api.listMessages(caseId, 'todos_logs', 'default')
      ]);
      if (activeCaseRef.current !== caseId || readToken !== metaReadSeqRef.current) return;
      const set = new Set<string>();
      for (const l of logsRes.logs) if (l.sourceDeadlineId) set.add(l.sourceDeadlineId);
      setConvertedIds(set);
      setCaseLogs(logsRes.logs);
      setMessages(msgRes.messages.filter((m) => m.caseId === caseId));
      void api.listTasks(caseId).then(({ tasks }) => {
        if (activeCaseRef.current !== caseId || readToken !== metaReadSeqRef.current) return;
        const running = tasks.find((task) => task.channel === 'todos_logs' && (task.threadId || 'default') === 'default' && ['running', 'queued'].includes(task.status));
        if (!running) return;
        setActiveTaskId(running.id);
        setStreamingStartedAt(Date.parse(running.createdAt) || Date.now());
        setStreamingStatus(running.phase || '正在恢复待办任务');
        setIsStreaming(true);
        setDrawerOpen(true);
      }).catch(() => undefined);
    } catch (error) {
      if (activeCaseRef.current === caseId && readToken === metaReadSeqRef.current) {
        setMetaError(error instanceof Error ? error.message : String(error));
      }
    }
  }, [caseId]);

  useEffect(() => {
    activeCaseRef.current = caseId;
    requestSeqRef.current += 1;
    metaReadSeqRef.current += 1;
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
    setDrawerOpen(false);
    setQuickOpen(false);
    setCollabOpen(false);
    setInput('');
    setStreamingError(null);
    setApprovalStates({});
  }, [caseId]);

  useEffect(() => {
    if (!visible) setCollabOpen(false);
    if (visible) void loadMeta();
  }, [caseId, visible, refreshKey, localRefresh, loadMeta]);

  useEffect(() => {
    if (!visible || !focusTaskId) return;
    void api.getTaskProgress(focusTaskId).then((progress) => {
      if (activeCaseRef.current !== caseId || progress.task.caseId !== caseId || progress.task.channel !== 'todos_logs') return;
      setActiveTaskId(focusTaskId);
      setStreamingStartedAt(Date.parse(progress.startedAt) || Date.now());
      setStreamingStatus(progress.phase);
      setStreamingText(progress.partialText || '');
      setIsStreaming(['running', 'queued'].includes(progress.task.status));
      setDrawerOpen(true);
    }).catch((error) => onNotify(`原会话已删除或不可用：${error instanceof Error ? error.message : String(error)}`));
  }, [caseId, focusTaskId, visible]);

  // 首次点击只打开确认：明确日期、内容、署名、来源与是否同时办结。
  const handleConvert = useCallback((deadline: DeadlineRecord) => {
    setToLogTarget(deadline);
  }, []);

  const handleSend = async (customText?: string) => {
    const text = (customText ?? input).trim();
    if (!text || isStreaming) return;
    const seq = ++requestSeqRef.current;
    const targetCaseId = caseId;
    const operationId = `todos:${crypto.randomUUID()}`;
    const controller = new AbortController();
    abortRef.current = controller;
    const isCurrent = () => requestSeqRef.current === seq && activeCaseRef.current === targetCaseId;

    if (!customText) setInput('');
    setQuickOpen(false);
    setDrawerOpen(true);
    setMessages((prev) => [
      ...prev,
      { id: `tmp_td_${Date.now()}`, caseId: targetCaseId, channel: 'todos_logs', role: 'user', content: text, createdAt: new Date().toISOString() }
    ]);
    setIsStreaming(true);
    setStopRequested(false);
    setStreamingStartedAt(Date.now());
    setStreamingStatus('AI 副驾驶正在处理本案待办…');
    setStreamingText('');
    setStreamingTools([]);
    setStreamingError(null);
    setActiveTaskId(null);

    try {
      await api.streamChat(
        targetCaseId,
        { message: text, channel: 'todos_logs', threadId: 'default', defaultAuthorId: author?.id ?? null, operationId, originTab: 'todos' },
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
            await loadMeta();
            setLocalRefresh((n) => n + 1);
            onDataChanged();
          },
          onCancelled: (message) => { if (isCurrent()) onNotify(message || '已停止本次处理'); },
          onError: (err) => { if (isCurrent()) { setStreamingError(err); onNotify(`AI 处理失败：${err}`); } }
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
      onNotify('已确认删除并刷新待办事项');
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

  return (
    <div className="flex h-full min-h-0 flex-col overflow-y-auto thin-scroll bg-[#f6f7f9] px-6 py-4">
      <div className="mx-auto w-full max-w-[960px] space-y-3.5">
        {/* 居中单行 AI 副驾驶指令条（仅限本案隔离通道） */}
        <section
          aria-label="本案待办 AI 副驾驶"
          data-testid="todos-logs-ai-commander"
          className="relative rounded-xl border border-[#d5dce6] bg-white shadow-[0_2px_6px_rgba(23,36,58,0.04)]"
        >
          {aiDraft.state.memoryOnly && <div role="alert" className="border-b border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">只保留在当前窗口，离开可能丢失；草稿保存失败：{aiDraft.state.error}</div>}
          {metaError && (
            <div role="alert" className="flex items-center justify-between gap-3 border-b border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
              <span>消息与日志读取失败：{metaError}</span>
              <button type="button" onClick={() => void loadMeta()} className="shrink-0 rounded border border-rose-300 bg-white px-2 py-1 cursor-pointer">重试</button>
            </div>
          )}
          <div className="flex h-11 items-center gap-2 px-2.5">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-[#1e293b] text-white">
              <Sparkles className="h-3.5 w-3.5" />
            </span>
            <input
              ref={inputRef}
              value={input}
              disabled={isStreaming}
              onChange={(e) => { setInput(e.target.value); aiDraft.update({ text: e.target.value }); }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                if (e.key === 'Enter') { e.preventDefault(); void handleSend(); }
              }}
              placeholder={`AI 副驾驶 · 输入「${caseName}」待办指令（如：已办结转日志、核对材料补节点）`}
              className="min-w-0 flex-1 bg-transparent text-xs text-slate-800 outline-none placeholder:text-slate-400"
            />
            <span
              data-testid="todos-logs-case-scope-badge"
              className="hidden shrink-0 rounded border border-slate-200 bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600 lg:inline-flex"
            >
              仅限本案
            </span>
            <div className="relative shrink-0">
              <button
                type="button"
                onClick={() => setQuickOpen((v) => !v)}
                className="btn-secondary flex h-7 cursor-pointer items-center gap-1 px-2 text-xs"
              >
                快捷 <ChevronDown className="h-3 w-3" />
              </button>
              {quickOpen && (
                <div className="absolute right-0 top-9 z-30 w-48 rounded-lg border border-slate-200 bg-white p-1 shadow-lg">
                  {QUICK_TODO_PROMPTS.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => { setInput(item.prompt); setQuickOpen(false); inputRef.current?.focus(); }}
                      className="block w-full cursor-pointer rounded px-2.5 py-2 text-left text-xs text-slate-700 hover:bg-slate-100"
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
            {(messages.length > 0 || isStreaming || streamingError) && (
              <button
                type="button"
                onClick={() => setDrawerOpen((v) => !v)}
                className="btn-secondary flex h-7 shrink-0 cursor-pointer items-center gap-1 px-2 text-xs"
              >
                {drawerOpen ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
                记录 ({messages.length})
              </button>
            )}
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

          {drawerOpen && (
            <div className="max-h-60 space-y-2.5 overflow-y-auto thin-scroll border-t border-slate-100 bg-[#fafbfc] p-3.5 text-xs">
              {messages.map((m) => (
                m.role === 'user' ? (
                  <div key={m.id} className="flex justify-end">
                    <div className="max-w-[85%] rounded-lg bg-[#eceff4] px-3 py-1.5 text-slate-800 whitespace-pre-wrap">{m.content}</div>
                  </div>
                ) : (
                  <div key={m.id} className="space-y-2 rounded-lg border border-slate-200 bg-white px-3 py-2">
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
                                      onNotify('已确认删除并刷新待办事项');
                                    }} />
                                  </>
                                )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )
              ))}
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
                <div className="legal-md rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs leading-6 text-slate-700" dangerouslySetInnerHTML={{ __html: renderMarkdownWithCitationsHtml(streamingText) }} />
              )}
              {!isStreaming && streamingError && <p role="alert" className="text-rose-700">{streamingError}</p>}
            </div>
          )}
        </section>

        {/* 本案待办事项主卡片 */}
        <div className="overflow-hidden rounded-xl border border-[#e2e7ee] bg-white">
          <DeadlinesPanel
            key={`dl-${caseId}`}
            caseId={caseId}
            embedded
            focusId={focusDeadlineId}
            refreshKey={refreshKey + localRefresh}
            commandRequest={deadlineCommandRequest}
            convertedDeadlineIds={convertedIds}
            onOpenSource={onOpenSource}
            onConvertToLog={handleConvert}
            onDataChanged={() => {
              setLocalRefresh((n) => n + 1);
              onDataChanged();
            }}
            onNotify={onNotify}
          />
          <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-[#edf0f4] bg-[#fafbfc] px-4 py-2 text-[11px] text-slate-400">
            <span>这里仅展示当前案件待办；跨案总览请点顶部「工作台」</span>
            <span className="flex flex-wrap items-center gap-2">
              <span>点击「记为日志」先确认内容与是否同时办结，再记入本案工作日志</span>
              <button type="button" onClick={() => setCollabOpen(true)} className="btn-secondary px-2 py-1 text-[11px] cursor-pointer">文件夹协作</button>
            </span>
          </footer>
        </div>
      </div>
      <FolderCollabPanel
        open={collabOpen && visible}
        caseId={caseId}
        caseName={caseName}
        initialTab="todos"
        onClose={() => setCollabOpen(false)}
      />
      {toLogTarget && (
        <ToLogConfirmDialog
          caseId={caseId}
          caseName={caseName}
          deadline={toLogTarget}
          author={author}
          converted={convertedIds.has(toLogTarget.id)}
          existingLogs={caseLogs.filter((log) => log.sourceDeadlineId === toLogTarget.id)}
          onClose={() => setToLogTarget(null)}
          onCompleted={() => {
            setLocalRefresh((n) => n + 1);
            onDataChanged();
          }}
          onRefreshed={() => {
            setLocalRefresh((n) => n + 1);
            onDataChanged();
          }}
          onNotify={onNotify}
        />
      )}
    </div>
  );
};