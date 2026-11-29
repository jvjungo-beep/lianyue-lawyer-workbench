import React, { useMemo, useState } from 'react';
import { FolderPlus, ScanSearch, Search } from 'lucide-react';
import type { CaseBusinessCategory, CaseSummary, CaseWorkStatus } from '@litigation/shared';

interface CaseCardGridProps {
  cases: CaseSummary[];
  onEnterCase: (caseId: string) => void;
  onOpenCreateCase: () => void;
  onOpenLocalScan: () => void;
}

const STATUS_LABELS: Record<CaseWorkStatus | 'excluded', string> = {
  active: '在办',
  pending_archive: '结案待归档',
  archived: '已归档',
  excluded: '并非案件项目'
};

export const CaseCardGrid: React.FC<CaseCardGridProps> = ({ cases, onEnterCase, onOpenCreateCase, onOpenLocalScan }) => {
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<CaseWorkStatus | 'excluded'>('active');
  const [category, setCategory] = useState<'all' | CaseBusinessCategory>('all');
  const [attorney, setAttorney] = useState('all');
  const [addOpen, setAddOpen] = useState(false);

  const attorneys = useMemo(
    () => Array.from(new Set(cases.map((item) => item.attorney?.trim()).filter((name): name is string => Boolean(name)))).sort((a, b) => a.localeCompare(b, 'zh-CN')),
    [cases]
  );
  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase();
    return cases.filter((item) => {
      if (status === 'excluded' ? !item.excluded : item.excluded || (item.workStatus || 'active') !== status) return false;
      if (category !== 'all' && item.businessCategory !== category) return false;
      if (attorney === 'unassigned' && item.attorney) return false;
      if (attorney !== 'all' && attorney !== 'unassigned' && item.attorney !== attorney) return false;
      if (!query) return true;
      return [item.name, item.caseNumber, item.court, item.attorney || '', item.stage || '']
        .some((value) => value.toLowerCase().includes(query));
    });
  }, [cases, search, status, category, attorney]);

  return (
    <section id="workbench-cases" className="mt-8 scroll-mt-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-[15px] font-semibold text-[#17243a]">我的案件</h2>
          <p className="mt-1 text-[11px] text-slate-500">当前显示 {filtered.length} 个，点击进入案件工作页</p>
        </div>
        <div className="relative">
          <button onClick={() => setAddOpen((open) => !open)} aria-expanded={addOpen} className="brand-primary flex h-9 items-center gap-2 px-3.5 text-xs font-medium text-white cursor-pointer">
            <FolderPlus className="h-4 w-4" />添加案件
          </button>
          {addOpen && (
            <div className="absolute right-0 top-10 z-30 w-44 rounded-lg border border-slate-200 bg-white p-1.5 shadow-lg">
              <button onClick={() => { setAddOpen(false); onOpenLocalScan(); }} className="flex w-full items-center gap-2 rounded px-3 py-2 text-left text-xs text-slate-700 hover:bg-slate-50 cursor-pointer">
                <ScanSearch className="h-4 w-4 text-[#a61e3c]" />导入已有卷宗
              </button>
              <button onClick={() => { setAddOpen(false); onOpenCreateCase(); }} className="flex w-full items-center gap-2 rounded px-3 py-2 text-left text-xs text-slate-700 hover:bg-slate-50 cursor-pointer">
                <FolderPlus className="h-4 w-4" />空白新建案件
              </button>
            </div>
          )}
        </div>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-2.5">
        <div className="relative min-w-[220px] flex-1 md:max-w-sm">
          <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            aria-label="搜索案件"
            placeholder="搜索名称、案号、法院、阶段或承办人"
            className="field-control h-9 w-full rounded-md border border-[#dce1e8] bg-white pl-8 pr-3 text-xs text-slate-800"
          />
        </div>
        <select aria-label="案件卡片状态筛选" value={status} onChange={(event) => setStatus(event.target.value as CaseWorkStatus | 'excluded')} className="field-control h-9 rounded-md border border-[#dce1e8] bg-white px-2.5 text-xs text-slate-700">
          {Object.entries(STATUS_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
        <select aria-label="案件卡片类型筛选" value={category} onChange={(event) => setCategory(event.target.value as 'all' | CaseBusinessCategory)} className="field-control h-9 rounded-md border border-[#dce1e8] bg-white px-2.5 text-xs text-slate-700">
          <option value="all">全部类型</option>
          <option value="civil">民事／行政</option>
          <option value="criminal">刑事</option>
          <option value="retainer">常年法律顾问</option>
          <option value="non_litigation">专项非诉讼案件</option>
        </select>
        <select aria-label="案件卡片承办人筛选" value={attorney} onChange={(event) => setAttorney(event.target.value)} className="field-control h-9 rounded-md border border-[#dce1e8] bg-white px-2.5 text-xs text-slate-700">
          <option value="all">全部承办人</option>
          <option value="unassigned">未指定承办人</option>
          {attorneys.map((name) => <option key={name} value={name}>{name}</option>)}
        </select>
      </div>

      {filtered.length ? (
        <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2 2xl:grid-cols-3">
          {filtered.map((item) => (
            <article
              key={item.id}
              role="button"
              tabIndex={0}
              aria-label={`进入案件 ${item.name}`}
              onClick={() => onEnterCase(item.id)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault();
                  onEnterCase(item.id);
                }
              }}
              className="group min-w-0 rounded-xl border border-[#e0e4ea] bg-white p-4 text-left shadow-[0_2px_8px_rgba(25,35,50,0.025)] outline-none transition hover:-translate-y-0.5 hover:border-[#cfabb7] hover:shadow-[0_8px_20px_rgba(80,35,48,0.07)] focus:border-[#a61e3c] cursor-pointer"
            >
              <div className="flex items-start justify-between gap-3">
                <h3 className="line-clamp-2 min-h-[40px] text-[14px] font-medium leading-5 text-[#17243a] group-hover:text-[#a61e3c]">{item.name}</h3>
                <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] ${item.workStatus === 'archived' ? 'bg-slate-100 text-slate-500' : item.workStatus === 'pending_archive' ? 'bg-amber-50 text-amber-700' : 'bg-emerald-50 text-emerald-700'}`}>
                  {STATUS_LABELS[item.excluded ? 'excluded' : item.workStatus || 'active']}
                </span>
              </div>
              <div className="mt-4 flex items-center justify-between gap-3 border-t border-slate-100 pt-3 text-[11px] text-slate-500">
                <span>当前阶段：<strong className="font-medium text-slate-700">{item.stage || '待确认'}</strong></span>
                <span className="truncate text-right">承办律师：<strong className="font-medium text-slate-700">{item.attorney || '待指定'}</strong></span>
              </div>
            </article>
          ))}
        </div>
      ) : (
        <div className="mt-4 rounded-xl border border-dashed border-slate-300 bg-white p-10 text-center text-xs text-slate-400">
          {cases.length ? '没有符合当前筛选条件的案件' : '还没有案件，可从“添加案件”导入已有卷宗或空白新建'}
        </div>
      )}
    </section>
  );
};
