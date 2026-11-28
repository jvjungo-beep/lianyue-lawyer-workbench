import React, { useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  ExternalLink,
  FileImage,
  FileText,
  Folder,
  FolderOpen,
  Pencil,
  Search,
  Trash2,
  AlertTriangle,
  HardDrive
} from 'lucide-react';
import {
  INBOX_FOLDER_PATH,
  LITIGATION_TEMPLATES,
  type CaseDocument,
  type LitigationTemplateKey
} from '@litigation/shared';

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
  onRevealCaseFolder: () => void;
}

export const FolderTree: React.FC<FolderTreeProps> = ({
  rootPath,
  templateKey,
  documents,
  selectedDocId,
  onSelectDoc,
  onMoveDoc,
  onDropExternalFilesToFolder,
  onRenameDoc,
  onDeleteDoc,
  onRevealCaseFolder
}) => {
  const [search, setSearch] = useState('');
  const [expandedL1, setExpandedL1] = useState<Record<string, boolean>>({
    '01_基础信息与代理手续': false,
    '02_我方提交材料': true,
    '03_对方提交材料': true,
    '04_法院程序文件': true,
    '05_办案工作底稿': true,
    '06_待确认收件箱': true
  });
  const [expandedL2, setExpandedL2] = useState<Record<string, boolean>>({});
  const [dragOverFolder, setDragOverFolder] = useState<{ path: string; isExternal: boolean } | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');

  const schema = LITIGATION_TEMPLATES[templateKey] || LITIGATION_TEMPLATES.civil_first;

  const docsByFolder = useMemo(() => {
    const q = search.trim().toLowerCase();
    const map = new Map<string, CaseDocument[]>();
    for (const d of documents) {
      if (
        q &&
        !d.fileName.toLowerCase().includes(q) &&
        !d.originalFileName.toLowerCase().includes(q) &&
        !(d.docType || '').toLowerCase().includes(q) &&
        !(d.summary || '').toLowerCase().includes(q)
      ) {
        continue;
      }
      const list = map.get(d.folderPath) || [];
      list.push(d);
      map.set(d.folderPath, list);
    }
    return map;
  }, [documents, search]);

  const fileIcon = (doc: CaseDocument, active = false) => {
    const ext = doc.ext.toLowerCase();
    const color = active ? 'text-[#a61e3c]' : 'text-[#7b8ba3]';
    if (['.png', '.jpg', '.jpeg', '.webp'].includes(ext)) {
      return <FileImage className={`h-3.5 w-3.5 shrink-0 ${active ? 'text-[#a61e3c]' : 'text-[#a36a32]'}`} />;
    }
    if (['.docx', '.doc', '.wps'].includes(ext)) {
      return <FileText className={`h-3.5 w-3.5 shrink-0 ${active ? 'text-[#365778]' : 'text-[#41658e]'}`} />;
    }
    if (ext === '.pdf') {
      return <FileText className="h-3.5 w-3.5 shrink-0 text-[#a8324c]" />;
    }
    return <FileText className={`h-3.5 w-3.5 shrink-0 ${color}`} />;
  };

  const commitRename = async (docId: string) => {
    const trimmed = renameDraft.trim();
    setRenamingId(null);
    if (!trimmed) return;
    await onRenameDoc(docId, trimmed);
  };

  return (
    <aside className="folder-sidebar flex w-[278px] shrink-0 select-none flex-col border-r border-[#d7dde7] min-h-0">
      <div className="folder-sidebar-header shrink-0 border-b border-[#e4e7ec] px-4 py-4">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[13px] font-semibold text-[#17243a]">案卷目录</span>
          <button
            onClick={onRevealCaseFolder}
            className="flex items-center gap-1 rounded-md border border-[#d7dde7] bg-white px-2 py-1.5 text-[10px] font-medium text-[#334c6d] hover:border-[#a61e3c] hover:text-[#a61e3c] cursor-pointer"
            title="在访达中打开当前案件文件夹"
          >
            <FolderOpen className="h-3 w-3" />
            打开文件夹
          </button>
        </div>
        <div className="mt-1 font-mono text-[10px] text-slate-400">{documents.length} 份材料</div>
        <div className="relative mt-3">
          <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#8391a7]" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="搜索案卷材料"
            aria-label="搜索案卷材料"
            className="folder-search h-9 w-full rounded-md pl-8 pr-3 text-[11px] focus:outline-none"
          />
        </div>
      </div>

      <div className="flex-1 space-y-1.5 overflow-y-auto thin-scroll p-3 text-xs">
        {schema.folders.map((l1, l1Index) => {
          const l1DocsCount = l1.children.reduce(
            (sum, l2) => sum + (docsByFolder.get(l2.id)?.length || 0),
            0
          );
          const isInbox = l1.id.startsWith('06_');
          const isL1Open = Boolean(search.trim()) || (expandedL1[l1.id] ?? true);

          return (
            <div key={l1.id} className="space-y-0.5">
              <button
                onClick={() => setExpandedL1((prev) => ({ ...prev, [l1.id]: !isL1Open }))}
                className="flex w-full items-center justify-between rounded-md px-2 py-2 text-left font-medium text-[#263a56] hover:bg-[#e8ecf2] cursor-pointer"
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  {isL1Open ? (
                    <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[#8a98ab]" />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[#8a98ab]" />
                  )}
                  <span className="mr-0.5 font-mono text-[9px] font-normal text-[#a0abba]">
                    {String(l1Index + 1).padStart(2, '0')}
                  </span>
                  <span className="truncate">{l1.name}</span>
                </span>
                <span
                  className={`ml-1 shrink-0 rounded-sm px-1.5 py-0.5 font-mono text-[10px] ${
                    isInbox && l1DocsCount > 0
                      ? 'bg-[#b42343] font-semibold text-white'
                      : 'bg-[#e7ebf1] text-[#78879b]'
                  }`}
                >
                  {l1DocsCount}
                </span>
              </button>

              {isL1Open && (
                <div className="ml-[15px] space-y-0.5 border-l border-[#dbe1e9] pl-2">
                  {l1.children.map((l2) => {
                    const folderDocs = docsByFolder.get(l2.id) || [];
                    const isL2Open = Boolean(search.trim()) || (expandedL2[l2.id] ?? true);
                    const isDropTarget = dragOverFolder?.path === l2.id;
                    const isExternalDrop = isDropTarget && dragOverFolder?.isExternal;

                    return (
                      <div
                        key={l2.id}
                        onDragOver={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          const isExt = e.dataTransfer.types.includes('Files');
                          setDragOverFolder({ path: l2.id, isExternal: isExt });
                        }}
                        onDragLeave={(e) => {
                          if (e.currentTarget.contains(e.relatedTarget as Node)) return;
                          setDragOverFolder((cur) => (cur?.path === l2.id ? null : cur));
                        }}
                        onDrop={async (e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          setDragOverFolder(null);
                          if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
                            await onDropExternalFilesToFolder(Array.from(e.dataTransfer.files), l2.id);
                            return;
                          }
                          const draggedDocId = e.dataTransfer.getData('text/litigation-doc-id');
                          if (draggedDocId) await onMoveDoc(draggedDocId, l2.id);
                        }}
                        className={`rounded-md transition-colors ${
                          isExternalDrop
                            ? 'bg-[#f5e4e9] ring-1 ring-[#b42343]'
                            : isDropTarget
                              ? 'bg-[#e7edf5] ring-1 ring-[#6c83a4]'
                              : ''
                        }`}
                      >
                        <button
                          onClick={() => setExpandedL2((prev) => ({ ...prev, [l2.id]: !isL2Open }))}
                          className="flex w-full items-center justify-between rounded px-2 py-1.5 text-left text-[#586a82] hover:bg-[#e9edf3] cursor-pointer"
                          title={`${l2.description}（支持直接从桌面拖入文件到此目录）`}
                        >
                          <span className="flex min-w-0 items-center gap-1.5">
                            {isL2Open ? (
                              <FolderOpen className="h-3.5 w-3.5 shrink-0 text-[#8795a8]" />
                            ) : (
                              <Folder className="h-3.5 w-3.5 shrink-0 text-[#8795a8]" />
                            )}
                            <span className="truncate">{l2.name}</span>
                          </span>
                          {isExternalDrop ? (
                            <span className="shrink-0 rounded-sm bg-[#b42343] px-1.5 py-0.5 text-[9px] text-white">松手存入</span>
                          ) : (
                            folderDocs.length > 0 && (
                              <span className="shrink-0 font-mono text-[10px] text-[#98a4b4]">{folderDocs.length}</span>
                            )
                          )}
                        </button>

                        {isL2Open && folderDocs.length > 0 && (
                          <div className="mb-1 mt-0.5 space-y-0.5 pl-2">
                            {folderDocs.map((doc) => {
                              const isActive = doc.id === selectedDocId;
                              return (
                                <div
                                  key={doc.id}
                                  draggable
                                  onDragStart={(e) => {
                                    e.dataTransfer.setData('text/litigation-doc-id', doc.id);
                                    e.dataTransfer.effectAllowed = 'move';
                                  }}
                                  onClick={() => onSelectDoc(doc.id)}
                                  className={`group flex cursor-pointer items-center justify-between gap-1 border-l-2 px-2 py-2 transition-colors ${
                                    isActive
                                      ? 'rounded-r-md border-[#b42343] bg-[#f9edf0] font-medium text-[#8f1c36]'
                                      : 'rounded-md border-transparent text-[#4a5c73] hover:bg-[#eef1f5]'
                                  }`}
                                  title={`${doc.fileName}\n原名：${doc.originalFileName}${doc.summary ? `\n摘要：${doc.summary}` : ''}`}
                                >
                                  {renamingId === doc.id ? (
                                    <input
                                      autoFocus
                                      value={renameDraft}
                                      onClick={(e) => e.stopPropagation()}
                                      onChange={(e) => setRenameDraft(e.target.value)}
                                      onBlur={() => commitRename(doc.id)}
                                      onKeyDown={(e) => {
                                        if (e.key === 'Enter') commitRename(doc.id);
                                        if (e.key === 'Escape') setRenamingId(null);
                                      }}
                                      className="min-w-0 flex-1 rounded border border-[#9ba9bb] bg-white px-1 py-0.5 text-xs text-slate-900 focus:outline-none"
                                    />
                                  ) : (
                                    <>
                                      <div className="flex min-w-0 flex-1 items-center gap-1.5">
                                        {fileIcon(doc, isActive)}
                                        <span className="truncate">{doc.fileName}</span>
                                        {doc.folderPath === INBOX_FOLDER_PATH && (
                                          <AlertTriangle className="h-3 w-3 shrink-0 text-amber-500" />
                                        )}
                                      </div>
                                      <div className={`hidden shrink-0 items-center gap-0.5 group-hover:flex ${isActive ? 'text-slate-300' : 'text-slate-500'}`}>
                                        <button
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            setRenamingId(doc.id);
                                            setRenameDraft(doc.fileName);
                                          }}
                                          title="重命名"
                                          className="rounded p-0.5 hover:bg-black/10 cursor-pointer"
                                        >
                                          <Pencil className="h-3 w-3" />
                                        </button>
                                        <button
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            if (confirm(`确认将「${doc.fileName}」移至本案回收站？`)) onDeleteDoc(doc.id);
                                          }}
                                          title="移至回收站"
                                          className="rounded p-0.5 hover:bg-rose-500/20 hover:text-rose-400 cursor-pointer"
                                        >
                                          <Trash2 className="h-3 w-3" />
                                        </button>
                                      </div>
                                    </>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}

        {search.trim() && documents.length > 0 && docsByFolder.size === 0 && (
          <div className="px-3 py-8 text-center text-[11px] text-slate-400">没有找到匹配材料</div>
        )}
      </div>

      <div className="flex shrink-0 items-center justify-between gap-2 border-t border-[#dce1e9] bg-white px-3 py-3 text-[10px] text-slate-500">
        <span className="flex min-w-0 items-center gap-1.5">
          <HardDrive className="h-3 w-3 shrink-0 text-[#8795a8]" />
          <span className="truncate font-mono" title={rootPath}>{rootPath.split('/').slice(-2).join('/')}</span>
        </span>
        <button
          onClick={onRevealCaseFolder}
          className="flex shrink-0 items-center gap-1 font-medium text-[#334c6d] hover:text-[#a61e3c] cursor-pointer"
        >
          访达打开
          <ExternalLink className="h-3 w-3" />
        </button>
      </div>
    </aside>
  );
};
