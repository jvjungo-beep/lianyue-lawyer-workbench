import React, { useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  Building2,
  ExternalLink,
  FileText,
  FolderPlus,
  Inbox,
  ScanSearch,
  Search,
  Sparkles,
  Trash2,
  XCircle,
  AlertTriangle,
  FolderOpen
} from 'lucide-react';
import { CASE_BUSINESS_CATEGORY_LABELS, type CaseBusinessCategory, type CaseSummary, type CaseWorkStatus, type PartyPosition } from '@litigation/shared';

interface CasesOverviewProps {
  loading?: boolean;
  cases: CaseSummary[];
  storageRoot: string;
  onlyPendingInbox?: boolean;
  onOnlyPendingInboxChange?: (val: boolean) => void;
  onEnterCase: (caseId: string, target?: 'materials' | 'review') => void;
  onOpenCreateCase: () => void;
  onOpenLocalScan: () => void;
  onCreateDemoCase: () => Promise<void>;
  onOpenGlobalIntake: (preset?: { mode: 'auto' | 'manual'; manualCaseId?: string; initialFiles?: File[] }) => void;
  onRevealCaseFolder: (caseId: string) => void;
  onDeleteCase: (caseId: string) => Promise<void>;
  onExcludeCase: (caseId: string, excluded: boolean) => Promise<void>;
}

const POSITION_LABELS: Record<PartyPosition, string> = {
  plaintiff: '我方原告',
  defendant: '我方被告',
  third_party: '我方第三人',
  appellant: '我方上诉人',
  appellee: '我方被上诉人'
};

const BUSINESS_CATEGORY_BADGE: Record<CaseBusinessCategory, string> = {
  civil: 'border-sky-200 bg-sky-50 text-sky-700',
  criminal: 'border-rose-200 bg-rose-50 text-rose-700',
  retainer: 'border-emerald-200 bg-emerald-50 text-emerald-700',
  non_litigation: 'border-amber-200 bg-amber-50 text-amber-700'
};

