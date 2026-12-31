import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useModalDialog } from '../useModalDialog';
import {
  CheckCircle2,
  Cloud,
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
  type ExcludedSyncRootInfo,
  type IncrementalScanConfig,
  type IncrementalScanStatus,
  type ScannedCaseItem
} from '@litigation/shared';
import { api } from '../api';
import { businessDateOf } from '../scheduleProjection';
import { syncRootExclusionApi } from '../syncRootExclusionApi';
import { FolderPickerDialog } from './FolderPickerDialog';

interface LocalScanModalProps {
  open: boolean;
  defaultRootPath: string;
  onClose: () => void;
  onRegistered: (count: number) => Promise<void>;
  onCasesChanged?: () => Promise<void> | void;
  onNotify: (msg: string) => void;
  initialMode?: 'manual' | 'incremental';
}

const CATEGORY_BADGE_STYLES: Record<CaseBusinessCategory, string> = {
  civil: 'border-sky-200 bg-sky-50 text-sky-800',
  criminal: 'border-rose-200 bg-rose-50 text-rose-800',
  retainer: 'border-emerald-200 bg-emerald-50 text-emerald-800',
  non_litigation: 'border-amber-200 bg-amber-50 text-amber-800',
  bankruptcy: 'border-violet-200 bg-violet-50 text-violet-800'
};

const EMPTY_COUNTS: LocalScanCounts = {
  total: 0,
  civil: 0,
  criminal: 0,
  retainer: 0,
  non_litigation: 0,
  bankruptcy: 0
};

export function scanRegistrationBlockReason(input: { registrationBlocked: boolean; selectedCount: number }): string {
  if (input.registrationBlocked) {
    return '扫描结果不完整或已停止，不能直接登记；请重新扫描，或改用「添加案件 → 勾选文件夹直接登记」跳过 AI';
  }
  if (!input.selectedCount) return '请先勾选尚未登记的案件';
  return '';
}

function isPathWithin(rootPath: string, candidate: string): boolean {
  const root = rootPath.replace(/\\/g, '/').replace(/\/+$/, '');
  const target = candidate.replace(/\\/g, '/').replace(/\/+$/, '');
  return target === root || target.startsWith(`${root}/`);
}

