import React, {useEffect,useState} from 'react';
import {api} from '../api';
import type {DeadlineRecord} from '@litigation/shared';
import type { CaseProfile } from '@litigation/shared';

export const CaseInfoPanel: React.FC<{ profile: CaseProfile; rootPath: string; documentCount: number }> = ({ profile, rootPath, documentCount }) => {
  const [items,setItems] = useState<DeadlineRecord[]>([]);
  const [copied,setCopied] = useState('');
  const [error,setError] = useState(false);
  useEffect(() => {
    let active = true; setCopied(''); setItems([]); setError(false);
    api.listDeadlines(profile.caseId).then(r => {if(active) setItems(r.deadlines);}).catch(() => {if(active) setError(true);});
    return () => {active = false;};
  },[profile.caseId]);
  const last = items.filter(d => d.status === 'done').sort((a,b) => b.updatedAt.localeCompare(a.updatedAt))[0];
  const next = items.find(d => d.status === 'pending' && d.eventDate);
  return (
  <main className="flex-1 min-w-[380px] overflow-y-auto thin-scroll bg-stone-50 p-5">
    <div className="max-w-3xl mx-auto space-y-4">
      <section className="rounded-xl border bg-white p-5 text-sm space-y-2">
        <h2 className="font-semibold">办案进展</h2>
        {error ? <p>节点读取失败，请在节点页刷新</p> : <>
          <p>上次办结 · {last?.result || '尚无回填记录'}</p>
          <p>正在等待 · {items.filter(d => d.status === 'pending' && d.eventType === '等待回复').map(d => d.title).join('、') || '暂无'}</p>
          <p>待办节点 · {next ? next.eventDate + ' ' + next.title : '暂无'}</p>
          {last && <button className="text-xs underline" onClick={async()=>{
            const content = [profile.caseName+'办理进展',last.result,next && '下一步：'+next.eventDate+' '+next.title].filter(Boolean).join('\n');
            try {await navigator.clipboard.writeText(content);setCopied('已复制');} catch {setCopied(content);}
          }}>复制客户进展说明</button>}
          {copied && <p className="select-all whitespace-pre-line text-xs">{copied}</p>}
        </>}
      </section>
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
};
