import React from 'react';
import { PanelLeft, PanelRight } from 'lucide-react';
import type { CaseProfile } from '@litigation/shared';
import { CASE_WORKSPACE_TABS, type CaseWorkspaceTab } from '../caseWorkspace';

interface CaseContextBarProps {
  profile: CaseProfile;
  activeTab: CaseWorkspaceTab;
  showTree: boolean;
  showPreview: boolean;
  todoPendingCount?: number;
  logCount?: number;
  onSelectTab: (tab: CaseWorkspaceTab) => void;
  onToggleTree: () => void;
  onTogglePreview: () => void;
}

export const CaseContextBar: React.FC<CaseContextBarProps> = ({
  profile,
  activeTab,
  showTree,
  showPreview,
  todoPendingCount,
  logCount,
  onSelectTab,
  onToggleTree,
  onTogglePreview
}) => (
  <header className="flex h-11 shrink-0 items-center justify-between gap-3 border-b border-[#e2e7ee] bg-[#fafbfc] px-4">
    <div className="flex min-w-0 items-center gap-2">
      <h1 className="sr-only">{profile.caseName}</h1>
      <span className="shrink-0 rounded border border-[#e2e7ee] bg-white px-2 py-0.5 text-[11px] font-medium text-slate-600">
        {profile.stage || '阶段待确认'}
      </span>
      <span className="truncate text-xs text-slate-500">
        {profile.attorney || '承办人待指定'}
      </span>
      <span className="hidden text-xs text-slate-400 xl:inline">
        · {profile.caseNumber || '案号待补充'}
      </span>
    </div>

    <div
      className="flex h-full shrink-0 items-stretch gap-1"
      role="tablist"
      aria-label="案件工作区"
    >
      {CASE_WORKSPACE_TABS.map(({ id, label }) => {
        const badge = id === 'todos' && typeof todoPendingCount === 'number' && todoPendingCount > 0
          ? todoPendingCount
          : id === 'logs' && typeof logCount === 'number' && logCount > 0
            ? logCount
            : undefined;
        const active = activeTab === id;
        return (
          <button
            key={id}
            id={`case-tab-${id}`}
            type="button"
            role="tab"
            aria-selected={active}
            aria-controls={`case-panel-${id}`}
            onClick={() => onSelectTab(id)}
            className={`relative flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap border-b-2 px-3.5 text-[12.5px] ${
              active
                ? 'border-[#b42343] font-semibold text-[#9f1e3a]'
                : 'border-transparent text-slate-500 hover:bg-white/70 hover:text-slate-800'
            }`}
          >
            <span>{label}</span>
            {badge !== undefined && (
              <span
                className={`rounded-full px-1.5 text-[10.5px] leading-4 tabular-nums ${
                  active ? 'bg-[#f9edf0] text-[#9f1e3a]' : 'bg-[#e9edf3] text-slate-600'
                }`}
              >
                {badge}
              </span>
            )}
          </button>
        );
      })}
    </div>

    <div className="flex shrink-0 items-center gap-1.5">
      <button
        type="button"
        onClick={onToggleTree}
        aria-pressed={showTree}
        title={showTree ? '隐藏案卷目录' : '显示案卷目录'}
        className={`flex h-7 cursor-pointer items-center gap-1 rounded-md border px-2.5 text-xs font-medium whitespace-nowrap ${
          showTree
            ? 'border-[#cbd5e1] bg-[#eef1f5] text-[#17243a]'
            : 'border-[#d7dde7] bg-white text-slate-600 hover:bg-slate-50'
        }`}
      >
        <PanelLeft className="h-3.5 w-3.5" />
        <span>目录</span>
      </button>
      <button
        type="button"
        onClick={onTogglePreview}
        aria-pressed={showPreview}
        title={showPreview ? '收起原件预览' : '展开原件预览'}
        className={`flex h-7 cursor-pointer items-center gap-1 rounded-md border px-2.5 text-xs font-medium whitespace-nowrap ${
          showPreview
            ? 'border-[#cbd5e1] bg-[#eef1f5] text-[#17243a]'
            : 'border-[#d7dde7] bg-white text-slate-600 hover:bg-slate-50'
        }`}
      >
        <PanelRight className="h-3.5 w-3.5" />
        <span>原件预览</span>
      </button>
    </div>
  </header>
);
