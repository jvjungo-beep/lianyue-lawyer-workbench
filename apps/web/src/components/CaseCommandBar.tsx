import React, { useRef, useState } from 'react';
import { ArrowUpRight, Loader2, Plus } from 'lucide-react';

export const CaseCommandBar: React.FC<{
  onCommand: (text: string) => Promise<void>;
  placement?: 'top' | 'bottom';
  onUploadFiles?: (files: File[]) => Promise<void>;
}> = ({ onCommand, placement = 'top', onUploadFiles }) => {
  const [input, setInput] = useState('');
  const [running, setRunning] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [dragging, setDragging] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const isBottom = placement === 'bottom';

  const submit = async () => {
    const text = input.trim();
    if (!text || running) return;
    setRunning(true);
    try {
      await onCommand(text);
      setInput('');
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
          value={input}
          rows={isBottom ? 3 : 1}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault();
              void submit();
            }
          }}
          aria-label="直接说出要办理的事项"
          placeholder={isBottom ? '直接说：下周三上午九点开庭 / 生成证据目录 / 这份材料哪里有问题。Shift+Enter 换行；也可点＋或拖入文件、图片。' : '直接说：下周三上午九点开庭 / 生成证据目录 / 这份材料哪里有问题'}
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
