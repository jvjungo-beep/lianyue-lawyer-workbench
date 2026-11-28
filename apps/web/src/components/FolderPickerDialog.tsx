import React, { useEffect, useState } from 'react';
import { ArrowUp, CheckSquare, ChevronRight, FolderOpen, Loader2, Square, X } from 'lucide-react';
import { api } from '../api';

interface FolderPickerDialogProps {
  open: boolean;
  /** single：选一个文件夹作为扫描根目录；multi：勾选多个文件夹追加到扫描列表 */
  mode: 'single' | 'multi';
  initialPath: string;
  preselected?: string[];
  onConfirm: (paths: string[]) => void;
  onClose: () => void;
}

interface BrowseResult {
  current: string;
  parent: string | null;
  folders: Array<{ name: string; path: string }>;
}

export const FolderPickerDialog: React.FC<FolderPickerDialogProps> = ({
  open,
  mode,
  initialPath,
  preselected,
  onConfirm,
  onClose
}) => {
  const [browse, setBrowse] = useState<BrowseResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState<string[]>([]);

  const loadDir = async (dir?: string) => {
    setLoading(true);
    setError('');
    try {
      setBrowse(await api.browseFolders(dir));
    } catch {
      setError('无法读取该目录（可能没有访问权限），请返回上级或选择其他位置。');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open) {
      setSelected(preselected || []);
      setBrowse(null);
      void loadDir(initialPath || undefined);
    }
    // 仅在打开时初始化一次；浏览过程由按钮驱动
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  if (!open) return null;

  const isSelected = (p: string) => selected.includes(p);

  const toggle = (p: string) => {
    if (mode === 'single') {
      setSelected([p]);
      return;
    }
    setSelected((prev) => (prev.includes(p) ? prev.filter((x) => x !== p) : [...prev, p]));
  };

  const addCurrent = () => {
    if (!browse) return;
    toggle(browse.current);
  };

  const handleConfirm = () => {
    if (mode === 'single') {
      if (selected.length === 1) onConfirm(selected);
      return;
    }
    onConfirm(selected);
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/45 p-4 backdrop-blur-[1px]">
      <div
        role="dialog"
        aria-modal="true"
        aria-label={mode === 'single' ? '选择文件夹' : '添加扫描文件夹'}
        className="flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-[#dce1e8] bg-white shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[#e5e8ed] px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#f9edf0] text-[#a61e3c]">
              <FolderOpen className="h-4 w-4" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-[#17243a]">
                {mode === 'single' ? '选择扫描根目录' : '勾选要一并扫描的文件夹'}
              </h3>
              <p className="text-[11px] text-slate-500">
                {mode === 'single'
                  ? '点文件夹名进入，勾选后确定；也可直接选用当前目录'
                  : '可跨目录浏览，勾选的文件夹会保留在右侧列表中'}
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

        {/* Toolbar */}
        <div className="flex items-center gap-2 border-b border-[#e5e8ed] bg-[#fafbfc] px-5 py-2.5">
          <button
            type="button"
            disabled={!browse?.parent || loading}
            onClick={() => browse?.parent && void loadDir(browse.parent)}
            className="btn-secondary flex h-7 items-center gap-1 px-2 text-[11px] cursor-pointer disabled:opacity-40"
          >
            <ArrowUp className="h-3 w-3" />
            上一级
          </button>
          <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-slate-600" title={browse?.current}>
            {browse?.current || initialPath || '…'}
          </span>
          <button
            type="button"
            disabled={!browse || loading}
            onClick={addCurrent}
            className="btn-secondary h-7 shrink-0 px-2 text-[11px] cursor-pointer disabled:opacity-40"
            title="把当前所在目录加入选择"
          >
            {mode === 'single' ? '选用当前目录' : '勾选当前目录'}
          </button>
        </div>

        {/* Body */}
        <div className="flex min-h-[280px] flex-1">
          <div className="flex-1 overflow-y-auto px-2 py-2 thin-scroll">
            {loading && (
              <div className="flex h-full items-center justify-center text-slate-400">
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                <span className="text-xs">正在读取目录…</span>
              </div>
            )}
            {!loading && error && <div className="px-3 py-6 text-center text-xs text-[#a61e3c]">{error}</div>}
            {!loading && !error && browse && browse.folders.length === 0 && (
              <div className="px-3 py-6 text-center text-xs text-slate-400">当前目录没有可进入的子文件夹</div>
            )}
            {!loading && !error &&
              browse?.folders.map((folder) => (
                <div
                  key={folder.path}
                  className={`group flex items-center gap-2 rounded px-2 py-1.5 text-xs hover:bg-slate-50 ${
                    isSelected(folder.path) ? 'bg-[#fdf4f6]' : ''
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => toggle(folder.path)}
                    aria-label={isSelected(folder.path) ? `取消勾选 ${folder.name}` : `勾选 ${folder.name}`}
                    className="shrink-0 cursor-pointer text-[#a61e3c]"
                  >
                    {isSelected(folder.path) ? (
                      <CheckSquare className="h-4 w-4" />
                    ) : (
                      <Square className="h-4 w-4 text-slate-300" />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => void loadDir(folder.path)}
                    className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left text-slate-700"
                    title={`进入 ${folder.path}`}
                  >
                    <span className="truncate">{folder.name}</span>
                    <ChevronRight className="h-3 w-3 shrink-0 text-slate-300 group-hover:text-slate-500" />
                  </button>
                </div>
              ))}
          </div>

          {mode === 'multi' && (
            <div className="flex w-56 shrink-0 flex-col border-l border-[#e5e8ed] bg-[#fafbfc]">
              <div className="border-b border-[#e5e8ed] px-3 py-2 text-[11px] font-medium text-slate-500">
                已勾选 {selected.length} 个文件夹
              </div>
              <div className="flex-1 overflow-y-auto px-2 py-1.5 thin-scroll">
                {selected.length === 0 && <div className="px-1 py-4 text-center text-[11px] text-slate-400">在左侧勾选文件夹</div>}
                {selected.map((p) => (
                  <div key={p} className="group mb-1 flex items-center gap-1 rounded border border-[#e3e6eb] bg-white px-1.5 py-1" title={p}>
                    <span className="min-w-0 flex-1 truncate font-mono text-[10px] text-slate-600">{p}</span>
                    <button
                      type="button"
                      onClick={() => toggle(p)}
                      aria-label={`移除 ${p}`}
                      className="shrink-0 cursor-pointer rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between border-t border-[#e5e8ed] bg-[#fafbfc] px-5 py-3">
          <span className="text-[11px] text-slate-400">
            {mode === 'single' ? '选中的文件夹将作为本次扫描的根目录' : '确定后全部加入「全盘扫描」的追加列表'}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="btn-secondary h-8 px-3 text-xs cursor-pointer"
            >
              取消
            </button>
            <button
              type="button"
              disabled={mode === 'single' ? selected.length !== 1 : selected.length === 0}
              onClick={handleConfirm}
              className="brand-primary h-8 px-4 text-xs font-medium text-white cursor-pointer disabled:opacity-45"
            >
              {mode === 'single' ? '确定' : `确定（已勾选 ${selected.length} 个）`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
