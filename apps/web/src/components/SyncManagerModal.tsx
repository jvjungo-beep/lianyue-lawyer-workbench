import React, { useEffect, useState } from 'react';
import {
  Cloud,
  FolderSync,
  FolderTree,
  Loader2,
  Plus,
  RotateCcw,
  ShieldOff,
  X
} from 'lucide-react';
import type {
  CaseSummary,
  ExcludedSyncRootInfo,
  IncrementalScanConfig,
  IncrementalScanStatus
} from '@litigation/shared';
import { api } from '../api';
import { syncRootExclusionApi } from '../syncRootExclusionApi';
import { FolderPickerDialog } from './FolderPickerDialog';
import { useModalDialog } from '../useModalDialog';

interface SyncManagerModalProps {
  open: boolean;
  defaultRootPath: string;
  onClose: () => void;
  onCasesChanged: () => Promise<void> | void;
  onNotify: (msg: string) => void;
}

const DEFAULT_CONFIG: IncrementalScanConfig = {
  enabled: false,
  roots: [],
  intervalMinutes: 5,
  maxDepth: 3,
  maxDirsPerRun: 100
};

function pathContains(rootPath: string, candidate: string): boolean {
  const root = rootPath.replace(/\\/g, '/').replace(/\/+$/, '');
  const target = candidate.replace(/\\/g, '/').replace(/\/+$/, '');
  return target === root || target.startsWith(`${root}/`);
}

function baseName(value: string): string {
  return value.split('/').filter(Boolean).slice(-1)[0] || value;
}

/**
 * 主界面的“案件同步管理”入口：只管理监控根与排除根，
 * 不启动 AI 扫描，避免用户必须从“添加案件”端口进入。
 */
