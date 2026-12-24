/**
 * 模块 6 · 案件事实整理（新版两表）的预留接洽点。
 *
 * 该模块由 design/llm-collaboration/case-fact-workbench 的独立 FastAPI 进程提供，
 * 当前为合成工作台 MVP（未接真实工作台数据）。入口位置由 A 侧决定；本文件只提供
 * 隐藏验收直链与嵌入地址常量，不改变主导航/案件页签/案件列表入口。
 */
export const CASE_FACT_WORKBENCH_VIEW = 'case-fact' as const;
export const CASE_FACT_WORKBENCH_HIDDEN_HREF = '/?view=case-fact';
export const CASE_FACT_WORKBENCH_DEFAULT_URL = 'http://127.0.0.1:18090/';
export const CASE_FACT_WORKBENCH_URL_STORAGE_KEY = 'litigation.caseFactWorkbenchUrl';

export function isCaseFactWorkbenchView(value: string | null | undefined): value is typeof CASE_FACT_WORKBENCH_VIEW {
  return value === CASE_FACT_WORKBENCH_VIEW;
}

/** 只接受 http/https 的绝对 URL；无效/空地址回退到独立进程默认地址。 */
export function normalizeCaseFactWorkbenchUrl(value: string | null | undefined): string {
  const raw = String(value ?? '').trim();
  if (!raw) return CASE_FACT_WORKBENCH_DEFAULT_URL;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return CASE_FACT_WORKBENCH_DEFAULT_URL;
    return url.toString().replace(/\/+$/, '') + '/';
  } catch {
    return CASE_FACT_WORKBENCH_DEFAULT_URL;
  }
}
