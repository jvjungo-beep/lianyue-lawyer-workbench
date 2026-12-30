import React from 'react';
import { CircleAlert, RefreshCw } from 'lucide-react';
import { SESSION_EXPIRED_GUIDE, SESSION_EXPIRED_TITLE } from '../workbenchSessionNotice';

export const WorkbenchSessionCard: React.FC<{
  onRetry: () => void;
  busy?: boolean;
  compact?: boolean;
  retryLabel?: string;
}> = ({ onRetry, busy = false, compact = false, retryLabel = '重新检测' }) => (
  <div
    data-testid="workbench-session-card"
    className={`rounded-xl border border-amber-200 bg-amber-50/80 ${compact ? 'p-3' : 'mx-auto max-w-xl p-5'}`}
  >
    <div className="flex items-start gap-3">
      <CircleAlert className={`${compact ? 'h-4 w-4' : 'h-5 w-5'} mt-0.5 shrink-0 text-amber-600`} />
      <div className="min-w-0 flex-1">
        <p className={`font-semibold text-amber-950 ${compact ? 'text-xs' : 'text-sm'}`}>{SESSION_EXPIRED_TITLE}</p>
        <p className={`mt-1.5 leading-5 text-amber-900 ${compact ? 'text-[11px]' : 'text-xs'}`}>{SESSION_EXPIRED_GUIDE}</p>
        <div className="mt-3">
          <button
            type="button"
            disabled={busy}
            onClick={onRetry}
            className="btn-secondary inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${busy ? 'animate-spin' : ''}`} />
            {busy ? '检测中…' : retryLabel}
          </button>
        </div>
      </div>
    </div>
  </div>
);
