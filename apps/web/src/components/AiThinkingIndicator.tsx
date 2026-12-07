import React, { useEffect, useState } from 'react';
import { Sparkles, Square, Wrench } from 'lucide-react';
import { formatElapsedTime } from '../chatRunStatus';

export interface AiThinkingIndicatorProps {
  status?: string;
  startedAt?: number | null;
  now?: number;
  tools?: Array<{ name: string; status: string; summary?: string }>;
  stopping?: boolean;
  canStop?: boolean;
  onStop?: () => void | Promise<void>;
  compact?: boolean;
  testId?: string;
}

export const AiThinkingIndicator: React.FC<AiThinkingIndicatorProps> = ({
  status = 'AI 正在思考中…',
  startedAt,
  now,
  tools = [],
  stopping = false,
  canStop = true,
  onStop,
  compact = false,
  testId = 'ai-thinking-indicator'
}) => {
  const [internalNow, setInternalNow] = useState(() => now ?? Date.now());
  useEffect(() => {
    if (now !== undefined) return;
    setInternalNow(Date.now());
    const timer = window.setInterval(() => setInternalNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [now, startedAt]);

  const effectiveNow = now ?? internalNow;
  const elapsedMs = startedAt == null ? 0 : Math.max(0, effectiveNow - startedAt);
  const elapsedLabel = `已用时 ${formatElapsedTime(elapsedMs)}`;
  const activeTool = [...tools].reverse().find((tool) => tool.status === 'running') || tools.at(-1);

  return (
    <div
      data-ai-thinking="true"
      data-testid={testId}
      role="status"
      aria-live="polite"
      className={`rounded-lg border border-[#e7c9d2] bg-gradient-to-r from-[#fdf7f8] via-white to-[#fdf7f8] ${
        compact ? 'px-3 py-2.5' : 'px-4 py-3'
      } shadow-[0_2px_10px_rgba(180,35,67,0.06)]`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <div className="relative flex h-6 w-6 shrink-0 items-center justify-center">
            <span className="ai-thinking-pulse-ring absolute inset-0 rounded-full bg-[#b42343]/25" />
            <span className="relative flex h-5 w-5 items-center justify-center rounded-full bg-[#f9edf0] text-[#b42343] ring-1 ring-[#e7c9d2]">
              <Sparkles className="h-3 w-3" />
            </span>
          </div>

          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-medium text-[#64283a]">{status || 'AI 正在思考中…'}</span>
              <span className="inline-flex items-center gap-1" aria-hidden="true">
                <span className="ai-thinking-dot h-1.5 w-1.5 rounded-full bg-[#b42343]" />
                <span className="ai-thinking-dot h-1.5 w-1.5 rounded-full bg-[#b42343]" />
                <span className="ai-thinking-dot h-1.5 w-1.5 rounded-full bg-[#b42343]" />
              </span>
              {startedAt != null && (
                <span className="text-[11px] tabular-nums text-slate-400">{elapsedLabel}</span>
              )}
            </div>
            {activeTool && (
              <div className="mt-1 flex items-center gap-1.5 text-[11px] text-[#83561f]">
                <Wrench className="h-3 w-3 shrink-0" />
                <span className="truncate">
                  {activeTool.status === 'running' ? '正在执行：' : '已完成：'}
                  {activeTool.summary || activeTool.name}
                </span>
              </div>
            )}
          </div>
        </div>

        {onStop && (
          <button
            type="button"
            onClick={() => void onStop()}
            disabled={!canStop || stopping}
            className="flex shrink-0 items-center gap-1 rounded-md border border-[#d8adb9] bg-white px-2.5 py-1 text-[11px] font-medium text-[#9f1e3a] hover:bg-[#f9edf0] disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
          >
            <Square className="h-2.5 w-2.5 fill-current" />
            {stopping ? '停止中' : '停止'}
          </button>
        )}
      </div>

      <div className="ai-thinking-shimmer-bar mt-2.5 h-1.5 w-full rounded-full" />
    </div>
  );
};
