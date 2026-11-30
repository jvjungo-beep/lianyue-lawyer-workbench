import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, FolderPlus, Search } from 'lucide-react';
import type { CaseSummary } from '@litigation/shared';

interface SearchableCaseSelectProps {
  cases: CaseSummary[];
  value: string;
  createValue?: string;
  onChange: (value: string) => void;
}

export const SearchableCaseSelect: React.FC<SearchableCaseSelectProps> = ({ cases, value, createValue, onChange }) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const blurTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const selected = cases.find((c) => c.id === value);
  const isCreateSelected = Boolean(createValue && value === createValue);
  const displayLabel = selected
    ? `${selected.name}${selected.caseNumber ? ` ${selected.caseNumber}` : ''}`
    : isCreateSelected
      ? '以此材料新建案件'
      : '';

  useEffect(() => {
    setQuery(displayLabel);
  }, [displayLabel]);

  useEffect(() => () => {
    if (blurTimer.current) clearTimeout(blurTimer.current);
  }, []);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q || selected || isCreateSelected) return cases;
    return cases.filter((c) => `${c.name} ${c.caseNumber} ${c.court}`.toLowerCase().includes(q));
  }, [cases, query, selected, isCreateSelected]);

  const choose = (next: string) => {
    onChange(next);
    setOpen(false);
  };

  return (
    <div className="relative">
      <div className="flex items-center rounded-md border border-slate-300 bg-white focus-within:border-slate-600">
        <Search className="ml-2 w-3.5 h-3.5 shrink-0 text-slate-400" />
        <input
          value={query}
          role="combobox"
          aria-expanded={open}
          aria-label="搜索并选择案件"
          placeholder="输入案件名称、案号或法院搜索"
          onFocus={() => {
            if (blurTimer.current) clearTimeout(blurTimer.current);
            setOpen(true);
            if (selected || isCreateSelected) setQuery('');
          }}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
            if (value) onChange('');
          }}
          onBlur={() => {
            blurTimer.current = setTimeout(() => {
              setOpen(false);
              setQuery(displayLabel);
            }, 120);
          }}
          className="w-full min-w-0 px-2 py-2 text-xs outline-none"
        />
        <ChevronDown className="mr-2 w-3.5 h-3.5 shrink-0 text-slate-400" />
      </div>
      {open && (
        <div className="absolute left-0 right-0 top-full z-30 mt-1 max-h-56 overflow-y-auto rounded-md border border-slate-200 bg-white py-1 shadow-xl">
          {filtered.map((c) => (
            <button
              key={c.id}
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => choose(c.id)}
              className="w-full px-3 py-2 text-left hover:bg-slate-50"
            >
              <div className="truncate text-xs font-medium text-slate-800">{c.name}</div>
              <div className="mt-0.5 truncate text-[10px] text-slate-400">{c.caseNumber || '暂无案号'}{c.court ? ` · ${c.court}` : ''}</div>
            </button>
          ))}
          {createValue && (
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => choose(createValue)}
              className="flex w-full items-center gap-1.5 border-t border-slate-100 px-3 py-2 text-left text-xs text-blue-700 hover:bg-blue-50"
            >
              <FolderPlus className="w-3.5 h-3.5" />以此材料新建案件
            </button>
          )}
          {filtered.length === 0 && <div className="px-3 py-3 text-[11px] text-slate-400">没有匹配案件，请换关键词搜索。</div>}
        </div>
      )}
    </div>
  );
};