export const LocalScanModal: React.FC<LocalScanModalProps> = ({
  open,
  defaultRootPath,
  onClose,
  onRegistered,
  onCasesChanged,
  onNotify,
  initialMode = 'manual'
}) => {
  const [rootPath, setRootPath] = useState(defaultRootPath);
  const [maxDepth, setMaxDepth] = useState(5);
  const [scanning, setScanning] = useState(false);
  const [candidateAction, setCandidateAction] = useState<'register' | 'ignore' | null>(null);
  const dialogRef = useModalDialog<HTMLDivElement>(open, onClose, { busy: Boolean(candidateAction) });
  const [registrationFeedback, setRegistrationFeedback] = useState('');
  const [registrationErrors, setRegistrationErrors] = useState<Record<string, string>>({});
  const [boardRefreshed, setBoardRefreshed] = useState(false);
  const [registrationBlocked, setRegistrationBlocked] = useState(false);

  const [statusMessage, setStatusMessage] = useState('');
  const [modelLabel, setModelLabel] = useState('');
  const [inspectedDirs, setInspectedDirs] = useState(0);
  const [llmRounds, setLlmRounds] = useState(0);
  const [errorMessage, setErrorMessage] = useState('');

  const [items, setItems] = useState<ScannedCaseItem[]>([]);
  const [summary, setSummary] = useState<LocalScanSummary | null>(null);
  const [selectedIds, setSelectedIds] = useState<Record<string, boolean>>({});
  const [categoryOverrides, setCategoryOverrides] = useState<Partial<Record<string, CaseBusinessCategory>>>({});
  const [categoryFilter, setCategoryFilter] = useState<'all' | CaseBusinessCategory>('all');
  const [keyword, setKeyword] = useState('');

  const abortRef = useRef<AbortController | null>(null);
  const sessionRef = useRef(0);
  const incrementalResultsRef = useRef(initialMode === 'incremental');
  const loadedCandidatesRef = useRef(false);
  const loadedConfigRef = useRef(false);
  const candidateActionRef = useRef(false);
  const [scanStatus, setScanStatus] = useState<IncrementalScanStatus | null>(null);
  const [scanConfig, setScanConfig] = useState<IncrementalScanConfig>({ enabled: false, roots: [], intervalMinutes: 5, maxDepth: 3, maxDirsPerRun: 100 });
  const [savingScanConfig, setSavingScanConfig] = useState(false);
  const [discoveringRoots, setDiscoveringRoots] = useState(false);
  const [excludedRoots, setExcludedRoots] = useState<ExcludedSyncRootInfo[]>([]);
  const [excludingRoot, setExcludingRoot] = useState<string | null>(null);
  const [confirmingRoot, setConfirmingRoot] = useState<string | null>(null);

  const refreshIncremental = async (session = sessionRef.current) => {
    try {
      const status = await api.getIncrementalScanStatus();
      if (session !== sessionRef.current) return;
      setScanStatus(status);
      if (!loadedConfigRef.current) {
        loadedConfigRef.current = true;
        setScanConfig(status.config);
      }
      if (incrementalResultsRef.current && !candidateActionRef.current) {
        const result = await api.listIncrementalScanCandidates();
        if (session !== sessionRef.current) return;
        setItems(result.items);
        if (!loadedCandidatesRef.current) {
          loadedCandidatesRef.current = true;
          setSelectedIds(Object.fromEntries(result.items.map(item => [item.id, !item.alreadyRegisteredCaseId])));
        }
        setStatusMessage(result.items.length ? `发现 ${result.items.length} 个待确认案件，请核对分类后确认纳入看板` : '当前没有待确认的新增案件');
      }
    } catch (err) {
      if (session === sessionRef.current) setErrorMessage(err instanceof Error ? err.message : String(err));
    }
  };

  useEffect(() => {
    if (open && !rootPath && defaultRootPath) {
      setRootPath(defaultRootPath);
    }
  }, [open, defaultRootPath, rootPath]);

  useEffect(() => {
    if (!open) return;
    const session = ++sessionRef.current;
    incrementalResultsRef.current = initialMode === 'incremental';
    loadedCandidatesRef.current = false;
    loadedConfigRef.current = false;
    candidateActionRef.current = false;
    setItems([]); setSummary(null); setSelectedIds({}); setCategoryOverrides({});
    setCategoryFilter('all'); setKeyword(''); setErrorMessage(''); setStatusMessage('');
    setRegistrationBlocked(false);
    setExcludedRoots([]);
    setConfirmingRoot(null);
    void syncRootExclusionApi.list()
      .then((result) => { if (session === sessionRef.current) setExcludedRoots(result.items); })
      .catch(() => { /* 排除清单不可读时不阻断扫描 */ });
    void refreshIncremental(session);
    const poll = initialMode === 'incremental' ? window.setInterval(() => void refreshIncremental(), 3000) : undefined;
    return () => {
      window.clearInterval(poll);
      abortRef.current?.abort();
      abortRef.current = null;
      sessionRef.current += 1;
    };
  }, [open, initialMode]);

  const recomputeCounts = (list: ScannedCaseItem[]): LocalScanCounts => {
    const next: LocalScanCounts = { total: list.length, civil: 0, criminal: 0, retainer: 0, non_litigation: 0, bankruptcy: 0 };
    for (const item of list) {
      next[item.category] += 1;
    }
    return next;
  };

  // 内置目录选择窗口：single=选一个作为扫描根目录，multi=勾选多个追加到全盘扫描
  const [pickerMode, setPickerMode] = useState<'single' | 'multi' | 'monitor' | null>(null);
  // 随全盘扫描一并排查的追加文件夹（如与不同律师协作的多个坚果云同步目录）
  const [extraRoots, setExtraRoots] = useState<string[]>([]);

  const handleRemoveFolder = (target: string) => {
    setExtraRoots((prev) => prev.filter((p) => p !== target));
  };

  const handlePickerConfirm = (paths: string[]) => {
    if (pickerMode === 'single') {
      if (paths[0]) {
        setRootPath(paths[0]);
        setErrorMessage('');
      }
    } else if (pickerMode === 'monitor') {
      const accepted = paths.filter(
        (path) => !excludedRoots.some((item) => isPathWithin(item.path, path))
      );
      if (accepted.length < paths.length) {
        onNotify('已跳过排除清单中的同步文件夹；请先在已排除区块恢复显示');
      }
      setScanConfig(previous => ({ ...previous, roots: Array.from(new Set([...previous.roots, ...accepted])) }));
      setErrorMessage('');
    } else {
      setExtraRoots((prev) => Array.from(new Set([...prev, ...paths])));
      setErrorMessage('');
    }
    setPickerMode(null);
  };

  const handleStartScan = async (fullDisk = false, rootsOverride?: string[]) => {
    if (candidateActionRef.current) return;
    if (scanning) {
      abortRef.current?.abort();
      abortRef.current = null;
      setScanning(false);
      setRegistrationBlocked(true);
      setStatusMessage('已停止本次 AI 扫描：结果不完整，仅保留供核对，禁止直接登记');
      return;
    }

    const providedRoots = (rootsOverride || []).map((item) => item.trim()).filter(Boolean);
    const effectiveFullDisk = fullDisk && providedRoots.length === 0;
    const target = effectiveFullDisk ? '本机全盘' : providedRoots[0] || rootPath.trim() || defaultRootPath;
    if (!effectiveFullDisk && !target) {
      setErrorMessage('请先填写或选择需要排查的本地案件总文件夹');
      return;
    }

    const controller = new AbortController();
    const session = ++sessionRef.current;
    incrementalResultsRef.current = false;
    abortRef.current = controller;
    setScanning(true);
    setRegistrationBlocked(true);
    setErrorMessage('');
    setSummary(null);
    setItems([]);
    setSelectedIds({});
    setCategoryOverrides({});
    setRegistrationFeedback('');
    setRegistrationErrors({});
    setBoardRefreshed(false);
    setCategoryFilter('all');
    setKeyword('');
    setInspectedDirs(0);
    setLlmRounds(0);
    setStatusMessage(
      effectiveFullDisk
        ? '正在启动全盘 AI 排查（所有用户目录与外挂磁盘）...'
        : providedRoots.length > 1
          ? `正在启动 ${providedRoots.length} 个坚果云同步目录的 AI 排查...`
          : '正在启动 AI 本地目录盘点...'
    );

    try {
      await api.streamLocalCaseScan(
        {
          rootPath: effectiveFullDisk ? undefined : target,
          maxDepth,
          fullDisk: effectiveFullDisk,
          extraRoots: providedRoots.length ? providedRoots.slice(1) : (effectiveFullDisk ? extraRoots : undefined)
        },
        {
          onStatus: (ev) => {
            if (session !== sessionRef.current) return;
            if (ev.message) setStatusMessage(ev.message);
            if (ev.modelLabel) setModelLabel(ev.modelLabel);
            if (typeof ev.inspectedDirs === 'number') setInspectedDirs(ev.inspectedDirs);
          },
          onBatchResult: (ev) => {
            if (session !== sessionRef.current) return;
            setInspectedDirs(ev.inspectedDirs);
            setLlmRounds(ev.llmRounds);
            setItems((prev) => {
              const existing = new Set(prev.map((x) => x.absPath));
              const appended = ev.cases.filter((c) => !existing.has(c.absPath));
              return [...prev, ...appended];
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
            if (session !== sessionRef.current) return;
            setSummary(finalSummary);
            setRegistrationBlocked(false);
            setModelLabel(finalSummary.modelLabel);
            setInspectedDirs(finalSummary.inspectedDirCount);
            setLlmRounds(finalSummary.llmRoundCount);
            setItems(finalSummary.cases);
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
              `AI 扫描完成：共排查 ${finalSummary.inspectedDirCount} 个目录，识别出 ${finalSummary.counts.total} 个独立案件/项目` +
              `${finalSummary.skippedContractReviewCount ? `；已跳过 ${finalSummary.skippedContractReviewCount} 个合同审查/修改子项` : ''}` +
              `（耗时 ${(finalSummary.durationMs / 1000).toFixed(1)} 秒）`
            );
          },
          onError: (msg) => {
            if (session !== sessionRef.current) return;
            setRegistrationBlocked(true);
            setErrorMessage(msg);
            setStatusMessage('');
          }
        },
        controller.signal
      );
    } catch (err) {
      if (session !== sessionRef.current) return;
      if ((err as Error)?.name !== 'AbortError') {
        const msg = err instanceof Error ? err.message : String(err);
        setRegistrationBlocked(true);
        setErrorMessage(msg);
      }
    } finally {
      if (session === sessionRef.current) {
        abortRef.current = null;
        setScanning(false);
      }
    }
  };

  const saveIncrementalConfig = async (checkNow = false) => {
    setSavingScanConfig(true);
    try {
      const visibleRoots = scanConfig.roots.filter(
        (root) => !excludedRoots.some((item) => isPathWithin(item.path, root))
      );
      const status = await api.updateIncrementalScanConfig({ ...scanConfig, roots: visibleRoots });
      setScanStatus(status);
      setScanConfig(status.config);
      if (checkNow && status.config.enabled) {
        const runningStatus = await api.checkIncrementalScan();
        setScanStatus(runningStatus);
        onNotify('已开始检查；首次会建立目录基线，随后自动发现新增案件');
      } else {
        onNotify(status.config.enabled ? `已开启自动检查，每 ${status.config.intervalMinutes} 分钟检查一次` : '已关闭自动检查');
      }
    } catch (err) { onNotify(`扫描设置保存失败：${err instanceof Error ? err.message : String(err)}`); }
    finally { setSavingScanConfig(false); }
  };

  const setSyncRootExcluded = async (rootPath: string, rootName: string, excluded: boolean) => {
    setExcludingRoot(rootPath);
    try {
      const result = await syncRootExclusionApi.setExcluded(rootPath, excluded);
      setScanStatus(result);
      setScanConfig(result.config);
      setExcludedRoots(result.excludedRoots);
      setConfirmingRoot(null);
      await onCasesChanged?.();
      onNotify(excluded
        ? `已排除「${rootName}」，隐藏其下 ${result.affectedCases} 个已登记案件`
        : `已恢复「${rootName}」，其下案件重新显示`);
    } catch (err) {
      onNotify(`${excluded ? '排除' : '恢复'}同步文件夹失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setExcludingRoot(null);
    }
  };

  const applyNutstoreRootsOnly = async () => {
    setDiscoveringRoots(true);
    try {
      const result = await api.applyNutstoreRoots();
      setScanStatus(result);
      setScanConfig(result.config);
      const available = result.discovery.roots.filter((root) => root.available);
      setStatusMessage(
        `已识别 ${available.length} 个可用坚果云/本机目录，新增 ${result.added} 个监控根；` +
        '可勾选自动检查或点“立即检查”'
      );
      setErrorMessage(result.discovery.warnings.join('；'));
      onNotify(`已识别并加入 ${result.added} 个坚果云同步目录`);
    } catch (err) {
      setErrorMessage(`识别坚果云目录失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setDiscoveringRoots(false);
    }
  };

  const scanAllNutstoreRoots = async () => {
    setDiscoveringRoots(true);
    try {
      const result = await api.applyNutstoreRoots();
      setScanStatus(result);
      setScanConfig(result.config);
      const roots = result.discovery.roots
        .filter((root) => root.available)
        .map((root) => root.path)
        .filter((path) => !excludedRoots.some((item) => isPathWithin(item.path, path)));
      if (!roots.length) {
        setErrorMessage('未发现可用的坚果云同步目录，请确认坚果云客户端已登录并完成同步');
        return;
      }
      if (!window.confirm(
        `将用 AI 扫描 ${roots.length} 个坚果云同步目录（含本机案卷根），可能耗时较长并产生模型调用。\n` +
        '扫描只读，识别结果仍需你勾选后登记。继续？'
      )) return;
      setExtraRoots(roots);
      setErrorMessage('');
      await handleStartScan(false, roots);
    } catch (err) {
      setErrorMessage(`坚果云一键扫描失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setDiscoveringRoots(false);
    }
  };

  const ignoreSelected = async () => {
    if (candidateActionRef.current || !incrementalResultsRef.current || !selectedToRegister.length) return;
    candidateActionRef.current = true;
    setCandidateAction('ignore');
    const session = ++sessionRef.current;
    try {
      const status = await api.ignoreIncrementalScanCandidates(selectedToRegister.map(item => item.id));
      setScanStatus(status);
      const ignored = new Set(selectedToRegister.map(item => item.id));
      setItems(prev => prev.filter(item => !ignored.has(item.id)));
      setSelectedIds(prev => Object.fromEntries(Object.entries(prev).filter(([id]) => !ignored.has(id))));
      onNotify('已忽略勾选的候选；目录再次变化时会重新提醒');
    } catch (err) { onNotify(`忽略失败：${err instanceof Error ? err.message : String(err)}`); }
    finally {
      candidateActionRef.current = false;
      setCandidateAction(null);
      await refreshIncremental(session);
    }
  };

  const reviewItems = useMemo(() => items.map(item => {
    const category = categoryOverrides[item.id];
    return category ? { ...item, category } : item;
  }), [items, categoryOverrides]);
  const counts = useMemo(() => recomputeCounts(reviewItems), [reviewItems]);

  const filteredItems = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    return reviewItems.filter((item) => {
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
  }, [reviewItems, categoryFilter, keyword]);

  const selectableItems = useMemo(
    () => filteredItems.filter((item) => !item.alreadyRegisteredCaseId),
    [filteredItems]
  );

  const selectedToRegister = useMemo(
    () => reviewItems.filter((item) => !item.alreadyRegisteredCaseId && selectedIds[item.id]),
    [reviewItems, selectedIds]
  );
  const hiddenSelectedCount = selectedToRegister.length - selectableItems.filter(item => selectedIds[item.id]).length;
  const blockReason = scanRegistrationBlockReason({ registrationBlocked, selectedCount: selectedToRegister.length });

  const visibleScanRoots = scanConfig.roots.filter(
    (root) => !excludedRoots.some((item) => isPathWithin(item.path, root))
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
    if (candidateActionRef.current || scanning || blockReason) return;
    candidateActionRef.current = true;
    setCandidateAction('register');
    setRegistrationFeedback('');
    setRegistrationErrors({});
    setBoardRefreshed(false);
    const session = ++sessionRef.current;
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
      if (session !== sessionRef.current) return;
      const registeredMap = new Map<string, string>();
      const errors: Record<string, string> = {};
      res.results.forEach((result, index) => {
        const item = selectedToRegister[index];
        if (result.caseId) registeredMap.set(item.id, result.caseId);
        else errors[item.id] = result.error || '登记失败';
      });
      setRegistrationErrors(errors);
      setItems((prev) =>
        prev.map(item => ({ ...item, alreadyRegisteredCaseId: registeredMap.get(item.id) ?? item.alreadyRegisteredCaseId }))
      );
      setSelectedIds((prev) => {
        const next = { ...prev };
        for (const id of registeredMap.keys()) delete next[id];
        return next;
      });
      const feedback = [
        res.registeredCount ? `已纳入看板 ${res.registeredCount} 个案件` : '',
        res.skippedCount ? `${res.skippedCount} 个案件已在看板` : '',
        res.failedCount ? `${res.failedCount} 个登记失败，请查看对应案件并重试` : '',
        res.warning
      ].filter(Boolean);
      if (registeredMap.size) {
        try {
          await onRegistered(res.registeredCount);
          setBoardRefreshed(true);
        } catch {
          feedback.push('看板刷新失败，请重新加载页面');
        }
      }
      setRegistrationFeedback(feedback.join('；'));
    } catch (err) {
      if (session !== sessionRef.current) return;
      setRegistrationFeedback(`登记请求失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      if (session === sessionRef.current) {
        candidateActionRef.current = false;
        setCandidateAction(null);
        if (incrementalResultsRef.current) void refreshIncremental(session);
      }
    }
  };

  const handleExportReport = () => {
    if (reviewItems.length === 0) return;
    const nowText = new Date().toLocaleString('zh-CN');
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
      `| 案件总计 | ${counts.total} |`,
      `| 民事案件 | ${counts.civil} |`,
      `| 刑事案件 | ${counts.criminal} |`,
      `| 常年顾问案件 | ${counts.retainer} |`,
      `| 专项非诉讼法律服务案件 | ${counts.non_litigation} |`,
      `| 破产案件 | ${counts.bankruptcy} |`,
      '',
      '## 二、案件明细清单',
      ''
    ];

    (['civil', 'criminal', 'retainer', 'non_litigation', 'bankruptcy'] as CaseBusinessCategory[]).forEach((cat) => {
      const group = reviewItems.filter((i) => i.category === cat);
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
    a.download = `本地案件AI盘点报告_${businessDateOf(new Date().toISOString()) || new Date().toISOString().slice(0, 10)}.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  if (!open) return null;

  return (
    <div className="modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4">
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="local-scan-heading"
        className="flex max-h-[90vh] w-full max-w-5xl flex-col overflow-hidden rounded-xl border border-[#dce1e8] bg-white shadow-2xl outline-none"
      >
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between border-b border-[#e5e8ed] px-6 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-[#f9edf0] text-[#a61e3c]">
              <ScanSearch className="h-5 w-5" />
            </div>
            <div>
              <h2 id="local-scan-heading" className="text-base font-semibold text-[#17243a]">{initialMode === 'incremental' ? '新增案件检查' : 'AI 一键扫描本地案件'}</h2>
              <p className="text-[11px] text-slate-500">
                {initialMode === 'incremental' ? '核对候选案件与业务类别，确认后纳入看板。' : 'AI 只读扫描目录，识别案件和业务类别。'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={Boolean(candidateAction)}
            className="rounded-md p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
            aria-label="关闭"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto thin-scroll">
          <details open={initialMode === 'manual'}>
            {initialMode === 'incremental' && (
              <summary className="cursor-pointer border-b border-[#e5e8ed] bg-slate-50 px-6 py-2.5 text-xs text-slate-700">
                检查设置与手动扫描
              </summary>
            )}
            {/* Incremental monitoring: persisted, opt-in, and never registers cases automatically. */}
            <div className="border-b border-[#e5e8ed] bg-white px-6 py-3.5">
              <div className="flex flex-wrap items-center gap-2.5 text-xs">
                <label className="flex items-center gap-2 font-medium text-slate-700">
                  <input type="checkbox" checked={scanConfig.enabled} onChange={event => setScanConfig({ ...scanConfig, enabled: event.target.checked })} className="rounded border-slate-300 text-[#a61e3c]" />
                  自动检查指定目录的新增案件
                </label>
                <span className="text-[11px] text-slate-400">默认关闭；只读检查，发现候选后仍需人工勾选登记</span>
                <div className="ml-auto flex items-center gap-2">
                  <select aria-label="自动检查间隔" value={scanConfig.intervalMinutes} onChange={event => setScanConfig({ ...scanConfig, intervalMinutes: Number(event.target.value) })} className="h-8 rounded border border-slate-200 bg-white px-2 text-xs">
                    {[1, 5, 15, 30, 60].map(minutes => <option key={minutes} value={minutes}>每 {minutes} 分钟</option>)}
                  </select>
                  <button type="button" disabled={savingScanConfig} onClick={() => void saveIncrementalConfig(false)} className="btn-secondary h-8 px-3 text-xs cursor-pointer disabled:opacity-50">保存设置</button>
                  <button type="button" disabled={savingScanConfig || !scanConfig.enabled || !visibleScanRoots.length} onClick={() => void saveIncrementalConfig(true)} className="brand-primary h-8 px-3 text-xs text-white cursor-pointer disabled:opacity-45">立即检查</button>
                </div>
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                <button type="button" onClick={() => setPickerMode('monitor')} className="btn-secondary h-7 px-2.5 text-[11px] cursor-pointer"><Plus className="mr-1 inline h-3 w-3" />添加监控目录</button>
                <button
                  type="button"
                  onClick={() => void applyNutstoreRootsOnly()}
                  disabled={discoveringRoots}
                  title="读取坚果云客户端的同步范围，自动加入所有同步文件夹；非坚果云律师的本机案卷根目录也会加入"
                  className="btn-secondary h-7 px-2.5 text-[11px] cursor-pointer disabled:opacity-50"
                >
                  {discoveringRoots ? <Loader2 className="mr-1 inline h-3 w-3 animate-spin" /> : <Cloud className="mr-1 inline h-3 w-3" />}
                  识别坚果云目录
                </button>
                {visibleScanRoots.length === 0 && <span className="text-[11px] text-slate-400">尚未设置监控目录</span>}
                {visibleScanRoots.map(root => (
                  <span key={root} className="flex max-w-sm items-center gap-1 rounded border border-slate-200 bg-slate-50 py-0.5 pl-2 pr-1 font-mono text-[10px] text-slate-600" title={root}>
                    <span className="truncate">{root}</span>
                    <button
                      type="button"
                      aria-label={`排除同步文件夹 ${root}`}
                      title="排除此同步文件夹，并隐藏其下全部已登记案件"
                      disabled={excludingRoot === root}
                      onClick={() => setConfirmingRoot(root)}
                      className="rounded p-0.5 text-slate-400 hover:bg-slate-100 cursor-pointer disabled:opacity-40"
                    >
                      {excludingRoot === root ? <Loader2 className="h-3 w-3 animate-spin" /> : <X className="h-3 w-3" />}
                    </button>
                  </span>
                ))}
                {confirmingRoot && (
                  <div className="order-last flex basis-full flex-wrap items-center gap-2 rounded border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-[11px] text-rose-900">
                    <span className="min-w-0 flex-1">
                      排除「{confirmingRoot.split('/').filter(Boolean).slice(-1)[0] || confirmingRoot}」？该文件夹及其子文件夹下已登记的案件将从看板隐藏，登记保留、可恢复。
                    </span>
                    <button
                      type="button"
                      disabled={excludingRoot === confirmingRoot}
                      onClick={() => void setSyncRootExcluded(confirmingRoot, confirmingRoot.split('/').filter(Boolean).slice(-1)[0] || confirmingRoot, true)}
                      className="shrink-0 rounded bg-rose-700 px-2.5 py-1 text-[10px] font-medium text-white hover:bg-rose-800 cursor-pointer disabled:opacity-50"
                    >
                      {excludingRoot === confirmingRoot ? '排除中…' : '确认排除'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmingRoot(null)}
                      className="shrink-0 rounded border border-rose-200 bg-white px-2.5 py-1 text-[10px] text-rose-800 hover:bg-rose-100 cursor-pointer"
                    >
                      取消
                    </button>
                  </div>
                )}
              </div>
              {excludedRoots.length > 0 && (
                <div className="mt-2 rounded-md border border-amber-200 bg-amber-50 px-2.5 py-2 text-[11px] text-amber-900">
                  <div className="font-medium">
                    已排除的同步文件夹（共隐藏 {excludedRoots.reduce((sum, item) => sum + item.caseCount, 0)} 个案件，登记保留）
                  </div>
                  <div className="mt-1 space-y-1">
                    {excludedRoots.map((item) => (
                      <div key={item.path} className="flex items-center gap-2" title={item.path}>
                        <span className="min-w-0 flex-1 truncate font-mono text-[10px]">{item.path}</span>
                        <span className="shrink-0 text-[10px] text-amber-700">隐藏 {item.caseCount} 个</span>
                        <button
                          type="button"
                          disabled={excludingRoot === item.path}
                          onClick={() => void setSyncRootExcluded(item.path, item.path.split('/').filter(Boolean).slice(-1)[0] || item.path, false)}
                          className="shrink-0 rounded border border-amber-300 bg-white px-2 py-0.5 text-[10px] font-medium text-amber-800 hover:bg-amber-100 cursor-pointer disabled:opacity-50"
                        >
                          {excludingRoot === item.path ? '恢复中…' : '恢复显示'}
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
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
                  onClick={() => setPickerMode('single')}
                  disabled={scanning}
                  title="在工作台内浏览并选择扫描根目录，无需等待系统弹窗"
                  className="btn-secondary flex h-9 items-center gap-1.5 px-3 text-xs font-medium cursor-pointer disabled:opacity-50"
                >
                  <FolderTree className="h-3.5 w-3.5" />
                  选择文件夹
                </button>
                <button
                  type="button"
                  onClick={() => void handleStartScan(true)}
                  disabled={scanning}
                  title="自动排查本机所有用户目录与外挂磁盘，无需选择文件夹；系统目录自动跳过"
                  className="btn-secondary flex h-9 items-center gap-1.5 px-3 text-xs font-medium cursor-pointer disabled:opacity-50"
                >
                  <HardDrive className="h-3.5 w-3.5" />
                  全盘扫描
                </button>
                <button
                  type="button"
                  onClick={() => void scanAllNutstoreRoots()}
                  disabled={scanning || discoveringRoots}
                  title="自动识别坚果云所有同步文件夹（含非坚果云的本机案卷根），只扫描这些目录，不遍历全盘"
                  className="btn-secondary flex h-9 items-center gap-1.5 px-3 text-xs font-medium cursor-pointer disabled:opacity-50"
                >
                  {discoveringRoots ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Cloud className="h-3.5 w-3.5" />}
                  一键扫描坚果云
                </button>
                <button
                  type="button"
                  onClick={() => setPickerMode('multi')}
                  disabled={scanning}
                  title="在一个窗口里勾选多个文件夹（如各位律师的坚果云同步目录），一次加入全盘扫描"
                  className="btn-secondary flex h-9 items-center gap-1.5 px-3 text-xs font-medium cursor-pointer disabled:opacity-50"
                >
                  <Plus className="h-3.5 w-3.5" />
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
                  onClick={() => void handleStartScan(false)}
                  className={`flex h-9 items-center gap-1.5 rounded-md px-4 text-xs font-medium cursor-pointer ${
                    scanning ? 'border border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100' : 'brand-primary text-white'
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

            </div>
          </details>
          {(statusMessage || errorMessage || scanStatus?.lastError) && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#e5e8ed] px-6 py-2.5 text-xs">
              {initialMode === 'incremental' && scanStatus?.lastError && (
                <p className="w-full text-rose-700">最近一次自动检查失败，已发现的候选仍可确认。{scanStatus.lastError}</p>
              )}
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

          {/* Summary Cards */}
          <div className="grid grid-cols-2 gap-2.5 border-b border-[#e5e8ed] px-6 py-3 sm:grid-cols-6">
            {(
              [
                { key: 'all', label: '识别总计', count: counts.total, accent: 'text-[#17243a]' },
                { key: 'civil', label: '民事案件', count: counts.civil, accent: 'text-sky-700' },
                { key: 'criminal', label: '刑事案件', count: counts.criminal, accent: 'text-rose-700' },
                { key: 'retainer', label: '常年顾问案件', count: counts.retainer, accent: 'text-emerald-700' },
                { key: 'non_litigation', label: '专项非诉讼服务', count: counts.non_litigation, accent: 'text-amber-700' },
                { key: 'bankruptcy', label: '破产案件', count: counts.bankruptcy, accent: 'text-violet-700' }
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
                    disabled={Boolean(candidateAction) || selectableItems.length === 0}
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
          <div className="px-6 py-3">
            {filteredItems.length === 0 ? (
              <div className="flex h-full min-h-[220px] flex-col items-center justify-center text-center text-slate-400">
                <ScanSearch className="h-8 w-8 text-slate-300" />
                <p className="mt-2.5 text-xs text-slate-500">
                  {scanning
                    ? 'AI 正在分层理解目录结构与文档特征，识别出的案件会实时显示在这里...'
                    : items.length === 0
                    ? initialMode === 'incremental' && incrementalResultsRef.current
                      ? '可展开「检查设置与手动扫描」发起检查。'
                      : '选择本地总文件夹后点击「一键 AI 扫描」，也可直接点击「全盘扫描」。'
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
                        disabled={registered || Boolean(candidateAction)}
                        aria-label={`勾选 ${item.caseName}`}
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
                        {registrationErrors[item.id] && <p className="mt-1 text-xs text-rose-700">{registrationErrors[item.id]}</p>}
                      </div>

                      <div className="flex shrink-0 items-center gap-2">
                        <select
                          value={item.category}
                          onChange={(e) => {
                            const category = e.target.value as CaseBusinessCategory;
                            setCategoryOverrides(prev => ({ ...prev, [item.id]: category }));
                          }}
                          disabled={registered || Boolean(candidateAction)}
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
        </div>

        {/* Footer */}
        <div className="shrink-0 border-t border-[#e5e8ed] bg-[#fafbfc] px-6 py-3.5">
          {registrationFeedback && <p role="status" className="mb-2 max-h-20 overflow-y-auto text-xs text-slate-700">{registrationFeedback}</p>}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-slate-600">
              {blockReason || `已勾选 ${selectedToRegister.length} 个案件${hiddenSelectedCount ? `，其中 ${hiddenSelectedCount} 个在当前筛选之外` : ''}`}
            </p>
            <div className="flex items-center gap-2">
              {initialMode === 'incremental' && incrementalResultsRef.current && (
                <button type="button" disabled={Boolean(candidateAction) || !selectedToRegister.length} onClick={() => void ignoreSelected()} className="btn-secondary h-9 px-3 text-xs cursor-pointer disabled:opacity-45">忽略勾选候选</button>
              )}
              {boardRefreshed && (
                <button type="button" onClick={onClose} disabled={Boolean(candidateAction)} className="btn-secondary h-9 px-3 text-xs cursor-pointer">
                  返回看板
                </button>
              )}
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
                disabled={Boolean(candidateAction) || scanning || Boolean(blockReason)}
                className="brand-primary flex h-9 items-center gap-1.5 px-4 text-xs font-medium text-white cursor-pointer disabled:opacity-45"
              >
                {candidateAction === 'register' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
                {candidateAction === 'register' ? '正在纳入看板…' : '确认纳入看板'}
              </button>
            </div>
          </div>
        </div>
      </div>

      <FolderPickerDialog
        open={pickerMode !== null}
        mode={pickerMode === 'multi' || pickerMode === 'monitor' ? 'multi' : 'single'}
        initialPath={rootPath.trim() || defaultRootPath}
        preselected={pickerMode === 'monitor' ? visibleScanRoots : pickerMode === 'multi' ? extraRoots : undefined}
        onConfirm={handlePickerConfirm}
        onClose={() => setPickerMode(null)}
      />
    </div>
  );
};
