import React, { useState } from 'react';
import { Database, FolderOpen, Loader2, ShieldCheck } from 'lucide-react';
import { api, type LedgerStatus } from '../api';
import { FolderPickerDialog } from './FolderPickerDialog';

interface LedgerOnboardingProps {
  status: LedgerStatus;
  onInitialized: () => Promise<void>;
}

export const LedgerOnboarding: React.FC<LedgerOnboardingProps> = ({ status, onInitialized }) => {
  const [rootPath, setRootPath] = useState(status.recommendedRoot);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const initialize = async () => {
    setBusy(true);
    setError('');
    try {
      await api.initializeLedger(rootPath);
      await onInitialized();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-[100dvh] items-center justify-center bg-[#f7f8fa] p-6">
      <section className="w-full max-w-xl rounded-2xl border border-slate-200 bg-white p-7 shadow-sm">
        <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-[#f9edf0] text-[#a61e3c]"><Database className="h-5 w-5" /></div>
        <h1 className="mt-5 text-xl font-semibold text-slate-900">先确定本地台账目录</h1>
        <p className="mt-2 text-xs leading-6 text-slate-500">
          这里保存案件索引、开庭与保全提醒、工作台摘要和同步记录。案卷原件不移动、不复制。
        </p>
        {status.hasExistingData && (
          <div className="mt-4 flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2.5 text-xs leading-5 text-emerald-800">
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" />
            检测到现有工作台数据，将保留并接续使用，不会重新初始化或覆盖。
          </div>
        )}
        <label className="mt-5 block text-xs font-medium text-slate-700">
          台账目录
          <div className="mt-2 flex gap-2">
            <input
              aria-label="本地台账目录"
              value={rootPath}
              onChange={(event) => setRootPath(event.target.value)}
              className="min-w-0 flex-1 rounded-md border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-700 focus:border-[#b42343] focus:outline-none"
            />
            <button type="button" onClick={() => setPickerOpen(true)} className="btn-secondary flex shrink-0 items-center gap-1.5 px-3 text-xs cursor-pointer">
              <FolderOpen className="h-3.5 w-3.5" />选择目录
            </button>
          </div>
        </label>
        <p className="mt-2 text-[11px] leading-5 text-slate-400">更换目录时会先备份数据库；已有数据库的目标目录不会被覆盖。</p>
        {error && <div className="mt-4 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs leading-5 text-rose-700">{error}</div>}
        <div className="mt-6 flex items-center justify-end gap-2">
          <button type="button" disabled={busy || rootPath === status.recommendedRoot} onClick={() => setRootPath(status.recommendedRoot)} className="btn-secondary px-3 py-2 text-xs disabled:opacity-40 cursor-pointer">使用推荐目录</button>
          <button type="button" disabled={busy || !rootPath.trim()} onClick={() => void initialize()} className="brand-primary flex items-center gap-2 px-4 py-2 text-xs font-medium text-white disabled:opacity-45 cursor-pointer">
            {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {busy ? '正在备份并初始化…' : status.hasExistingData ? '保留数据并继续' : '开始使用'}
          </button>
        </div>
      </section>
      <FolderPickerDialog
        open={pickerOpen}
        mode="single"
        initialPath={rootPath}
        preselected={[rootPath]}
        title="选择或新建本地台账目录"
        subtitle="可浏览目标位置，也可点击「新建文件夹」建立专用台账目录"
        footerHint="选中的文件夹将作为本地台账与索引根目录"
        allowCreateFolder
        onClose={() => setPickerOpen(false)}
        onConfirm={(paths) => {
          if (paths[0]) setRootPath(paths[0]);
          setPickerOpen(false);
        }}
      />
    </div>
  );
};
