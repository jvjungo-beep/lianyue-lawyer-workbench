import React, { useState } from 'react';
import { ArrowLeft, CheckSquare, Loader2, X } from 'lucide-react';
import { CASE_BUSINESS_CATEGORY_LABELS, type CaseBusinessCategory } from '@litigation/shared';
import { api } from '../api';
import { buildManualRegistrationItems } from '../manualCaseRegister';
import { FolderPickerDialog } from './FolderPickerDialog';

interface ManualCaseRegisterModalProps {
  open: boolean;
  defaultRootPath?: string;
  onClose: () => void;
  onRegistered: (count: number) => void | Promise<void>;
  onNotify: (message: string) => void;
}

const CATEGORY_OPTIONS: CaseBusinessCategory[] = ['civil', 'criminal', 'retainer', 'non_litigation', 'bankruptcy'];

export const ManualCaseRegisterModal: React.FC<ManualCaseRegisterModalProps> = ({
  open,
  defaultRootPath,
  onClose,
  onRegistered,
  onNotify
}) => {
  const [selectedPaths, setSelectedPaths] = useState<string[] | null>(null);
  const [pickerInitial, setPickerInitial] = useState(defaultRootPath || '');
  const [category, setCategory] = useState<CaseBusinessCategory>('civil');
  const [busy, setBusy] = useState(false);

  if (!open) return null;

  if (selectedPaths === null) {
    return (
      <FolderPickerDialog
        open={open}
        mode="multi"
        initialPath={pickerInitial}
        title="勾选要直接登记为案件的文件夹"
        subtitle="直接勾选文件夹并确认登记，不调用 AI 扫描；可先在坚果云快速入口中进入目标目录"
        footerHint="确认后进入登记确认页，不会创建、移动或重命名磁盘文件"
        confirmLabel="下一步：确认登记"
        onConfirm={(paths) => {
          if (!paths.length) return;
          setSelectedPaths(paths);
          setPickerInitial(paths[0]);
        }}
        onClose={onClose}
      />
    );
  }

  const register = async () => {
    if (!selectedPaths.length || busy) return;
    setBusy(true);
    try {
      const result = await api.registerScannedCases(buildManualRegistrationItems(selectedPaths, category));
      await onRegistered(result.registeredCount);
      const overridden = result.results.filter((item) => item.overrodeExclusion).length;
      onNotify(
        `已直接登记 ${result.registeredCount} 个案件` +
        `${overridden ? `；${overridden} 个已覆盖原排除标记` : ''}` +
        `${result.skippedCount ? `；${result.skippedCount} 个已登记或不可用，已跳过` : ''}`
      );
      onClose();
    } catch (error) {
      onNotify(`登记失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop fixed inset-0 z-[60] flex items-center justify-center p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="确认直接登记案件"
        className="flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-[#dce1e8] bg-white shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-[#e5e8ed] px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#f9edf0] text-[#a61e3c]">
              <CheckSquare className="h-4 w-4" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-[#17243a]">确认直接登记 {selectedPaths.length} 个案件</h3>
              <p className="text-[11px] text-slate-500">不调用 AI 分类；案件名默认取文件夹名，类型可稍后在案件详情修改</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
            aria-label="关闭"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-4 py-3 thin-scroll">
          <div className="mb-2 text-[11px] text-slate-500">以下文件夹将作为独立案件登记到工作台：</div>
          <div className="space-y-1.5">
            {selectedPaths.map((item) => (
              <div key={item} className="flex items-center gap-2 rounded-md border border-slate-200 bg-slate-50 px-2.5 py-2">
                <span className="min-w-0 flex-1 break-all font-mono text-[11px] text-slate-700">{item}</span>
                <button
                  type="button"
                  aria-label={`移除 ${item}`}
                  onClick={() => setSelectedPaths((prev) => prev?.filter((path) => path !== item) || [])}
                  className="shrink-0 cursor-pointer rounded p-0.5 text-slate-400 hover:bg-white hover:text-slate-700"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#e5e8ed] bg-[#fafbfc] px-5 py-3">
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => setSelectedPaths(null)}
              className="btn-secondary flex h-8 items-center gap-1 px-3 text-xs cursor-pointer disabled:opacity-50"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              重新选择
            </button>
            <label className="flex items-center gap-1.5 text-[11px] text-slate-600">
              这批案件类型
              <select
                value={category}
                onChange={(event) => setCategory(event.target.value as CaseBusinessCategory)}
                disabled={busy}
                className="h-8 rounded border border-slate-300 bg-white px-2 text-xs"
              >
                {CATEGORY_OPTIONS.map((value) => (
                  <option key={value} value={value}>{CASE_BUSINESS_CATEGORY_LABELS[value]}</option>
                ))}
              </select>
            </label>
          </div>
          <div className="flex items-center gap-2">
            <button type="button" disabled={busy} onClick={onClose} className="btn-secondary h-8 px-3 text-xs cursor-pointer disabled:opacity-50">
              取消
            </button>
            <button
              type="button"
              disabled={busy || selectedPaths.length === 0}
              onClick={() => void register()}
              className="brand-primary flex h-8 items-center gap-1.5 px-4 text-xs font-medium text-white cursor-pointer disabled:opacity-50"
            >
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckSquare className="h-3.5 w-3.5" />}
              登记到工作台
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
