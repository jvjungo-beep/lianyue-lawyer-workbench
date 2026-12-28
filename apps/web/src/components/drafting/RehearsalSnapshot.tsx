import type { RehearsalRecord } from '@litigation/shared';
import { formatLendingRuleFen as money, hundredthsToMultiple, millionthsToPercent } from '../../lendingRules';
import './rehearsalSnapshot.css';

const units = { year: '年', quarter: '季', month: '月', day: '日' };
export const agencies = {
  shared: '共用代理人', separate: '分别委托', multiple: '多名代理人', none: '明确无代理', unknown: '待核实',
};
export const evidence = {
  existing: '引用模拟目录', generate: '附模拟目录', absent: '缺少目录', noCount: '回单份数待核', unverified: '放款未核验',
};

/** 只读已保存的输入与计算行，切换当前表单不会改变历史详情。 */
export function RehearsalSnapshot({ record }: { record: RehearsalRecord }) {
  const { rules: r } = record.input;
  const { calculation: calc } = record.review.preview;
  const standard = r.unit === 'lpr'
    ? '虚拟一年期 LPR × ' + hundredthsToMultiple(r.lprFactor) + '，季度首月 ' +
      r.lprReset + ' 日调价，4 月报价' + (r.lpr === 'missing' ? '缺失' : '已提供')
    : units[r.unit] + '利率 ' + millionthsToPercent(r.rate) + '%';
  const options = [
    r.fee && '律师费', r.penalty && '违约金', r.loss && '逾期付款损失', r.costs && '诉讼费与保全费',
  ].filter(Boolean);
  const rows = [
    ['暂计至', r.cutoff + (r.includeEnd ? '（含当日）' : '（不含当日）')],
    ['计息标准', standard],
    ['天数折算', r.unit === 'day' ? '按日直接计算' : '每年 ' + r.basis + ' 天'],
    ['计息边界', (r.includeStart ? '计入' : '不计') + '放款首日，' + (r.continuing ? '请求续计' : '不请求续计')],
    ['还本口径', (r.allocation === 'oldest' ? '先抵首笔' : '先抵第二笔') + (r.reduction === 'same' ? '，当日减本' : '，次日减本')],
    ['取分方式', r.rounding === 'segment' ? '逐段取分' : '汇总取分'],
    ['独立主张', r.claimedFen === undefined ? '未另填总额' : money(r.claimedFen)],
    ['其他项目', options.join('、') || '未主张其他费用'],
    ['代理与保证', agencies[r.agency] + (r.secured ? '，有本金保证' : '，无担保')],
    ['证据目录', evidence[r.evidence]],
    ['特殊选项', r.special === 'none' ? '无冲突' : '并选关系待核'],
  ];
  return <details className="rehearsal-saved-input">
    <summary>查看保存时的输入与计息明细</summary>
    <dl>{rows.map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{value}</dd></div>)}</dl>
    {calc ? <>
      <h4>每段计息</h4>
      <ol>{calc.rows.map((row, index) => <li key={index}>
        <b>第 {row.tranche} 笔 · {row.start} 至 {row.end}（{row.days} 天）</b>
        <span>本金 {money(row.baseFen)}，{row.rateLabel}</span>
        <strong>利息 {money(row.amountFen)}</strong>
      </li>)}</ol>
      <p>利息合计 {money(calc.interestFen)}，与各行显示值之和相差 {money(calc.differenceFen)}。</p>
      <details><summary>查看计算依据</summary>
        {calc.notes.map((note, i) => <p key={i}>{note}</p>)}
      </details>
    </> : <p>这份记录没有可用的计息结果，请查看核对问题。</p>}
  </details>;
}
