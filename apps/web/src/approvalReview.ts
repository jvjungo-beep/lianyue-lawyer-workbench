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
  return actions[tool] || '待人工核查的操作';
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

export function canConfirmApproval(review: ApprovalReview, id: string, now: number) {
  return review.approval.id === id && review.approval.status === 'pending'
    && !!actions[review.approval.tool] && !!review.canApprove && !!review.confirmationToken && !!review.targetDigest
    && Date.parse(review.expiresAt || '') > now && review.targets.length > 0
    && review.targets.every(t => !!(t.id && t.version && t.title && t.impact && t.kind)
      && (!t.caseId || !!t.caseName) && (t.kind !== 'document' || !!t.relPath));
}
