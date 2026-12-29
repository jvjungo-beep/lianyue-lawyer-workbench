import crypto from 'node:crypto';
import { getCaseRow, getDb, getDocument } from '../../db.js';
import { getDeadline, listDeadlineDeleteTargets } from '../../workflowService.js';

export interface ApprovalTarget {
  kind: string;
  id: string;
  caseId?: string;
  caseName?: string;
  title: string;
  date?: string;
  relPath?: string;
  version: string;
  impact: string;
}

interface TargetSnapshot {
  targets: ApprovalTarget[];
  targetDigest: string;
}

const confirmationTokens = new Map<string, { approvalId: string; targetDigest: string; scopeId: string; expiresAt: number }>();

function digest(approvalId: string, tool: string, fingerprint: string, targets: ApprovalTarget[]): string {
  return crypto.createHash('sha256').update(JSON.stringify({ approvalId, tool, fingerprint, targets })).digest('hex');
}

function caseFields(caseId?: string): { caseId?: string; caseName?: string } {
  if (!caseId) return {};
  const row = getCaseRow(caseId);
  return row ? { caseId, caseName: row.profile.caseName } : {};
}

function caseTarget(caseId: string, impact: string): ApprovalTarget[] {
  const row = getCaseRow(caseId);
  if (!row) return [];
  return [{
    kind: 'case', id: caseId, caseId, caseName: row.profile.caseName, title: row.profile.caseName,
    version: row.profile.updatedAt || 'unknown', impact
  }];
}

