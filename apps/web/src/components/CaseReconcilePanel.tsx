import React, { useEffect, useState } from 'react';
import type { AutoReconcilePendingItem, CaseReconcileItem, CaseReconcileStatus } from '@litigation/shared';
import { api } from '../api';
import { FolderPickerDialog } from './FolderPickerDialog';

/** 检查案卷目录的状态文案：只说明位置与可做的动作，不暗示已删除任何东西。 */
export const RECONCILE_STATUS_LABEL: Record<CaseReconcileStatus, string> = {
  ok: '正常',
  moved: '位置变化',
  parent_unavailable: '上级失联',
  no_permission: '无权限',
  multiple_candidates: '多个候选',
  needs_manual_locate: '待手工定位'
};

export interface ReconcilePanelProps {
  items: CaseReconcileItem[];
  checkedCount: number;
  checkedAt: string;
  /** 重新定位成功后刷新案件列表。 */
  onRelocated: () => void | Promise<void>;
  onClose: () => void;
  /** 后台自动梳理发现的待核对项（失联/无权限/占位/重复标识/扫描未完成）；只读展示。 */
  autoPendingReview?: AutoReconcilePendingItem[];
}

/**
 * 检查案卷目录结果面板：逐案显示状态、降级原因、最后可用数据与候选位置。
 * 只读核对，提供「重新定位」与「稍后核对」；不提供删除、不改名、不重建空案。
 */
