import React from 'react';
import type { CaseProfile } from '@litigation/shared';

export const CaseNameHeader: React.FC<{ profile: CaseProfile }> = ({ profile }) => (
  <header className="shrink-0 border-b border-slate-200 bg-white px-5 py-3">
    <div className="flex items-center justify-between gap-4">
      <div className="min-w-0">
        <div className="text-xs text-slate-400">当前案件</div>
        <h1 className="mt-0.5 truncate text-lg font-semibold text-[#17243a]">{profile.caseName}</h1>
      </div>
      <div className="hidden shrink-0 text-right text-xs leading-5 text-slate-500 sm:block">
        <div>{profile.stage || '阶段待确认'} · {profile.attorney || '承办人待指定'}</div>
        <div className="text-slate-400">{profile.caseNumber || '案号待补充'}</div>
      </div>
    </div>
  </header>
);