function resolveTargets(tool: string, sessionKey: string, args: unknown): ApprovalTarget[] {
  const input = (args && typeof args === 'object' ? args : {}) as Record<string, unknown>;
  if (tool === 'delete_document' && typeof input.docId === 'string') {
    const document = getDocument(input.docId);
    if (!document) return [];
    return [{ kind: 'document', id: document.id, ...caseFields(document.caseId), title: document.fileName,
      relPath: document.relPath, version: document.sha256, impact: `移至回收站（${document.sizeBytes} 字节）` }];
  }
  if (tool === 'delete_deadline' && typeof input.deadlineId === 'string') {
    if (input.deadlineId.startsWith('shared-')) {
      return [{ kind: 'deadline', id: input.deadlineId, title: input.deadlineId, version: String(input.expectedUpdatedAt || ''), impact: '从工作台隐藏共享节点，总控源文件不变' }];
    }
    const deadline = getDeadline(input.deadlineId);
    if (!deadline) return [];
    return listDeadlineDeleteTargets(deadline).map((item) => ({
      kind: 'deadline', id: item.id, ...caseFields(item.caseId), title: item.title,
      date: item.eventDate, version: item.updatedAt,
      impact: item.sourceKind === 'shared' ? '从工作台隐藏共享节点，总控源文件不变' : '删除案件待办（含同一开庭事件关联登记），案卷文件不变'
    }));
  }
  if (tool === 'delete_standalone_todo' && typeof input.id === 'string') {
    const row = getDb().prepare('SELECT * FROM standalone_todos WHERE id=?').get(input.id) as Record<string, unknown> | undefined;
    if (!row) return [];
    return [{ kind: 'standalone_todo', id: input.id, caseName: '未立项', title: String(row.title),
      date: String(row.event_date), version: String(row.updated_at), impact: '取消未立项待办并保留来源记录' }];
  }
  if (tool === 'delete_case_log' && typeof input.logId === 'string') {
    const row = getDb().prepare('SELECT * FROM case_logs WHERE id=?').get(input.logId) as Record<string, unknown> | undefined;
    if (!row) return [];
    const caseId = row.case_id ? String(row.case_id) : undefined;
    return [{ kind: 'case_log', id: input.logId, ...caseFields(caseId), title: String(row.content).slice(0, 80),
      date: String(row.date), version: String(row.created_at), impact: '删除工作日志，案卷文件不变' }];
  }
  if (tool === 'delete_daily_case_log_item' && typeof input.batchId === 'string' && typeof input.itemId === 'string') {
    const row = getDb().prepare(`SELECT i.id, i.content, b.id AS batch_id, b.log_date FROM daily_case_log_items i
      JOIN daily_case_log_batches b ON b.id=i.batch_id WHERE i.batch_id=? AND i.id=?`).get(input.batchId, input.itemId) as
      Record<string, unknown> | undefined;
    if (!row) return [];
    return [{ kind: 'daily_log_item', id: input.itemId, title: String(row.content || '').slice(0, 80),
      date: String(row.log_date || ''), version: String(row.batch_id), impact: '撤销未归口的待归口日志记录，不删除已归口日志' }];
  }
  if (tool === 'delete_case_todos_logs' && (Array.isArray(input.items) || Array.isArray(input.deadlineIds) || Array.isArray(input.logIds))) {
    const targets: ApprovalTarget[] = [];
    const seen = new Set<string>();
    const push = (target: ApprovalTarget) => {
      const key = `${target.kind}:${target.id}`;
      if (seen.has(key)) return;
      seen.add(key);
      targets.push(target);
    };
    const items = Array.isArray(input.items) ? input.items : [
      ...(Array.isArray(input.deadlineIds) ? input.deadlineIds.map((id) => ({ kind: 'deadline', id })) : []),
      ...(Array.isArray(input.logIds) ? input.logIds.map((id) => ({ kind: 'log', id })) : [])
    ];
    for (const item of items) {
      if (!item || typeof item !== 'object') return [];
      const entry = item as { kind?: string; id?: string; expectedUpdatedAt?: string };
      if (entry.kind === 'deadline' && entry.id) {
        const deadline = getDeadline(entry.id);
        if (!deadline) return [];
        if (deadline.caseId !== sessionKey) return [];
        for (const expanded of listDeadlineDeleteTargets(deadline)) {
          push({ kind: 'deadline', id: expanded.id, ...caseFields(expanded.caseId), title: expanded.title,
            date: expanded.eventDate, version: expanded.updatedAt, impact: '批量删除案件待办（含同一开庭事件关联登记）' });
        }
      } else if (entry.kind === 'log' && entry.id) {
        const row = getDb().prepare('SELECT * FROM case_logs WHERE id=?').get(entry.id) as Record<string, unknown> | undefined;
        if (!row) return [];
        const caseId = row.case_id ? String(row.case_id) : sessionKey;
        if (caseId !== sessionKey) return [];
        push({ kind: 'case_log', id: entry.id, ...caseFields(caseId), title: String(row.content).slice(0, 80),
          date: String(row.date), version: entry.expectedUpdatedAt || String(row.created_at), impact: '批量删除工作日志' });
      } else return [];
    }
    return targets;
  }
  if (['delete_case', 'dismiss_case', 'set_case_excluded', 'restore_case_dismissal', 'remove_case_dismissal'].includes(tool) && typeof input.caseId === 'string') {
    return caseTarget(input.caseId, tool === 'delete_case' ? '删除案件登记（不删除磁盘案卷文件）' : '变更案件登记/排除状态');
  }
  if (tool === 'bulk_dismiss_cases' && Array.isArray(input.caseIds)) {
    const targets: ApprovalTarget[] = [];
    for (const caseId of input.caseIds) {
      if (typeof caseId !== 'string') return [];
      targets.push(...caseTarget(caseId, '批量移出案件登记（不删除磁盘案卷文件）'));
    }
    return targets;
  }
  if (tool === 'cleanup_contract_review_cases' && Array.isArray(input.confirmations)) {
    const targets: ApprovalTarget[] = [];
    for (const entry of input.confirmations) {
      const caseId = entry && typeof entry === 'object' ? (entry as { caseId?: string }).caseId : undefined;
      if (caseId) targets.push(...caseTarget(caseId, '清理合同审查临时登记（不删除案卷文件）'));
    }
    return targets;
  }
  if (tool === 'resolve_duplicate_case_identity' && typeof input.caseId === 'string') {
    return caseTarget(input.caseId, '处理重复案件标识');
  }
  // 无法可靠解析对象的工具不伪造占位目标，保持不能批准（仍可拒绝与人工核查）。
  return [];
}

export function freezeApprovalTargets(approvalId: string, tool: string, sessionKey: string, args: unknown): void {
  const approval = getDb().prepare('SELECT fingerprint FROM agent_approvals WHERE id=?').get(approvalId) as { fingerprint?: string } | undefined;
  if (!approval) throw new Error('审批单不存在');
  const targets = resolveTargets(tool, sessionKey, args);
  const targetDigest = digest(approvalId, tool, String(approval.fingerprint), targets);
  getDb().prepare(`INSERT INTO ux_approval_targets(approval_id,snapshot_json,target_digest,execution_state)
    VALUES (?,?,?,'unclaimed') ON CONFLICT(approval_id) DO NOTHING`).run(approvalId, JSON.stringify({ targets }), targetDigest);
}

