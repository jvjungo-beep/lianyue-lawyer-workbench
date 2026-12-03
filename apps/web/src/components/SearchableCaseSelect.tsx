import React, { useId, useMemo, useState } from 'react';
import { ChevronDown, FolderPlus, Search } from 'lucide-react';
import type { CaseSummary } from '@litigation/shared';
import { matchesCaseSearch } from '../caseListFilters';

interface SearchableCaseSelectProps {
  cases: CaseSummary[];
  value: string;
  createValue?: string;
  onChange: (value: string) => void;
}

export const SearchableCaseSelect: React.FC<SearchableCaseSelectProps> = ({ cases, value, createValue, onChange }) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const listId = useId();
  const [active, setActive] = useState(-1);
  const selected = cases.find((c) => c.id === value);
  const isCreateSelected = Boolean(createValue && value === createValue);
  const displayLabel = selected
    ? `${selected.name}${selected.caseNumber ? ` ${selected.caseNumber}` : ''}`
    : isCreateSelected
      ? '以此材料新建案件'
      : '';

  const filtered = useMemo(() => cases.filter((c) => matchesCaseSearch(c, query)), [cases, query]);
  const optionCount = filtered.length + (createValue ? 1 : 0);
  const optionId = (index: number) => `${listId}-${index}`;

  const choose = (next: string) => {
    onChange(next);
    setOpen(false);
    setActive(-1);
  };

  return (
    <div className="relative">
      <div className="flex items-center rounded-md border border-slate-300 bg-white focus-within:border-slate-600">
        <Search className="ml-2 w-3.5 h-3.5 shrink-0 text-slate-400" />
        <input
          value={open ? query : displayLabel}
          role="combobox"
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          aria-activedescendant={open && active >= 0 && active < optionCount ? optionId(active) : undefined}
          aria-autocomplete="list"
          aria-label="搜索并选择案件"
          placeholder="输入案件名称、案号或法院搜索"
          onFocus={() => {
            setQuery('');
            setActive(-1);
            setOpen(true);
          }}
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(-1);
            setOpen(true);
          }}
          onBlur={() => setOpen(false)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === 'Escape' && open) {
              event.preventDefault();
              event.stopPropagation();
              setOpen(false);
              return;
            }
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault();
              if (!open) { setQuery(''); setActive(-1); setOpen(true); return; }
              if (!optionCount) return;
              const next = event.key === 'ArrowDown'
                ? Math.min(active + 1, optionCount - 1)
                : active > 0 ? active - 1 : optionCount - 1;
              setActive(next);
              document.getElementById(optionId(next))?.scrollIntoView({ block: 'nearest' });
            }
            if (event.key === 'Enter' && open) {
              event.preventDefault();
              const next = active < 0 ? (filtered.length === 1 ? filtered[0].id : undefined)
                : filtered[active]?.id ?? (active === filtered.length ? createValue : undefined);
              if (next) choose(next);
            }
          }}
          className="w-full min-w-0 px-2 py-2 text-xs outline-none"
        />
        <ChevronDown className="mr-2 w-3.5 h-3.5 shrink-0 text-slate-400" />
      </div>
      {open && (
        <div id={listId} role="listbox" aria-label="匹配案件"
          className="absolute left-0 right-0 top-full z-30 mt-1 max-h-56 overflow-y-auto rounded-md border border-slate-200 bg-white py-1 shadow-xl">
          {filtered.map((c, index) => (
            <button
              key={c.id}
              id={optionId(index)}
              role="option"
              aria-selected={c.id === value}
              tabIndex={-1}
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => choose(c.id)}
              className={`w-full px-3 py-2 text-left hover:bg-slate-50 ${active === index ? 'bg-slate-100' : ''}`}
            >
              <div className="truncate text-xs font-medium text-slate-800">{c.name}</div>
              <div className="mt-0.5 truncate text-[10px] text-slate-400">{c.caseNumber || '暂无案号'}{c.court ? ` · ${c.court}` : ''}</div>
            </button>
          ))}
          {createValue && (
            <button
              id={optionId(filtered.length)}
              role="option"
              aria-selected={isCreateSelected}
              tabIndex={-1}
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => choose(createValue)}
              className={`flex w-full items-center gap-1.5 border-t border-slate-100 px-3 py-2 text-left text-xs text-blue-700 hover:bg-blue-50 ${active === filtered.length ? 'bg-blue-50' : ''}`}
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
