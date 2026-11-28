import React, { useState } from 'react';
import { ArrowUpRight, Loader2 } from 'lucide-react';

export const CaseCommandBar: React.FC<{ onCommand: (text: string) => Promise<void>; placement?: 'top' | 'bottom' }> = ({ onCommand, placement = 'top' }) => {
  const [input, setInput] = useState('');
  const [running, setRunning] = useState(false);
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
  return (
    <div className={`shrink-0 ${placement === 'bottom' ? 'border-t' : 'border-b'} border-slate-200 bg-white px-4 py-2.5`}>
      <div className="flex items-center gap-2 rounded-lg border border-slate-300 bg-stone-50 px-3 py-1.5 focus-within:border-slate-600">
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              void submit();
            }
          }}
          aria-label="直接说出要办理的事项"
          placeholder="直接说：下周三上午九点开庭 / 生成证据目录 / 这份材料哪里有问题"
          className="min-w-0 flex-1 bg-transparent text-xs text-slate-800 outline-none placeholder:text-slate-400"
        />
        <button
          onClick={() => void submit()}
          disabled={!input.trim() || running}
          title="由系统自动区分节点、成果和办案任务"
          className="flex items-center gap-1 rounded bg-slate-900 px-2.5 py-1.5 text-[11px] text-white disabled:opacity-40 cursor-pointer"
        >
          {running ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ArrowUpRight className="w-3.5 h-3.5" />}
          办理
        </button>
      </div>
    </div>
  );
};
