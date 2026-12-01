import React, { useCallback, useEffect, useState } from 'react';
import { FolderMinus, Loader2, RotateCcw, Trash2 } from 'lucide-react';
import type { CaseDismissal } from '@litigation/shared';
import { api } from '../api';

interface CaseDismissalPanelProps {
  onNotify: (message: string) => void;
}

/** 已排除目录：人工确认「这不是案件」后移出平台的目录清单，可恢复登记或解除排除 */
export const CaseDismissalPanel: React.FC<CaseDismissalPanelProps> = ({ onNotify }) => {
  const [items, setItems] = useState<CaseDismissal[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      setItems(await api.listCaseDismissals());
    } catch (err) {
      onNotify(`加载已排除目录失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setLoading(false);
    }
  }, [onNotify]);

  useEffect(() => { void refresh(); }, [refresh]);

  const restore = async (item: CaseDismissal) => {
    setBusyId(item.id);
    try {
      const res = await api.restoreCaseDismissal(item.id);
      onNotify(`已恢复登记「${res.caseName}」${res.existed ? '（此前已登记，未重复建案）' : ''}`);
      await refresh();
    } catch (err) {
      onNotify(`恢复失败：${err instanceof Error ? err.message : String(err)}`);
    } finally { setBusyId(null); }
  };

  const release = async (item: CaseDismissal) => {
    setBusyId(item.id);
    try {
      await api.removeCaseDismissal(item.id);
      onNotify(`已解除排除「${item.caseName}」：下次扫描可以重新发现该目录`);
      await refresh();
    } catch (err) {
      onNotify(`解除排除失败：${err instanceof Error ? err.message : String(err)}`);
    } finally { setBusyId(null); }
  };

  return (
    <div className="space-y-4">
      <p className="text-[11px] leading-5 text-slate-500">
        这些目录经你人工确认「不是案件」后已从平台移出：平台登记、材料索引与待办已清理，办案日志保留为历史并标识原案件已移出；
        <b>电脑上的文件夹与文件从未被删除或移动</b>。扫描会自动跳过它们。
      </p>
      <div className="flex items-center justify-between">
        <span className="text-[11px] text-slate-500">共 {items.length} 个目录</span>
        <button type="button" onClick={() => void refresh()} disabled={loading} className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-[11px] text-slate-600 cursor-pointer hover:bg-slate-50 disabled:opacity-50">
          {loading ? '刷新中…' : '刷新'}
        </button>
      </div>

      {loading && items.length === 0 ? (
        <div className="flex items-center gap-2 text-xs text-slate-400"><Loader2 className="h-3.5 w-3.5 animate-spin" />加载中…</div>
      ) : items.length === 0 ? (
        <div className="rounded-lg border border-dashed border-slate-300 px-4 py-8 text-center text-xs text-slate-400">
          <FolderMinus className="mx-auto mb-2 h-5 w-5 text-slate-300" />
          还没有移出平台的目录
        </div>
      ) : (
        <div className="space-y-2">
          {items.map((item) => (
            <div key={item.id} className="rounded-lg border border-slate-200 bg-white p-3">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="truncate text-xs font-medium text-slate-800">{item.caseName}</div>
                  <div className="mt-0.5 break-all font-mono text-[10px] leading-4 text-slate-400">{item.rootPath}</div>
                  <div className="mt-1 text-[10px] text-slate-400">
                    移出时间 {item.dismissedAt.slice(0, 16).replace('T', ' ')} · 清理 {item.documentCount} 份材料索引 · {item.source === 'bulk' ? '批量移出' : '手动移出'}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <button
                    type="button"
                    disabled={busyId === item.id}
                    onClick={() => void restore(item)}
                    className="flex items-center gap-1 rounded-md border border-[#e7c9d2] bg-white px-2.5 py-1.5 text-[11px] font-medium text-[#a61e3c] cursor-pointer hover:bg-[#fdf5f7] disabled:opacity-50"
                  >
                    <RotateCcw className="h-3 w-3" />恢复登记
                  </button>
                  <button
                    type="button"
                    disabled={busyId === item.id}
                    onClick={() => void release(item)}
                    className="flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] text-slate-500 cursor-pointer hover:bg-slate-50 disabled:opacity-50"
                    title="只解除排除记录，不重新登记；下次扫描可以重新发现该目录"
                  >
                    <Trash2 className="h-3 w-3" />解除排除
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
