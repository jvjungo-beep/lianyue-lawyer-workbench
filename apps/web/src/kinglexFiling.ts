import type { FilingFeePlan, KinglexFilingProgress } from '@litigation/shared';

export function moneyFromCents(cents: number | null): string {
  return cents === null ? '' : (cents / 100).toFixed(2).replace(/\.00$/, '');
}

export function makeFixedFeePlan(amountCents: number | null, condition: string): FilingFeePlan[] {
  return [{ category: '委托合同款', name: '律师费', amountCents, expectedDate: '', condition: condition.trim() }];
}

export function receiptStatusLabel(status: string): string {
  return ({ pending: '审批中', approved: '已通过', returned: '已退回', rejected: '已拒绝', withdrawn: '已撤回', other_confirmed: '其他已确认状态' } as Record<string, string>)[status] || status;
}

export function workflowStatusFromPage(value: string): string {
  const text = value.trim();
  const match = Object.entries({ pending: '审批中', approved: '已通过', returned: '已退回', rejected: '已拒绝', withdrawn: '已撤回' })
    .find(([, label]) => text === label || text === `状态：${label}` || text === `状态:${label}`);
  if (match) return match[0];
  if (text === '其他已确认状态') return 'other_confirmed';
  throw new Error('请准确选择金助理页面显示的状态；不确定时选择“其他已确认状态”，并在依据中抄写原文');
}

export function stepTitle(step: KinglexFilingProgress['nextStep']): string {
  return step === 'save_case' ? '保存项目' : step === 'submit_case' ? '申请立案' : step === 'verify' ? '独立回查' : '已完成本地回查';
}