function computeCurrentReview(approvalId: string, scopeId: string, issueToken: boolean): {
  approval: Record<string, unknown>;
  targets: ApprovalTarget[];
  targetDigest: string;
  canApprove: boolean;
  blockedReason?: string;
  confirmationToken?: string;
  expiresAt?: string;
} {
  const db = getDb();
  const approval = db.prepare('SELECT * FROM agent_approvals WHERE id=?').get(approvalId) as Record<string, unknown> | undefined;
  if (!approval) throw Object.assign(new Error('审批单不存在'), { statusCode: 404 });
  const saved = db.prepare('SELECT * FROM ux_approval_targets WHERE approval_id=?').get(approvalId) as
    { snapshot_json?: string; target_digest?: string; execution_state?: string } | undefined;
  let targets: ApprovalTarget[] = [];
  try { targets = JSON.parse(String(saved?.snapshot_json || '{"targets":[]}')).targets || []; } catch { targets = []; }
  if (!saved) return { approval, targets, targetDigest: '', canApprove: false, blockedReason: '旧审批缺少可信对象快照，只能拒绝或人工核查' };
  const current = resolveTargets(String(approval.tool), String(approval.session_key), JSON.parse(String(approval.args_json)));
  const currentDigest = digest(approvalId, String(approval.tool), String(approval.fingerprint), current);
  const same = currentDigest === saved.target_digest && current.length === targets.length && current.length > 0;
  const canApprove = approval.status === 'pending' && same && saved.execution_state === 'unclaimed';
  const blockedReason = approval.status !== 'pending' ? '审批已处理或正在执行'
    : saved.execution_state !== 'unclaimed' ? '审批正在执行或结果待核实'
      : !same ? '对象缺失、版本变化或无法核实，不能批准' : undefined;
  if (!canApprove) return { approval, targets, targetDigest: String(saved.target_digest), canApprove: false, blockedReason };
  if (!issueToken) {
    return { approval, targets, targetDigest: currentDigest, canApprove: true };
  }
  const token = crypto.randomBytes(32).toString('base64url');
  const expiresAt = Date.now() + 2 * 60_000;
  confirmationTokens.set(token, { approvalId, targetDigest: currentDigest, scopeId, expiresAt });
  return { approval, targets, targetDigest: currentDigest, canApprove: true,
    confirmationToken: token, expiresAt: new Date(expiresAt).toISOString() };
}

export function getApprovalTargetReview(approvalId: string, scopeId: string) {
  return computeCurrentReview(approvalId, scopeId, true);
}

/**
 * 单短事务内完成：核销确认凭证、核对审批仍待审且对象未变、原子置为 approved 并占用执行权。
 * 拒绝与批准竞态时只有一方能成功。
 */
export function claimApprovalTargetExecution(
  approvalId: string,
  scopeId: string,
  targetDigest: string,
  confirmationToken: string,
  decidedBy = '律师'
): { executionState: 'executing' } {
  const token = confirmationTokens.get(confirmationToken);
  if (!token || token.approvalId !== approvalId || token.scopeId !== scopeId || token.targetDigest !== targetDigest || token.expiresAt <= Date.now()) {
    throw Object.assign(new Error('确认凭证无效或已过期，请重新核对对象'), { statusCode: 409, code: 'APPROVAL_EXPIRED' });
  }
  const review = computeCurrentReview(approvalId, scopeId, false);
  if (!review.canApprove || review.targetDigest !== targetDigest) {
    throw Object.assign(new Error('审批对象或状态已变化'), { statusCode: 409, code: 'TARGET_CHANGED' });
  }
  const db = getDb();
  const now = new Date().toISOString();
  db.exec('BEGIN IMMEDIATE');
  try {
    const currentApproval = db.prepare('SELECT status FROM agent_approvals WHERE id=?').get(approvalId) as { status?: string } | undefined;
    if (!currentApproval || currentApproval.status !== 'pending') {
      throw Object.assign(new Error('审批已被处理，请重新读取'), { statusCode: 409, code: 'APPROVAL_EXPIRED' });
    }
    const claimed = db.prepare("UPDATE ux_approval_targets SET execution_state='executing',claim_id=?,claimed_at=? WHERE approval_id=? AND execution_state='unclaimed'")
      .run(crypto.randomUUID(), now, approvalId);
    if (claimed.changes !== 1) {
      throw Object.assign(new Error('审批正在执行或结果待核实'), { statusCode: 409, code: 'APPROVAL_EXECUTING' });
    }
    const decided = db.prepare("UPDATE agent_approvals SET status='approved',decided_at=?,decided_by=?,error=NULL WHERE id=? AND status='pending'")
      .run(now, decidedBy.slice(0, 40), approvalId);
    if (decided.changes !== 1) {
      throw Object.assign(new Error('审批已被处理'), { statusCode: 409, code: 'APPROVAL_EXPIRED' });
    }
    db.exec('COMMIT');
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
  confirmationTokens.delete(confirmationToken);
  return { executionState: 'executing' };
}

export function completeApprovalTargetExecution(approvalId: string, state: 'committed' | 'unknown' | 'blocked', errorCode?: string): void {
  getDb().prepare('UPDATE ux_approval_targets SET execution_state=?,completed_at=?,error_code=? WHERE approval_id=?')
    .run(state, new Date().toISOString(), errorCode || null, approvalId);
}
