import React from 'react';
import { resolveFilingFee } from '@litigation/shared';

export type CaseIntakeFeeType = 'fixed' | 'semi-risk' | 'pure-risk';
export type CaseIntakeFeeField = 'feeType' | 'feeAmount' | 'secondInstanceFee' | 'upfrontFee' | 'riskRate';

interface Props {
  allowRisk: boolean;
  /** 3.4.2 全风险收费：只在模块内文书生成时允许，金助理立案准备单不支持。 */
  allowPureRisk?: boolean;
  feeType: CaseIntakeFeeType;
  feeAmount: string;
  secondInstanceFee?: string;
  upfrontFee: string;
  riskRate: string;
  onChange: (field: CaseIntakeFeeField, value: string) => void;
  legacyMissingUpfront?: boolean;
  filingEnabled?: boolean;
}

const inputCls = 'w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-xs';
const labelCls = 'text-[11px] font-medium text-slate-600';

/** 委托文书与金助理共用同一费用来源；不再提供另一份手填律师费表述。 */
export const CaseIntakeFeeFields: React.FC<Props> = ({ allowRisk, allowPureRisk = false, feeType, feeAmount, secondInstanceFee = '', upfrontFee, riskRate, onChange, legacyMissingUpfront, filingEnabled = false }) => {
  const mode = allowRisk && feeType === 'semi-risk' ? 'risk' : allowRisk && feeType === 'pure-risk' && allowPureRisk ? 'pure-risk' : 'fixed';
  let generated = '';
  if (mode === 'pure-risk') {
    generated = riskRate.trim() ? `全风险收费：按执行回款金额的 ${riskRate.trim()}%` : '';
  } else {
    try { generated = resolveFilingFee({ feeMode: mode, feeAmount, upfrontFee, riskRate }).feeDesc; } catch { /* 保存/生成时给出精确错误 */ }
  }
  return (
    <fieldset className="rounded-lg border border-slate-200 bg-slate-50/60 p-3">
      <legend className="px-1 font-semibold text-slate-800">{filingEnabled ? '收费信息（委托文书与立案共用）' : '收费信息（委托文书）'}</legend>
      <div className="grid grid-cols-2 gap-3">
        {allowRisk && <label className={labelCls}>收费类型<select aria-label="收费类型" value={feeType} onChange={(event) => onChange('feeType', event.target.value)} className={`mt-1 ${inputCls}`}><option value="fixed">固定收费</option><option value="semi-risk">半风险收费</option>{allowPureRisk && <option value="pure-risk">全风险收费</option>}</select></label>}
        {mode === 'fixed' && <label className={labelCls}>{allowRisk ? '一审阶段律师费（元）' : '固定收费金额（元）'}<input aria-label={allowRisk ? '一审阶段律师费（元）' : '固定收费金额（元）'} value={feeAmount} onChange={(event) => onChange('feeAmount', event.target.value)} placeholder="如 80,000.00" className={`mt-1 ${inputCls}`} /></label>}
        {mode === 'fixed' && allowRisk && <label className={labelCls}>二审阶段律师费（元，可留空）<input aria-label="二审阶段律师费（元）" value={secondInstanceFee} onChange={(event) => onChange('secondInstanceFee', event.target.value)} placeholder="可留空，文书中留空待补" className={`mt-1 ${inputCls}`} /></label>}
        {mode === 'risk' && <>
          <label className={labelCls}>风险前期金额（元）<input aria-label="风险前期金额（元）" value={upfrontFee} onChange={(event) => onChange('upfrontFee', event.target.value)} placeholder="仅填数字或万元" className={`mt-1 ${inputCls}`} /></label>
          <label className={labelCls}>执行回款比例（%）<input aria-label="执行回款比例（%）" value={riskRate} onChange={(event) => onChange('riskRate', event.target.value)} placeholder="如 5" className={`mt-1 ${inputCls}`} /></label>
        </>}
        {mode === 'pure-risk' && <label className={labelCls}>执行回款比例（%）<input aria-label="全风险执行回款比例（%）" value={riskRate} onChange={(event) => onChange('riskRate', event.target.value)} placeholder="如 15" className={`mt-1 ${inputCls}`} /></label>}
      </div>
      <div className="mt-2 text-[11px] text-slate-500">{mode === 'fixed' ? (allowRisk ? '固定收费：一审阶段律师费必填；二审阶段律师费可留空（文书中留待手填，生成结果会提示待补）。' : '固定收费只采集固定金额。') : mode === 'risk' ? (filingEnabled ? '半风险只采集前期金额与按执行回款比例；金助理将选择“风险收费 → 半风险 → 按执行回款”。' : '半风险只采集前期金额与按执行回款比例。') : '全风险只填执行回款比例，不填前期金额。'}{generated && <div className="mt-1 text-slate-700">自动生成费用表述：{generated}</div>}</div>
      {mode === 'risk' && !upfrontFee.trim() && <div className="mt-2 rounded border border-amber-200 bg-amber-50 p-2 text-[11px] text-amber-800">{legacyMissingUpfront ? '旧风险草稿没有结构化前期金额，必须补录；系统未从旧费用表述中猜值。' : '请补录风险前期金额。'}</div>}
      {mode === 'pure-risk' && !riskRate.trim() && <div className="mt-2 rounded border border-amber-200 bg-amber-50 p-2 text-[11px] text-amber-800">请填写全风险收费的执行回款比例（0 至 100%）。</div>}
    </fieldset>
  );
};
