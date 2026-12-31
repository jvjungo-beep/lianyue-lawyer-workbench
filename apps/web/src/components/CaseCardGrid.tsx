import React, { useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, CheckSquare, ChevronDown, FolderPlus, RefreshCw, ScanSearch, Search, Square, Trash2, X } from 'lucide-react';
import type { AutoReconcilePendingItem, BulkDismissResult, CaseBusinessCategory, CaseReconcileItem, CaseSummary, CaseWorkStatus } from '@litigation/shared';
import { summarizeCaseCategories } from '../caseCategorySummary';
import {
  UNASSIGNED_ATTORNEY as UNASSIGNED_SENTINEL,
  matchesCaseListFilters,
  splitAttorneys
} from '../caseListFilters';
import {
  filterMainCaseListByStatus,
  filterMainCaseListForCategoryCounts,
  getMainCaseListEligibleCases
} from '../mainCaseList';
import type { MainCaseListStatus } from '../mainCaseList';
import { api } from '../api';
import { pruneSelectedIds, selectFilteredIds, toggleSelectedId } from '../bulkCaseActions';
import type { BulkCaseViewSnapshot, BulkUpdateCaseWorkStatusResult } from '../bulkCaseActions';
import { BulkCaseActionModal } from './BulkCaseActionModal';
import { CaseReconcilePanel } from './CaseReconcilePanel';
import type { BulkCaseAction, BulkCaseActionResult } from './BulkCaseActionModal';

export interface CaseCardGridProps {
  cases: CaseSummary[];
  onEnterCase: (caseId: string) => void;
  onOpenCreateCase: () => void;
  onOpenLocalScan: () => void;
  /** 手动勾选文件夹直接登记，跳过 AI 扫描。 */
  onOpenManualRegister?: () => void;
  onOpenSuspectAudit: () => void;
  onOpenIncrementalScan: () => void;
  onBulkDismiss?: (caseIds: string[]) => Promise<BulkDismissResult>;
  onBulkClose?: (caseIds: string[]) => Promise<BulkUpdateCaseWorkStatusResult>;
  onCasesChanged?: () => unknown | Promise<unknown>;
  /** 查看案件前暂存在当前 App 实例的批量选择；返回时按当前可见集合裁剪恢复。 */
  initialBulkSnapshot?: BulkCaseViewSnapshot | null;
  onBulkSnapshotChange?: (snapshot: BulkCaseViewSnapshot) => void;
  onReconcileCases: () => Promise<{
    checkedCount: number;
    removed: Array<{ id: string; name: string; rootPath: string }>;
    unmountedSkipped: number;
    items: CaseReconcileItem[];
    checkedAt: string;
  }>;
}

const STATUS_LABELS: Record<CaseWorkStatus, string> = {
  active: '在办',
  preparing: '准备立案',
  pending_archive: '结案待归档',
  archived: '已归档'
};

const STATUS_FILTER_VALUES: MainCaseListStatus[] = ['active', 'preparing', 'pending_archive'];

const CATEGORY_CARDS = [
  {
    key: 'civil',
    label: '民事／行政案件',
    shortLabel: '民事／行政',
    tileClass: 'border-sky-200 bg-sky-50/60 hover:border-sky-300 hover:bg-sky-50',
    activeClass: 'ring-2 ring-sky-200',
    countClass: 'text-sky-700',
    badgeClass: 'bg-sky-50 text-sky-700'
  },
  {
    key: 'criminal',
    label: '刑事案件',
    shortLabel: '刑事',
    tileClass: 'border-rose-200 bg-rose-50/60 hover:border-rose-300 hover:bg-rose-50',
    activeClass: 'ring-2 ring-rose-200',
    countClass: 'text-rose-700',
    badgeClass: 'bg-rose-50 text-rose-700'
  },
  {
    key: 'retainer',
    label: '常年法律顾问项目',
    shortLabel: '常年法律顾问',
    tileClass: 'border-emerald-200 bg-emerald-50/60 hover:border-emerald-300 hover:bg-emerald-50',
    activeClass: 'ring-2 ring-emerald-200',
    countClass: 'text-emerald-700',
    badgeClass: 'bg-emerald-50 text-emerald-700'
  },
  {
    key: 'non_litigation',
    label: '非诉讼专项案件',
    shortLabel: '非诉讼专项',
    tileClass: 'border-amber-200 bg-amber-50/60 hover:border-amber-300 hover:bg-amber-50',
    activeClass: 'ring-2 ring-amber-200',
    countClass: 'text-amber-700',
    badgeClass: 'bg-amber-50 text-amber-700'
  },
  {
    key: 'bankruptcy',
    label: '破产案件',
    shortLabel: '破产',
    tileClass: 'border-violet-200 bg-violet-50/60 hover:border-violet-300 hover:bg-violet-50',
    activeClass: 'ring-2 ring-violet-200',
    countClass: 'text-violet-700',
    badgeClass: 'bg-violet-50 text-violet-700'
  }
] as const;

