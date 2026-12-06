import React from 'react';
import { resolveFilingFee } from '@litigation/shared';

export type CaseIntakeFeeType = 'fixed' | 'semi-risk';
export type CaseIntakeFeeField = 'feeType' | 'feeAmount' | 'upfrontFee' | 'riskRate';

interface Props {
  allowRisk: boolean;
  feeType: CaseIntakeFeeType;
  feeAmount: string;
  upfrontFee: string;
  riskRate: string;
  onChange: (field: CaseIntakeFeeField, value: string) => void;
  legacyMissingUpfront?: boolean;
  filingEnabled?: boolean;
}

const inputCls = 'w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-xs';
const labelCls = 'text-[11px] font-medium text-slate-600';

/** 委托文书与金助理共用同一费用来源；不再提供另一份手填律师费表述。 */
export const CaseIntakeFeeFields: React.FC<Props> = ({ allowRisk, feeType, feeAmount, upfrontFee, riskRate, onChange, legacyMissingUpfront, filingEnabled = false }) => {
  const mode = allowRisk && feeType === 'semi-risk' ? 'risk' : 'fixed';
  let generated = '';
  try { generated = resolveFilingFee({ feeMode: mode, feeAmount, upfrontFee, riskRate }).feeDesc; } catch { /* 保存/生成时给出精确错误 */ }
  return (
    <fieldset className="rounded-lg border border-slate-200 bg-slate-50/60 p-3">
      <legend className="px-1 font-semibold text-slate-800">{filingEnabled ? '收费信息（委托文书与立案共用）' : '收费信息（委托文书）'}</legend>
      <div className="grid grid-cols-2 gap-3">
        {allowRisk && <label className={labelCls}>收费类型<select aria-label="收费类型" value={feeType} onChange={(event) => onChange('feeType', event.target.value)} className={`mt-1 ${inputCls}`}><option value="fixed">固定收费</option><option value="semi-risk">半风险收费</option></select></label>}
        {mode === 'fixed' ? <label className={labelCls}>固定收费金额（元）<input aria-label="固定收费金额（元）" value={feeAmount} onChange={(event) => onChange('feeAmount', event.target.value)} placeholder="如 80,000.00" className={`mt-1 ${inputCls}`} /></label> : <>
          <label className={labelCls}>风险前期金额（元）<input aria-label="风险前期金额（元）" value={upfrontFee} onChange={(event) => onChange('upfrontFee', event.target.value)} placeholder="仅填数字或万元" className={`mt-1 ${inputCls}`} /></label>
          <label className={labelCls}>执行回款比例（%）<input aria-label="执行回款比例（%）" value={riskRate} onChange={(event) => onChange('riskRate', event.target.value)} placeholder="如 5" className={`mt-1 ${inputCls}`} /></label>
        </>}
      </div>
      <div className="mt-2 text-[11px] text-slate-500">{mode === 'fixed' ? '固定收费只采集固定金额。' : filingEnabled ? '半风险只采集前期金额与按执行回款比例；金助理将选择“风险收费 → 半风险 → 按执行回款”。' : '半风险只采集前期金额与按执行回款比例。'}{generated && <div className="mt-1 text-slate-700">自动生成费用表述：{generated}</div>}</div>
      {mode === 'risk' && !upfrontFee.trim() && <div className="mt-2 rounded border border-amber-200 bg-amber-50 p-2 text-[11px] text-amber-800">{legacyMissingUpfront ? '旧风险草稿没有结构化前期金额，必须补录；系统未从旧费用表述中猜值。' : '请补录风险前期金额。'}</div>}
    </fieldset>
  );
};
