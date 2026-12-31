import React, { useEffect, useState } from 'react';
import { ArrowUp, Check, CheckSquare, ChevronRight, Cloud, Clock3, FolderOpen, FolderPlus, Loader2, Square, X } from 'lucide-react';
import { api } from '../api';
import type { FolderPickerEntry, NutstoreSyncRoot } from '@litigation/shared';
import { useModalDialog } from '../useModalDialog';

interface FolderPickerDialogProps {
  open: boolean;
  /** single：选一个文件夹；multi：勾选多个文件夹 */
  mode: 'single' | 'multi';
  initialPath: string;
  preselected?: string[];
  title?: string;
  subtitle?: string;
  footerHint?: string;
  confirmLabel?: string;
  onConfirm: (paths: string[]) => void;
  onClose: () => void;
}

interface BrowseResult {
  current: string;
  parent: string | null;
  folders: FolderPickerEntry[];
}

export const FolderPickerDialog: React.FC<FolderPickerDialogProps> = ({
  open,
  mode,
  initialPath,
  preselected,
  title,
  subtitle,
  footerHint,
  confirmLabel,
  onConfirm,
  onClose
}) => {
  const [browse, setBrowse] = useState<BrowseResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [creatingOpen, setCreatingOpen] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [creatingBusy, setCreatingBusy] = useState(false);
  const [quickRoots, setQuickRoots] = useState<NutstoreSyncRoot[]>([]);
  const [quickLoading, setQuickLoading] = useState(false);
  const [recentPaths, setRecentPaths] = useState<string[]>([]);

  const RECENT_KEY = 'litigation.folderPicker.recent';
  const readRecent = (): string[] => {
    try {
      const parsed = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]') as unknown;
      return Array.isArray(parsed)
        ? parsed.filter((item): item is string => typeof item === 'string').slice(0, 10)
        : [];
    } catch {
      return [];
    }
  };
  const rememberPaths = (paths: string[]) => {
    const next = Array.from(new Set([...paths.filter(Boolean), ...recentPaths])).slice(0, 10);
    setRecentPaths(next);
    try { localStorage.setItem(RECENT_KEY, JSON.stringify(next)); } catch { /* 本机浏览器禁用存储时忽略 */ }
  };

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
    if (!open) return;
    let cancelled = false;
    setSelected(mode === 'multi' ? preselected || [] : []);
    setBrowse(null);
    setCreatingOpen(false);
    setNewFolderName('');
    setRecentPaths(readRecent());
    setQuickLoading(true);
    api.getNutstoreRoots()
      .then((result) => {
        if (!cancelled) setQuickRoots(result.roots.filter((root) => root.available));
      })
      .catch(() => {
        if (!cancelled) setQuickRoots([]);
      })
      .finally(() => {
        if (!cancelled) setQuickLoading(false);
      });
    void loadDir(initialPath || undefined);
    return () => { cancelled = true; };
    // 仅在打开时初始化一次；浏览过程由按钮驱动
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const dialogRef = useModalDialog(open, onClose, { busy: creatingBusy });

  if (!open) return null;

  const isSelected = (p: string) => selected.includes(p);

  const toggle = (p: string) => {
    setSelected((prev) => (prev.includes(p) ? prev.filter((x) => x !== p) : [...prev, p]));
  };

  const addCurrent = () => {
    if (!browse || mode !== 'multi' || selected.includes(browse.current)) return;
    toggle(browse.current);
  };

  const handleCreateFolder = async (event?: React.FormEvent) => {
    event?.preventDefault();
    if (!browse || !newFolderName.trim() || creatingBusy) return;
    setCreatingBusy(true);
    setError('');
    try {
      const res = await api.createLocalFolder(browse.current, newFolderName.trim());
      setNewFolderName('');
      setCreatingOpen(false);
      if (mode === 'single') {
        await loadDir(res.folder.path);
      } else {
        await loadDir(browse.current);
        setSelected((prev) => (prev.includes(res.folder.path) ? prev : [...prev, res.folder.path]));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setCreatingBusy(false);
    }
  };

  const handleConfirm = () => {
    if (loading || creatingBusy || error) return;
    if (mode === 'single') {
      if (browse) {
        rememberPaths([browse.current]);
        onConfirm([browse.current]);
      }
      return;
    }
    if (selected.length > 0) {
      rememberPaths(selected);
      onConfirm(selected);
    }
  };

  const resolvedTitle = title || (mode === 'single' ? '选择文件夹' : '勾选多个文件夹');
  const resolvedSubtitle =
    subtitle ||
    (mode === 'single'
      ? '点文件夹名进入；当前显示的目录就是待选目录'
      : '可跨目录浏览，勾选的文件夹会保留在右侧列表中；最新添加／创建的文件夹排在前面');
  const resolvedFooterHint =
    footerHint ||
    (mode === 'single' ? '将选定当前显示的目录' : '确定后全部加入追加列表');
  const nutstoreRoots = quickRoots.filter((root) => root.kind === 'nutstore');
  const storageRoots = quickRoots.filter((root) => root.kind === 'storage');
  const recentOnly = recentPaths.filter((item) => !quickRoots.some((root) => root.path === item));

  return (
    <div className="modal-backdrop fixed inset-0 z-[60] flex items-center justify-center p-4">
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={resolvedTitle}
        className="flex max-h-[85vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-[#dce1e8] bg-white shadow-2xl outline-none"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[#e5e8ed] px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#f9edf0] text-[#a61e3c]">
              <FolderOpen className="h-4 w-4" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-[#17243a]">{resolvedTitle}</h3>
              <p className="text-[11px] text-slate-500">{resolvedSubtitle}</p>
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
        <div className="border-b border-[#e5e8ed] bg-[#fafbfc] px-5 py-2.5 space-y-2">
          <div className="flex items-center gap-2">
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
              disabled={!browse || loading || creatingBusy}
              onClick={() => {
                setCreatingOpen((v) => !v);
                setError('');
              }}
              className="btn-secondary flex h-7 shrink-0 items-center gap-1 px-2 text-[11px] cursor-pointer disabled:opacity-40"
              title="在当前目录下新建子文件夹"
            >
              <FolderPlus className="h-3 w-3 text-[#a61e3c]" />
              新建子文件夹
            </button>
            {mode === 'multi' && (
              <button
                type="button"
                disabled={!browse || loading || selected.includes(browse.current)}
                onClick={addCurrent}
                className="btn-secondary h-7 shrink-0 px-2 text-[11px] cursor-pointer disabled:opacity-40"
                title="把当前所在目录加入右侧已选清单"
              >
                {browse && selected.includes(browse.current) ? '当前目录已加入' : '加入当前目录'}
              </button>
            )}
          </div>
          {creatingOpen && (
            <div className="flex items-center gap-2 rounded-md border border-[#e7c9d2] bg-white px-2.5 py-1.5">
              <input
                autoFocus
                value={newFolderName}
                onChange={(e) => {
                  setNewFolderName(e.target.value);
                  setError('');
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    void handleCreateFolder();
                  }
                }}
                placeholder="输入新文件夹名称，例如：2026诉讼案卷"
                aria-label="新文件夹名称"
                className="min-w-0 flex-1 bg-transparent text-xs text-slate-800 outline-none placeholder:text-slate-400"
              />
              <button
                type="button"
                onClick={() => void handleCreateFolder()}
                disabled={creatingBusy || !newFolderName.trim()}
                className="brand-primary flex h-6 items-center gap-1 px-2.5 text-[11px] font-medium text-white disabled:opacity-45 cursor-pointer"
              >
                {creatingBusy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Check className="h-3 w-3" />}
                创建
              </button>
              <button
                type="button"
                onClick={() => {
                  setCreatingOpen(false);
                  setNewFolderName('');
                  setError('');
                }}
                className="btn-secondary h-6 px-2 text-[11px] cursor-pointer"
              >
                取消
              </button>
            </div>
          )}
        </div>

        {/* Body */}
        <div className="flex min-h-[280px] flex-1">
          <div className="flex w-52 shrink-0 flex-col border-r border-[#e5e8ed] bg-[#fafbfc]">
            <div className="border-b border-[#e5e8ed] px-3 py-2 text-[11px] font-medium text-slate-500">快速进入</div>
            <div className="flex-1 space-y-3 overflow-y-auto px-2 py-2 thin-scroll">
              {quickLoading && (
                <div className="flex items-center gap-1.5 px-2 py-2 text-[11px] text-slate-400">
                  <Loader2 className="h-3 w-3 animate-spin" /> 正在识别坚果云目录…
                </div>
              )}
              {!quickLoading && nutstoreRoots.length === 0 && (
                <div className="px-2 py-1 text-[10px] leading-4 text-slate-400">未识别到坚果云同步文件夹；仍可手动浏览。</div>
              )}
              {nutstoreRoots.length > 0 && (
                <div>
                  <div className="flex items-center gap-1 px-2 pb-1 text-[10px] font-medium tracking-[0.08em] text-slate-400">
                    <Cloud className="h-3 w-3" /> 坚果云同步
                  </div>
                  {nutstoreRoots.map((root) => (
                    <button
                      key={root.path}
                      type="button"
                      onClick={() => void loadDir(root.path)}
                      title={root.path}
                      className={`flex w-full items-center gap-1.5 rounded px-2 py-1.5 text-left text-[11px] hover:bg-white ${
                        browse?.current === root.path ? 'bg-white font-medium text-[#a61e3c]' : 'text-slate-700'
                      }`}
                    >
                      <span className="min-w-0 flex-1 truncate">{root.name}</span>
                    </button>
                  ))}
                </div>
              )}
              {storageRoots.length > 0 && (
                <div>
                  <div className="flex items-center gap-1 px-2 pb-1 text-[10px] font-medium tracking-[0.08em] text-slate-400">
                    <FolderOpen className="h-3 w-3" /> 本机
                  </div>
                  {storageRoots.map((root) => (
                    <button
                      key={root.path}
                      type="button"
                      onClick={() => void loadDir(root.path)}
                      title={root.path}
                      className={`flex w-full items-center gap-1.5 rounded px-2 py-1.5 text-left text-[11px] hover:bg-white ${
                        browse?.current === root.path ? 'bg-white font-medium text-[#a61e3c]' : 'text-slate-700'
                      }`}
                    >
                      <span className="min-w-0 flex-1 truncate">{root.name}</span>
                    </button>
                  ))}
                </div>
              )}
              {recentOnly.length > 0 && (
                <div>
                  <div className="flex items-center gap-1 px-2 pb-1 text-[10px] font-medium tracking-[0.08em] text-slate-400">
                    <Clock3 className="h-3 w-3" /> 最近使用
                  </div>
                  {recentOnly.slice(0, 8).map((item) => (
                    <button
                      key={item}
                      type="button"
                      onClick={() => void loadDir(item)}
                      title={item}
                      className={`flex w-full items-center gap-1.5 rounded px-2 py-1.5 text-left text-[11px] hover:bg-white ${
                        browse?.current === item ? 'bg-white font-medium text-[#a61e3c]' : 'text-slate-600'
                      }`}
                    >
                      <span className="min-w-0 flex-1 truncate">{item.split('/').filter(Boolean).slice(-1)[0] || item}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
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
                  {mode === 'multi' && (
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
                  )}
                  <button
                    type="button"
                    onClick={() => void loadDir(folder.path)}
                    className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left text-slate-700"
                    title={`进入 ${folder.path}`}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{folder.name}</span>
                      {folder.addedAt && <span className="block text-[10px] text-slate-400">{folder.timeSource === 'birthtime' ? '创建于' : '添加于'} {new Date(folder.addedAt).toLocaleDateString('zh-CN')}</span>}
                    </span>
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
          <span className="text-[11px] text-slate-400">{resolvedFooterHint}</span>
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
              disabled={!browse || loading || creatingBusy || Boolean(error) || (mode === 'multi' && selected.length === 0)}
              onClick={handleConfirm}
              className="brand-primary h-8 px-4 text-xs font-medium text-white cursor-pointer disabled:opacity-45"
            >
              {confirmLabel || (mode === 'single' ? '选定此文件夹' : `确定（已勾选 ${selected.length} 个）`)}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
