import React, { useCallback, useEffect, useState } from 'react';
import { FolderMinus, Loader2, RotateCcw, Trash2 } from 'lucide-react';
import type { CaseDismissal } from '@litigation/shared';
import { api } from '../api';
import { formatBusinessDateTime } from '../taskDisplay';

interface CaseDismissalPanelProps {
  onNotify: (message: string) => void;
  onCasesChanged?: () => unknown | Promise<unknown>;
}

/** 已排除目录：人工确认「这不是案件」后移出平台的目录清单，可恢复登记或解除排除 */
export const CaseDismissalPanel: React.FC<CaseDismissalPanelProps> = ({ onNotify, onCasesChanged }) => {
  const [items, setItems] = useState<CaseDismissal[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmReleaseId, setConfirmReleaseId] = useState<string | null>(null);
  const [confirmRestoreId, setConfirmRestoreId] = useState<string | null>(null);
  const [syncingMarkers, setSyncingMarkers] = useState(false);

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
      const res = await api.restoreCaseDismissal(item.id, true);
      let refreshError = '';
      try {
        await onCasesChanged?.();
      } catch (err) {
        refreshError = err instanceof Error ? err.message : String(err);
      }
      onNotify(
        refreshError
          ? `已恢复登记「${res.caseName}」${res.existed ? '（此前已登记，未重复建案）' : ''}；但工作台案件列表刷新失败（${refreshError}），请稍后手动刷新核对，勿重复恢复`
          : `已恢复登记「${res.caseName}」${res.existed ? '（此前已登记，未重复建案）' : ''}`
      );
      await refresh();
    } catch (err) {
      onNotify(`恢复失败：${err instanceof Error ? err.message : String(err)}`);
    } finally { setBusyId(null); }
  };

  const syncPortableMarkers = async () => {
    setSyncingMarkers(true);
    try {
      const dryRun = await api.writePortableDismissalMarkers({ dryRun: true });
      if (!dryRun.wouldWrite) {
        onNotify(`没有需要补写的排除标记${dryRun.skipped.length ? `（${dryRun.skipped.length} 个已存在或不可访问）` : ''}`);
        return;
      }
      if (!window.confirm(
        `将为 ${dryRun.wouldWrite} 个已排除目录写入跨机同步标记：\n` +
        '仅在案卷根目录写入 _案件元数据.json 的 excluded 与 _并非案件项目.md；\n' +
        '不删除、不移动任何材料原件。继续？'
      )) return;
      const result = await api.writePortableDismissalMarkers({ dryRun: false });
      onNotify(`已为 ${result.written} 个目录写入跨机排除标记${result.errors.length ? `；失败 ${result.errors.length} 个` : ''}`);
      await refresh();
    } catch (err) {
      onNotify(`写入跨机排除标记失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSyncingMarkers(false);
    }
  };

  const release = async (item: CaseDismissal) => {
    setBusyId(item.id);
    try {
      await api.removeCaseDismissal(item.id, true);
      setConfirmReleaseId((prev) => (prev === item.id ? null : prev));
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
        材料原件不删除、不移动。新移出的目录会自动写跨机排除标记；历史排除记录可点「写入跨机标记」补写，另一台电脑扫描时也会跳过。
      </p>
      <div className="flex items-center justify-between">
        <span className="text-[11px] text-slate-500">共 {items.length} 个目录</span>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void syncPortableMarkers()}
            disabled={loading || syncingMarkers || items.length === 0}
            className="rounded-md border border-[#e7c9d2] bg-white px-3 py-1.5 text-[11px] font-medium text-[#a61e3c] cursor-pointer hover:bg-[#fdf5f7] disabled:opacity-50"
            title="把本机已排除目录写入案卷内的 _案件元数据.json excluded 与 _并非案件项目.md，供另一台电脑扫描时跳过"
          >
            {syncingMarkers ? '写入中…' : '写入跨机标记'}
          </button>
          <button type="button" onClick={() => void refresh()} disabled={loading} className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-[11px] text-slate-600 cursor-pointer hover:bg-slate-50 disabled:opacity-50">
            {loading ? '刷新中…' : '刷新'}
          </button>
        </div>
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
                    移出时间 {formatBusinessDateTime(item.dismissedAt)} · 清理 {item.documentCount} 份材料索引 · {item.source === 'bulk' ? '批量移出' : '手动移出'}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  {confirmRestoreId === item.id ? (
                    <span className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={busyId === item.id}
                        onClick={() => setConfirmRestoreId(null)}
                        className="rounded-md border border-slate-200 bg-white px-2 py-1.5 text-[11px] text-slate-500 cursor-pointer hover:bg-slate-50"
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        disabled={busyId === item.id}
                        onClick={() => { setConfirmRestoreId(null); void restore(item); }}
                        className="rounded-md bg-[#9f1e3a] px-2.5 py-1.5 text-[11px] font-medium text-white cursor-pointer disabled:opacity-50"
                      >
                        确认恢复
                      </button>
                    </span>
                  ) : (
                    <button
                      type="button"
                      disabled={busyId === item.id}
                      onClick={() => setConfirmRestoreId(item.id)}
                      className="flex items-center gap-1 rounded-md border border-[#e7c9d2] bg-white px-2.5 py-1.5 text-[11px] font-medium text-[#a61e3c] cursor-pointer hover:bg-[#fdf5f7] disabled:opacity-50"
                    >
                      <RotateCcw className="h-3 w-3" />恢复登记
                    </button>
                  )}
                  {confirmReleaseId === item.id ? (
                    <span className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={busyId === item.id}
                        onClick={() => setConfirmReleaseId(null)}
                        className="rounded-md border border-slate-200 bg-white px-2 py-1.5 text-[11px] text-slate-500 cursor-pointer hover:bg-slate-50"
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        disabled={busyId === item.id}
                        onClick={() => void release(item)}
                        className="rounded-md bg-rose-700 px-2.5 py-1.5 text-[11px] font-medium text-white cursor-pointer disabled:opacity-50"
                      >
                        确认解除
                      </button>
                    </span>
                  ) : (
                    <button
                      type="button"
                      disabled={busyId === item.id}
                      onClick={() => setConfirmReleaseId(item.id)}
                      className="flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] text-slate-500 cursor-pointer hover:bg-slate-50 disabled:opacity-50"
                      title="只解除排除记录，不重新登记；下次扫描可以重新发现该目录"
                    >
                      <Trash2 className="h-3 w-3" />解除排除
                    </button>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
