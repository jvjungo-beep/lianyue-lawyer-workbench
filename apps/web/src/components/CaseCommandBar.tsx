import React, { useRef, useState } from 'react';
import { ArrowUpRight, AtSign, Loader2, Plus, X } from 'lucide-react';
import type { CaseDocument } from '@litigation/shared';

const QUICK_COMMANDS = [
  {
    label: '问本案材料',
    prompt: '梳理本案已有材料，列出需要我处理的事项，并给出对应原件位置',
    fillOnly: true
  },
  {
    label: '读当前材料',
    prompt: '精读当前预览的材料，提取关键内容、日期、金额、形式瑕疵和需要我处理的事项',
    fillOnly: true,
    requireDoc: true
  },
  {
    label: '记节点 / 开庭',
    prompt: '下周三上午九点开庭，请生成节点候选',
    fillOnly: true
  },
  {
    label: '生成证据目录',
    prompt: '整理我方现有证据并生成证据目录',
    fillOnly: false
  }
];

export const CaseCommandBar: React.FC<{
  onCommand: (text: string, options?: { referencedDocIds?: string[] }) => Promise<void>;
  placement?: 'top' | 'bottom';
  selectedDoc?: CaseDocument | null;
  onUploadFiles?: (files: File[]) => Promise<void>;
}> = ({ onCommand, placement = 'top', selectedDoc, onUploadFiles }) => {
  const [input, setInput] = useState('');
  const [running, setRunning] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [attachDoc, setAttachDoc] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const isBottom = placement === 'bottom';

  const submit = async (overrideText?: string, forceAttachDoc?: boolean) => {
    const text = (overrideText ?? input).trim();
    if (!text || running) return;
    setRunning(true);
    try {
      const refs = (forceAttachDoc ?? attachDoc) && selectedDoc ? [selectedDoc.id] : [];
      await onCommand(text, refs.length ? { referencedDocIds: refs } : undefined);
      if (!overrideText) setInput('');
      setAttachDoc(false);
    } finally {
      setRunning(false);
    }
  };
  const upload = async (files: File[]) => {
    if (!files.length || !onUploadFiles || uploading) return;
    setUploading(true);
    try { await onUploadFiles(files); } finally { setUploading(false); }
  };

  return (
    <div
      onDragOver={(event) => {
        if (!isBottom || !onUploadFiles) return;
        if (event.dataTransfer.types.includes('Files')) {
          event.preventDefault();
          setDragging(true);
        }
      }}
      onDragLeave={(event) => {
        if (event.currentTarget.contains(event.relatedTarget as Node)) return;
        setDragging(false);
      }}
      onDrop={(event) => {
        if (!isBottom || !onUploadFiles) return;
        event.preventDefault();
        setDragging(false);
        void upload(Array.from(event.dataTransfer.files));
      }}
      className={`shrink-0 ${isBottom ? 'border-t' : 'border-b'} ${dragging ? 'bg-[#fdf4f6] outline-2 outline-dashed outline-[#b42343] -outline-offset-2' : 'bg-white'} border-slate-200 px-4 py-2.5`}
    >
      {isBottom && (
        <div className="mb-2 flex items-center gap-1.5 overflow-x-auto thin-scroll" aria-label="快捷办案指令">
          <span className="shrink-0 text-[10px] font-medium text-slate-400">快捷指令</span>
          {QUICK_COMMANDS.map((item) => (
            <button
              key={item.label}
              type="button"
              onClick={() => {
                if (item.requireDoc && selectedDoc) setAttachDoc(true);
                if (item.fillOnly) {
                  setInput(item.prompt);
                  inputRef.current?.focus();
                } else {
                  void submit(item.prompt);
                }
              }}
              className="shrink-0 rounded border border-[#dfe4eb] bg-[#fafbfc] px-2 py-1 text-[10px] text-[#52647c] hover:border-[#e2bdc8] hover:bg-[#f9edf0] hover:text-[#9f1e3a] cursor-pointer"
            >
              {item.label}
            </button>
          ))}
          {selectedDoc && (
            <button
              type="button"
              onClick={() => setAttachDoc((v) => !v)}
              title="将右侧正在预览的文件附带到本次指令"
              className={`ml-auto flex shrink-0 items-center gap-1 rounded border px-2 py-1 text-[10px] cursor-pointer ${
                attachDoc
                  ? 'border-[#e2bdc8] bg-[#f9edf0] font-medium text-[#9f1e3a]'
                  : 'border-slate-200 bg-white text-slate-500 hover:bg-slate-50'
              }`}
            >
              <AtSign className="h-3 w-3" />
              <span className="max-w-[140px] truncate">{selectedDoc.fileName}</span>
              {attachDoc && <X className="h-2.5 w-2.5" />}
            </button>
          )}
        </div>
      )}
      <div className="flex items-end gap-2 rounded-lg border border-slate-300 bg-[#fafbfc] px-3 py-2 transition-colors focus-within:border-[#b42343] focus-within:bg-white">
        {isBottom && onUploadFiles && (
          <>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              className="hidden"
              onChange={(event) => {
                void upload(Array.from(event.target.files || []));
                event.target.value = '';
              }}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={uploading}
              aria-label="上传文件到当前案件"
              title="选择文件或图片上传，也可以直接拖入此区域"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-slate-300 bg-white text-slate-600 hover:border-[#a61e3c] hover:text-[#a61e3c] disabled:opacity-50 cursor-pointer"
            >
              {uploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
            </button>
          </>
        )}
        <textarea
          ref={inputRef}
          value={input}
          rows={isBottom ? 2 : 1}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault();
              void submit();
            }
          }}
          aria-label="直接说出要办理的事项"
          placeholder={isBottom ? '直接说：下周三上午九点开庭 / 生成证据目录 / 这份材料哪里有问题（Shift+Enter 换行，也可拖入文件）' : '直接说：下周三上午九点开庭 / 生成证据目录 / 这份材料哪里有问题'}
          className="min-w-0 flex-1 resize-none bg-transparent py-1 text-xs leading-5 text-slate-800 outline-none placeholder:text-slate-400"
        />
        <button
          onClick={() => void submit()}
          disabled={!input.trim() || running}
          title="由系统自动区分节点、成果和办案任务"
          className="brand-primary flex shrink-0 items-center gap-1 px-2.5 py-1.5 text-[11px] font-medium text-white disabled:opacity-40 cursor-pointer"
        >
          {running ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ArrowUpRight className="w-3.5 h-3.5" />}
          办理
        </button>
      </div>
      {isBottom && onUploadFiles && <p className="mt-1.5 text-[10px] text-slate-400">{uploading ? '正在上传并解析材料…' : dragging ? '松开即可上传文件或图片' : '＋选择材料，或将文件、图片拖入此区域'}</p>}
    </div>
  );
};
