import React, { useEffect, useMemo, useRef, useState } from 'react';
import { marked } from 'marked';
import {
  AtSign,
  Check,
  FileUp,
  FolderArchive,
  Loader2,
  RotateCcw,
  Send,
  Sparkles,
  Trash2,
  Wrench,
  X
} from 'lucide-react';
import {
  getAllValidFolderPaths,
  type ArchiveProposalItem,
  type CaseDocument,
  type ChatMessageRecord,
  type LitigationTemplateKey,
  type SkillInfo
} from '@litigation/shared';
import type { ExternalFileRef } from '../externalFileRefs';

interface ChatWorkspaceProps {
  caseId: string;
  templateKey: LitigationTemplateKey;
  messages: ChatMessageRecord[];
  skills: SkillInfo[];
  activeSkillId: string;
  selectedDoc: CaseDocument | null;
  uploading: boolean;
  uploadStatusText: string;
  streamingText: string;
  streamingStatus: string;
  streamingTools: Array<{ name: string; status: string; summary?: string }>;
  isStreaming: boolean;
  hideComposer?: boolean;
  onChangeSkill: (skillId: string) => void;
  onToggleSkill: (skillId: string, enabled: boolean) => Promise<void>;
  onUploadFiles: (files: File[], opts: { autoApply: boolean; forceMineru: boolean }) => Promise<void>;
  onReferenceFiles: (files: File[], transfer: DataTransfer) => void;
  onRemoveIngestedDocuments: (docIds: string[], messageId: string) => Promise<void>;
  externalRefs: ExternalFileRef[];
  onRemoveExternalRef: (id: string) => void;
  onConfirmProposal: (messageId: string, docId: string, targetFolderPath: string, newFileName: string) => Promise<void>;
  onRevertBatch: (batchId: string, messageId: string) => Promise<void>;
  onSendChat: (message: string, referencedDocIds: string[]) => Promise<void>;
  onClearChat: () => Promise<void>;
  onJumpCitation: (docId: string, pageNumber: number) => void;
}