export const CaseReconcilePanel: React.FC<ReconcilePanelProps> = ({
  items,
  checkedCount,
  checkedAt,
  onRelocated,
  onClose,
  autoPendingReview = []
}) => {
  const [busyCaseId, setBusyCaseId] = useState('');
  const [errorByCase, setErrorByCase] = useState<Record<string, string>>({});
  const [deferred, setDeferred] = useState<Set<string>>(new Set());
  const [picking, setPicking] = useState<CaseReconcileItem | null>(null);
  const [pendingAck, setPendingAck] = useState<{ item: CaseReconcileItem; newPath: string } | null>(null);
  const [relocatedIds, setRelocatedIds] = useState<Set<string>>(new Set());
  useEffect(() => setRelocatedIds(new Set()), [checkedAt]);

  const abnormal = items.filter((item) => item.status !== 'ok' && !deferred.has(item.caseId) && !relocatedIds.has(item.caseId));
  const healthyCount = items.filter((item) => item.status === 'ok' || relocatedIds.has(item.caseId)).length;

  const relocate = async (item: CaseReconcileItem, newPath: string, acknowledgeManual: boolean) => {
    setBusyCaseId(item.caseId);
    setErrorByCase((current) => ({ ...current, [item.caseId]: '' }));
    try {
      await api.relocateCase(item.caseId, {
        newPath,
        expectedKeyVersion: item.mappingVersion ?? 1,
        expectedRootPath: item.rootPath,
        acknowledgeManual: acknowledgeManual || undefined
      });
      setPendingAck(null);
      setRelocatedIds((current) => new Set(current).add(item.caseId));
      await onRelocated();
    } catch (err) {
      setErrorByCase((current) => ({
        ...current,
        [item.caseId]: err instanceof Error ? err.message : String(err)
      }));
    } finally {
      setBusyCaseId('');
    }
  };

  const chooseManualFolder = (item: CaseReconcileItem, newPath: string) => {
    setPicking(null);
    if (!newPath) return;
    // 没有标识或案号不一致时，必须本人明确指认；先展示确认，再发送请求。
    setPendingAck({ item, newPath });
  };

  return (
    <div className="rounded-lg border border-[#dce1e8] bg-white px-3.5 py-3 text-xs text-slate-700 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <span className="font-medium text-[#17243a]">检查案卷目录</span>
          <span className="ml-2 text-slate-500">
            共检查 {checkedCount} 个案件：{healthyCount} 个正常，{abnormal.length} 个需处理 · 核对时间{' '}
            {new Date(checkedAt).toLocaleString('zh-CN', { hour12: false })}
          </span>
        </div>
        <div className="flex items-center gap-3">
          <span className="text-slate-500">核对只检查位置，不改动任何登记或文件</span>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭检查结果"
            className="text-slate-400 hover:text-slate-700 cursor-pointer"
          >
            关闭
          </button>
        </div>
      </div>

      {abnormal.length === 0 && autoPendingReview.length === 0 && (
        <div className="text-emerald-700">全部已检查案件目录位置正常，或已选择稍后核对。</div>
      )}

      {autoPendingReview.length > 0 && (
        <div className="rounded border border-amber-200 bg-amber-50 px-2.5 py-2 space-y-1.5">
          <div className="font-medium text-amber-900">
            后台自动梳理待核对（{autoPendingReview.length} 条，尚未修改登记或文件）
          </div>
          {autoPendingReview.map((pending) => (
            <div key={pending.caseId} className="rounded border border-amber-200 bg-white px-2 py-1.5">
              <div className="font-medium text-slate-800">{pending.caseName}</div>
              <div className="break-all text-[10px] text-slate-500">{pending.rootPath}</div>
              <div className="text-amber-900">{pending.reason}</div>
              {(pending.candidates || []).length > 0 && (
                <div className="mt-1 space-y-0.5 text-[10px] text-slate-600">
                  <div>候选位置（仅提示，需人工比对身份/案号后重新定位）：</div>
                  {(pending.candidates || []).map((candidate) => (
                    <div key={candidate} className="break-all font-mono">{candidate}</div>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {abnormal.map((item) => (
        <div key={item.caseId} className="rounded border border-amber-200 bg-amber-50/60 p-2.5 space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="font-medium text-slate-800">
              {item.name}
              <span className="ml-2 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] text-amber-800">
                {RECONCILE_STATUS_LABEL[item.status]}
              </span>
            </div>
            <div className="text-slate-500">
              最后可用：{item.lastKnown.fileCount} 份材料 · {new Date(item.lastKnown.updatedAt).toLocaleString('zh-CN', { hour12: false })}
            </div>
          </div>
          <div className="break-all text-slate-600">登记目录：{item.rootPath}</div>
          <div className="text-amber-900">{item.reason}</div>

          {item.candidates.length > 0 && (
            <div className="space-y-1">
              <div className="text-slate-600">候选位置：</div>
              {item.candidates.map((candidate) => (
                <div key={candidate.path} className="flex flex-wrap items-center justify-between gap-2 rounded border border-slate-200 bg-white px-2 py-1.5">
                  <div className="min-w-0">
                    <div className="break-all text-slate-800">{candidate.path}</div>
                    <div className="text-slate-500">{candidate.reason}</div>
                  </div>
                  <button
                    type="button"
                    disabled={busyCaseId === item.caseId}
                    onClick={() => void relocate(item, candidate.path, false)}
                    className="shrink-0 rounded border border-[#c98899] bg-white px-2 py-1 text-[#9f1e3a] cursor-pointer disabled:opacity-50"
                  >
                    {busyCaseId === item.caseId ? '正在定位…' : '重新定位到此目录'}
                  </button>
                </div>
              ))}
            </div>
          )}

          {pendingAck && pendingAck.item.caseId === item.caseId && (
            <div className="rounded border border-[#c98899] bg-white p-2 space-y-1.5">
              <div className="break-all">将重新定位到：{pendingAck.newPath}</div>
              <div className="text-amber-900">该目录没有可核对的案件标识或案号不一致，需由你明确指认为同一案件。</div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={busyCaseId === item.caseId}
                  onClick={() => void relocate(item, pendingAck.newPath, true)}
                  className="rounded bg-[#9f1e3a] px-2 py-1 text-white cursor-pointer disabled:opacity-50"
                >
                  {busyCaseId === item.caseId ? '正在定位…' : '确认指认并重新定位'}
                </button>
                <button
                  type="button"
                  onClick={() => setPendingAck(null)}
                  className="rounded border border-slate-300 bg-white px-2 py-1 cursor-pointer"
                >
                  取消
                </button>
              </div>
            </div>
          )}

          {errorByCase[item.caseId] && (
            <div className="text-rose-700">重新定位失败：{errorByCase[item.caseId]}</div>
          )}

          <div className="flex flex-wrap items-center gap-2 pt-0.5">
            <button
              type="button"
              disabled={busyCaseId === item.caseId}
              onClick={() => setPicking(item)}
              className="rounded border border-slate-300 bg-white px-2 py-1 cursor-pointer disabled:opacity-50"
            >
              重新定位…
            </button>
            <button
              type="button"
              onClick={() => setDeferred((current) => new Set(current).add(item.caseId))}
              className="rounded border border-slate-300 bg-white px-2 py-1 cursor-pointer"
            >
              稍后核对
            </button>
          </div>
        </div>
      ))}

      <FolderPickerDialog
        open={picking !== null}
        mode="single"
        initialPath={picking ? picking.rootPath.replace(/[\\/][^\\/]*$/, '') : ''}
        title="选择案件的新目录"
        subtitle={picking ? `为「${picking.name}」重新定位（不会改动任何材料原件）` : undefined}
        confirmLabel="选定此目录"
        onConfirm={(paths) => {
          if (picking) chooseManualFolder(picking, paths[0] || '');
        }}
        onClose={() => setPicking(null)}
      />
    </div>
  );
};
