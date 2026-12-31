import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Loader2, ScanSearch, ShieldCheck, X } from 'lucide-react';
import type { BulkDismissResult, SuspectCaseAudit, SuspectCaseGroup, SuspectCaseItem } from '@litigation/shared';
import { api } from '../api';
import { useModalDialog } from '../useModalDialog';

interface SuspectDismissModalProps {
  open: boolean;
  onClose: () => void;
  onDismissed: (count: number) => void | Promise<void>;
  onNotify: (message: string) => void;
}

const GROUP_META: Array<{ key: SuspectCaseGroup | 'all'; label: string; hint: string }> = [
  { key: 'all', label: '全部', hint: '命中任一规则' },
  { key: 'nested', label: '嵌套在案件内', hint: '目录位于另一已登记案件之下' },
  { key: 'not_in_board', label: '不纳入看板', hint: '路径含「不纳入看板」' },
  { key: 'closed', label: '已结案', hint: '路径含「已结案」，需人工确认' }
];

const GROUP_BADGES: Record<SuspectCaseGroup, { label: string; cls: string }> = {
  nested: { label: '嵌套', cls: 'bg-amber-50 text-amber-700' },
  not_in_board: { label: '不纳入看板', cls: 'bg-slate-100 text-slate-600' },
  closed: { label: '已结案', cls: 'bg-sky-50 text-sky-700' }
};

