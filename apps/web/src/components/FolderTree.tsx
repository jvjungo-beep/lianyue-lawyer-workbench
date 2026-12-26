import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsLeft,
  FileImage,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  HardDrive,
  Loader2,
  Pencil,
  Plus,
  Search,
  Sparkles,
  Trash2,
  X
} from 'lucide-react';
import { INBOX_FOLDER_PATH, type CaseDocument, type CaseFileNode, type LitigationTemplateKey } from '@litigation/shared';
import { api } from '../api';
import { CaseOcrModal } from './CaseOcrModal';
import {
  isExcludedCriminalReviewPath,
  retainValidCriminalReviewSelection,
  sameCriminalReviewSelection,
  toggleCriminalReviewFile
} from '../criminalReviewSelection';

interface FolderTreeProps {
  caseId: string;
  rootPath: string;
  templateKey: LitigationTemplateKey;
  documents: CaseDocument[];
  selectedDocId: string | null;
  onSelectDoc: (docId: string) => void;
  onMoveDoc: (docId: string, targetFolderPath: string) => Promise<void>;
  onDropExternalFilesToFolder: (files: File[], targetFolderPath: string) => Promise<void>;
  onRenameDoc: (docId: string, newName: string) => Promise<void>;
  onDeleteDoc: (docId: string) => Promise<void>;
  onRegisterFile: (relPath: string) => Promise<void>;
  onRevealCaseFolder: () => void;
  /** Lifted to App: independent from folder highlighting and OCR scope. */
  reviewSelectionEnabled?: boolean;
  reviewSelectedPaths?: string[];
  onReviewSelectionChange?: (paths: string[]) => void;
  reviewSelectionLocked?: boolean;
  widthPx?: number;
  onCollapse?: () => void;
}

export function reduceCaseFileTreeRefresh(
  previous: { files: CaseFileNode[]; selectedPaths: string[] },
  result: { ok: true; files: CaseFileNode[] } | { ok: false; error: string }
): { files: CaseFileNode[]; selectedPaths: string[]; error: string } {
  if (!result.ok) return { ...previous, error: result.error };
  return {
    files: result.files,
    selectedPaths: retainValidCriminalReviewSelection(previous.selectedPaths, result.files),
    error: ''
  };
}

function filterFileTree(nodes: CaseFileNode[], query: string): CaseFileNode[] {
  const q = query.trim().toLowerCase();
  if (!q) return nodes;
  return nodes.flatMap((node) => {
    const children = node.children ? filterFileTree(node.children, q) : [];
    if (node.name.toLowerCase().includes(q) || children.length) return [{ ...node, children }];
    return [];
  });
}

function countTreeFiles(nodes: CaseFileNode[]): number {
  let total = 0;
  for (const node of nodes) {
    if (node.kind === 'file') total += 1;
    else if (node.children?.length) total += countTreeFiles(node.children);
  }
  return total;
}

const PREVIEWABLE_EXTENSIONS = new Set(['.docx', '.doc', '.wps', '.rtf', '.pdf', '.png', '.jpg', '.jpeg', '.webp', '.txt', '.md', '.csv', '.json']);

