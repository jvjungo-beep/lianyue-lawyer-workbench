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
export const CASE_FACT_WORKBENCH_CASE_ID_PARAM = 'caseId';

/** A 侧候选入口（WORKBENCH_UI_SPEC §5.1 三选一 + v0.155 首页「更多工具」新候选）。B 侧只登记，默认都不启用。 */
export const CASE_FACT_WORKBENCH_ENTRY_OPTIONS = [
  {
    placement: 'main-nav',
    label: '案件事实整理',
    target: 'search',
    needsCaseId: false,
    description: '工作台主导航／应用入口，不带 caseId 进入案件搜索页。'
  },
  {
    placement: 'case-detail-tab',
    label: '事实整理',
    target: 'case',
    needsCaseId: true,
    description: '案件详情页签，带当前案件 ID 进入案件深链。'
  },
  {
    placement: 'case-list-action',
    label: '整理事实',
    target: 'case',
    needsCaseId: true,
    description: '案件列表动作，带所点案件 ID 进入案件深链。'
  },
  {
    placement: 'home-more-tools',
    label: '案件事实整理',
    target: 'search',
    needsCaseId: false,
    description: '2026-12-24 合并 main v0.155 后的新候选：工作台首页右上「更多工具」下拉菜单，低干扰低频入口；仍待 A 侧决定。'
  }
] as const;

export interface CaseFactWorkbenchRequest {
  caseId?: string;
}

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
    // 只规整路径尾斜杠，不能把 `/` 拼到查询串或锚点末尾（会改变参数/片段值）。
    url.pathname = url.pathname.replace(/\/+$/, '') + '/';
    return url.toString();
  } catch {
    return CASE_FACT_WORKBENCH_DEFAULT_URL;
  }
}

/** caseId 只做去空白与空值折叠；URL 编码与解码由下面两个构造函数负责。 */
export function normalizeCaseFactWorkbenchCaseId(value: string | null | undefined): string | undefined {
  const id = String(value ?? '').trim();
  return id || undefined;
}

/**
 * 主工作台隐藏深链：无 caseId 进入 B 侧案件搜索；有 caseId 进入案件深链。
 * A 侧决定入口后可直接把该 href 用作链接，或调用 App 内已备好的打开函数。
 */
export function buildCaseFactWorkbenchHref(caseId?: string | null): string {
  const id = normalizeCaseFactWorkbenchCaseId(caseId);
  if (!id) return CASE_FACT_WORKBENCH_HIDDEN_HREF;
  return CASE_FACT_WORKBENCH_HIDDEN_HREF + '&' + CASE_FACT_WORKBENCH_CASE_ID_PARAM + '=' + encodeURIComponent(id);
}

/** 从主工作台 URL 查询串读取隐藏视图请求；不是 view=case-fact 时返回 null。 */
export function readCaseFactWorkbenchRequest(search: string): CaseFactWorkbenchRequest | null {
  const params = new URLSearchParams(search);
  if (!isCaseFactWorkbenchView(params.get('view'))) return null;
  const caseId = normalizeCaseFactWorkbenchCaseId(params.get(CASE_FACT_WORKBENCH_CASE_ID_PARAM));
  return caseId ? { caseId } : {};
}

/**
 * B 应用（FastAPI 静态页）已支持 #case=<workbench_case_id> 深链。
 * A 侧嵌入时用此函数构造 iframe/新窗口地址，避免各入口各自拼 hash。
 */
export function buildCaseFactWorkbenchEmbedUrl(
  serviceUrl: string | null | undefined,
  caseId?: string | null
): string {
  const base = normalizeCaseFactWorkbenchUrl(serviceUrl);
  const id = normalizeCaseFactWorkbenchCaseId(caseId);
  if (!id) return base;
  const url = new URL(base);
  url.hash = 'case=' + encodeURIComponent(id);
  return url.toString();
}