/** 疑似误扫批量核查：勾选 → 预览确认 → 批量移出平台（材料原件不动，写入跨机排除标记） */
export const SuspectDismissModal: React.FC<SuspectDismissModalProps> = ({ open, onClose, onDismissed, onNotify }) => {
  const [audit, setAudit] = useState<SuspectCaseAudit | null>(null);
  const [loading, setLoading] = useState(false);
  const [group, setGroup] = useState<SuspectCaseGroup | 'all'>('all');
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [step, setStep] = useState<'select' | 'confirm' | 'done'>('select');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ dismissed: BulkDismissResult['dismissed']; skipped: BulkDismissResult['skipped'] } | null>(null);

  useEffect(() => {
    if (!open) return;
    setAudit(null);
    setSelected({});
    setGroup('all');
    setStep('select');
    setResult(null);
    setLoading(true);
    api.auditSuspectCases()
      .then(setAudit)
      .catch((err) => onNotify(`读取疑似误扫清单失败：${err instanceof Error ? err.message : String(err)}`))
      .finally(() => setLoading(false));
    // 仅在打开时加载一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const itemsInGroup = useMemo<SuspectCaseItem[]>(() => {
    if (!audit) return [];
    if (group === 'all') return audit.items;
    return audit.items.filter((item) => item.groups.includes(group));
  }, [audit, group]);

  const selectedIds = useMemo(() => Object.entries(selected).filter(([, v]) => v).map(([k]) => k), [selected]);
  const selectedInGroup = itemsInGroup.filter((item) => selected[item.caseId]).length;

  const toggle = (caseId: string) => setSelected((prev) => ({ ...prev, [caseId]: !prev[caseId] }));
  const toggleGroup = () => {
    const allChecked = itemsInGroup.length > 0 && itemsInGroup.every((item) => selected[item.caseId]);
    setSelected((prev) => {
      const next = { ...prev };
      for (const item of itemsInGroup) next[item.caseId] = !allChecked;
      return next;
    });
  };

  const openConfirm = () => {
    if (!selectedIds.length) return;
    setStep('confirm');
  };

  const confirmDismiss = async () => {
    if (!selectedIds.length || busy) return;
    setBusy(true);
    try {
      const res = await api.bulkDismissCases(selectedIds);
      setResult({ dismissed: res.dismissed, skipped: res.skipped });
      setStep('done');
      onNotify(`已移出 ${res.dismissed.length} 个疑似误扫目录：平台登记已清理，材料原件未删除、未移动；已写入跨机排除标记（_案件元数据.json excluded + _并非案件项目.md），可在设置中恢复登记`);
      await onDismissed(res.dismissed.length);
    } catch (err) {
      onNotify(`批量移出失败：${err instanceof Error ? err.message : String(err)}`);
    } finally { setBusy(false); }
  };

  const requestClose = () => {
    if (busy) return;
    if (step === 'confirm') { setStep('select'); return; }
    onClose();
  };
  const dialogRef = useModalDialog(open, requestClose, { busy });

  if (!open) return null;

  return (
    <div className="modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4">
      <div ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label="疑似误扫批量核查" className="flex h-[86vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xl outline-none">
        <div className="flex shrink-0 items-center justify-between border-b border-slate-100 px-4 py-3">
          <div>
            <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-900"><ScanSearch className="h-4 w-4 text-[#a61e3c]" />疑似误扫批量核查</h3>
            <p className="mt-0.5 text-[11px] text-slate-500">勾选后批量移出平台；只删平台登记与索引，材料原件不删除、不移动，会写入跨机排除标记</p>
          </div>
          <button type="button" aria-label="关闭疑似误扫核查" onClick={requestClose} className="cursor-pointer p-1 text-slate-400 hover:text-slate-700"><X className="h-4 w-4" /></button>
        </div>

        {step === 'select' && (
          <>
            <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-slate-100 bg-slate-50/60 px-4 py-2">
              {GROUP_META.map((meta) => {
                const count = meta.key === 'all' ? audit?.total ?? 0 : audit?.groups[meta.key] ?? 0;
                return (
                  <button
                    key={meta.key}
                    type="button"
                    onClick={() => setGroup(meta.key)}
                    title={meta.hint}
                    className={`rounded-full px-3 py-1 text-[11px] font-medium cursor-pointer ${group === meta.key ? 'bg-[#a61e3c] text-white' : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-50'}`}
                  >
                    {meta.label} {count}
                  </button>
                );
              })}
              <span className="ml-auto text-[11px] text-slate-400">已选 {selectedIds.length} 件</span>
            </div>

            <div className="thin-scroll flex-1 overflow-y-auto px-4 py-3">
              {loading ? (
                <div className="flex items-center gap-2 py-10 text-xs text-slate-400"><Loader2 className="h-4 w-4 animate-spin" />正在只读分析台账…</div>
              ) : itemsInGroup.length === 0 ? (
                <div className="py-16 text-center text-xs text-slate-400">该分组没有疑似误扫的登记</div>
              ) : (
                <div className="space-y-1.5">
                  <label className="flex items-center gap-2 rounded-md bg-slate-50 px-3 py-2 text-[11px] text-slate-600">
                    <input
                      type="checkbox"
                      checked={itemsInGroup.length > 0 && itemsInGroup.every((item) => selected[item.caseId])}
                      onChange={toggleGroup}
                    />
                    全选当前分组（{itemsInGroup.length} 件，已选 {selectedInGroup} 件）
                  </label>
                  {itemsInGroup.map((item) => (
                    <label key={item.caseId} className={`flex cursor-pointer items-start gap-2 rounded-md border px-3 py-2 ${selected[item.caseId] ? 'border-[#e7c9d2] bg-[#fdf5f7]' : 'border-slate-200 bg-white hover:bg-slate-50'}`}>
                      <input type="checkbox" className="mt-0.5" checked={Boolean(selected[item.caseId])} onChange={() => toggle(item.caseId)} />
                      <span className="min-w-0 flex-1">
                        <span className="flex flex-wrap items-center gap-1.5">
                          <span className="text-xs font-medium text-slate-800">{item.name}</span>
                          {item.groups.map((g) => (
                            <span key={g} className={`rounded px-1.5 py-0.5 text-[10px] ${GROUP_BADGES[g].cls}`}>{GROUP_BADGES[g].label}</span>
                          ))}
                          <span className="text-[10px] text-slate-400">{item.fileCount} 份材料</span>
                        </span>
                        <span className="mt-0.5 block break-all font-mono text-[10px] leading-4 text-slate-400">{item.rootPath}</span>
                        {item.nestedParentName && (
                          <span className="mt-0.5 block text-[10px] text-amber-600">位于「{item.nestedParentName}」目录内</span>
                        )}
                      </span>
                    </label>
                  ))}
                </div>
              )}
            </div>

            <div className="flex shrink-0 items-center justify-between border-t border-slate-100 px-4 py-3">
              <span className="text-[11px] text-slate-400">提示：「嵌套」分组命中率最高，建议先处理；「已结案」请先确认是否仍需要保留在平台。</span>
              <div className="space-x-2">
                <button type="button" onClick={onClose} className="cursor-pointer rounded-md border border-slate-200 bg-white px-3 py-1.5 text-[11px] text-slate-600 hover:bg-slate-50">取消</button>
                <button
                  type="button"
                  disabled={!selectedIds.length}
                  onClick={openConfirm}
                  className="rounded-md bg-[#9f1e3a] px-3 py-1.5 text-[11px] font-medium text-white cursor-pointer disabled:opacity-45"
                >
                  {`确认移出所选（${selectedIds.length}）`}
                </button>
              </div>
            </div>
          </>
        )}

        {step === 'confirm' && (
          <>
            <div className="thin-scroll flex-1 overflow-y-auto px-5 py-4 text-xs">
              <div className="flex items-start gap-2 rounded-lg border border-[#e3bac4] bg-[#fdf5f7] p-3">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#9f1e3a]" />
                <div className="leading-6 text-slate-700">
                  <p className="font-medium text-[#9f1e3a]">将把以下 {selectedIds.length} 个目录从平台移出</p>
                  <p>清理：平台登记、材料索引、待办/开庭节点、办案会话、台账索引条目。</p>
                  <p className="font-medium text-sky-700">办案日志保留为历史，并标识「原案件已移出平台」。</p>
                  <p className="font-medium text-emerald-700">材料原件不删除、不移动；会在案卷根目录写入可跨机同步的排除标记（_案件元数据.json excluded + _并非案件项目.md）。</p>
                  <p className="text-slate-500">这些目录会进入「已排除目录」，本机和同步坚果云的另一台电脑扫描时都会跳过；如需撤销，可在设置中恢复登记。</p>
                </div>
              </div>
              <div className="mt-3 space-y-1">
                {(audit?.items || []).filter((item) => selectedIds.includes(item.caseId)).map((item) => (
                  <div key={item.caseId} className="rounded border border-slate-200 px-3 py-2">
                    <div className="text-[11px] font-medium text-slate-800">{item.name}</div>
                    <div className="break-all font-mono text-[10px] text-slate-400">{item.rootPath}</div>
                    <div className="mt-1 text-[10px] leading-5 text-slate-600">{item.fileCount} 份材料</div>
                  </div>
                ))}
              </div>
            </div>
            <div className="flex shrink-0 items-center justify-end gap-2 border-t border-slate-100 px-4 py-3">
              <button type="button" onClick={() => setStep('select')} disabled={busy} className="cursor-pointer rounded-md border border-slate-200 bg-white px-3 py-1.5 text-[11px] text-slate-600 hover:bg-slate-50 disabled:opacity-50">返回重选</button>
              <button type="button" onClick={() => void confirmDismiss()} disabled={busy || !selectedIds.length} className="rounded-md bg-[#9f1e3a] px-3 py-1.5 text-[11px] font-medium text-white cursor-pointer disabled:opacity-50">
                {busy ? '正在移出…' : `确认移出 ${selectedIds.length} 个目录`}
              </button>
            </div>
          </>
        )}

        {step === 'done' && (
          <>
            <div className="thin-scroll flex-1 overflow-y-auto px-6 py-6 text-center">
              <ShieldCheck className="mx-auto h-10 w-10 text-emerald-500" />
              <p className="mt-3 text-sm font-semibold text-slate-800">已移出 {result?.dismissed.length ?? 0} 个目录</p>
              <p className="mx-auto mt-1 max-w-md text-xs leading-6 text-slate-500">
                平台登记与索引已清理，材料原件未删除、未移动。已写入跨机排除标记（_案件元数据.json excluded + _并非案件项目.md），这些目录已进入「已排除目录」，扫描不会再收回平台；跨机同步需由坚果云自行完成。
                {result && result.skipped.length > 0 && `（${result.skipped.length} 个被跳过）`}
              </p>
              {result && (result.dismissed.length > 0 || result.skipped.length > 0) && (
                <div className="mx-auto mt-4 max-w-2xl space-y-1.5 text-left text-[11px]">
                  {result.dismissed.map((item) => {
                    const originalRoot = audit?.items.find((entry) => entry.caseId === item.caseId)?.rootPath;
                    const renamed = originalRoot && originalRoot !== item.rootPath;
                    return (
                      <div key={item.caseId} className="rounded border border-slate-200 bg-slate-50 px-3 py-2 text-slate-700">
                        <div>已移出 · {item.caseName}（清理 {item.documentCount} 份材料索引）· 已写入跨机排除标记</div>
                        {renamed && <div className="mt-0.5 break-all font-mono text-[10px] text-amber-700">目录已去除案件类型标记并重命名：{originalRoot} → {item.rootPath}</div>}
                      </div>
                    );
                  })}
                  {result.skipped.map((item) => (
                    <div key={item.caseId} className="rounded border border-amber-200 bg-amber-50 px-3 py-2 text-amber-800">
                      已跳过 · {audit?.items.find((entry) => entry.caseId === item.caseId)?.name || item.caseId}：{item.reason}
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div className="flex shrink-0 justify-center border-t border-slate-100 px-4 py-3">
              <button type="button" onClick={onClose} className="rounded-md border border-slate-200 bg-white px-4 py-1.5 text-[11px] text-slate-600 hover:bg-slate-50 cursor-pointer">完成</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
};
