import React from 'react';
import type { CaseProfile } from '@litigation/shared';

export const CaseInfoPanel: React.FC<{ profile: CaseProfile; rootPath: string; documentCount: number }> = ({ profile, rootPath, documentCount }) => (
  <main className="flex-1 min-w-[380px] overflow-y-auto thin-scroll bg-stone-50 p-5">
    <div className="max-w-3xl mx-auto space-y-4">
      <section className="rounded-xl bg-white border border-slate-200 p-5">
        <div className="text-[11px] text-slate-400">当前案件</div>
        <h2 className="text-lg font-semibold text-slate-900 mt-1">{profile.caseName}</h2>
        <div className="grid grid-cols-2 gap-4 mt-5 text-xs">
          <div><span className="text-slate-400">案号</span><div className="mt-1 font-mono text-slate-800">{profile.caseNumber || '未填写'}</div></div>
          <div><span className="text-slate-400">法院</span><div className="mt-1 text-slate-800">{profile.court || '未填写'}</div></div>
          <div><span className="text-slate-400">案由</span><div className="mt-1 text-slate-800">{profile.causeOfAction || '未填写'}</div></div>
          <div><span className="text-slate-400">阶段</span><div className="mt-1 text-slate-800">{profile.stage}</div></div>
        </div>
      </section>
      <section className="rounded-xl bg-white border border-slate-200 p-5 text-xs space-y-3">
        <div><span className="text-slate-400">我方当事人</span><div className="mt-1 text-slate-800">{profile.ourParties.map((p) => p.name).join('、') || '未填写'}</div></div>
        <div><span className="text-slate-400">对方当事人</span><div className="mt-1 text-slate-800">{profile.opponentParties.map((p) => p.name).join('、') || '未填写'}</div></div>
        <div><span className="text-slate-400">材料数量</span><div className="mt-1 text-slate-800">{documentCount} 份</div></div>
        <div><span className="text-slate-400">本地案卷</span><div className="mt-1 font-mono text-slate-600 break-all">{rootPath}</div></div>
        {profile.notes && <div><span className="text-slate-400">办案备注</span><div className="mt-1 whitespace-pre-wrap text-slate-800">{profile.notes}</div></div>}
      </section>
    </div>
  </main>
);