export const SyncManagerModal: React.FC<SyncManagerModalProps> = ({
  open,
  defaultRootPath,
  onClose,
  onCasesChanged,
  onNotify
}) => {
  const [status, setStatus] = useState<IncrementalScanStatus | null>(null);
  const [config, setConfig] = useState<IncrementalScanConfig>(DEFAULT_CONFIG);
  const [excludedRoots, setExcludedRoots] = useState<ExcludedSyncRootInfo[]>([]);
  const [cases, setCases] = useState<CaseSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [discovering, setDiscovering] = useState(false);
  const [busyRoot, setBusyRoot] = useState<string | null>(null);
  const [confirmingRoot, setConfirmingRoot] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const [scanStatus, excluded, caseResult] = await Promise.all([
        api.getIncrementalScanStatus(),
        syncRootExclusionApi.list(),
        api.listCases()
      ]);
      setStatus(scanStatus);
      setConfig(scanStatus.config);
      setExcludedRoots(excluded.items);
      setCases(caseResult.cases);
    } catch (err) {
      onNotify(`读取同步设置失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    setConfirmingRoot(null);
    setPickerOpen(false);
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const busyNow = saving || discovering || Boolean(busyRoot);
  const requestClose = () => { if (!busyNow) onClose(); };
  const dialogRef = useModalDialog(open, requestClose, { busy: busyNow });

  if (!open) return null;

  const countCasesUnder = (rootPath: string) =>
    cases.filter((item) => pathContains(rootPath, item.rootPath)).length;
  const visibleRoots = config.roots.filter(
    (rootPath) => !excludedRoots.some((item) => pathContains(item.path, rootPath))
  );

  const saveConfig = async (checkNow = false) => {
    setSaving(true);
    try {
      const next = await api.updateIncrementalScanConfig({ ...config, roots: visibleRoots });
      setStatus(next);
      setConfig(next.config);
      if (checkNow && next.config.enabled) {
        const running = await api.checkIncrementalScan();
        setStatus(running);
        onNotify('已开始检查；首次会建立目录基线，随后自动发现新增案件');
      } else {
        onNotify(next.config.enabled
          ? `已开启自动检查，每 ${next.config.intervalMinutes} 分钟检查一次`
          : '已关闭自动检查');
      }
    } catch (err) {
      onNotify(`同步设置保存失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSaving(false);
    }
  };

  const persistRoots = async (roots: string[]) => {
    const next = await api.updateIncrementalScanConfig({ ...config, roots: Array.from(new Set(roots)) });
    setStatus(next);
    setConfig(next.config);
  };

  const addMonitorFolders = async (paths: string[]) => {
    setPickerOpen(false);
    if (!paths.length) return;
    const accepted = paths.filter(
      (item) => !excludedRoots.some((excluded) => pathContains(excluded.path, item))
    );
    if (!accepted.length) {
      onNotify('所选文件夹已在排除清单中，请先在“已排除的同步文件夹”中恢复显示');
      return;
    }
    try {
      await persistRoots([...visibleRoots, ...accepted]);
      onNotify(`已加入 ${accepted.length} 个同步文件夹`);
    } catch (err) {
      onNotify(`添加同步文件夹失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const discoverNutstoreRoots = async () => {
    setDiscovering(true);
    try {
      const result = await api.applyNutstoreRoots();
      setStatus(result);
      setConfig(result.config);
      onNotify(`已识别并加入 ${result.added} 个坚果云/本机同步文件夹`);
    } catch (err) {
      onNotify(`识别坚果云目录失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setDiscovering(false);
    }
  };

  const excludeRoot = async (rootPath: string) => {
    setBusyRoot(rootPath);
    try {
      const result = await syncRootExclusionApi.setExcluded(rootPath, true);
      setStatus(result);
      setConfig(result.config);
      setExcludedRoots(result.excludedRoots);
      setConfirmingRoot(null);
      await onCasesChanged();
      onNotify(`已排除「${baseName(rootPath)}」，隐藏其下 ${result.affectedCases} 个已登记案件`);
    } catch (err) {
      onNotify(`排除同步文件夹失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusyRoot(null);
    }
  };

  const restoreRoot = async (rootPath: string) => {
    setBusyRoot(rootPath);
    try {
      const result = await syncRootExclusionApi.setExcluded(rootPath, false);
      setStatus(result);
      setConfig(result.config);
      setExcludedRoots(result.excludedRoots);
      await onCasesChanged();
      onNotify(`已恢复「${baseName(rootPath)}」，其下案件重新显示`);
    } catch (err) {
      onNotify(`恢复同步文件夹失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusyRoot(null);
    }
  };

  return (
    <div className="modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4">
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label="案件同步管理"
        className="flex max-h-[88vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-[#dce1e8] bg-white shadow-2xl outline-none"
      >
        <div className="flex items-start justify-between border-b border-[#e5e8ed] px-6 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-[#f9edf0] text-[#a61e3c]">
              <FolderSync className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-[#17243a]">案件同步管理</h2>
              <p className="mt-0.5 text-[11px] text-slate-500">
                管理自动检查的同步文件夹。排除文件夹只隐藏其下已登记案件，登记与案卷文件全部保留。
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={busyNow}
            onClick={requestClose}
            className="rounded-md p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 cursor-pointer disabled:opacity-50"
            aria-label="关闭"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto thin-scroll bg-[#fafbfc] px-6 py-4">
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-16 text-xs text-slate-500">
              <Loader2 className="h-4 w-4 animate-spin" />正在读取同步设置…
            </div>
          ) : (
            <div className="space-y-4">
              <section className="rounded-lg border border-[#e3e6eb] bg-white px-4 py-3.5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-semibold text-[#17243a]">自动检查</h3>
                    <p className="mt-0.5 text-[11px] text-slate-500">只读检查新增目录，发现候选后仍需人工勾选登记。</p>
                  </div>
                  <label className="flex items-center gap-2 text-xs font-medium text-slate-700">
                    <input
                      type="checkbox"
                      checked={config.enabled}
                      onChange={(event) => setConfig({ ...config, enabled: event.target.checked })}
                      className="rounded border-slate-300 text-[#a61e3c]"
                    />
                    开启自动检查
                  </label>
                </div>
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <select
                    aria-label="自动检查间隔"
                    value={config.intervalMinutes}
                    onChange={(event) => setConfig({ ...config, intervalMinutes: Number(event.target.value) })}
                    className="h-8 rounded border border-slate-200 bg-white px-2 text-xs"
                  >
                    {[1, 5, 15, 30, 60].map((minutes) => (
                      <option key={minutes} value={minutes}>每 {minutes} 分钟</option>
                    ))}
                  </select>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void saveConfig(false)}
                    className="btn-secondary h-8 px-3 text-xs cursor-pointer disabled:opacity-50"
                  >
                    {saving ? '保存中…' : '保存设置'}
                  </button>
                  <button
                    type="button"
                    disabled={saving || !config.enabled || !config.roots.length}
                    onClick={() => void saveConfig(true)}
                    className="brand-primary h-8 px-3 text-xs text-white cursor-pointer disabled:opacity-45"
                  >
                    立即检查
                  </button>
                  {status?.lastError && <span className="text-[11px] text-rose-700">上次检查失败：{status.lastError}</span>}
                </div>
              </section>

              <section className="rounded-lg border border-[#e3e6eb] bg-white">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#edf0f3] px-4 py-3">
                  <div>
                    <h3 className="text-sm font-semibold text-[#17243a]">监控的同步文件夹</h3>
                    <p className="mt-0.5 text-[11px] text-slate-500">
                      这些文件夹及其子文件夹会被自动检查；共 {visibleRoots.length} 个。
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setPickerOpen(true)}
                      className="btn-secondary flex h-8 items-center gap-1 px-2.5 text-[11px] cursor-pointer"
                    >
                      <Plus className="h-3.5 w-3.5" />添加文件夹
                    </button>
                    <button
                      type="button"
                      disabled={discovering}
                      onClick={() => void discoverNutstoreRoots()}
                      className="btn-secondary flex h-8 items-center gap-1 px-2.5 text-[11px] cursor-pointer disabled:opacity-50"
                    >
                      {discovering ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Cloud className="h-3.5 w-3.5" />}
                      识别坚果云目录
                    </button>
                  </div>
                </div>
                {visibleRoots.length === 0 ? (
                  <div className="px-4 py-8 text-center text-xs text-slate-400">
                    尚未设置监控文件夹。可点“识别坚果云目录”自动加入，或手动添加。
                  </div>
                ) : (
                  <div className="divide-y divide-[#edf0f3]">
                    {visibleRoots.map((rootPath) => {
                      const caseCount = countCasesUnder(rootPath);
                      const confirming = confirmingRoot === rootPath;
                      return (
                        <div key={rootPath} className="flex flex-wrap items-center gap-3 px-4 py-2.5">
                          <FolderTree className="h-4 w-4 shrink-0 text-slate-400" />
                          <div className="min-w-0 flex-1">
                            <div className="truncate font-mono text-[11px] text-slate-700" title={rootPath}>{rootPath}</div>
                            <div className="mt-0.5 text-[10px] text-slate-400">
                              {caseCount > 0 ? `其下已登记 ${caseCount} 个案件` : '其下暂无已登记案件'}
                            </div>
                          </div>
                          {confirming ? (
                            <div className="flex items-center gap-2">
                              <span className="text-[11px] text-rose-700">
                                排除后将隐藏 {caseCount} 个案件，确认？
                              </span>
                              <button
                                type="button"
                                disabled={busyRoot === rootPath}
                                onClick={() => void excludeRoot(rootPath)}
                                className="rounded bg-rose-700 px-2.5 py-1 text-[10px] font-medium text-white hover:bg-rose-800 cursor-pointer disabled:opacity-50"
                              >
                                {busyRoot === rootPath ? '排除中…' : '确认排除'}
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmingRoot(null)}
                                className="rounded border border-slate-200 bg-white px-2.5 py-1 text-[10px] text-slate-600 hover:bg-slate-50 cursor-pointer"
                              >
                                取消
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmingRoot(rootPath)}
                              aria-label={`排除同步文件夹 ${rootPath}`}
                              title="排除此同步文件夹，并隐藏其下全部已登记案件"
                              className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-700 cursor-pointer"
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>

              <section className="rounded-lg border border-amber-200 bg-amber-50/70">
                <div className="border-b border-amber-200 px-4 py-3">
                  <h3 className="flex items-center gap-1.5 text-sm font-semibold text-amber-950">
                    <ShieldOff className="h-4 w-4" />已排除的同步文件夹
                  </h3>
                  <p className="mt-0.5 text-[11px] text-amber-800">
                    共隐藏 {excludedRoots.reduce((sum, item) => sum + item.caseCount, 0)} 个案件；登记保留，可随时恢复显示。
                  </p>
                </div>
                {excludedRoots.length === 0 ? (
                  <div className="px-4 py-6 text-center text-xs text-amber-800/70">尚未排除任何同步文件夹。</div>
                ) : (
                  <div className="divide-y divide-amber-200/70">
                    {excludedRoots.map((item) => (
                      <div key={item.path} className="flex flex-wrap items-center gap-3 px-4 py-2.5">
                        <div className="min-w-0 flex-1">
                          <div className="truncate font-mono text-[11px] text-amber-950" title={item.path}>{item.path}</div>
                          <div className="mt-0.5 text-[10px] text-amber-800">
                            隐藏 {item.caseCount} 个案件 · 来源：{item.source === 'nutstore' ? '坚果云标记' : '本机设置'}
                            {!item.available && ' · 目录当前不可访问'}
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={busyRoot === item.path}
                          onClick={() => void restoreRoot(item.path)}
                          className="flex shrink-0 items-center gap-1 rounded border border-amber-300 bg-white px-2.5 py-1 text-[10px] font-medium text-amber-800 hover:bg-amber-100 cursor-pointer disabled:opacity-50"
                        >
                          {busyRoot === item.path ? <Loader2 className="h-3 w-3 animate-spin" /> : <RotateCcw className="h-3 w-3" />}
                          {busyRoot === item.path ? '恢复中…' : '恢复显示'}
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </div>
          )}
        </div>

        <div className="flex items-center justify-between border-t border-[#e5e8ed] bg-white px-6 py-3">
          <p className="text-[11px] text-slate-400">
            排除标记会写入同步文件夹并随坚果云同步到另一台电脑。
          </p>
          <button type="button" disabled={busyNow} onClick={requestClose} className="btn-secondary h-8 px-4 text-xs cursor-pointer disabled:opacity-50">
            关闭
          </button>
        </div>

        <FolderPickerDialog
          open={pickerOpen}
          mode="multi"
          initialPath={defaultRootPath}
          title="选择要监控的同步文件夹"
          subtitle="可一次勾选多个文件夹；已加入的监控目录保持不变。"
          confirmLabel="加入监控"
          onConfirm={(paths) => void addMonitorFolders(paths)}
          onClose={() => setPickerOpen(false)}
        />
      </div>
    </div>
  );
};
