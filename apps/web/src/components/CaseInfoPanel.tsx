import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2, Sparkles } from 'lucide-react';
import { api } from '../api';
import type { CaseProfile, DeadlineRecord } from '@litigation/shared';

const FIELD_LABELS: Record<string, string> = {
  caseNumber: '案号',
  court: '法院',
  causeOfAction: '案由',
  ourParties: '我方当事人',
  opponentParties: '对方当事人',
  thirdParties: '第三人'
};

function hasMissingProfile(profile: CaseProfile): boolean {
  return !profile.caseNumber || !profile.court || !profile.causeOfAction || !profile.ourParties.length || !profile.opponentParties.length;
}

export const CaseInfoPanel: React.FC<{
  profile: CaseProfile;
  rootPath: string;
  documentCount: number;
  onProfileUpdated: (profile: CaseProfile) => void;
}> = ({ profile, rootPath, documentCount, onProfileUpdated }) => {
  const [items, setItems] = useState<DeadlineRecord[]>([]);
  const [copied, setCopied] = useState('');
  const [error, setError] = useState(false);
  const [extracting, setExtracting] = useState(false);
  const [extractionMessage, setExtractionMessage] = useState('');
  const attemptedCaseId = useRef<string | null>(null);
  const activeCaseId = useRef(profile.caseId);
  activeCaseId.current = profile.caseId;

  useEffect(() => {
    let active = true;
    setCopied('');
    setItems([]);
    setError(false);
    api.listDeadlines(profile.caseId).then((r) => { if (active) setItems(r.deadlines); }).catch(() => { if (active) setError(true); });
    return () => { active = false; };
  }, [profile.caseId]);

  const runExtraction = useCallback(async () => {
    if (extracting) return;
    const requestCaseId = profile.caseId;
    setExtracting(true);
    setExtractionMessage('正在读取案卷并核对概况字段，原有人工填写内容不会被覆盖…');
    try {
      const result = await api.extractCaseProfile(requestCaseId);
      if (activeCaseId.current !== requestCaseId) return;
      onProfileUpdated(result.profile);
      const changed = result.updatedFields.map((field) => FIELD_LABELS[field] || field).join('、');
      setExtractionMessage(`${result.message}${changed ? `：${changed}` : ''}（读取 ${result.sourceDocumentCount} 份，本地补读 ${result.diskReadCount} 份）`);
    } catch (err) {
      if (activeCaseId.current === requestCaseId) {
        setExtractionMessage(`自动提取失败：${err instanceof Error ? err.message : String(err)}`);
      }
    } finally {
      if (activeCaseId.current === requestCaseId) setExtracting(false);
    }
  }, [extracting, onProfileUpdated, profile.caseId]);

  useEffect(() => {
    setExtractionMessage('');
    if (hasMissingProfile(profile) && attemptedCaseId.current !== profile.caseId) {
      attemptedCaseId.current = profile.caseId;
      void runExtraction();
    }
    // Auto extraction is attempted once per opened case; the button remains available for retry.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile.caseId]);

  const last = items.filter((d) => d.status === 'done').sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
  const next = items.find((d) => d.status === 'pending' && d.eventDate);
  return (
    <main className="flex-1 min-w-[380px] overflow-y-auto thin-scroll bg-stone-50 p-5">
      <div className="max-w-3xl mx-auto space-y-4">
        <section className="rounded-xl border bg-white p-5 text-sm space-y-2">
          <h2 className="font-semibold">办案进展</h2>
          {error ? <p>节点读取失败，请在节点页刷新</p> : <>
            <p>上次办结 · {last?.result || '尚无回填记录'}</p>
            <p>正在等待 · {items.filter((d) => d.status === 'pending' && d.eventType === '等待回复').map((d) => d.title).join('、') || '暂无'}</p>
            <p>待办节点 · {next ? next.eventDate + ' ' + next.title : '暂无'}</p>
            {last && <button className="text-xs underline" onClick={async () => {
              const content = [profile.caseName + '办理进展', last.result, next && '下一步：' + next.eventDate + ' ' + next.title].filter(Boolean).join('\n');
              try { await navigator.clipboard.writeText(content); setCopied('已复制'); } catch { setCopied(content); }
            }}>复制客户进展说明</button>}
            {copied && <p className="select-all whitespace-pre-line text-xs">{copied}</p>}
          </>}
        </section>
        <section className="rounded-xl bg-white border border-slate-200 p-5">
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="text-[11px] text-slate-400">当前案件</div>
              <h2 className="text-lg font-semibold text-slate-900 mt-1">{profile.caseName}</h2>
            </div>
            <button
              onClick={() => void runExtraction()}
              disabled={extracting}
              className="flex shrink-0 items-center gap-1.5 rounded-md border border-slate-300 px-3 py-1.5 text-[11px] font-medium text-slate-700 hover:border-[#a61e3c] hover:text-[#a61e3c] disabled:opacity-50 cursor-pointer"
            >
              {extracting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
              {extracting ? '正在提取' : '从案卷更新概况'}
            </button>
          </div>
          {extractionMessage && <p className="mt-3 rounded-md bg-stone-50 px-3 py-2 text-[11px] leading-5 text-slate-500">{extractionMessage}</p>}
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
          <div><span className="text-slate-400">承办人</span><div className="mt-1 text-slate-800">{profile.attorney || '未指定'}</div></div>
          <div><span className="text-slate-400">材料数量</span><div className="mt-1 text-slate-800">{documentCount} 份</div></div>
          <div><span className="text-slate-400">本地案卷</span><div className="mt-1 font-mono text-slate-600 break-all">{rootPath}</div></div>
          {profile.notes && <div><span className="text-slate-400">办案备注</span><div className="mt-1 whitespace-pre-wrap text-slate-800">{profile.notes}</div></div>}
        </section>
      </div>
    </main>
  );
};