function getCategoryCard(category?: CaseBusinessCategory) {
  return CATEGORY_CARDS.find((card) => card.key === category);
}

export const CaseCardGrid: React.FC<CaseCardGridProps> = ({
  cases,
  onEnterCase,
  onOpenCreateCase,
  onOpenLocalScan,
  onOpenManualRegister,
  onOpenSuspectAudit,
  onOpenIncrementalScan,
  onBulkDismiss,
  onBulkClose,
  onCasesChanged,
  initialBulkSnapshot,
  onBulkSnapshotChange,
  onReconcileCases
}) => {
  const [search, setSearch] = useState(initialBulkSnapshot?.search ?? '');
  const [status, setStatus] = useState<MainCaseListStatus>(initialBulkSnapshot?.status ?? 'active');
  const [category, setCategory] = useState<'all' | CaseBusinessCategory>(initialBulkSnapshot?.category ?? 'all');
  const [attorneyQuery, setAttorneyQuery] = useState(initialBulkSnapshot?.attorneyQuery ?? '');
  const [attorneyMenuOpen, setAttorneyMenuOpen] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [reconciling, setReconciling] = useState(false);
  const [reconcileNotice, setReconcileNotice] = useState<string>('');
  const [reconcileResult, setReconcileResult] = useState<{
    items: CaseReconcileItem[];
    checkedCount: number;
    checkedAt: string;
    autoPendingReview?: AutoReconcilePendingItem[];
  } | null>(null);
  const [manageMode, setManageMode] = useState(Boolean(initialBulkSnapshot?.manageMode));
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set(initialBulkSnapshot?.selectedIds ?? []));
  const [bulkAction, setBulkAction] = useState<BulkCaseAction | null>(null);
  const [bulkActionCases, setBulkActionCases] = useState<CaseSummary[]>([]);
  const attorneyBlurTimer = useRef<number | null>(null);
  const skipFilterClearRef = useRef(Boolean(initialBulkSnapshot && initialBulkSnapshot.selectedIds.length > 0));

  const listableCases = useMemo(() => getMainCaseListEligibleCases(cases), [cases]);

  const individualAttorneys = useMemo(() => {
    const names = new Set<string>();
    for (const item of listableCases) {
      for (const name of splitAttorneys(item.attorney)) {
        names.add(name);
      }
    }
    return Array.from(names).sort((a, b) => a.localeCompare(b, 'zh-CN'));
  }, [listableCases]);

  const matchingAttorneyOptions = useMemo(() => {
    const q = attorneyQuery.trim().toLowerCase();
    if (!q || attorneyQuery === UNASSIGNED_SENTINEL) return individualAttorneys;
    return individualAttorneys.filter((name) => name.toLowerCase().includes(q));
  }, [individualAttorneys, attorneyQuery]);

  const filtered = useMemo(() => {
    return filterMainCaseListByStatus(cases, status).filter((item) => {
      if (category !== 'all' && item.businessCategory !== category) return false;
      return matchesCaseListFilters(item, search, attorneyQuery);
    });
  }, [cases, search, status, category, attorneyQuery]);

  // 分类卡数字只跟状态/搜索/承办人走，不跟当前选中的分类走：
  // 否则点“民事”后刑事/常顾/非诉会显示 0，无法再切换。
  const categoryCountCases = useMemo(
    () => filterMainCaseListForCategoryCounts(cases, { status, search, attorneyQuery }),
    [cases, search, status, attorneyQuery]
  );
  const categorySummary = useMemo(() => summarizeCaseCategories(categoryCountCases), [categoryCountCases]);

  useEffect(() => {
    if (skipFilterClearRef.current) {
      skipFilterClearRef.current = false;
      return;
    }
    setSelectedIds(new Set());
    setBulkAction(null);
    setBulkActionCases([]);
  }, [search, status, category, attorneyQuery]);

  useEffect(() => {
    if (!initialBulkSnapshot) return;
    const visibleIds = new Set(filtered.map((item) => item.id));
    setSelectedIds((current) => {
      const next = pruneSelectedIds(current, visibleIds);
      return next.size === current.size ? current : next;
    });
    // 仅在返回列表挂载时按当前可见集合裁剪恢复一次。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    onBulkSnapshotChange?.({
      manageMode,
      selectedIds: Array.from(selectedIds),
      search,
      status,
      category,
      attorneyQuery
    });
  }, [manageMode, selectedIds, search, status, category, attorneyQuery, onBulkSnapshotChange]);

  useEffect(() => {
    const availableIds = new Set(listableCases.map((item) => item.id));
    setSelectedIds((current) => {
      const next = pruneSelectedIds(current, availableIds);
      return next.size === current.size ? current : next;
    });
  }, [listableCases]);

  const selectedCases = useMemo(() => listableCases.filter((item) => selectedIds.has(item.id)), [listableCases, selectedIds]);
  const allFilteredSelected = filtered.length > 0 && filtered.every((item) => selectedIds.has(item.id));

  const toggleCaseSelection = (caseId: string) => {
    setSelectedIds((current) => toggleSelectedId(current, caseId));
  };

  const openBulkAction = (action: BulkCaseAction) => {
    if (!selectedCases.length) return;
    if (action === 'close' && !onBulkClose) {
      setReconcileNotice('批量结案接口尚未接入，请由主控程序补充 onBulkClose 后重试');
      return;
    }
    setBulkActionCases(selectedCases);
    setBulkAction(action);
  };

  const executeBulkAction = async (confirmedCaseIds?: string[]): Promise<BulkCaseActionResult> => {
    const ids = bulkActionCases.map((item) => item.id);
    if (bulkAction === 'dismiss') {
      if (!confirmedCaseIds?.length) throw new Error('批量移出必须先确认');
      return onBulkDismiss ? await onBulkDismiss(confirmedCaseIds) : await api.bulkDismissCases(confirmedCaseIds);
    }
    if (bulkAction === 'close' && onBulkClose) return await onBulkClose(ids);
    throw new Error('批量操作尚未接入');
  };

  const handleBulkCompleted = async (result: BulkCaseActionResult) => {
    const completedIds = 'updated' in result
      ? [...result.updated.map((item) => item.caseId), ...result.skipped.map((item) => item.caseId)]
      : [...result.dismissed.map((item) => item.caseId), ...result.skipped.map((item) => item.caseId)];
    setSelectedIds((current) => {
      const next = new Set(current);
      for (const caseId of completedIds) next.delete(caseId);
      return next;
    });
    await onCasesChanged?.();
  };

  const closeBulkAction = () => {
    setBulkAction(null);
    setBulkActionCases([]);
  };

  const handleReconcile = async () => {
    if (reconciling) return;
    setReconciling(true);
    setReconcileNotice('');
    setReconcileResult(null);
    try {
      const [res, auto] = await Promise.all([
        onReconcileCases(),
        api.getAutoReconcileStatus().catch(() => null)
      ]);
      const abnormal = res.items.filter((item) => item.status !== 'ok');
      const parts = [`已检查 ${res.checkedCount} 个案件目录`];
      parts.push(abnormal.length ? `${abnormal.length} 个需要核对位置` : '全部正常');
      if (res.unmountedSkipped > 0) parts.push(`${res.unmountedSkipped} 个外置盘未挂载`);
      if ((auto?.pendingReview?.length || 0) > 0) parts.push(`后台自动梳理待核对 ${auto!.pendingReview.length} 条`);
      setReconcileNotice(parts.join('，'));
      setReconcileResult({
        items: res.items,
        checkedCount: res.checkedCount,
        checkedAt: res.checkedAt,
        autoPendingReview: auto?.pendingReview || []
      });
    } catch (err) {
      setReconcileNotice(`检查失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setReconciling(false);
    }
  };

  const statusBadgeClass = (item: CaseSummary) => {
    const ws = item.workStatus || 'active';
    if (ws === 'archived') return 'bg-slate-100 text-slate-500';
    if (ws === 'pending_archive') return 'bg-amber-50 text-amber-700';
    if (ws === 'preparing') return 'bg-sky-50 text-sky-700';
    return 'bg-emerald-50 text-emerald-700';
  };

  const totalCategoryCount = categoryCountCases.length;

  const categoryDotClass = (cat?: CaseBusinessCategory) => {
    if (cat === 'civil') return 'bg-sky-600';
    if (cat === 'criminal') return 'bg-rose-600';
    if (cat === 'retainer') return 'bg-emerald-600';
    if (cat === 'non_litigation') return 'bg-amber-600';
    if (cat === 'bankruptcy') return 'bg-violet-600';
    return 'bg-slate-400';
  };

  return (
    <section id="workbench-cases" className="scroll-mt-5 space-y-4">
      {/* V3 标题栏：分类数量直接写在标题旁，保留四色语义，右侧收拢低频管理入口 */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="text-[16px] font-semibold text-[#17243a]">我的案件</h2>
          <div role="group" aria-label="案件类型总览" className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              aria-pressed={category === 'all'}
              onClick={() => setCategory('all')}
              className={`inline-flex h-[30px] items-center gap-1.5 rounded-full border px-3 text-[12px] font-medium tabular-nums cursor-pointer transition-colors ${
                category === 'all'
                  ? 'border-slate-300 bg-slate-100 text-slate-800'
                  : 'border-[#e2e6ed] bg-white text-slate-600 hover:border-slate-300'
              }`}
            >
              <span>全部</span>
              <span className="font-bold">{totalCategoryCount}</span>
            </button>
            {CATEGORY_CARDS.map((card) => {
              const active = category === card.key;
              return (
                <button
                  key={card.key}
                  type="button"
                  aria-pressed={active}
                  aria-label={`${card.label} ${categorySummary.counts[card.key]} 个`}
                  title={active ? '再次点击恢复全部类型' : `仅显示${card.label}`}
                  onClick={() => setCategory((current) => current === card.key ? 'all' : card.key)}
                  className={`inline-flex h-[30px] items-center gap-1.5 rounded-full border px-3 text-[12px] font-medium tabular-nums cursor-pointer transition-colors ${card.tileClass} ${card.countClass} ${active ? card.activeClass : ''}`}
                >
                  <span>{card.shortLabel}</span>
                  <span className="font-bold">{categorySummary.counts[card.key]}</span>
                </button>
              );
            })}
            {categorySummary.unclassified > 0 && (
              <span className="text-[11px] text-slate-400">未分类 {categorySummary.unclassified}</span>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative w-[210px]">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              aria-label="搜索案件"
              placeholder="搜索案名、案号或法院…"
              className="field-control h-8 w-full rounded-lg border border-[#dfe4eb] bg-white pl-8 pr-2.5 text-[12px] text-slate-800"
            />
          </div>
          <select aria-label="案件卡片状态筛选" value={status} onChange={(event) => setStatus(event.target.value as MainCaseListStatus)} className="field-control h-8 rounded-lg border border-[#dfe4eb] bg-white pl-2.5 pr-6 text-[12px] text-slate-700">
            {STATUS_FILTER_VALUES.map((value) => <option key={value} value={value}>{STATUS_LABELS[value]}</option>)}
          </select>
          <button
            type="button"
            aria-pressed={manageMode}
            onClick={() => {
              setManageMode((current) => !current);
              setSelectedIds(new Set());
              setBulkAction(null);
            }}
            className={`flex h-8 items-center gap-1 rounded-lg border px-2.5 text-[12px] font-medium cursor-pointer ${manageMode ? 'border-[#d8aaba] bg-[#fdf5f7] text-[#9f1e3a]' : 'border-[#dfe4eb] bg-white text-slate-700 hover:bg-slate-50'}`}
          >
            {manageMode ? <CheckSquare className="h-3.5 w-3.5" /> : <Square className="h-3.5 w-3.5" />}
            {manageMode ? '退出批量' : '批量'}
          </button>
          <div className="relative">
            <button
              type="button"
              aria-expanded={toolsOpen}
              onClick={() => { setToolsOpen((open) => !open); setAddOpen(false); }}
              className="flex h-8 items-center gap-1 rounded-lg border border-[#dfe4eb] bg-white px-2.5 text-[12px] font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              管理
              <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
            </button>
            {toolsOpen && (
              <div className="absolute right-0 top-9 z-30 w-56 rounded-xl border border-slate-200 bg-white p-2 shadow-lg space-y-1">
                <div className="px-2 pb-1.5 pt-0.5 border-b border-slate-100">
                  <div className="mb-1 text-[11px] font-medium text-slate-400">按承办律师筛选</div>
                  <div className="relative">
                    <input
                      aria-label="案件卡片承办人筛选"
                      value={attorneyQuery === UNASSIGNED_SENTINEL ? '未指定承办人' : attorneyQuery}
                      onFocus={() => {
                        if (attorneyBlurTimer.current) window.clearTimeout(attorneyBlurTimer.current);
                        setAttorneyMenuOpen(true);
                      }}
                      onBlur={() => {
                        attorneyBlurTimer.current = window.setTimeout(() => setAttorneyMenuOpen(false), 160);
                      }}
                      onChange={(event) => {
                        setAttorneyQuery(event.target.value);
                        setAttorneyMenuOpen(true);
                      }}
                      placeholder="输入或选择承办人"
                      className="field-control h-8 w-full rounded-md border border-[#dce1e8] bg-white pl-2.5 pr-7 text-xs text-slate-700 placeholder:text-slate-400"
                    />
                    {attorneyQuery && (
                      <button
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => setAttorneyQuery('')}
                        aria-label="清空承办人筛选"
                        className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-400 hover:text-slate-700 cursor-pointer"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    )}
                    {attorneyMenuOpen && (
                      <div className="absolute left-0 top-9 z-40 max-h-48 w-full overflow-y-auto thin-scroll rounded-lg border border-slate-200 bg-white py-1 shadow-lg">
                        <button type="button" onMouseDown={(e) => { e.preventDefault(); setAttorneyQuery(''); setAttorneyMenuOpen(false); }} className="flex w-full px-3 py-1.5 text-left text-xs text-slate-700 hover:bg-slate-50 cursor-pointer">全部承办人</button>
                        <button type="button" onMouseDown={(e) => { e.preventDefault(); setAttorneyQuery(UNASSIGNED_SENTINEL); setAttorneyMenuOpen(false); }} className="flex w-full px-3 py-1.5 text-left text-xs text-slate-700 hover:bg-slate-50 cursor-pointer">未指定承办人</button>
                        {matchingAttorneyOptions.map((name) => (
                          <button
                            key={name}
                            type="button"
                            onMouseDown={(e) => { e.preventDefault(); setAttorneyQuery(name); setAttorneyMenuOpen(false); }}
                            className={`flex w-full px-3 py-1.5 text-left text-xs hover:bg-[#fdf4f6] cursor-pointer ${attorneyQuery === name ? 'font-medium text-[#a61e3c] bg-[#fdf4f6]' : 'text-slate-700'}`}
                          >
                            {name}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={reconciling}
                  onClick={() => { setToolsOpen(false); void handleReconcile(); }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs text-slate-700 hover:bg-slate-50 cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw className={`h-3.5 w-3.5 text-[#a61e3c] ${reconciling ? 'animate-spin' : ''}`} />
                  {reconciling ? '正在检查…' : '检查案卷目录'}
                </button>
                <button
                  type="button"
                  onClick={() => { setToolsOpen(false); onOpenIncrementalScan(); }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  <ScanSearch className="h-3.5 w-3.5 text-[#a61e3c]" />新增检查
                </button>
                <button
                  type="button"
                  onClick={() => { setToolsOpen(false); onOpenSuspectAudit(); }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  <ScanSearch className="h-3.5 w-3.5 text-[#a61e3c]" />批量核查（疑似非案件）
                </button>
              </div>
            )}
          </div>
          <div className="relative">
            <button onClick={() => { setAddOpen((open) => !open); setToolsOpen(false); }} aria-expanded={addOpen} className="flex h-8 items-center gap-1.5 rounded-lg border border-[#e7c9d2] bg-[#fdf6f8] px-3.5 text-[12px] font-medium text-[#9f1e3a] hover:bg-[#f9edf0] cursor-pointer">
              <FolderPlus className="h-3.5 w-3.5" />添加案件
            </button>
            {addOpen && (
              <div className="absolute right-0 top-9 z-30 w-44 rounded-xl border border-slate-200 bg-white p-1.5 shadow-lg">
                <button onClick={() => { setAddOpen(false); onOpenLocalScan(); }} className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-xs text-slate-700 hover:bg-slate-50 cursor-pointer">
                  <ScanSearch className="h-4 w-4 text-[#a61e3c]" />导入已有卷宗
                </button>
                {onOpenManualRegister && (
                  <button onClick={() => { setAddOpen(false); onOpenManualRegister(); }} className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-xs text-slate-700 hover:bg-slate-50 cursor-pointer">
                    <CheckSquare className="h-4 w-4 text-[#a61e3c]" />勾选文件夹直接登记
                  </button>
                )}
                <button onClick={() => { setAddOpen(false); onOpenCreateCase(); }} className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-xs text-slate-700 hover:bg-slate-50 cursor-pointer">
                  <FolderPlus className="h-4 w-4" />空白新建案件
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {attorneyQuery && (
        <div className="flex items-center gap-2 text-[11.5px] text-slate-500">
          <span>当前筛选承办人：<strong className="font-medium text-[#17243a]">{attorneyQuery === UNASSIGNED_SENTINEL ? '未指定承办人' : attorneyQuery}</strong></span>
          <button type="button" onClick={() => setAttorneyQuery('')} className="text-[#9f1e3a] hover:underline cursor-pointer">清除</button>
        </div>
      )}

      {reconcileResult && (
        <CaseReconcilePanel
          items={reconcileResult.items}
          checkedCount={reconcileResult.checkedCount}
          checkedAt={reconcileResult.checkedAt}
          autoPendingReview={reconcileResult.autoPendingReview}
          onRelocated={async () => {
            await onCasesChanged?.();
          }}
          onClose={() => setReconcileResult(null)}
        />
      )}

      {reconcileNotice && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#dce1e8] bg-white px-3.5 py-2 text-xs text-slate-700">
          <span>{reconcileNotice}</span>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={onOpenLocalScan}
              className="font-medium text-[#a61e3c] hover:underline cursor-pointer"
            >
              扫描本地新增 / 移走后的文件夹 →
            </button>
            <button
              type="button"
              onClick={() => setReconcileNotice('')}
              aria-label="关闭扫描提示"
              className="text-slate-400 hover:text-slate-700 cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {manageMode && (
        <div className="mt-3 flex flex-wrap items-center gap-3 rounded-lg border border-[#e3cad2] bg-[#fff8fa] px-3 py-2 text-xs text-slate-600">
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              aria-label="全选当前筛选"
              checked={allFilteredSelected}
              onChange={() => setSelectedIds((current) => selectFilteredIds(current, filtered.map((item) => item.id), !allFilteredSelected))}
            />
            全选当前筛选（{filtered.length} 件）
          </label>
          <span>已选 {selectedIds.size} 件</span>
          <span className="text-[10px] text-slate-400">空格勾选；Enter 打开案件且不清空选择；点击卡片正文仍可打开案件</span>
          {selectedIds.size > 0 && <button type="button" onClick={() => setSelectedIds(new Set())} className="ml-auto text-[#9f1e3a] hover:underline cursor-pointer">清空选择</button>}
        </div>
      )}

      {filtered.length ? (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {filtered.map((item) => {
            const categoryCard = getCategoryCard(item.businessCategory);
            const selected = selectedIds.has(item.id);
            const nonActive = item.workStatus && item.workStatus !== 'active';
            return (
              <article
                key={item.id}
                role={manageMode ? 'checkbox' : 'button'}
                aria-checked={manageMode ? selected : undefined}
                tabIndex={0}
                aria-label={manageMode ? `选择案件 ${item.name}` : `进入案件 ${item.name}`}
                onClick={() => onEnterCase(item.id)}
                onKeyDown={(event) => {
                  if (manageMode && event.key === ' ') {
                    event.preventDefault();
                    toggleCaseSelection(item.id);
                  } else if (event.key === 'Enter' || (!manageMode && event.key === ' ')) {
                    event.preventDefault();
                    onEnterCase(item.id);
                  }
                }}
                className={`group flex min-w-0 flex-col justify-between gap-3.5 rounded-xl border bg-white px-5 py-4 text-left shadow-[0_1px_4px_rgba(23,36,58,0.025)] outline-none transition hover:-translate-y-0.5 hover:border-[#cfabb7] hover:shadow-[0_8px_20px_rgba(80,35,48,0.06)] focus:border-[#a61e3c] cursor-pointer ${selected ? 'border-[#c98a9e] ring-2 ring-[#f3dce3]' : 'border-[#e6e9f0]'}`}
              >
                <div>
                  <div className="flex items-start justify-between gap-2.5">
                    <div className="flex min-w-0 flex-1 items-start gap-2">
                      {manageMode && (
                        <input
                          type="checkbox"
                          aria-label={`勾选 ${item.name}`}
                          checked={selected}
                          onClick={(event) => event.stopPropagation()}
                          onChange={() => toggleCaseSelection(item.id)}
                          onKeyDown={(event) => event.stopPropagation()}
                          className="mt-0.5 h-4 w-4 shrink-0 accent-[#a61e3c]"
                        />
                      )}
                      <h3 className="line-clamp-2 text-[14px] font-semibold leading-[20px] text-[#17243a] group-hover:text-[#a61e3c]">{item.name}</h3>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      {item.inboxCount > 0 && (
                        <span className="rounded-full bg-[#f9edf0] px-2 py-0.5 text-[11px] font-medium text-[#9f1e3a] tabular-nums">
                          待核 {item.inboxCount}
                        </span>
                      )}
                      {nonActive && (
                        <span className={`rounded-full px-2 py-0.5 text-[10.5px] ${statusBadgeClass(item)}`}>
                          {STATUS_LABELS[item.workStatus || 'active']}
                        </span>
                      )}
                    </div>
                  </div>
                  {(item.caseNumber || item.court) && (
                    <p className="mt-1.5 truncate text-[12px] text-slate-400 tabular-nums">
                      {[item.caseNumber, item.court].filter(Boolean).join(' · ')}
                    </p>
                  )}
                </div>
                <div className="flex items-center justify-between gap-2 border-t border-[#f1f4f8] pt-2.5 text-[12px] text-slate-500">
                  <div className="flex min-w-0 flex-1 items-center gap-1.5">
                    <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${categoryDotClass(item.businessCategory)}`} />
                    <span className="truncate">
                      {categoryCard?.shortLabel || '未分类'}{item.stage ? ` · ${item.stage}` : ''}
                    </span>
                  </div>
                  <span className="max-w-[44%] shrink-0 truncate text-right font-medium text-[#17243a]">
                    {item.attorney || '待指定'}
                  </span>
                </div>
              </article>
            );
          })}
        </div>
      ) : (
        <div className="mt-4 rounded-xl border border-dashed border-slate-300 bg-white p-10 text-center text-xs text-slate-400">
          {listableCases.length ? '没有符合当前筛选条件的案件' : '还没有可显示的案件，可从“添加案件”导入已有卷宗或空白新建'}
        </div>
      )}

      {manageMode && (
        <div role="toolbar" aria-label="案件批量操作" className="fixed bottom-4 left-1/2 z-40 flex w-[calc(100%_-_2rem)] max-w-3xl -translate-x-1/2 flex-wrap items-center justify-between gap-3 rounded-xl border border-[#d8bdc6] bg-white/95 px-4 py-3 shadow-[0_8px_30px_rgba(80,35,48,0.16)] backdrop-blur">
          <span className="text-xs text-slate-600">已选择 <strong className="text-[#9f1e3a]">{selectedIds.size}</strong> 个案件</span>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={selectedIds.size === 0}
              onClick={() => openBulkAction('close')}
              title={onBulkClose ? '仅在案件文件夹 JSON 中标记结案待归档，不处理 PDF、不提交律所' : '等待主控程序接入批量结案接口'}
              className="flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:border-[#a61e3c] hover:text-[#a61e3c] cursor-pointer disabled:opacity-45"
            >
              <CheckCircle2 className="h-3.5 w-3.5" />做结案处理
            </button>
            <button
              type="button"
              disabled={selectedIds.size === 0}
              onClick={() => openBulkAction('dismiss')}
              className="flex items-center gap-1.5 rounded-md bg-[#9f1e3a] px-3 py-2 text-xs font-medium text-white cursor-pointer disabled:opacity-45"
            >
              <Trash2 className="h-3.5 w-3.5" />这不是案件，移出平台
            </button>
          </div>
        </div>
      )}

      <BulkCaseActionModal
        open={bulkAction !== null}
        action={bulkAction}
        cases={bulkActionCases}
        onClose={closeBulkAction}
        onConfirm={executeBulkAction}
        onCompleted={handleBulkCompleted}
      />
    </section>
  );
};