export const FolderTree: React.FC<FolderTreeProps> = ({
  caseId,
  rootPath,
  documents,
  selectedDocId,
  onSelectDoc,
  onMoveDoc,
  onDropExternalFilesToFolder,
  onRenameDoc,
  onDeleteDoc,
  onRegisterFile,
  onRevealCaseFolder,
  reviewSelectionEnabled = false,
  reviewSelectedPaths = [],
  onReviewSelectionChange,
  reviewSelectionLocked = false,
  widthPx,
  onCollapse
}) => {
  const [search, setSearch] = useState('');
  const [fileState, setFileState] = useState<{ caseId: string; files: CaseFileNode[] }>({ caseId, files: [] });
  const files = fileState.caseId === caseId ? fileState.files : [];
  const fileStateRef = useRef(fileState);
  fileStateRef.current = fileState;
  const refreshRequestRef = useRef(0);
  const caseIdRef = useRef(caseId);
  caseIdRef.current = caseId;
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [dragOverFolder, setDragOverFolder] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [confirmDeleteDocId, setConfirmDeleteDocId] = useState<string | null>(null);
  const [deletingDocId, setDeletingDocId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [registeringPath, setRegisteringPath] = useState<string | null>(null);
  const [creatingUnder, setCreatingUnder] = useState<string | null>(null);
  const [newFolderName, setNewFolderName] = useState('');
  const [creatingBusy, setCreatingBusy] = useState(false);
  const [folderSelection, setFolderSelection] = useState<{ caseId: string; relPath: string } | null>(null);
  const [ocrScope, setOcrScope] = useState<{ caseId: string; relPath: string } | null>(null);
  const [error, setError] = useState('');
  const selectedFolder = folderSelection?.caseId === caseId ? folderSelection.relPath : null;
  const activeOcrFolder = ocrScope?.caseId === caseId ? ocrScope.relPath : null;
  const canOpenOcr = selectedFolder && selectedFolder.split('/')[0].toLowerCase() !== 'ocr_markdown';
  const reviewSelectionRef = useRef(reviewSelectedPaths);
  const reviewChangeRef = useRef(onReviewSelectionChange);
  const reviewEnabledRef = useRef(reviewSelectionEnabled);
  const reviewLockedRef = useRef(reviewSelectionLocked);
  reviewSelectionRef.current = reviewSelectedPaths;
  reviewChangeRef.current = onReviewSelectionChange;
  reviewEnabledRef.current = reviewSelectionEnabled;
  reviewLockedRef.current = reviewSelectionLocked;

  const refresh = useCallback(async () => {
    const requestId = ++refreshRequestRef.current;
    const requestCaseId = caseId;
    setLoading(true);
    setError('');
    try {
      const result = await api.listCaseFiles(requestCaseId);
      if (requestId !== refreshRequestRef.current || requestCaseId !== caseIdRef.current) return;
      const previousFiles = fileStateRef.current.caseId === requestCaseId ? fileStateRef.current.files : [];
      const reduced = reduceCaseFileTreeRefresh(
        { files: previousFiles, selectedPaths: reviewSelectionRef.current },
        { ok: true, files: result.files }
      );
      setFileState({ caseId: requestCaseId, files: reduced.files });
      if (reviewEnabledRef.current && !reviewLockedRef.current && reviewChangeRef.current) {
        if (!sameCriminalReviewSelection(reduced.selectedPaths, reviewSelectionRef.current)) {
          const removed = reviewSelectionRef.current.filter((path) => !reduced.selectedPaths.includes(path));
          reviewChangeRef.current(reduced.selectedPaths);
          setError(`${removed.map((path) => `「${path}」`).join('、')}已不存在或不可选，已从本次阅卷范围移除。`);
        }
      }
      setExpanded((previous) => {
        const next = new Set(previous);
        result.files.forEach((node) => next.add(node.relPath));
        return next;
      });
    } catch (err) {
      if (requestId !== refreshRequestRef.current || requestCaseId !== caseIdRef.current) return;
      const previousFiles = fileStateRef.current.caseId === requestCaseId ? fileStateRef.current.files : [];
      const reduced = reduceCaseFileTreeRefresh(
        { files: previousFiles, selectedPaths: reviewSelectionRef.current },
        { ok: false, error: err instanceof Error ? err.message : String(err) }
      );
      // Deliberately do not setFileState or reviewChangeRef on failure.
      if (reduced.files !== previousFiles || reduced.selectedPaths !== reviewSelectionRef.current) return;
      setError(`真实目录读取失败：${reduced.error}；已保留读取前目录与阅卷选择`);
    } finally {
      if (requestId === refreshRequestRef.current) setLoading(false);
    }
  }, [caseId]);

  useEffect(() => {
    setFolderSelection(null);
    setOcrScope(null);
  }, [caseId, rootPath]);

  useEffect(() => {
    setCreatingUnder(null);
    setNewFolderName('');
    void refresh();
  }, [refresh, rootPath, documents.length]);

  const visibleFiles = useMemo(() => filterFileTree(files, search), [files, search]);
  const totalRealFiles = useMemo(() => countTreeFiles(files), [files]);

  const toggle = (relPath: string) => {
    setExpanded((previous) => {
      const next = new Set(previous);
      if (next.has(relPath)) next.delete(relPath); else next.add(relPath);
      return next;
    });
  };
  const openLocal = async (relPath: string) => {
    try { await api.openCaseFile(caseId, relPath); } catch (err) {
      setError(`打开文件失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };
  const registerAndPreview = async (relPath: string) => {
    if (registeringPath) return;
    setRegisteringPath(relPath);
    setError('');
    try {
      await onRegisterFile(relPath);
    } catch (err) {
      setError(`预览加载失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setRegisteringPath(null);
    }
  };
  const commitRename = async (docId: string) => {
    const name = renameDraft.trim();
    setRenamingId(null);
    if (!name) return;
    setError('');
    try {
      await onRenameDoc(docId, name);
      await refresh();
    } catch (err) {
      setError(`重命名失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };
  const confirmDeleteDoc = async (docId: string) => {
    if (deletingDocId) return;
    setDeletingDocId(docId);
    setError('');
    try {
      await onDeleteDoc(docId);
      setConfirmDeleteDocId(null);
      await refresh();
    } catch (err) {
      setError(`移至回收站失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setDeletingDocId(null);
    }
  };
  const handleCreateFolder = async (event?: React.FormEvent) => {
    event?.preventDefault();
    if (creatingUnder === null || !newFolderName.trim() || creatingBusy) return;
    setCreatingBusy(true);
    setError('');
    try {
      await api.createCaseFolder(caseId, creatingUnder, newFolderName.trim());
      const parent = creatingUnder;
      setCreatingUnder(null);
      setNewFolderName('');
      if (parent) {
        setExpanded((previous) => new Set([...previous, parent]));
      }
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setCreatingBusy(false);
    }
  };

  const fileIcon = (node: CaseFileNode, active: boolean) => {
    if (['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp'].includes(node.ext || '')) {
      return <FileImage className={`h-3.5 w-3.5 shrink-0 ${active ? 'text-[#a61e3c]' : 'text-[#a36a32]'}`} />;
    }
    return <FileText className={`h-3.5 w-3.5 shrink-0 ${active ? 'text-[#a61e3c]' : 'text-[#58708e]'}`} />;
  };
  const dropToFolder = async (event: React.DragEvent, folderPath: string) => {
    event.preventDefault();
    event.stopPropagation();
    setDragOverFolder(null);
    try {
      if (event.dataTransfer.files.length) {
        await onDropExternalFilesToFolder(Array.from(event.dataTransfer.files), folderPath);
      } else {
        const docId = event.dataTransfer.getData('text/litigation-doc-id');
        if (docId) await onMoveDoc(docId, folderPath);
      }
      await refresh();
    } catch (err) {
      setError(`保存到目录失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const renderNodes = (nodes: CaseFileNode[], depth = 0): React.ReactNode => nodes.map((node) => {
    const isOpen = Boolean(search.trim()) || expanded.has(node.relPath);
    const isDirectory = node.kind === 'directory';
    const isActive = isDirectory ? node.relPath === selectedFolder : !selectedFolder && Boolean(node.docId && node.docId === selectedDocId);
    const isInbox = node.relPath.startsWith(INBOX_FOLDER_PATH);
    return (
      <div key={node.relPath}>
        <div
          draggable={!isDirectory && Boolean(node.docId)}
          onDragStart={(event) => {
            if (node.docId) {
              event.dataTransfer.setData('text/litigation-doc-id', node.docId);
              event.dataTransfer.effectAllowed = 'move';
            }
          }}
          onDragOver={(event) => {
            if (!isDirectory) return;
            event.preventDefault();
            event.stopPropagation();
            setDragOverFolder(node.relPath);
          }}
          onDragLeave={(event) => {
            if (!isDirectory || event.currentTarget.contains(event.relatedTarget as Node)) return;
            setDragOverFolder((current) => current === node.relPath ? null : current);
          }}
          onDrop={(event) => isDirectory ? void dropToFolder(event, node.relPath) : undefined}
          className={`group flex min-w-0 items-center gap-1 rounded-md border-l-2 py-1.5 pr-1 ${isActive ? 'border-[#b42343] bg-[#f9edf0] text-[#8f1c36]' : 'border-transparent text-[#4a5c73] hover:bg-[#eef1f5]'} ${dragOverFolder === node.relPath ? 'bg-[#f5e4e9] ring-1 ring-[#b42343]' : ''}`}
          style={{ paddingLeft: `${Math.min(depth, 8) * 12 + 6}px` }}
        >
          {isDirectory ? (
            <>
              <button
                type="button"
                onClick={() => toggle(node.relPath)}
                aria-expanded={isOpen}
                aria-label={`${isOpen ? '折叠' : '展开'} ${node.name}`}
                className="shrink-0 rounded p-0.5 text-slate-400 hover:bg-white cursor-pointer"
              >
                {isOpen ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
              </button>
              <button
                type="button"
                onClick={() => {
                  setFolderSelection({ caseId, relPath: node.relPath });
                  if (!isOpen) toggle(node.relPath);
                }}
                aria-pressed={isActive}
                className="flex min-w-0 flex-1 items-center gap-1.5 text-left cursor-pointer"
                title={`${node.relPath}（可拖入文件）`}
              >
                {isOpen ? <FolderOpen className="h-3.5 w-3.5 shrink-0 text-[#8795a8]" /> : <Folder className="h-3.5 w-3.5 shrink-0 text-[#8795a8]" />}
                <span className="truncate text-[11px] font-medium">{node.name}</span>
                {dragOverFolder === node.relPath && <span className="ml-auto shrink-0 rounded-sm bg-[#b42343] px-1.5 py-0.5 text-[9px] text-white">松手存入</span>}
              </button>
              <button
                type="button"
                onClick={(event) => {
                  event.stopPropagation();
                  setCreatingUnder(node.relPath);
                  setNewFolderName('');
                  setExpanded((previous) => new Set([...previous, node.relPath]));
                }}
                title={`在「${node.name}」下新建子文件夹`}
                aria-label={`在 ${node.name} 下新建子文件夹`}
                className="hidden shrink-0 rounded p-0.5 text-slate-400 hover:bg-white hover:text-[#a61e3c] group-hover:flex cursor-pointer"
              >
                <Plus className="h-3 w-3" />
              </button>
            </>
          ) : renamingId === node.docId ? (
            <input
              autoFocus
              value={renameDraft}
              onChange={(event) => setRenameDraft(event.target.value)}
              onBlur={() => void commitRename(node.docId!)}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                if (event.key === 'Enter') void commitRename(node.docId!);
                if (event.key === 'Escape') setRenamingId(null);
              }}
              className="min-w-0 flex-1 rounded border border-[#9ba9bb] bg-white px-1 py-0.5 text-xs text-slate-900 focus:outline-none"
            />
          ) : (
            <>
              {reviewSelectionEnabled && /\.pdf$/i.test(node.name) && !isExcludedCriminalReviewPath(node.relPath) && (
                <input
                  type="checkbox"
                  checked={reviewSelectedPaths.includes(node.relPath)}
                  disabled={reviewSelectionLocked}
                  onClick={(event) => event.stopPropagation()}
                  onChange={(event) => {
                    event.stopPropagation();
                    if (!reviewSelectionLocked) onReviewSelectionChange?.(toggleCriminalReviewFile(node.relPath, reviewSelectedPaths));
                  }}
                  aria-label={`选择刑事阅卷文件：${node.relPath}`}
                  title={reviewSelectionLocked ? '当前阅卷批次已锁定文件快照' : `仅选择此 PDF：${node.relPath}`}
                  className="h-3.5 w-3.5 shrink-0 accent-[#a61e3c] cursor-pointer disabled:cursor-not-allowed"
                />
              )}
              <button
                disabled={Boolean(registeringPath)}
                onClick={() => {
                  setFolderSelection(null);
                  if (node.docId) onSelectDoc(node.docId);
                  else if (PREVIEWABLE_EXTENSIONS.has(node.ext || '')) void registerAndPreview(node.relPath);
                  else void openLocal(node.relPath);
                }}
                className="flex min-w-0 flex-1 items-center gap-1.5 text-left cursor-pointer disabled:cursor-wait disabled:opacity-60"
                title={registeringPath === node.relPath ? '正在生成预览，请稍候' : `${node.relPath}${node.docId ? '' : PREVIEWABLE_EXTENSIONS.has(node.ext || '') ? '（点击右侧预览）' : '（点击本地打开）'}`}
              >
                {fileIcon(node, isActive)}
                <span className="truncate text-[11px]">{node.name}</span>
                {isInbox && <AlertTriangle className="h-3 w-3 shrink-0 text-amber-500" />}
              </button>
              {node.docId && (
                confirmDeleteDocId === node.docId ? (
                  <span className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      disabled={deletingDocId === node.docId}
                      onClick={() => setConfirmDeleteDocId(null)}
                      className="rounded border border-slate-300 bg-white px-1.5 py-0.5 text-[10px] text-slate-600 cursor-pointer"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      disabled={deletingDocId === node.docId}
                      onClick={() => void confirmDeleteDoc(node.docId!)}
                      className="rounded bg-rose-700 px-1.5 py-0.5 text-[10px] font-medium text-white cursor-pointer disabled:opacity-50"
                    >
                      {deletingDocId === node.docId ? '处理中…' : '确认删除'}
                    </button>
                  </span>
                ) : (
                  <span className="hidden shrink-0 items-center gap-0.5 group-hover:flex">
                    <button onClick={() => { setConfirmDeleteDocId(null); setRenamingId(node.docId!); setRenameDraft(node.name); }} title="重命名" className="rounded p-0.5 hover:bg-[#f0f3f7] cursor-pointer"><Pencil className="h-3 w-3" /></button>
                    <button onClick={() => setConfirmDeleteDocId(node.docId!)} title="移至回收站" className="rounded p-0.5 hover:bg-rose-500/20 hover:text-rose-400 cursor-pointer"><Trash2 className="h-3 w-3" /></button>
                  </span>
                )
              )}
            </>
          )}
        </div>
        {isDirectory && creatingUnder === node.relPath && (
          <form onSubmit={handleCreateFolder} className="my-1 flex items-center gap-1 pr-1" style={{ paddingLeft: `${Math.min(depth + 1, 8) * 12 + 6}px` }}>
            <input
              autoFocus
              value={newFolderName}
              onChange={(e) => setNewFolderName(e.target.value)}
              placeholder="新建子文件夹名称"
              aria-label="新建子文件夹名称"
              className="min-w-0 flex-1 rounded border border-[#d7b4be] bg-white px-2 py-1 text-[11px] text-slate-800 outline-none focus:border-[#b42343]"
            />
            <button type="submit" disabled={creatingBusy || !newFolderName.trim()} className="rounded bg-[#b42343] p-1 text-white disabled:opacity-45 cursor-pointer" title="创建">
              <Check className="h-3 w-3" />
            </button>
            <button type="button" onClick={() => setCreatingUnder(null)} className="rounded border border-slate-200 bg-white p-1 text-slate-500 cursor-pointer" title="取消">
              <X className="h-3 w-3" />
            </button>
          </form>
        )}
        {isDirectory && isOpen && node.children && <div>{renderNodes(node.children, depth + 1)}</div>}
      </div>
    );
  });

  return (
    <aside
      style={widthPx ? { width: `${widthPx}px` } : undefined}
      className={`folder-sidebar flex shrink-0 select-none flex-col border-r border-[#d7dde7] min-h-0 ${widthPx ? '' : 'w-[244px]'}`}
    >
      <div className="folder-sidebar-header shrink-0 border-b border-[#e4e7ec] px-3.5 py-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[13px] font-semibold text-[#17243a]">案卷目录</span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => {
                setCreatingUnder('');
                setNewFolderName('');
              }}
              className="flex items-center gap-1 rounded-md border border-[#d7dde7] bg-white px-2 py-1 text-[10px] font-medium text-[#334c6d] hover:border-[#a61e3c] hover:text-[#a61e3c] cursor-pointer"
              title="在当前案件根目录下新建子文件夹"
            >
              <FolderPlus className="h-3 w-3" />新建
            </button>
            <button onClick={onRevealCaseFolder} className="flex items-center gap-1 rounded-md border border-[#d7dde7] bg-white px-2 py-1 text-[10px] font-medium text-[#334c6d] hover:border-[#a61e3c] hover:text-[#a61e3c] cursor-pointer" title="在访达中打开当前案件文件夹">
              <FolderOpen className="h-3 w-3" />打开
            </button>
            {onCollapse && (
              <button
                type="button"
                onClick={onCollapse}
                title="收起案卷目录"
                aria-label="收起案卷目录"
                className="flex items-center justify-center rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
              >
                <ChevronsLeft className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>
        <div className="mt-2 flex items-center justify-between gap-2">
          <div className="font-mono text-[10px] text-slate-400">共 {totalRealFiles} 份文件</div>
          {canOpenOcr && (
            <button
              type="button"
              onClick={() => setOcrScope({ caseId, relPath: selectedFolder })}
              className="flex items-center gap-1 rounded-md border border-[#e3cad2] bg-[#fff8fa] px-2 py-1 text-[10px] font-medium text-[#9f1e3a] hover:bg-[#f9edf0] cursor-pointer"
              title={`选择「${selectedFolder}」及子文件夹中要转换的 PDF`}
            >
              <Sparkles className="h-3 w-3" />
              <span>PDF转MD</span>
            </button>
          )}
        </div>
        <div className="relative mt-3">
          <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#8391a7]" />
          <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="搜文件名或目录" aria-label="搜文件名或目录" className="folder-search h-9 w-full rounded-md pl-8 pr-3 text-[11px] focus:outline-none" />
        </div>
        {creatingUnder === '' && (
          <form onSubmit={handleCreateFolder} className="mt-2.5 flex items-center gap-1">
            <input
              autoFocus
              value={newFolderName}
              onChange={(e) => setNewFolderName(e.target.value)}
              placeholder="输入根目录子文件夹名称"
              aria-label="新子文件夹名称"
              className="min-w-0 flex-1 rounded border border-[#d7b4be] bg-white px-2 py-1 text-[11px] text-slate-800 outline-none focus:border-[#b42343]"
            />
            <button type="submit" disabled={creatingBusy || !newFolderName.trim()} className="rounded bg-[#b42343] p-1.5 text-white disabled:opacity-45 cursor-pointer" title="创建">
              <Check className="h-3 w-3" />
            </button>
            <button type="button" onClick={() => setCreatingUnder(null)} className="rounded border border-slate-200 bg-white p-1.5 text-slate-500 cursor-pointer" title="取消">
              <X className="h-3 w-3" />
            </button>
          </form>
        )}
      </div>
      <div className="flex-1 overflow-y-auto thin-scroll p-2">
        {registeringPath && (
          <div role="status" className="mb-2 flex items-start gap-2 rounded-md border border-blue-100 bg-blue-50 px-3 py-2 text-[11px] leading-5 text-blue-800">
            <Loader2 className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin" />
            <span>正在读取「{registeringPath.split('/').pop()}」并生成预览，首次扫描件可能需要十几秒，请勿重复点击…</span>
          </div>
        )}
        {loading && <div className="px-3 py-3 text-[11px] text-slate-400">正在读取真实目录…</div>}
        {error && <div className="mb-2 rounded-md bg-rose-50 px-3 py-2 text-[11px] leading-5 text-rose-700">{error}</div>}
        {!loading && !visibleFiles.length && <div className="px-3 py-8 text-center text-[11px] text-slate-400">{search ? '仅按文件名或目录名检索：没有匹配项（不会检索正文，正文含词也不代表无命中）' : '本案目录暂无文件，可在上方选择文件，或从收件箱归档材料'}</div>}
        {renderNodes(visibleFiles)}
      </div>
      <div className="flex shrink-0 items-center gap-2 border-t border-[#dce1e9] bg-white px-3 py-2.5 text-[10px] text-slate-500">
        <HardDrive className="h-3 w-3 shrink-0 text-[#8795a8]" />
        <span className="truncate font-mono" title={rootPath}>{rootPath.split('/').slice(-2).join('/')}</span>
      </div>
      {activeOcrFolder && (
        <CaseOcrModal
          key={`${caseId}/${activeOcrFolder}`}
          caseId={caseId}
          folderRelPath={activeOcrFolder}
          onClose={() => setOcrScope(null)}
          onCompleted={refresh}
          onOpenLogPreview={(logRelPath) => registerAndPreview(logRelPath)}
        />
      )}
    </aside>
  );
};
