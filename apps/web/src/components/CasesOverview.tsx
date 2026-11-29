import React, { useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  Building2,
  ExternalLink,
  FileText,
  FileUp,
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
  const [isIntakeDragging, setIsIntakeDragging] = useState(false);
  const [categoryFilter, setCategoryFilter] = useState<'all' | CaseBusinessCategory>('all');
  const [attorneyFilter, setAttorneyFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState<CaseWorkStatus | 'excluded'>('active');
  const [onlyWithFiles, setOnlyWithFiles] = useState(false);
  const intakeFileInputRef = useRef<HTMLInputElement>(null);
  const caseListRef = useRef<HTMLElement>(null);

  const attorneys = useMemo(() => Array.from(new Set(cases.map((c) => c.attorney?.trim()).filter((name): name is string => Boolean(name)))).sort((a, b) => a.localeCompare(b, 'zh-CN')), [cases]);
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const result = cases.filter((c) => {
      if (statusFilter === 'excluded') {
        if (!c.excluded) return false;
      } else {
        if (c.excluded) return false;
        if ((c.workStatus || 'active') !== statusFilter) return false;
      }
      if (onlyPendingInbox && c.inboxCount === 0) return false;
      if (onlyWithFiles && c.fileCount === 0) return false;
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
    return onlyWithFiles ? result.sort((a, b) => b.fileCount - a.fileCount) : result;
  }, [cases, search, onlyPendingInbox, onlyWithFiles, categoryFilter, attorneyFilter, statusFilter]);

  const scrollToCases = () => caseListRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  const resetFilters = (status: CaseWorkStatus | 'excluded') => {
    setStatusFilter(status);
    setOnlyPendingInbox(false);
    setOnlyWithFiles(false);
    setCategoryFilter('all');
    setAttorneyFilter('all');
  };
  const showAllCases = () => { resetFilters('active'); scrollToCases(); };
  const showMaterialCases = () => {
    resetFilters('active');
    setOnlyWithFiles(true);
    scrollToCases();
  };
  const showReviewCases = () => {
    resetFilters('active');
    setOnlyPendingInbox(true);
    scrollToCases();
  };
  const showStatusCases = (status: CaseWorkStatus | 'excluded') => { resetFilters(status); scrollToCases(); };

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
              onClick={onOpenLocalScan}
              className="btn-secondary flex h-9 items-center gap-2 border-[#a61e3c]/35 bg-[#fdf4f6] px-3 text-xs font-medium text-[#a61e3c] hover:bg-[#f9e5ea] cursor-pointer"
              title="使用大模型智能穿透本地子目录，排查案件数量与四大业务类别"
            >
              <ScanSearch className="h-4 w-4 text-[#a61e3c]" />
              一键扫描案件
            </button>
            <button
              onClick={() => onOpenGlobalIntake({ mode: 'auto' })}
              className="btn-secondary flex h-9 items-center gap-2 px-3 text-xs font-medium cursor-pointer"
            >
              <Inbox className="h-4 w-4 text-[#a61e3c]" />
              收材料
            </button>
            <button
              onClick={onOpenCreateCase}
              className="brand-primary flex h-9 items-center gap-2 px-3.5 text-xs font-medium text-white cursor-pointer"
            >
              <FolderPlus className="h-4 w-4" />
              新建案件
            </button>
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
          <button type="button" onClick={showAllCases} className="overview-stat text-left cursor-pointer" title="查看全部在办案件">
            <span className="overview-stat-label block">在办案件</span>
            <span className="overview-stat-value block">{activeCases.length}</span>
          </button>
          <button type="button" onClick={showMaterialCases} className="overview-stat text-left cursor-pointer" title="查看已登记案卷材料的案件，按材料数排序">
            <span className="overview-stat-label block">案卷材料</span>
            <span className="overview-stat-value block">{totalFiles}</span>
          </button>
          <button type="button" onClick={showReviewCases} className="overview-stat text-left cursor-pointer" title="查看需要人工确认归档或主体信息的材料">
            <span className="overview-stat-label block">待人工复核</span>
            <span className={`overview-stat-value block ${totalInbox > 0 ? 'text-[#a61e3c]' : ''}`}>{totalInbox}</span>
          </button>
        </div>

        <div className="mt-5 grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-7" aria-label="按案件类型筛选">
          {([
            ['all', '全部在办', activeCases.length],
            ['civil', '民事／行政', activeCases.filter((c) => c.businessCategory === 'civil').length],
            ['criminal', '刑事', activeCases.filter((c) => c.businessCategory === 'criminal').length],
            ['retainer', '常年法律顾问', activeCases.filter((c) => c.businessCategory === 'retainer').length],
            ['non_litigation', '专项非诉讼案件', activeCases.filter((c) => c.businessCategory === 'non_litigation').length]
          ] as const).map(([key, label, count]) => (
            <button
              type="button"
              key={key}
              onClick={() => { setStatusFilter('active'); setOnlyPendingInbox(false); setOnlyWithFiles(false); setCategoryFilter(key); }}
              aria-pressed={statusFilter === 'active' && categoryFilter === key}
              className={`rounded-xl border px-4 py-3 text-left transition-colors cursor-pointer ${statusFilter === 'active' && categoryFilter === key ? 'border-[#a61e3c] bg-[#f9edf0] text-[#8f1c36]' : 'border-[#e1e5eb] bg-white text-[#334c6d] hover:border-[#c6a0aa]'}`}
            >
              <div className="text-xs font-medium">{label}</div>
              <div className="mt-1 font-mono text-lg">{count}</div>
            </button>
          ))}
          <button type="button" onClick={() => showStatusCases('pending_archive')} aria-pressed={statusFilter === 'pending_archive'} className={`rounded-xl border px-4 py-3 text-left cursor-pointer ${statusFilter === 'pending_archive' ? 'border-amber-500 bg-amber-50 text-amber-800' : 'border-amber-200 bg-white text-amber-700 hover:border-amber-400'}`}>
            <div className="text-xs font-medium">结案待归档</div><div className="mt-1 font-mono text-lg">{cases.filter((c) => c.workStatus === 'pending_archive').length}</div>
          </button>
          <button type="button" onClick={() => showStatusCases('archived')} aria-pressed={statusFilter === 'archived'} className={`rounded-xl border px-4 py-3 text-left cursor-pointer ${statusFilter === 'archived' ? 'border-slate-600 bg-slate-100 text-slate-800' : 'border-slate-200 bg-white text-slate-600 hover:border-slate-400'}`}>
            <div className="text-xs font-medium">已归档</div><div className="mt-1 font-mono text-lg">{cases.filter((c) => c.workStatus === 'archived').length}</div>
          </button>
          <button type="button" onClick={() => showStatusCases('excluded')} aria-pressed={statusFilter === 'excluded'} className={`rounded-xl border px-4 py-3 text-left cursor-pointer ${statusFilter === 'excluded' ? 'border-rose-500 bg-rose-50 text-rose-800' : 'border-rose-200 bg-white text-rose-700 hover:border-rose-400'}`}>
            <div className="text-xs font-medium">并非案件项目</div><div className="mt-1 font-mono text-lg">{cases.filter((c) => c.excluded).length}</div>
          </button>
        </div>

        <section
          onDragOver={(e) => {
            if (e.dataTransfer.types.includes('Files')) {
              e.preventDefault();
              setIsIntakeDragging(true);
            }
          }}
          onDragLeave={(e) => {
            if (e.currentTarget.contains(e.relatedTarget as Node)) return;
            setIsIntakeDragging(false);
          }}
          onDrop={(e) => {
            setIsIntakeDragging(false);
            if (e.dataTransfer.files?.length) {
              e.preventDefault();
              onOpenGlobalIntake({ mode: 'auto', initialFiles: Array.from(e.dataTransfer.files) });
            }
          }}
          onClick={() => intakeFileInputRef.current?.click()}
          className={`mt-5 flex min-h-[156px] cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed px-6 py-7 text-center transition-colors ${
            isIntakeDragging
              ? 'border-[#b42343] bg-[#fdf4f6]'
              : 'border-[#cfd5df] bg-white hover:border-[#b42343]/60 hover:bg-[#fcfcfd]'
          }`}
        >
          <input
            ref={intakeFileInputRef}
            type="file"
            multiple
            className="hidden"
            onChange={(e) => {
              if (e.target.files?.length) {
                onOpenGlobalIntake({ mode: 'auto', initialFiles: Array.from(e.target.files) });
                e.target.value = '';
              }
            }}
          />
          <div className="flex h-11 w-11 items-center justify-center rounded-full bg-[#f9edf0] text-[#b42343]">
            <FileUp className="h-5 w-5" />
          </div>
          <h2 className="mt-3 text-sm font-semibold text-[#17243a]">
            拖入诉讼材料到这里，智能识别并生成归档建议
          </h2>
          <p className="mt-1.5 max-w-2xl text-xs leading-5 text-slate-500">
            支持扫描件 PDF、Word、图片与微信截图；扫描版 PDF 默认由视觉模型自动解析前 2 页并给出归档建议，无需强制整份 OCR。
          </p>
          <div className="mt-4 flex flex-wrap items-center justify-center gap-2.5">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                intakeFileInputRef.current?.click();
              }}
              className="brand-primary flex h-9 items-center gap-1.5 px-4 text-xs font-medium text-white cursor-pointer"
            >
              <FileUp className="h-3.5 w-3.5" />
              选择文件立即识别
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onOpenGlobalIntake({ mode: 'auto' });
              }}
              className="btn-secondary flex h-9 items-center gap-1.5 px-3.5 text-xs font-medium cursor-pointer"
            >
              <Inbox className="h-3.5 w-3.5 text-[#a61e3c]" />
              打开收件箱
            </button>
          </div>
        </section>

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
                  全部 {cases.length}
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
