import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  Download,
  ExternalLink,
  FolderOpen,
  FolderTree,
  HardDrive,
  Loader2,
  Plus,
  ScanSearch,
  Search,
  Sparkles,
  StopCircle,
  X
} from 'lucide-react';
import {
  CASE_BUSINESS_CATEGORY_LABELS,
  type CaseBusinessCategory,
  type LocalScanCounts,
  type LocalScanSummary,
  type ScannedCaseItem
} from '@litigation/shared';
import { api } from '../api';

interface LocalScanModalProps {
  open: boolean;
  defaultRootPath: string;
  onClose: () => void;
  onRegistered: (count: number) => Promise<void>;
  onNotify: (msg: string) => void;
}

const CATEGORY_BADGE_STYLES: Record<CaseBusinessCategory, string> = {
  civil: 'border-sky-200 bg-sky-50 text-sky-800',
  criminal: 'border-rose-200 bg-rose-50 text-rose-800',
  retainer: 'border-emerald-200 bg-emerald-50 text-emerald-800',
  non_litigation: 'border-amber-200 bg-amber-50 text-amber-800'
};

const EMPTY_COUNTS: LocalScanCounts = {
  total: 0,
  civil: 0,
  criminal: 0,
  retainer: 0,
  non_litigation: 0
};

