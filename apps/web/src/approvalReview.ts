import type { api } from './api';

export type ApprovalReview = Awaited<ReturnType<typeof api.getAgentApproval>>;

const actions: Record<string, string> = {
  delete_document: '移动案卷文件至回收站', delete_deadline: '删除案件待办', delete_case_log: '删除办案日志',
  delete_daily_case_log_item: '撤销待归口日志', delete_standalone_todo: '取消未立项待办',
  delete_case_todos_logs: '批量删除待办和日志', delete_case: '删除案件登记', dismiss_case: '移出案件',
  bulk_dismiss_cases: '批量移出案件', cleanup_contract_review_cases: '清理合同审查登记',
  set_case_excluded: '变更案件排除状态', restore_case_dismissal: '恢复案件登记', remove_case_dismissal: '解除目录排除',
  resolve_duplicate_case_identity: '处理重复案件标识'
};
export function approvalAction(tool: string) {
  return Object.hasOwn(actions, tool) ? actions[tool] : '待人工核查的操作';
}

export function confirmationLabel({ approval, targets }: ApprovalReview) {
  const count = (kind: string) => targets.filter(item => item.kind === kind).length;
  if (approval.tool === 'delete_document') return `确认将 ${targets.length} 个文件移至回收站`;
  if (['delete_case_todos_logs', 'delete_case_log', 'delete_deadline'].includes(approval.tool)) {
    const d = count('deadline'), l = count('case_log');
    return '确认删除 ' + [d && `${d} 条待办`, l && `${l} 条日志`].filter(Boolean).join('和 ');
  }
  if (approval.tool === 'delete_standalone_todo') return `确认取消 ${targets.length} 条未立项待办`;
  if (approval.tool === 'delete_daily_case_log_item') return `确认撤销 ${targets.length} 条待归口日志`;
  return `确认${approvalAction(approval.tool)}（${targets.length} 项）`;
}

const allowedKinds: Record<string, string[]> = {
  delete_document: ['document'], delete_deadline: ['deadline'], delete_case_log: ['case_log'],
  delete_daily_case_log_item: ['daily_log_item'], delete_standalone_todo: ['standalone_todo'],
  delete_case_todos_logs: ['deadline', 'case_log'], delete_case: ['case'], dismiss_case: ['case'],
  bulk_dismiss_cases: ['case'], cleanup_contract_review_cases: ['case'], set_case_excluded: ['case'],
  restore_case_dismissal: ['dismissal'], remove_case_dismissal: ['dismissal'], resolve_duplicate_case_identity: ['identity']
};

function visible(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim() && !value.includes('敏感信息已隐藏');
}

export function canConfirmApproval(review: ApprovalReview, id: string, now: number) {
  const { approval, targets } = review;
  if (approval.id !== id || approval.status !== 'pending' || !Object.hasOwn(allowedKinds, approval.tool)
    || review.canApprove !== true || !visible(review.confirmationToken) || !visible(review.targetDigest)
    || !(Date.parse(review.expiresAt || '') > now) || !targets?.length) return false;
  const seen = new Set<string>();
  return targets.every(t => {
    if (!t || !allowedKinds[approval.tool].includes(t.kind) || ![t.id, t.version, t.title, t.impact].every(visible)) return false;
    const key = t.kind + ':' + t.id;
    if (seen.has(key)) return false;
    seen.add(key);
    if (['case', 'deadline', 'case_log', 'document'].includes(t.kind) && !visible(t.caseId)) return false;
    if (t.caseId && !visible(t.caseName)) return false;
    if (['deadline', 'case_log'].includes(t.kind) && t.caseId !== targets[0].caseId) return false;
    if (t.kind === 'document' && (!visible(t.relPath) || /^(?:[\\/]|[A-Za-z]:)/.test(t.relPath)
      || t.relPath.split(/[\\/]/).includes('..'))) return false;
    return true;
  });
}

export function approvalFocusFromEvent(event: Event): string | undefined {
  const detail = (event as CustomEvent<{ focusApprovalId?: unknown; approvalId?: unknown }>).detail;
  for (const value of [detail?.focusApprovalId, detail?.approvalId]) {
    if (typeof value === 'string' && value.trim()) return value;
  }
  return undefined;
}