export const CasesOverview: React.FC<CasesOverviewProps> = ({
  loading = false,
  cases,
  storageRoot,
  onlyPendingInbox: controlledOnlyPendingInbox,
  onOnlyPendingInboxChange,
  onEnterCase,
  onOpenCreateCase,
  onOpenLocalScan,
  onCreateDemoCase,
  onOpenGlobalIntake,
  onRevealCaseFolder,
  onDeleteCase,
  onExcludeCase
}) => {
  const [search, setSearch] = useState('');
  const [internalOnlyPendingInbox, setInternalOnlyPendingInbox] = useState(false);
  const onlyPendingInbox = controlledOnlyPendingInbox ?? internalOnlyPendingInbox;
  const setOnlyPendingInbox = onOnlyPendingInboxChange ?? setInternalOnlyPendingInbox;
  const [dragOverCaseId, setDragOverCaseId] = useState<string | null>(null);
  const [categoryFilter, setCategoryFilter] = useState<'all' | CaseBusinessCategory>('all');
  const [attorneyFilter, setAttorneyFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState<CaseWorkStatus | 'excluded'>('active');
  const [addCaseMenuOpen, setAddCaseMenuOpen] = useState(false);
  const caseListRef = useRef<HTMLElement>(null);

  const attorneys = useMemo(() => Array.from(new Set(cases.map((c) => c.attorney?.trim()).filter((name): name is string => Boolean(name)))).sort((a, b) => a.localeCompare(b, 'zh-CN')), [cases]);
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return cases.filter((c) => {
      if (statusFilter === 'excluded') {
        if (!c.excluded) return false;
      } else {
        if (c.excluded) return false;
        if ((c.workStatus || 'active') !== statusFilter) return false;
      }
      if (onlyPendingInbox && c.inboxCount === 0) return false;
      if (categoryFilter !== 'all' && c.businessCategory !== categoryFilter) return false;
      if (attorneyFilter === 'unassigned' && c.attorney) return false;
      if (attorneyFilter !== 'all' && attorneyFilter !== 'unassigned' && c.attorney !== attorneyFilter) return false;
      if (!q) return true;
      return (
        c.name.toLowerCase().includes(q) ||
        c.caseNumber.toLowerCase().includes(q) ||
        c.court.toLowerCase().includes(q) ||
        (c.attorney || '').toLowerCase().includes(q)
      );
    });
  }, [cases, search, onlyPendingInbox, categoryFilter, attorneyFilter, statusFilter]);

  const scrollToCases = () => caseListRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  const resetFilters = (status: CaseWorkStatus | 'excluded') => {
    setStatusFilter(status);
    setOnlyPendingInbox(false);
    setCategoryFilter('all');
    setAttorneyFilter('all');
  };
  const showAllCases = () => { resetFilters('active'); scrollToCases(); };
  const showReviewCases = () => {
    resetFilters('active');
    setOnlyPendingInbox(true);
    scrollToCases();
  };

  const activeCases = useMemo(() => cases.filter((c) => !c.excluded && (c.workStatus || 'active') === 'active'), [cases]);
  const unarchivedCases = useMemo(() => cases.filter((c) => !c.excluded && (c.workStatus || 'active') !== 'archived'), [cases]);
  const totalFiles = useMemo(() => unarchivedCases.reduce((s, c) => s + c.fileCount, 0), [unarchivedCases]);
  const totalInbox = useMemo(() => unarchivedCases.reduce((s, c) => s + c.inboxCount, 0), [unarchivedCases]);
  const pendingCases = unarchivedCases.filter((c) => c.inboxCount > 0).length;

  if (loading) {
    return (
      <div className="overview-page flex-1 overflow-y-auto thin-scroll" aria-label="正在加载案件">
        <div className="mx-auto max-w-[1280px] px-8 py-8">
          <div className="skeleton h-7 w-36 rounded" />
          <div className="skeleton mt-3 h-3 w-64 rounded" />
          <div className="mt-8 border-y border-[#e5e8ed] py-4">
            <div className="skeleton h-4 w-80 rounded" />
          </div>
          <div className="mt-8 space-y-1">
            {[0, 1, 2].map((item) => (
              <div key={item} className="flex items-center gap-8 border-b border-[#edf0f3] px-3 py-5">
                <div className="skeleton h-4 flex-1 rounded" />
                <div className="skeleton h-4 w-52 rounded" />
                <div className="skeleton h-4 w-16 rounded" />
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="overview-page flex-1 overflow-y-auto thin-scroll">
      <div className="mx-auto max-w-[1280px] px-8 py-7">
        <section className="flex items-start justify-between gap-8">
          <div>
            <h1 className="text-[24px] font-semibold tracking-[-0.025em] text-[#17243a]">案件总览</h1>
            <p className="mt-1.5 text-xs leading-5 text-slate-500">管理案卷材料、归档进度与待复核事项。</p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              onClick={() => onOpenGlobalIntake({ mode: 'auto' })}
              className="btn-secondary flex h-9 items-center gap-2 px-3 text-xs font-medium cursor-pointer"
            >
              <Inbox className="h-4 w-4 text-[#a61e3c]" />
              收材料
            </button>
            <div className="relative">
              <button
                onClick={() => setAddCaseMenuOpen((open) => !open)}
                className="brand-primary flex h-9 items-center gap-2 px-3.5 text-xs font-medium text-white cursor-pointer"
                aria-expanded={addCaseMenuOpen}
              >
                <FolderPlus className="h-4 w-4" />
                添加案件
              </button>
              {addCaseMenuOpen && (
                <div className="absolute right-0 top-10 z-30 w-44 rounded-lg border border-slate-200 bg-white p-1.5 shadow-lg">
                  <button onClick={() => { setAddCaseMenuOpen(false); onOpenLocalScan(); }} className="flex w-full items-center gap-2 rounded px-3 py-2 text-left text-xs text-slate-700 hover:bg-slate-50 cursor-pointer">
                    <ScanSearch className="h-4 w-4 text-[#a61e3c]" />导入已有卷宗
                  </button>
                  <button onClick={() => { setAddCaseMenuOpen(false); onOpenCreateCase(); }} className="flex w-full items-center gap-2 rounded px-3 py-2 text-left text-xs text-slate-700 hover:bg-slate-50 cursor-pointer">
                    <FolderPlus className="h-4 w-4" />空白新建案件
                  </button>
                </div>
              )}
            </div>
            {import.meta.env.DEV && (
              <button
                onClick={onCreateDemoCase}
                className="flex h-9 items-center gap-1.5 px-2 text-xs text-slate-500 hover:text-[#a61e3c] cursor-pointer"
                title="生成示例案卷"
              >
                <Sparkles className="h-3.5 w-3.5" />
                示例
              </button>
            )}
          </div>
        </section>

        <div className="overview-stats mt-6 flex items-center border-y border-[#e3e6eb] py-4">
          <div className="overview-stat text-left">
            <span className="overview-stat-label block">在办案件</span>
            <span className="overview-stat-value block">{activeCases.length}</span>
          </div>
          <div className="overview-stat text-left">
            <span className="overview-stat-label block">案卷材料</span>
            <span className="overview-stat-value block">{totalFiles}</span>
          </div>
          <button type="button" onClick={showReviewCases} className="overview-stat text-left cursor-pointer" title="查看需要人工确认归档或主体信息的材料">
            <span className="overview-stat-label block">待人工复核</span>
            <span className={`overview-stat-value block ${totalInbox > 0 ? 'text-[#a61e3c]' : ''}`}>{totalInbox}</span>
          </button>
        </div>

        <div className="mt-5 flex flex-wrap items-center gap-3" aria-label="案件筛选">
          <label className="flex items-center gap-2 text-xs text-slate-500">状态
            <select
              aria-label="按状态筛选"
              value={statusFilter}
              onChange={(event) => {
                setStatusFilter(event.target.value as CaseWorkStatus | 'excluded');
                setOnlyPendingInbox(false);
              }}
              className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-700"
            >
              <option value="active">在办</option>
              <option value="pending_archive">结案待归档</option>
              <option value="archived">已归档</option>
              <option value="excluded">并非案件项目</option>
            </select>
          </label>
          <label className="flex items-center gap-2 text-xs text-slate-500">类型
            <select
              aria-label="按业务类型筛选"
              value={categoryFilter}
              onChange={(event) => {
                setCategoryFilter(event.target.value as 'all' | CaseBusinessCategory);
                setOnlyPendingInbox(false);
              }}
              className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-700"
            >
              <option value="all">全部类型</option>
              <option value="civil">民事／行政</option>
              <option value="criminal">刑事</option>
              <option value="retainer">常年法律顾问</option>
              <option value="non_litigation">专项非诉讼案件</option>
            </select>
          </label>
        </div>

        <section ref={caseListRef} className="mt-8 scroll-mt-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-sm font-semibold text-[#17243a]">我的案件</h2>
            <div className="flex flex-wrap items-center gap-2.5">
              <select
                value={attorneyFilter}
                onChange={(e) => setAttorneyFilter(e.target.value)}
                aria-label="按承办人筛选"
                className="field-control h-9 w-[160px] rounded-md border border-[#dce1e8] bg-white px-2 text-xs text-slate-700"
              >
                <option value="all">全部承办人</option>
                <option value="unassigned">未指定承办人</option>
                {attorneys.map((name) => <option key={name} value={name}>{name}</option>)}
              </select>
              <div className="relative w-[240px]">
                <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="搜索案件、案号、法院或承办人"
                  aria-label="搜索案件、案号、法院或承办人"
                  className="field-control h-9 w-full rounded-md border border-[#dce1e8] bg-white pl-8 pr-3 text-xs text-slate-800"
                />
              </div>
              <div className="flex items-center rounded-md border border-[#dce1e8] bg-white p-0.5 text-[11px]">
                <button
                  onClick={showAllCases}
                  className={`rounded px-3 py-1.5 cursor-pointer ${
                    !onlyPendingInbox ? 'bg-[#f0f2f5] font-medium text-[#17243a]' : 'text-slate-500 hover:text-slate-800'
                  }`}
                >
                  在办 {activeCases.length}
                </button>
                <button
                  onClick={showReviewCases}
                  className={`rounded px-3 py-1.5 cursor-pointer ${
                    onlyPendingInbox ? 'bg-[#f9edf0] font-medium text-[#a61e3c]' : 'text-slate-500 hover:text-slate-800'
                  }`}
                >
                  待复核 {pendingCases}
                </button>
              </div>
            </div>
          </div>

          {filtered.length === 0 ? (
            <div className="empty-case-panel mt-4 flex min-h-[240px] flex-col items-center justify-center border-y border-[#e3e6eb] px-6 py-10 text-center">
              <FolderOpen className="h-6 w-6 text-slate-400" />
              <h3 className="mt-3 text-sm font-medium text-[#17243a]">
                {cases.length === 0 ? '从第一份案卷开始' : '没有匹配的案件'}
              </h3>
              <p className="mt-1.5 text-xs text-slate-500">
                {cases.length === 0 ? '新建案件，或拖入法院传票由系统自动识别。' : '请调整关键词或切换到全部案件。'}
              </p>
              {cases.length === 0 && (
                <div className="mt-4 flex items-center gap-2.5">
                  <button
                    onClick={onOpenLocalScan}
                    className="btn-secondary flex items-center gap-2 border-[#a61e3c]/35 bg-[#fdf4f6] px-3.5 py-2 text-xs font-medium text-[#a61e3c] hover:bg-[#f9e5ea] cursor-pointer"
                  >
                    <ScanSearch className="h-4 w-4" />
                    一键扫描本地案件
                  </button>
                  <button
                    onClick={onOpenCreateCase}
                    className="brand-primary flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-white cursor-pointer"
                  >
                    <FolderPlus className="h-4 w-4" />
                    新建案件
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div className="mt-4 border-t border-[#dfe3e9]">
              <div className="case-grid px-3 py-2.5 text-[10px] font-medium tracking-wide text-slate-400">
                <span>案件 / 案号</span>
                <span>管辖法院</span>
                <span>材料</span>
                <span>状态</span>
                <span className="text-right">操作</span>
              </div>
              {filtered.map((c) => {
                const isDragTarget = dragOverCaseId === c.id;
                return (
                  <article
                    key={c.id}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onEnterCase(c.id);
                      }
                    }}
                    onClick={() => onEnterCase(c.id)}
                    onDragOver={(e) => {
                      if (e.dataTransfer.types.includes('Files')) {
                        e.preventDefault();
                        setDragOverCaseId(c.id);
                      }
                    }}
                    onDragLeave={() => setDragOverCaseId((cur) => (cur === c.id ? null : cur))}
                    onDrop={(e) => {
                      if (e.dataTransfer.files?.length) {
                        e.preventDefault();
                        e.stopPropagation();
                        setDragOverCaseId(null);
                        onOpenGlobalIntake({
                          mode: 'manual',
                          manualCaseId: c.id,
                          initialFiles: Array.from(e.dataTransfer.files)
                        });
                      }
                    }}
                    className={`case-row case-grid group cursor-pointer px-3 py-4 outline-none ${
                      isDragTarget ? 'bg-[#f9edf0]' : 'hover:bg-[#fafbfc]'
                    }`}
                  >
                    <div className="min-w-0 pr-5">
                      <div className="flex items-center gap-2 min-w-0">
                        <h3 className="truncate text-[13px] font-medium text-[#17243a] group-hover:text-[#a61e3c]">{c.name}</h3>
                        {c.businessCategory && (
                          <span className={`shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-medium ${BUSINESS_CATEGORY_BADGE[c.businessCategory]}`}>
                            {CASE_BUSINESS_CATEGORY_LABELS[c.businessCategory]}
                          </span>
                        )}
                      </div>
                      <div className="mt-1.5 truncate font-mono text-[10px] text-slate-400">
                        {c.caseNumber || '案号待补充'} · {POSITION_LABELS[c.ourPosition] || '我方'} · {c.attorney || '承办人待补'}
                      </div>
                    </div>
                    <div className="flex min-w-0 items-center gap-1.5 pr-4 text-[11px] text-slate-500">
                      <Building2 className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                      <span className="truncate">{c.court || '管辖法院待填'}</span>
                    </div>
                    <button
                      type="button"
                      onClick={(e) => { e.stopPropagation(); onEnterCase(c.id, 'materials'); }}
                      title={`查看本案 ${c.fileCount} 份案卷材料`}
                      className="flex items-center gap-1.5 text-[11px] text-slate-500 hover:text-[#a61e3c] hover:underline cursor-pointer"
                    >
                      <FileText className="h-3.5 w-3.5 text-slate-400" />
                      {c.fileCount} 份
                    </button>
                    <span>
                      {c.inboxCount > 0 ? (
                        <button
                          type="button"
                          onClick={(e) => { e.stopPropagation(); onEnterCase(c.id, 'review'); }}
                          title="查看本案待人工复核材料"
                          className="inline-flex items-center gap-1 text-[11px] font-medium text-[#9a5a12] hover:underline cursor-pointer"
                        >
                          <AlertTriangle className="h-3 w-3" />
                          {c.inboxCount} 份待确认
                        </button>
                      ) : (
                        <span className="font-mono text-[10px] text-slate-400">{c.updatedAt.slice(0, 10)}</span>
                      )}
                    </span>
                    <div className="flex items-center justify-end gap-1">
                      <button
                        onClick={(e) => { e.stopPropagation(); void onExcludeCase(c.id, !c.excluded); }}
                        title={c.excluded ? '恢复为案件项目' : '标记为并非案件项目（不删除原文件）'}
                        aria-label={c.excluded ? '恢复案件' : '标记并非案件'}
                        className={`rounded px-2 py-1 text-[10px] cursor-pointer ${c.excluded ? 'text-emerald-700 hover:bg-emerald-50' : 'text-slate-400 hover:bg-white hover:text-[#a61e3c]'}`}
                      >
                        <XCircle className="h-3.5 w-3.5" />
                      </button>
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          onRevealCaseFolder(c.id);
                        }}
                        title="在访达中打开案件真实目录"
                        aria-label="在访达中打开案件真实目录"
                        className="rounded p-1.5 text-slate-400 hover:bg-white hover:text-slate-700 cursor-pointer"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                      </button>
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          if (
                            confirm(`确认从工作台移除案件「${c.name}」的索引记录？（外置硬盘原文件夹会保留，不会被强制清空）`)
                          ) {
                            onDeleteCase(c.id);
                          }
                        }}
                        title="移除案件记录"
                        aria-label="移除案件记录"
                        className="rounded p-1.5 text-slate-400 hover:bg-white hover:text-[#a61e3c] cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                      <ArrowRight className="ml-1 h-4 w-4 text-slate-400 group-hover:text-[#a61e3c]" />
                    </div>
                    {isDragTarget && <div className="col-span-full mt-2 text-[11px] text-[#a61e3c]">松手将材料关联归档至本案</div>}
                  </article>
                );
              })}
            </div>
          )}
        </section>

        <footer className="mt-6 flex items-center justify-between gap-4 text-[10px] text-slate-400">
          <span className="flex items-center gap-1.5">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
            本地案卷
          </span>
          <span className="truncate font-mono" title={storageRoot}>{storageRoot}</span>
        </footer>
      </div>
    </div>
  );
};