export const LocalScanModal: React.FC<LocalScanModalProps> = ({
  open,
  defaultRootPath,
  onClose,
  onRegistered,
  onNotify
}) => {
  const [rootPath, setRootPath] = useState(defaultRootPath);
  const [maxDepth, setMaxDepth] = useState(5);
  const [scanning, setScanning] = useState(false);
  const [pickingFolder, setPickingFolder] = useState(false);
  const [registering, setRegistering] = useState(false);

  const [statusMessage, setStatusMessage] = useState('');
  const [modelLabel, setModelLabel] = useState('');
  const [inspectedDirs, setInspectedDirs] = useState(0);
  const [llmRounds, setLlmRounds] = useState(0);
  const [errorMessage, setErrorMessage] = useState('');

  const [items, setItems] = useState<ScannedCaseItem[]>([]);
  const [counts, setCounts] = useState<LocalScanCounts>(EMPTY_COUNTS);
  const [summary, setSummary] = useState<LocalScanSummary | null>(null);
  const [selectedIds, setSelectedIds] = useState<Record<string, boolean>>({});
  const [categoryFilter, setCategoryFilter] = useState<'all' | CaseBusinessCategory>('all');
  const [keyword, setKeyword] = useState('');

  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (open && !rootPath && defaultRootPath) {
      setRootPath(defaultRootPath);
    }
  }, [open, defaultRootPath, rootPath]);

  useEffect(() => {
    if (!open && abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
      setScanning(false);
    }
  }, [open]);

  const recomputeCounts = (list: ScannedCaseItem[]): LocalScanCounts => {
    const next: LocalScanCounts = { total: list.length, civil: 0, criminal: 0, retainer: 0, non_litigation: 0 };
    for (const item of list) {
      next[item.category] += 1;
    }
    return next;
  };

  const [browser, setBrowser] = useState<Awaited<ReturnType<typeof api.browseFolders>> | null>(null);
  // 随全盘扫描一并排查的追加文件夹（如与不同律师协作的多个坚果云同步目录）
  const [extraRoots, setExtraRoots] = useState<string[]>([]);

  const handleAddFolder = async () => {
    if (scanning || pickingFolder) return;
    setPickingFolder(true);
    try {
      const picked = await api.pickLocalFolder();
      if (picked.path && !extraRoots.includes(picked.path)) {
        setExtraRoots((prev) => [...prev, picked.path as string]);
        setErrorMessage('');
      }
    } catch {
      // 弹窗不可用时不阻塞：仍可手动在输入框粘贴路径
    } finally {
      setPickingFolder(false);
    }
  };

  const handleRemoveFolder = (target: string) => {
    setExtraRoots((prev) => prev.filter((p) => p !== target));
  };
  const handlePickFolder = async (directory?: string) => {
    setPickingFolder(true);
    try {
      setBrowser(await api.browseFolders(directory));
      setErrorMessage('');
    } catch {
      setErrorMessage('无法读取该目录。请选择其他目录，或粘贴有访问权限的绝对路径。');
    } finally {
      setPickingFolder(false);
    }
  };

  // 点击「选择文件夹」：先弹 macOS 原生访达选目录窗口；
  // 用户取消或系统不支持弹窗时，退回工作台内置目录浏览，保证任何情况下都不必手填路径。
  const handleSelectFolder = async () => {
    if (scanning || pickingFolder) return;
    setPickingFolder(true);
    setErrorMessage('');
    let pickedPath: string | null = null;
    try {
      const picked = await api.pickLocalFolder();
      pickedPath = picked.path;
    } catch {
      pickedPath = null; // 弹窗不可用时静默降级到内置目录浏览
    }
    // 必须先复位转圈状态再处理后续分支，任何提前 return 都不能绕过
    setPickingFolder(false);
    if (pickedPath) {
      setRootPath(pickedPath);
      setBrowser(null);
      return;
    }
    await handlePickFolder();
  };

  const handleStartScan = async (fullDisk = false) => {
    if (scanning) {
      abortRef.current?.abort();
      abortRef.current = null;
      setScanning(false);
      setStatusMessage('已停止本次 AI 扫描（下方保留已识别出的案件）');
      return;
    }

    const target = fullDisk ? '本机全盘' : rootPath.trim() || defaultRootPath;
    if (!fullDisk && !target) {
      setErrorMessage('请先填写或选择需要排查的本地案件总文件夹');
      return;
    }

    const controller = new AbortController();
    abortRef.current = controller;
    setScanning(true);
    setErrorMessage('');
    setSummary(null);
    setItems([]);
    setCounts(EMPTY_COUNTS);
    setSelectedIds({});
    setInspectedDirs(0);
    setLlmRounds(0);
    setStatusMessage(fullDisk ? '正在启动全盘 AI 排查（所有用户目录与外挂磁盘）...' : '正在启动 AI 本地目录盘点...');

    try {
      await api.streamLocalCaseScan(
        { rootPath: fullDisk ? undefined : target, maxDepth, fullDisk, extraRoots: fullDisk ? extraRoots : undefined },
        {
          onStatus: (ev) => {
            if (ev.message) setStatusMessage(ev.message);
            if (ev.modelLabel) setModelLabel(ev.modelLabel);
            if (typeof ev.inspectedDirs === 'number') setInspectedDirs(ev.inspectedDirs);
          },
          onBatchResult: (ev) => {
            setInspectedDirs(ev.inspectedDirs);
            setLlmRounds(ev.llmRounds);
            setItems((prev) => {
              const existing = new Set(prev.map((x) => x.absPath));
              const appended = ev.cases.filter((c) => !existing.has(c.absPath));
              const merged = [...prev, ...appended];
              setCounts(recomputeCounts(merged));
              return merged;
            });
            setSelectedIds((prev) => {
              const next = { ...prev };
              for (const c of ev.cases) {
                if (!c.alreadyRegisteredCaseId && next[c.id] === undefined) {
                  next[c.id] = true;
                }
              }
              return next;
            });
          },
          onDone: (finalSummary) => {
            setSummary(finalSummary);
            setModelLabel(finalSummary.modelLabel);
            setInspectedDirs(finalSummary.inspectedDirCount);
            setLlmRounds(finalSummary.llmRoundCount);
            setItems(finalSummary.cases);
            setCounts(finalSummary.counts);
            setSelectedIds((prev) => {
              const next: Record<string, boolean> = {};
              for (const c of finalSummary.cases) {
                if (!c.alreadyRegisteredCaseId) {
                  next[c.id] = prev[c.id] ?? true;
                }
              }
              return next;
            });
            setStatusMessage(
              `AI 扫描完成：共排查 ${finalSummary.inspectedDirCount} 个目录，识别出 ${finalSummary.counts.total} 个独立案件/项目（耗时 ${(finalSummary.durationMs / 1000).toFixed(1)} 秒）`
            );
          },
          onError: (msg) => {
            setErrorMessage(msg);
            setStatusMessage('');
          }
        },
        controller.signal
      );
    } catch (err) {
      if ((err as Error)?.name !== 'AbortError') {
        const msg = err instanceof Error ? err.message : String(err);
        setErrorMessage(msg);
      }
    } finally {
      abortRef.current = null;
      setScanning(false);
    }
  };

  const handleCategoryChange = (id: string, nextCategory: CaseBusinessCategory) => {
    setItems((prev) => {
      const updated = prev.map((item) => (item.id === id ? { ...item, category: nextCategory } : item));
      setCounts(recomputeCounts(updated));
      return updated;
    });
  };

  const filteredItems = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    return items.filter((item) => {
      if (categoryFilter !== 'all' && item.category !== categoryFilter) return false;
      if (!q) return true;
      return (
        item.caseName.toLowerCase().includes(q) ||
        item.relPath.toLowerCase().includes(q) ||
        (item.parentProject || '').toLowerCase().includes(q) ||
        (item.caseNumber || '').toLowerCase().includes(q) ||
        item.reason.toLowerCase().includes(q)
      );
    });
  }, [items, categoryFilter, keyword]);

  const selectableItems = useMemo(
    () => filteredItems.filter((item) => !item.alreadyRegisteredCaseId),
    [filteredItems]
  );

  const selectedToRegister = useMemo(
    () => items.filter((item) => !item.alreadyRegisteredCaseId && selectedIds[item.id]),
    [items, selectedIds]
  );

  const allFilteredSelected =
    selectableItems.length > 0 && selectableItems.every((item) => Boolean(selectedIds[item.id]));

  const toggleAllFiltered = () => {
    setSelectedIds((prev) => {
      const next = { ...prev };
      const targetVal = !allFilteredSelected;
      for (const item of selectableItems) {
        next[item.id] = targetVal;
      }
      return next;
    });
  };

  const handleRegisterSelected = async () => {
    if (selectedToRegister.length === 0) {
      onNotify('请先勾选尚未登记的案件');
      return;
    }
    setRegistering(true);
    try {
      const res = await api.registerScannedCases(
        selectedToRegister.map((c) => ({
          absPath: c.absPath,
          caseName: c.caseName,
          category: c.category,
          caseNumber: c.caseNumber,
          court: c.court,
          parentProject: c.parentProject,
          reason: c.reason,
          closed: c.closed
        }))
      );
      const registeredMap = new Map(res.results.map((r) => [r.absPath, r.caseId]));
      setItems((prev) =>
        prev.map((item) =>
          registeredMap.has(item.absPath)
            ? { ...item, alreadyRegisteredCaseId: registeredMap.get(item.absPath) || item.alreadyRegisteredCaseId }
            : item
        )
      );
      setSelectedIds((prev) => {
        const next = { ...prev };
        for (const item of selectedToRegister) {
          delete next[item.id];
        }
        return next;
      });
      await onRegistered(res.registeredCount);
      onNotify(`已将 ${res.registeredCount} 个案件登记至工作台（仅建立索引，未改动磁盘原目录）`);
    } catch (err) {
      onNotify(`登记失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setRegistering(false);
    }
  };

  const handleExportReport = () => {
    if (items.length === 0) return;
    const nowText = new Date().toLocaleString('zh-CN');
    const currentCounts = recomputeCounts(items);
    const lines: string[] = [
      '# 本地案件 AI 智能盘点报告',
      '',
      `- **扫描根目录**：\`${summary?.rootPath || rootPath}\``,
      `- **盘点时间**：${nowText}`,
      `- **判定模型**：${modelLabel || '当前配置对话模型'}`,
      `- **已排查目录数**：${inspectedDirs}（AI 推理 ${llmRounds} 轮）`,
      '',
      '## 一、分类数量汇总',
      '',
      '| 业务类别 | 数量 |',
      '| --- | ---: |',
      `| 案件总计 | ${currentCounts.total} |`,
      `| 民事案件 | ${currentCounts.civil} |`,
      `| 刑事案件 | ${currentCounts.criminal} |`,
      `| 常年顾问案件 | ${currentCounts.retainer} |`,
      `| 专项非诉讼法律服务案件 | ${currentCounts.non_litigation} |`,
      '',
      '## 二、案件明细清单',
      ''
    ];

    (['civil', 'criminal', 'retainer', 'non_litigation'] as CaseBusinessCategory[]).forEach((cat) => {
      const group = items.filter((i) => i.category === cat);
      lines.push(`### ${CASE_BUSINESS_CATEGORY_LABELS[cat]}（${group.length}）`, '');
      if (group.length === 0) {
        lines.push('（无）', '');
        return;
      }
      group.forEach((item, idx) => {
        const subTag = item.isIndependentSubproject ? '【独立子项目】' : '';
        const parentTag = item.parentProject ? `｜上级项目：${item.parentProject}` : '';
        lines.push(
          `${idx + 1}. **${item.caseName}** ${subTag}${parentTag}${item.closed ? '【已结案】' : ''}`,
          `   - 相对路径：\`${item.relPath}\`（约 ${item.fileCount} 份文件）`,
          `   - AI 判定依据：${item.reason}（置信度 ${Math.round(item.confidence * 100)}%）`,
          ''
        );
      });
    });

    const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `本地案件AI盘点报告_${new Date().toISOString().slice(0, 10)}.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/45 p-4 backdrop-blur-[1px]">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="AI 一键扫描本地案件"
        className="flex max-h-[90vh] w-full max-w-5xl flex-col overflow-hidden rounded-xl border border-[#dce1e8] bg-white shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[#e5e8ed] px-6 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-[#f9edf0] text-[#a61e3c]">
              <ScanSearch className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-[#17243a]">AI 一键扫描本地案件</h2>
              <p className="text-[11px] text-slate-500">
                由 Qwen / 当前对话模型自主理解目录层级与文档特征，穿透识别独立子项目并区分四大业务类别（全过程严格只读）
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
            aria-label="关闭"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Config Bar */}
        <div className="border-b border-[#e5e8ed] bg-[#fafbfc] px-6 py-3.5">
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="relative min-w-[280px] flex-1">
              <FolderOpen className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                value={rootPath}
                onChange={(e) => setRootPath(e.target.value)}
                disabled={scanning}
                placeholder="输入或选择本地案件总文件夹路径"
                className="field-control h-9 w-full rounded-md border border-[#d6dce5] bg-white pl-9 pr-3 font-mono text-xs text-slate-800"
              />
            </div>
            <button
              type="button"
              onClick={() => void handleSelectFolder()}
              disabled={scanning || pickingFolder}
              className="btn-secondary flex h-9 items-center gap-1.5 px-3 text-xs font-medium cursor-pointer disabled:opacity-50"
            >
              {pickingFolder ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FolderTree className="h-3.5 w-3.5" />}
              选择文件夹
            </button>
            <button
              type="button"
              onClick={() => void handleStartScan(true)}
              disabled={scanning || pickingFolder || !!browser}
              title="自动排查本机所有用户目录与外挂磁盘，无需选择文件夹；系统目录自动跳过"
              className="btn-secondary flex h-9 items-center gap-1.5 px-3 text-xs font-medium cursor-pointer disabled:opacity-50"
            >
              <HardDrive className="h-3.5 w-3.5" />
              全盘扫描
            </button>
            <button
              type="button"
              onClick={() => void handleAddFolder()}
              disabled={scanning || pickingFolder || !!browser}
              title="把与不同律师协作的坚果云同步文件夹等一并加入全盘扫描，可添加多个"
              className="btn-secondary flex h-9 items-center gap-1.5 px-3 text-xs font-medium cursor-pointer disabled:opacity-50"
            >
              {pickingFolder ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
              添加文件夹
            </button>
            {extraRoots.length > 0 && (
              <div className="order-last flex basis-full flex-wrap items-center gap-1.5" aria-label="追加扫描文件夹">
                <span className="text-[11px] text-slate-400">将随全盘扫描一并排查：</span>
                {extraRoots.map((p) => (
                  <span
                    key={p}
                    className="flex max-w-md items-center gap-1 rounded border border-[#dce1e8] bg-white py-0.5 pl-2 pr-1 font-mono text-[11px] text-slate-600"
                    title={p}
                  >
                    <span className="truncate">{p}</span>
                    <button
                      type="button"
                      onClick={() => handleRemoveFolder(p)}
                      disabled={scanning}
                      aria-label={`移除 ${p}`}
                      className="rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 cursor-pointer disabled:opacity-40"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                ))}
              </div>
            )}
            {browser && <section aria-label="本地目录" className="order-last basis-full rounded border bg-white p-3 text-xs">
              <div className="flex items-center gap-3">
                <button disabled={!browser.parent || pickingFolder} onClick={() => void handlePickFolder(browser.parent!)}>上一级</button>
                <span className="flex-1 break-all">{browser.current}</span>
                <button disabled={pickingFolder} onClick={() => { setRootPath(browser.current); setBrowser(null); setErrorMessage(''); }}>选用此目录</button>
                <button onClick={() => setBrowser(null)}>关闭</button>
              </div>
              <div className="mt-2 grid max-h-44 grid-cols-2 gap-1 overflow-auto">
                {browser.folders.map(folder => <button key={folder.path} disabled={pickingFolder} className="truncate rounded p-1 text-left hover:bg-slate-100" onClick={() => void handlePickFolder(folder.path)}>📁 {folder.name}</button>)}
                {!browser.folders.length && <span>当前目录没有可选子目录</span>}
              </div>
            </section>}
            <label className="flex items-center gap-1.5 text-xs text-slate-600">
              <span>最大穿透层级</span>
              <select
                value={maxDepth}
                disabled={scanning}
                onChange={(e) => setMaxDepth(Number(e.target.value))}
                className="h-9 rounded-md border border-[#d6dce5] bg-white px-2 text-xs text-slate-800"
              >
                {[3, 4, 5, 6, 7].map((d) => (
                  <option key={d} value={d}>
                    {d} 层
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              disabled={!!browser || pickingFolder} onClick={() => void handleStartScan(false)}
              className={`flex h-9 items-center gap-1.5 rounded-md px-4 text-xs font-medium text-white cursor-pointer ${
                scanning ? 'bg-slate-700 hover:bg-slate-800' : 'brand-primary'
              }`}
            >
              {scanning ? (
                <>
                  <StopCircle className="h-4 w-4" />
                  停止扫描
                </>
              ) : (
                <>
                  <Sparkles className="h-4 w-4" />
                  一键 AI 扫描
                </>
              )}
            </button>
          </div>

          {(statusMessage || errorMessage) && (
            <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
              {errorMessage ? (
                <span className="text-[#a61e3c] font-medium">{errorMessage}</span>
              ) : (
                <span className="flex items-center gap-1.5 text-slate-600">
                  {scanning && <Loader2 className="h-3.5 w-3.5 animate-spin text-[#a61e3c]" />}
                  {statusMessage}
                </span>
              )}
              {(modelLabel || inspectedDirs > 0) && (
                <span className="font-mono text-[11px] text-slate-400">
                  {modelLabel ? `${modelLabel} · ` : ''}已排查 {inspectedDirs} 目录 · AI 推理 {llmRounds} 轮
                  {summary?.truncated ? '（已达上限，结果可能未全展开）' : ''}
                </span>
              )}
            </div>
          )}
        </div>

        {/* Summary Cards */}
        <div className="grid grid-cols-2 gap-2.5 border-b border-[#e5e8ed] px-6 py-3 sm:grid-cols-5">
          {(
            [
              { key: 'all', label: '识别总计', count: counts.total, accent: 'text-[#17243a]' },
              { key: 'civil', label: '民事案件', count: counts.civil, accent: 'text-sky-700' },
              { key: 'criminal', label: '刑事案件', count: counts.criminal, accent: 'text-rose-700' },
              { key: 'retainer', label: '常年顾问案件', count: counts.retainer, accent: 'text-emerald-700' },
              { key: 'non_litigation', label: '专项非诉讼服务', count: counts.non_litigation, accent: 'text-amber-700' }
            ] as const
          ).map((card) => {
            const active = categoryFilter === card.key;
            return (
              <button
                key={card.key}
                type="button"
                onClick={() => setCategoryFilter(card.key)}
                className={`rounded-lg border px-3 py-2 text-left transition-colors cursor-pointer ${
                  active
                    ? 'border-[#a61e3c] bg-[#fdf4f6]'
                    : 'border-[#e3e6eb] bg-white hover:border-slate-300'
                }`}
              >
                <div className="text-[11px] text-slate-500">{card.label}</div>
                <div className={`mt-0.5 text-lg font-semibold ${card.accent}`}>{card.count}</div>
              </button>
            );
          })}
        </div>

        {/* Filter Bar */}
        {items.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#edf0f3] px-6 py-2.5 text-xs">
            <div className="flex items-center gap-3">
              <label className="flex items-center gap-1.5 cursor-pointer text-slate-600">
                <input
                  type="checkbox"
                  checked={allFilteredSelected}
                  onChange={toggleAllFiltered}
                  disabled={selectableItems.length === 0}
                  className="rounded border-slate-300 text-[#a61e3c] focus:ring-[#a61e3c]"
                />
                <span>全选当前可登记项（{selectableItems.length}）</span>
              </label>
            </div>
            <div className="relative w-64">
              <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                value={keyword}
                onChange={(e) => setKeyword(e.target.value)}
                placeholder="筛选案名、父项目或 AI 依据"
                className="field-control h-8 w-full rounded-md border border-[#dce1e8] bg-white pl-8 pr-2.5 text-xs text-slate-800"
              />
            </div>
          </div>
        )}

        {/* Result List */}
        <div className="min-h-[260px] flex-1 overflow-y-auto px-6 py-3 thin-scroll">
          {filteredItems.length === 0 ? (
            <div className="flex h-full min-h-[220px] flex-col items-center justify-center text-center text-slate-400">
              <ScanSearch className="h-8 w-8 text-slate-300" />
              <p className="mt-2.5 text-xs text-slate-500">
                {scanning
                  ? 'AI 正在分层理解目录结构与文档特征，识别出的案件会实时显示在这里...'
                  : items.length === 0
                  ? '选择本地总文件夹（或直接点击「全盘扫描」）后点击「一键 AI 扫描」，系统将智能穿透子目录并区分四大业务类别。'
                  : '当前筛选条件下暂无案件记录。'}
              </p>
            </div>
          ) : (
            <div className="divide-y divide-[#edf0f3]">
              {filteredItems.map((item) => {
                const registered = Boolean(item.alreadyRegisteredCaseId);
                return (
                  <div key={item.id} className="flex items-start gap-3 py-3">
                    <input
                      type="checkbox"
                      checked={!registered && Boolean(selectedIds[item.id])}
                      disabled={registered}
                      onChange={(e) =>
                        setSelectedIds((prev) => ({ ...prev, [item.id]: e.target.checked }))
                      }
                      className="mt-1 rounded border-slate-300 text-[#a61e3c] focus:ring-[#a61e3c] disabled:opacity-40"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[13px] font-medium text-[#17243a]">{item.caseName}</span>
                        {item.isIndependentSubproject && (
                          <span className="rounded border border-indigo-200 bg-indigo-50 px-1.5 py-0.5 text-[10px] font-medium text-indigo-700">
                            独立子项目
                          </span>
                        )}
                        {item.inspectedContent && (
                          <span className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[10px] text-slate-600">
                            已抽样读文
                          </span>
                        )}
                        {item.closed && (
                          <span className="rounded border border-slate-300 bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600">
                            已结案
                          </span>
                        )}
                        {registered && (
                          <span className="inline-flex items-center gap-1 rounded border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[10px] text-emerald-700">
                            <CheckCircle2 className="h-3 w-3" />
                            已在工作台
                          </span>
                        )}
                      </div>

                      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-500">
                        <span className="font-mono text-slate-600" title={item.absPath}>
                          {item.relPath}
                        </span>
                        {item.parentProject && (
                          <span>归属上级：{item.parentProject}</span>
                        )}
                        <span>约 {item.fileCount} 份文件</span>
                        {item.caseNumber && <span className="font-mono">{item.caseNumber}</span>}
                      </div>

                      <div className="mt-1 text-[11px] text-slate-600">
                        <span className="text-slate-400">AI 判断：</span>
                        {item.reason}
                        <span className="ml-1.5 font-mono text-[10px] text-slate-400">
                          ({Math.round(item.confidence * 100)}%)
                        </span>
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-2">
                      <select
                        value={item.category}
                        onChange={(e) => handleCategoryChange(item.id, e.target.value as CaseBusinessCategory)}
                        aria-label={`修改 ${item.caseName} 业务类别`}
                        className={`h-7 rounded border px-2 text-[11px] font-medium ${CATEGORY_BADGE_STYLES[item.category]}`}
                      >
                        {(Object.keys(CASE_BUSINESS_CATEGORY_LABELS) as CaseBusinessCategory[]).map((cat) => (
                          <option key={cat} value={cat}>
                            {CASE_BUSINESS_CATEGORY_LABELS[cat]}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        onClick={() =>
                          api.revealLocalPath(item.absPath).catch((err) =>
                            onNotify(`打开目录失败：${err instanceof Error ? err.message : String(err)}`)
                          )
                        }
                        title="在访达中打开"
                        className="rounded p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#e5e8ed] bg-[#fafbfc] px-6 py-3.5">
          <span className="text-[11px] text-slate-500">
            登记仅在本地工作台建立案件索引并绑定原目录，不会创建、移动或重命名您的原有磁盘文件。
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleExportReport}
              disabled={items.length === 0}
              className="btn-secondary flex h-9 items-center gap-1.5 px-3 text-xs font-medium cursor-pointer disabled:opacity-45"
            >
              <Download className="h-3.5 w-3.5" />
              导出盘点报告 (.md)
            </button>
            <button
              type="button"
              onClick={handleRegisterSelected}
              disabled={registering || selectedToRegister.length === 0}
              className="brand-primary flex h-9 items-center gap-1.5 px-4 text-xs font-medium text-white cursor-pointer disabled:opacity-45"
            >
              {registering ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
              将勾选的 {selectedToRegister.length} 个案件登记到工作台
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
