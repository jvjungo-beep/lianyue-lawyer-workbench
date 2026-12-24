import React, { useState } from 'react';
import { ExternalLink, RefreshCw } from 'lucide-react';
import {
  CASE_FACT_WORKBENCH_DEFAULT_URL,
  CASE_FACT_WORKBENCH_HIDDEN_HREF,
  CASE_FACT_WORKBENCH_URL_STORAGE_KEY,
  buildCaseFactWorkbenchEmbedUrl,
  normalizeCaseFactWorkbenchCaseId,
  normalizeCaseFactWorkbenchUrl
} from '../caseFactWorkbench';

/**
 * 模块 6 · 案件事实整理（新版两表）的「预留嵌入界面」。
 *
 * 只通过隐藏验收直链 /?view=case-fact 进入；不在主导航、案件页签或案件列表加
 * 任何入口。模块本体是 design/llm-collaboration/case-fact-workbench 的独立
 * FastAPI 进程（默认 http://127.0.0.1:18090/），当前仍为合成工作台 MVP，
 * 未接入真实工作台案件/案卷数据。入口位置、部署形态与真实数据适配由 A 侧决定。
 */
interface CaseFactWorkbenchViewProps {
  /** A 侧选择「案件详情页签」或「案件列表动作」时传入当前案件的 workbench_case_id；不传则进入搜索页。 */
  caseId?: string | null;
}

function readStoredUrl(): string {
  if (typeof window === 'undefined') return CASE_FACT_WORKBENCH_DEFAULT_URL;
  try {
    return normalizeCaseFactWorkbenchUrl(window.localStorage.getItem(CASE_FACT_WORKBENCH_URL_STORAGE_KEY));
  } catch {
    return CASE_FACT_WORKBENCH_DEFAULT_URL;
  }
}

export const CaseFactWorkbenchView: React.FC<CaseFactWorkbenchViewProps> = ({ caseId }) => {
  const [url, setUrl] = useState<string>(readStoredUrl);
  const [draftUrl, setDraftUrl] = useState<string>(url);
  const [frameKey, setFrameKey] = useState(0);
  const requestedCaseId = normalizeCaseFactWorkbenchCaseId(caseId);
  const embedUrl = buildCaseFactWorkbenchEmbedUrl(url, requestedCaseId);

  const applyUrl = () => {
    const next = normalizeCaseFactWorkbenchUrl(draftUrl);
    setDraftUrl(next);
    setUrl(next);
    setFrameKey((key) => key + 1);
    try { window.localStorage.setItem(CASE_FACT_WORKBENCH_URL_STORAGE_KEY, next); } catch { /* localStorage 不可用时仅本次生效 */ }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[#f7f8fa]">
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 bg-white px-5 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <span className="text-sm font-semibold text-slate-900">案件事实整理</span>
          <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-medium text-amber-900">模块 6 · 预留嵌入视图（入口由 A 侧决定）</span>
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          <label className="flex items-center gap-1 text-[11px] text-slate-500">
            服务地址
            <input
              aria-label="案件事实整理服务地址"
              value={draftUrl}
              onChange={(event) => setDraftUrl(event.target.value)}
              onKeyDown={(event) => { if (event.key === 'Enter') applyUrl(); }}
              className="w-[230px] rounded border border-slate-300 bg-white px-2 py-1 text-[11px] text-slate-700"
            />
          </label>
          <button type="button" onClick={applyUrl} className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11px] text-slate-600 hover:bg-slate-50 cursor-pointer">
            <RefreshCw className="h-3 w-3" /> 应用并刷新
          </button>
          <a href={embedUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11px] text-slate-600 hover:bg-slate-50">
            <ExternalLink className="h-3 w-3" /> 新窗口打开
          </a>
        </div>
      </div>
      <div className="border-b border-amber-200 bg-[#fffdf7] px-5 py-2 text-[11px] leading-5 text-slate-500">
        本页是主工作台的隐藏验收直链（{CASE_FACT_WORKBENCH_HIDDEN_HREF}），不改主导航 / 案件页签 / 案件列表入口。事实整理 B 侧是独立 FastAPI 进程（默认 {CASE_FACT_WORKBENCH_DEFAULT_URL}），
        当前为合成工作台 MVP，尚未接入真实工作台案件、案卷或权限数据；入口位置、同源挂载或独立端口、真实数据适配由 A 侧决定。
        B 侧已预配置 caseId 深链：A 侧决定案件页签或列表动作后，直接向本视图传入案件 ID，即通过 <code className="rounded bg-slate-100 px-1">#case=…</code> 打开 B 侧对应案件；未传时进入搜索页。
        {requestedCaseId && (
          <span className="ml-1 font-medium text-amber-900">
            当前已传入案例 ID：<span className="break-all">{requestedCaseId}</span>。合成 MVP 的 fixture 无此案时会显示「案件不存在」，需接入真实 A 数据适配后才可打开真实案件。
          </span>
        )}
      </div>
      <iframe
        key={frameKey}
        title="案件事实整理工作台"
        src={embedUrl}
        className="min-h-0 w-full flex-1 border-0 bg-white"
      />
    </div>
  );
};
