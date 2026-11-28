import React from 'react';
import { BriefcaseBusiness, Inbox, LayoutDashboard } from 'lucide-react';

interface GlobalNavProps {
  viewMode: 'today' | 'overview' | 'case' | 'tasks';
  onToday: () => void;
  onCases: () => void;
  onIntake: () => void;
  onTasks: () => void;
}

export const GlobalNav: React.FC<GlobalNavProps> = ({ viewMode, onToday, onCases, onIntake }) => {
  const items = [
    { key: 'today', label: '今日', icon: LayoutDashboard, action: onToday },
    { key: 'overview', label: '案件', icon: BriefcaseBusiness, action: onCases },
    { key: 'intake', label: '收件箱', icon: Inbox, action: onIntake }
  ] as const;

  return (
    <nav className="flex h-11 shrink-0 items-center gap-1 overflow-x-auto border-b border-[#e3e6eb] bg-white px-5" aria-label="主要工作区">
      {items.map((item) => {
        const Icon = item.icon;
        const active = item.key === viewMode || (item.key === 'overview' && viewMode === 'case');
        return (
          <button
            key={item.key}
            onClick={item.action}
            aria-current={active ? 'page' : undefined}
            className={`flex items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium cursor-pointer ${
              active ? 'bg-[#f9edf0] text-[#9f1e3a]' : 'text-slate-500 hover:bg-slate-50 hover:text-slate-800'
            }`}
          >
            <Icon className="h-3.5 w-3.5" />
            {item.label}
          </button>
        );
      })}
    </nav>
  );
};