const CITATION_REGEX = /\[\[ref:([^#\]]+)(?:#page=(\d+))?\|([^\]]+)\]\]/g;

function escapeHtmlAttr(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function renderMarkdownWithCitationsHtml(text: string): string {
  const withButtons = text.replace(CITATION_REGEX, (_full, docId: string, page: string | undefined, label: string) => {
    const safeDoc = escapeHtmlAttr(docId.trim());
    const safePage = escapeHtmlAttr(String(Number(page || 1)));
    const safeLabel = escapeHtmlAttr(label.trim());
    return `<button type="button" data-cite-doc="${safeDoc}" data-cite-page="${safePage}" class="cite-pill" title="点击在右侧预览并跳转至第 ${safePage} 页">${safeLabel}</button>`;
  });
  return marked.parse(withButtons, { async: false, gfm: true, breaks: true }) as string;
}

const MarkdownMessage: React.FC<{
  text: string;
  onJumpCitation: (docId: string, pageNumber: number) => void;
}> = ({ text, onJumpCitation }) => {
  const html = useMemo(() => renderMarkdownWithCitationsHtml(text), [text]);
  return (
    <div
      className="legal-md text-[13px] leading-relaxed text-slate-700"
      onClick={(e) => {
        const target = (e.target as HTMLElement).closest('button[data-cite-doc]') as HTMLButtonElement | null;
        if (!target) return;
        const docId = target.getAttribute('data-cite-doc');
        const page = Number(target.getAttribute('data-cite-page') || 1);
        if (docId) onJumpCitation(docId, page);
      }}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
};

export const ChatWorkspace: React.FC<ChatWorkspaceProps> = ({
  templateKey,
  messages,
  skills,
  activeSkillId,
  selectedDoc,
  uploading,
  uploadStatusText,
  streamingText,
  streamingStatus,
  streamingTools,
  isStreaming,
  hideComposer = false,
  onChangeSkill,
  onToggleSkill,
  onUploadFiles,
  onReferenceFiles,
  onRemoveIngestedDocuments,
  externalRefs,
  onRemoveExternalRef,
  onConfirmProposal,
  onRevertBatch,
  onSendChat,
  onClearChat,
  onJumpCitation
}) => {
  const [input, setInput] = useState('');
  const [referencedDocs, setReferencedDocs] = useState<Array<{ id: string; name: string }>>([]);
  const [isDraggingOver, setIsDraggingOver] = useState(false);
  const [proposalEdits, setProposalEdits] = useState<Record<string, { folder: string; name: string }>>({});

  const fileInputRef = useRef<HTMLInputElement>(null);
  const scrollEndRef = useRef<HTMLDivElement>(null);

  const validFolders = useMemo(() => getAllValidFolderPaths(templateKey), [templateKey]);
  const enabledSkills = useMemo(() => skills.filter((s) => s.enabled), [skills]);
  const activeSkill = useMemo(
    () => skills.find((s) => s.id === activeSkillId) || enabledSkills[0],
    [skills, activeSkillId, enabledSkills]
  );

  useEffect(() => {
    const container = scrollEndRef.current?.parentElement;
    if (!container) return;
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    container.scrollTo({ top: container.scrollHeight, behavior: reducedMotion ? 'auto' : 'smooth' });
  }, [messages.length, streamingText, uploading]);

  // A file dropped anywhere in the conversation area is only a reference.
  // Nothing is uploaded, parsed or written into the case folder here.
  const handleReferenceFiles = (fileList: FileList | null, transfer: DataTransfer) => {
    setIsDraggingOver(false);
    if (!fileList || fileList.length === 0) return;
    onReferenceFiles(Array.from(fileList), transfer);
  };

  // Explicit "select files to ingest" action — the lawyer has asked for it.
  const handleExplicitUpload = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    await onUploadFiles(Array.from(fileList), { autoApply: true, forceMineru: false });
  };

  const handleSubmit = async () => {
    const trimmed = input.trim();
    if (!trimmed || isStreaming) return;
    const refIds = referencedDocs.map((d) => d.id);
    setInput('');
    setReferencedDocs([]);
    await onSendChat(trimmed, refIds);
  };

  const attachCurrentDoc = () => {
    if (!selectedDoc) return;
    setReferencedDocs((prev) =>
      prev.some((d) => d.id === selectedDoc.id)
        ? prev
        : [...prev, { id: selectedDoc.id, name: selectedDoc.fileName }]
    );
  };

  const getProposalEdit = (p: ArchiveProposalItem) =>
    proposalEdits[p.docId] || { folder: p.targetFolderPath, name: p.suggestedFileName };

  return (
    <main
      className="chat-workspace relative flex min-w-[380px] flex-1 flex-col min-h-0"
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          setIsDraggingOver(true);
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget.contains(e.relatedTarget as Node)) return;
        setIsDraggingOver(false);
      }}
      onDrop={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          handleReferenceFiles(e.dataTransfer.files, e.dataTransfer);
        }
      }}
    >
      {isDraggingOver && (
        <div className="pointer-events-none absolute inset-3 z-30 flex flex-col items-center justify-center gap-3 rounded-xl border-2 border-dashed border-[#b42343] bg-white/95 backdrop-blur-sm">
          <div className="flex h-14 w-14 items-center justify-center rounded-full bg-[#f9edf0] text-[#b42343]">
            <FileUp className="h-7 w-7" />
          </div>
          <div className="text-sm font-semibold text-[#17243a]">松手仅引用文件路径，不会解析或加入案卷</div>
          <div className="text-xs text-slate-500">需要收录并解析时，请点「选择文件收录进案卷」或「收材料」</div>
        </div>
      )}

      <div className="mx-4 mt-4 flex shrink-0 items-center justify-between gap-3 rounded-lg border border-[#d9dfe9] bg-white px-4 py-3 shadow-[0_2px_8px_rgba(19,35,62,0.035)]">
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-[#f9edf0] text-[#ad2140]">
            {uploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileUp className="h-4 w-4" />}
          </div>
          <div className="min-w-0">
            <div className="truncate text-xs font-medium text-[#253a59]">
              {uploading ? uploadStatusText || '正在解析与智能归档…' : '拖入文件仅引用路径，不会自动收录或解析'}
            </div>
            <div className="mt-1 text-[10px] text-slate-500">
              收录并解析请点「选择文件收录进案卷」或「收材料」；收录后可在本卡片撤销
            </div>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <input
            ref={fileInputRef}
            type="file"
            multiple
            className="hidden"
            onChange={(e) => {
              void handleExplicitUpload(e.target.files);
              e.target.value = '';
            }}
          />
          {hideComposer && messages.length > 0 && (
            <button
              type="button"
              onClick={() => {
                if (confirm('清空当前案件的对话记录？（不会删除任何案卷文件）')) void onClearChat();
              }}
              className="flex items-center gap-1 rounded-md border border-slate-200 px-2.5 py-2 text-[11px] text-slate-500 hover:bg-[#f9edf0] hover:text-[#a61e3c] cursor-pointer"
            >
              <Trash2 className="h-3.5 w-3.5" />
              清空记录
            </button>
          )}
          <button
            disabled={uploading}
            onClick={() => fileInputRef.current?.click()}
            className="brand-primary px-3.5 py-2 text-[11px] font-medium text-white disabled:opacity-50 cursor-pointer"
          >
            选择文件收录进案卷
          </button>
        </div>
      </div>

      <div className="flex-1 space-y-4 overflow-y-auto thin-scroll px-4 py-4" aria-live="polite">
        {messages.length === 0 && !isStreaming && (
          <div className="mx-auto mt-8 max-w-xl rounded-xl border border-[#dfe4eb] bg-white p-6 shadow-[0_5px_20px_rgba(19,35,62,0.04)]">
            <div className="flex items-start gap-4">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-[#ead8de] bg-[#f9edf0]">
                <Sparkles className="h-5 w-5 text-[#b42343]" />
              </div>
              <div>
                <h2 className="text-[15px] font-semibold text-[#17243a]">开始办理当前诉讼案件</h2>
                <p className="mt-2 text-xs leading-6 text-slate-500">
                  拖入合同扫描件、聊天截图、起诉状或法院传票，系统将完成 OCR、主体识别和规范归档；也可以直接选择一项工作开始。
                </p>
              </div>
            </div>
            <div className="mt-5 grid gap-2 border-t border-[#edf0f4] pt-4">
              {[
                '梳理本案全部材料并指出缺少哪些关键举证',
                '检查待确认收件箱中的材料并给出归档建议',
                '遍历我方证据材料并生成正式《证据清单》Word'
              ].map((prompt, index) => (
                <button
                  key={prompt}
                  onClick={() => setInput(prompt)}
                  className="flex items-center gap-3 rounded-md border border-transparent bg-[#f6f8fa] px-3 py-2.5 text-left text-[11px] text-[#42526a] hover:border-[#d8e0eb] hover:bg-[#f0f3f7] cursor-pointer"
                >
                  <span className="font-mono text-[9px] text-[#a61e3c]">0{index + 1}</span>
                  {prompt}
                </button>
              ))}
            </div>
          </div>
        )}

        {messages.map((msg) => {
          if (msg.role === 'user') {
            return (
              <div key={msg.id} className="flex justify-end">
                <div className="max-w-[85%] rounded-xl rounded-tr-sm border border-[#ead8de] bg-[#f9edf0] px-4 py-3 text-xs leading-relaxed text-[#64283a] shadow-[0_2px_8px_rgba(102,42,59,0.05)]">
                  {msg.skillId && msg.skillId !== 'case-qa' && (
                    <span className="mr-2 inline-block rounded-sm border border-[#e7c9d2] bg-white/70 px-1.5 py-0.5 text-[10px] text-[#9f1e3a]">
                      {skills.find((s) => s.id === msg.skillId)?.displayName || msg.skillId}
                    </span>
                  )}
                  <span className="whitespace-pre-wrap">{msg.content}</span>
                </div>
              </div>
            );
          }

          if (msg.metadata?.type === 'archive_batch' && msg.metadata.proposals) {
            const batchId = msg.metadata.batchId || '';
            const proposals = msg.metadata.proposals;
            const hasAutoApplied = proposals.some((p) => p.autoApplied && p.status !== 'reverted' && p.status !== 'removed');
            const removableDocIds = proposals
              .filter((p) => p.docId && !['duplicate', 'error', 'removed'].includes(p.status))
              .map((p) => p.docId);
            const removeIngested = async (docIds: string[]) => {
              if (docIds.length === 0) return;
              if (!confirm('确定撤销本次收录？这些文件会从案卷移入本机回收站（.litigation_index/trash，可恢复），并清除本次解析索引。')) return;
              await onRemoveIngestedDocuments(docIds, msg.id);
            };

            return (
              <div key={msg.id} className="space-y-3 rounded-xl border border-[#d7dde7] bg-white p-4 text-xs shadow-[0_4px_18px_rgba(19,35,62,0.04)]">
                <div className="flex items-center justify-between border-b border-[#edf0f4] pb-3">
                  <div className="flex items-center gap-2 font-semibold text-[#17243a]">
                    <span className="flex h-7 w-7 items-center justify-center rounded-md bg-[#f9edf0] text-[#a61e3c]">
                      <FolderArchive className="h-4 w-4" />
                    </span>
                    <span>{msg.content}</span>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {hasAutoApplied && batchId && (
                      <button
                        onClick={() => onRevertBatch(batchId, msg.id)}
                        className="btn-secondary flex items-center gap-1 px-2 py-1.5 text-[10px] cursor-pointer"
                      >
                        <RotateCcw className="h-3 w-3" />
                        撤销自动归档
                      </button>
                    )}
                    {removableDocIds.length > 0 && (
                      <button
                        onClick={() => void removeIngested(removableDocIds)}
                        title="撤销本次收录：文件移入本机回收站并清除解析索引"
                        className="flex items-center gap-1 rounded-md border border-rose-200 bg-rose-50 px-2 py-1.5 text-[10px] font-medium text-rose-700 hover:bg-rose-100 cursor-pointer"
                      >
                        <RotateCcw className="h-3 w-3" />
                        撤销本次收录
                      </button>
                    )}
                  </div>
                </div>

                <div className="space-y-2.5">
                  {proposals.map((p) => {
                    const edit = getProposalEdit(p);
                    return (
                      <div key={p.docId + p.originalFileName} className="space-y-2 rounded-lg border border-[#e1e6ed] bg-[#f7f8fa] p-3">
                        <div className="flex items-center justify-between gap-2">
                          <button
                            onClick={() => onJumpCitation(p.docId, 1)}
                            className="truncate text-left text-slate-500 hover:text-[#a61e3c] hover:underline cursor-pointer"
                            title="点击在右侧预览此文件"
                          >
                            原件：{p.originalFileName}
                          </button>
                          <div className="flex shrink-0 items-center gap-1.5">
                            <span className="rounded-sm border border-[#dfe4eb] bg-white px-1.5 py-0.5 text-[10px] text-slate-600">{p.docType}</span>
                            {p.status === 'duplicate' ? (
                              <span className="rounded-sm bg-slate-200 px-1.5 py-0.5 text-[10px] text-slate-700">重复跳过</span>
                            ) : p.status === 'error' ? (
                              <span className="rounded-sm bg-rose-100 px-1.5 py-0.5 text-[10px] text-rose-700">解析失败</span>
                            ) : p.status === 'removed' ? (
                              <span className="rounded-sm bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-500">已撤销收录</span>
                            ) : (
                              <span className={`rounded-sm px-1.5 py-0.5 text-[10px] ${p.needsReview ? 'bg-amber-100 text-amber-800' : 'bg-emerald-100 text-emerald-800'}`}>
                                {p.needsReview ? '需要确认' : p.status === 'confirmed' ? '已确认归档' : '可确认归档'}
                              </span>
                            )}
                            {p.docId && !['duplicate', 'error', 'removed'].includes(p.status) && (
                              <button
                                onClick={() => void removeIngested([p.docId])}
                                title="撤销这一份的收录：移入本机回收站并清除解析索引"
                                className="flex items-center gap-0.5 rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[10px] text-slate-500 hover:border-rose-200 hover:text-rose-700 cursor-pointer"
                              >
                                <Trash2 className="h-3 w-3" />
                                移除
                              </button>
                            )}
                          </div>
                        </div>

                        {p.status !== 'duplicate' && p.status !== 'error' && p.status !== 'removed' && (
                          <>
                            <div className="flex items-center gap-2">
                              <span className="shrink-0 text-slate-400">规范名</span>
                              <input
                                value={edit.name}
                                onChange={(e) =>
                                  setProposalEdits((prev) => ({
                                    ...prev,
                                    [p.docId]: { ...edit, name: e.target.value }
                                  }))
                                }
                                className="form-input flex-1 px-2 py-1.5 text-xs font-medium"
                              />
                            </div>
                            <div className="text-[11px] leading-5 text-slate-600">
                              <span className="text-slate-400">归档依据：</span>
                              {p.reason}
                              {p.visualNotes ? ` · ${p.visualNotes}` : ''}
                            </div>
                            <div className="flex items-center justify-between gap-2 pt-1">
                              <select
                                value={edit.folder}
                                onChange={(e) =>
                                  setProposalEdits((prev) => ({
                                    ...prev,
                                    [p.docId]: { ...edit, folder: e.target.value }
                                  }))
                                }
                                className="form-input flex-1 px-2 py-1.5 text-xs"
                              >
                                {validFolders.map((vf) => (
                                  <option key={vf.path} value={vf.path}>{vf.label}</option>
                                ))}
                              </select>
                              <button
                                onClick={() => onConfirmProposal(p.docId ? msg.id : '', p.docId, edit.folder, edit.name)}
                                className={`flex shrink-0 items-center gap-1 rounded-md px-3 py-2 text-xs font-medium cursor-pointer ${
                                  p.status === 'confirmed'
                                    ? 'border border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
                                    : 'brand-primary text-white'
                                }`}
                              >
                                <Check className="h-3.5 w-3.5" />
                                {p.status === 'confirmed' ? '更新目录/名称' : '确认归档'}
                              </button>
                            </div>
                          </>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          }

          return (
            <div key={msg.id} className="space-y-3 rounded-xl border border-[#dfe4eb] border-l-2 border-l-[#31496b] bg-white p-4 text-xs text-slate-800 shadow-[0_4px_18px_rgba(19,35,62,0.035)]">
              <div className="flex items-center justify-between border-b border-[#edf0f4] pb-2.5 text-[10px] text-slate-500">
                <span className="flex items-center gap-1.5 font-medium text-[#334c6d]">
                  <Sparkles className="h-3.5 w-3.5 text-[#a61e3c]" />
                  诉讼助手 · {skills.find((s) => s.id === msg.skillId)?.displayName || '案卷溯源问答'}
                </span>
                <span className="rounded-sm bg-[#f0f3f7] px-1.5 py-0.5 text-[9px] text-slate-500">处理结果</span>
              </div>

              {msg.metadata?.toolTrace && msg.metadata.toolTrace.length > 0 && (
                <details className="text-[10px] text-slate-500">
                  <summary className="cursor-pointer">查看处理过程</summary>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {msg.metadata.toolTrace.map((t, i) => (
                      <span key={i} className="rounded-sm border border-[#dfe4eb] bg-[#f6f8fa] px-2 py-1">
                        {t.summary || t.name}
                      </span>
                    ))}
                  </div>
                </details>
              )}

              <MarkdownMessage text={msg.content} onJumpCitation={onJumpCitation} />
            </div>
          );
        })}

        {isStreaming && (
          <div className="space-y-3 rounded-xl border border-[#d7dde7] bg-white p-4 text-xs shadow-[0_4px_18px_rgba(19,35,62,0.035)]">
            <div className="flex items-center gap-2 text-[#42526a]">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[#b42343]" />
              <span>{streamingStatus || '正在检索案卷与推理…'}</span>
            </div>
            {!streamingText && (
              <div className="space-y-2 pt-1">
                <div className="skeleton h-2.5 w-3/4 rounded-full" />
                <div className="skeleton h-2.5 w-1/2 rounded-full" />
              </div>
            )}
            {streamingTools.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {streamingTools.map((t, i) => (
                  <span key={i} className="flex items-center gap-1 rounded-sm border border-[#eadfc9] bg-[#fff9ed] px-2 py-1 text-[10px] text-[#83561f]">
                    <Wrench className="h-3 w-3" />
                    {t.name} {t.summary ? `· ${t.summary}` : t.status === 'running' ? '…' : '已完成'}
                  </span>
                ))}
              </div>
            )}
            {streamingText && <MarkdownMessage text={streamingText} onJumpCitation={onJumpCitation} />}
          </div>
        )}

        <div ref={scrollEndRef} />
      </div>

      {!hideComposer && (
      <div className="chat-composer shrink-0 space-y-2.5 border-t border-[#d9dfe9] px-4 pb-4 pt-3">
        <div className="flex items-center gap-1.5 overflow-x-auto thin-scroll pb-0.5" aria-label="常用办案工作">
          <span className="mr-1 shrink-0 text-[10px] font-medium tracking-wide text-slate-400">常用工作</span>
          {[
            {
              id: 'case-qa',
              label: '问本案材料',
              prompt: '梳理本案已有材料，列出需要我处理的事项，并给出对应原件位置'
            },
            {
              id: 'doc-deep-read',
              label: '读这份材料',
              prompt: '精读当前引用的材料，提取关键内容、日期、金额、形式瑕疵和需要我处理的事项'
            },
            {
              id: 'evidence-list',
              label: '生成证据目录',
              prompt: '整理我方现有证据并生成《证据清单》Word，先核对材料与证明目的'
            },
            {
              id: 'case-archive',
              label: '整理待归档材料',
              prompt: '检查待确认收件箱，逐项给出归档建议；归属不清的不要自行移动'
            }
          ].map((action) => {
            const active = activeSkillId === action.id;
            return (
              <button
                key={action.id}
                onClick={() => {
                  onChangeSkill(action.id);
                  if (action.id === 'doc-deep-read') attachCurrentDoc();
                  setInput(action.prompt);
                }}
                aria-pressed={active}
                className={`shrink-0 rounded-md border px-2.5 py-1.5 text-[11px] cursor-pointer ${
                  active ? 'border-[#e2bdc8] bg-[#f9edf0] font-medium text-[#9f1e3a]' : 'border-[#dfe4eb] bg-white text-[#52647c] hover:border-[#cbd3de] hover:bg-[#f0f3f7]'
                }`}
              >
                {action.label}
              </button>
            );
          })}
        </div>

        <div className="rounded-lg border border-[#ccd5e2] bg-white p-3 shadow-[0_3px_14px_rgba(19,35,62,0.035)] transition-colors focus-within:border-[#a61e3c]">
          {referencedDocs.length > 0 && (
            <div className="mb-2 flex flex-wrap gap-1.5">
              {referencedDocs.map((rd) => (
                <span key={rd.id} className="inline-flex items-center gap-1 rounded-sm border border-[#ccd8e8] bg-[#f0f4fa] px-2 py-1 text-[10px] text-[#365778]">
                  @{rd.name}
                  <button
                    onClick={() => setReferencedDocs((prev) => prev.filter((x) => x.id !== rd.id))}
                    className="hover:text-[#a61e3c] cursor-pointer"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ))}
            </div>
          )}

          {externalRefs.length > 0 && (
            <div className="mb-2 flex flex-wrap items-center gap-1.5" aria-label="引用的外部文件">
              <span className="text-[10px] font-medium text-[#9f1e3a]">仅引用 · 未加入案卷 · 未解析</span>
              {externalRefs.map((ref) => (
                <span
                  key={ref.id}
                  title={ref.path ? `引用路径：${ref.path}` : '浏览器未提供本地路径'}
                  className="inline-flex items-center gap-1 rounded-sm border border-[#d5e0ee] bg-[#f2f6fc] px-2 py-1 text-[10px] text-[#365778]"
                >
                  @{ref.name}
                  <button
                    onClick={() => onRemoveExternalRef(ref.id)}
                    className="hover:text-[#a61e3c] cursor-pointer"
                    title="移除此引用"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ))}
            </div>
          )}

          <textarea
            rows={2}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                handleSubmit();
              }
            }}
            placeholder={activeSkill?.placeholder || '向全案卷提问，或输入办案指令…'}
            className="w-full resize-none bg-transparent text-xs leading-relaxed text-slate-900 placeholder:text-slate-400 focus:outline-none"
          />

          <div className="mt-2 flex items-center justify-between border-t border-[#edf0f4] pt-2.5">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={!selectedDoc}
                onClick={attachCurrentDoc}
                className="flex items-center gap-1 rounded px-2 py-1 text-[10px] text-slate-500 hover:bg-[#f0f3f7] disabled:opacity-40 cursor-pointer"
              >
                <AtSign className="h-3 w-3" />
                引用当前预览文件
              </button>
              {messages.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    if (confirm('清空当前案件的对话记录？（不会删除任何案卷文件）')) onClearChat();
                  }}
                  className="flex items-center gap-1 rounded px-2 py-1 text-[10px] text-slate-400 hover:bg-[#f9edf0] hover:text-[#a61e3c] cursor-pointer"
                >
                  <Trash2 className="h-3 w-3" />
                  清空对话
                </button>
              )}
            </div>

            <button
              type="button"
              disabled={!input.trim() || isStreaming}
              onClick={handleSubmit}
              className="brand-primary flex items-center gap-1.5 rounded-md px-4 py-2 text-xs font-medium text-white disabled:opacity-40 cursor-pointer"
            >
              {isStreaming ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
              发送
            </button>
          </div>
        </div>
      </div>
      )}

    </main>
  );
};
