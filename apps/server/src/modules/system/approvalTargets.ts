import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AgentApprovalItem, DeadlineRecord } from '@litigation/shared';
import type { AgentApprovalRow } from '../../agentApprovals.js';
import { getCaseRow, getDb, getDocument, listCaseDismissals } from '../../db.js';
import { readSafeCaseFile } from '../../caseFiles.js';
import { previewCaseDismissalImpact } from '../../caseDismissalService.js';
import { listStandaloneContractReviewCases } from '../../contractReviewCleanup.js';
import { readCaseIdentityMarker } from '../../caseIdentityMarker.js';
import { getDeadline, listDeadlineDeleteTargets } from '../../workflowService.js';
import { getStandaloneTodo } from '../../standaloneTodoService.js';
import { localPath } from '../../nutstoreGuard.js';
import { currentLocalLogRevision } from '../teamCollab/localLogVersions.js';
import { isLogTakenOverByV2 } from '../teamCollab/logLocalStoreV2.js';
import { v2TakeoverPortableCaseId } from '../teamCollab/logAuthorityV2.js';
import { collabMode } from '../teamCollab/remoteConfig.js';

export interface ApprovalTarget {
  kind: string;
  id: string;
  caseId?: string;
  caseName?: string;
  title: string;
  date?: string;
  relPath?: string;
  fileIdentity?: string;
  version: string;
  impact: string;
}

type Saved = {
  scope_id: string | null;
  snapshot_json: string;
  target_digest: string;
  execution_state: NonNullable<AgentApprovalItem['executionState']>;
};
type Args = Record<string, unknown>;
const confirmationTokens = new Map<string, { approvalId: string; targetDigest: string; scopeId: string; expiresAt: number }>();
const hash = (data: unknown) => crypto.createHash('sha256').update(JSON.stringify(data)).digest('hex');

function fail(statusCode: number, code: string, message: string): never {
  throw Object.assign(new Error(message), { statusCode, code });
}

function digest(row: AgentApprovalRow, scope: string | null, targets: ApprovalTarget[]) {
  return hash([row.id, row.tool, row.session_kind, row.session_key, row.risk, row.fingerprint, row.args_json, scope, targets]);
}

export function safeApprovalText(value: string, max = 120) {
  if (path.isAbsolute(value) || localPath.test(value) || /(?:bearer\s|(?:token|secret|cookie|password|api[_-]?key)\s*[:=]|sk-[\w-]{8})/i.test(value)) return '（敏感信息已隐藏）';
  return value.length <= max ? value : value.slice(0, max) + '…';
}

const safe = safeApprovalText;

// 不向审批页暴露绝对路径。即便内容相同，更换实际文件或根目录也须重新核对。
export function approvalFileIdentity(file: ReturnType<typeof readSafeCaseFile>): string {
  return hash([file.absPath.normalize('NFC'), file.stat.dev, file.stat.ino, file.stat.birthtimeMs]);
}

function caseFields(caseId: string) {
  const row = getCaseRow(caseId);
  if (!row) fail(404, 'CASE_NOT_FOUND', '案件不可见');
  return { caseId, caseName: safe(row.profile.caseName) };
}

function deadlineTarget(item: DeadlineRecord): ApprovalTarget {
  return { kind: 'deadline', id: item.id, ...caseFields(item.caseId), title: safe(item.title),
    date: [item.eventDate, item.eventTime].filter(Boolean).join(' '), version: item.updatedAt,
    impact: '删除案件待办，案卷文件不变（' + ({ pending: '待办', done: '已办结', cancelled: '已取消' }[item.status]) + '）' };
}

function logTarget(caseId: string, logId: string, expected: unknown): ApprovalTarget {
  const db = getDb();
  const row = db.prepare('SELECT * FROM case_logs WHERE id=? AND local_deleted_revision IS NULL').get(logId);
  const revision = currentLocalLogRevision(db, logId);
  if (!row || row.case_id !== caseId || revision !== expected || !revision || collabMode() === 'remote'
    || isLogTakenOverByV2(db, logId) || v2TakeoverPortableCaseId(db, caseId)) fail(409, 'TARGET_CHANGED', '无法核实日志归属或版本');
  return { kind: 'case_log', id: logId, ...caseFields(caseId), title: safe(String(row.content), 36),
    date: String(row.log_date), version: String(revision),
    impact: '删除本机办案日志，作者 ' + safe(String(row.author_name || '未署名'), 24) + '，案卷文件不变' };
}

function dismissal(caseId: string, confirmation: Args, action: string): ApprovalTarget {
  const impact = previewCaseDismissalImpact(caseId);
  if (confirmation.confirmed !== true || confirmation.impactDigest !== impact.digest) fail(409, 'TARGET_CHANGED', '移出影响已变化');
  const { documents, deadlines, logs, chatMessages, tasks } = impact.counts;
  return { kind: 'case', id: caseId, ...caseFields(caseId), title: safe(impact.caseName), version: impact.digest,
    impact: action + '，涉及 ' + documents + ' 份材料索引、' + deadlines + ' 条待办、' + logs + ' 条日志、'
      + chatMessages + ' 条消息和 ' + tasks + ' 个任务。案卷原件保留。'
      + (action === '删除登记' ? '' : impact.effects.map(text => safe(text)).join('。')) };
}

function resolve(tool: string, key: string, input: Args): ApprovalTarget[] {
  const caseId = typeof input.caseId === 'string' ? input.caseId : '';
  if (caseId && key && key !== caseId) return [];
  if (tool === 'delete_document' && typeof input.docId === 'string') {
    const doc = getDocument(input.docId);
    if (!doc || !doc.sha256 || (key && doc.caseId !== key) || (caseId && doc.caseId !== caseId)
      || path.isAbsolute(doc.relPath) || doc.relPath.split(/[\\/]/).includes('..')) return [];
    const owner = getCaseRow(doc.caseId);
    if (!owner || owner.profile.excluded || safe(doc.relPath, 512) !== doc.relPath || path.basename(doc.relPath) !== doc.fileName) return [];
    const file = readSafeCaseFile(owner.rootPath, doc.relPath);
    const { stat, sourceSha } = file;
    if (stat.size !== doc.sizeBytes || sourceSha !== doc.sha256) return [];
    return [{ kind: 'document', id: doc.id, ...caseFields(doc.caseId), title: safe(doc.fileName), relPath: safe(doc.relPath, 512),
      fileIdentity: approvalFileIdentity(file), version: doc.sha256, impact: `移至本案回收站（${doc.sizeBytes} 字节）` }];
  }
  if (tool === 'delete_deadline' && typeof input.deadlineId === 'string' && !input.deadlineId.startsWith('shared-')) {
    const d = getDeadline(input.deadlineId);
    if (!d || (key && key !== d.caseId) || (caseId && caseId !== d.caseId) || d.updatedAt !== input.expectedUpdatedAt) return [];
    return listDeadlineDeleteTargets(d).map(deadlineTarget);
  }
  if (tool === 'delete_standalone_todo' && typeof input.id === 'string') {
    const row = getStandaloneTodo(input.id);
    if (!row || row.status !== 'pending' || row.updatedAt !== input.expectedUpdatedAt) return [];
    return [{ kind: 'standalone_todo', id: row.id, caseName: '未立项', title: safe(row.title),
      date: [row.eventDate, row.eventTime].filter(Boolean).join(' '), version: row.updatedAt, impact: '取消未立项待办，保留记录' }];
  }
  if (tool === 'delete_case_log' && typeof input.logId === 'string' && input.operationId && caseId) {
    return [logTarget(caseId, input.logId, input.expectedRevision)];
  }
  if (tool === 'delete_daily_case_log_item' && typeof input.batchId === 'string' && typeof input.itemId === 'string') {
    const row = getDb().prepare(`SELECT i.*,b.log_date,b.author_name FROM daily_case_log_items i
      JOIN daily_case_log_batches b ON b.id=i.batch_id WHERE i.batch_id=? AND i.id=?
      AND NOT EXISTS(SELECT 1 FROM case_logs WHERE daily_item_id=i.id)
      AND NOT EXISTS(SELECT 1 FROM remote_daily_item_receipts WHERE local_item_id=i.id AND state='committed')`).get(input.batchId, input.itemId);
    if (!row) return [];
    return [{ kind: 'daily_log_item', id: input.itemId, caseName: '未归口', title: safe(String(row.content), 36),
      date: String(row.log_date), version: hash(row), impact: '撤销待归口日志，作者 ' + safe(String(row.author_name || '未署名'), 24) + '。已归口记录保留' }];
  }
  if (tool === 'delete_case_todos_logs' && caseId && Array.isArray(input.deadlineIds) && Array.isArray(input.logIds)
    && Array.isArray(input.deadlineTargets) && Array.isArray(input.logTargets)) {
    const deadlines = new Map<string, DeadlineRecord>();
    for (const id of input.deadlineIds) {
      if (typeof id !== 'string' || id.startsWith('shared-')) return [];
      const d = getDeadline(id);
      if (!d || d.caseId !== caseId) return [];
      for (const item of listDeadlineDeleteTargets(d)) deadlines.set(item.id, item);
    }
    const frozen = new Map(input.deadlineTargets.map(t => [t.deadlineId, t.expectedUpdatedAt]));
    if (frozen.size !== deadlines.size || frozen.size !== input.deadlineTargets.length) return [];
    const targets: ApprovalTarget[] = [];
    for (const item of deadlines.values()) {
      if (item.caseId !== caseId || frozen.get(item.id) !== item.updatedAt) return [];
      targets.push(deadlineTarget(item));
    }
    const logs = new Map(input.logTargets.map(t => [t.logId, t]));
    if (logs.size !== input.logIds.length || logs.size !== input.logTargets.length || new Set(input.logIds).size !== logs.size) return [];
    for (const id of input.logIds) {
      const target = logs.get(id);
      if (!target?.operationId) return [];
      targets.push(logTarget(caseId, id, target.expectedRevision));
    }
    return targets;
  }
  if (caseId && (tool === 'delete_case' || tool === 'dismiss_case')) {
    return [dismissal(caseId, input, tool === 'delete_case' ? '删除登记' : '移出案件')];
  }
  if (tool === 'set_case_excluded' && caseId && typeof input.excluded === 'boolean') {
    const row = getCaseRow(caseId);
    if (!row) return [];
    return [{ kind: 'case', id: caseId, ...caseFields(caseId), title: safe(row.profile.caseName),
      version: hash([row.profile.updatedAt, !!row.profile.excluded]), impact: input.excluded ? '将本案标为排除' : '解除本案排除状态' }];
  }
  if (['restore_case_dismissal','remove_case_dismissal'].includes(tool) && typeof input.id === 'string' && input.confirmed === true) {
    const record = listCaseDismissals().find(item => item.id === input.id);
    if (!record || (key && key !== record.id)) return [];
    return [{ kind: 'dismissal', id: record.id, caseName: safe(record.caseName), title: safe(path.basename(record.rootPath)),
      version: hash(record), date: record.dismissedAt, impact: tool === 'restore_case_dismissal'
        ? '恢复案件登记' + (input.addFolderTag ? '并添加目录标识' : '') : '解除目录排除，允许重新扫描' }];
  }
  if (['bulk_dismiss_cases','cleanup_contract_review_cases'].includes(tool) && Array.isArray(input.confirmations)) {
    const ids = tool === 'bulk_dismiss_cases' ? input.caseIds : listStandaloneContractReviewCases().map(row => row.caseId);
    const confirmations = new Map(input.confirmations.map(t => [t.caseId, t]));
    if (!Array.isArray(ids) || new Set(ids).size !== ids.length || ids.length !== confirmations.size || ids.length !== input.confirmations.length) return [];
    return ids.map(id => dismissal(id, confirmations.get(id), tool === 'bulk_dismiss_cases' ? '批量移出案件' : '清理合同审查登记'));
  }
  if (tool === 'resolve_duplicate_case_identity' && input.confirmed === true && typeof input.targetPath === 'string') {
    const stat = fs.lstatSync(input.targetPath);
    const marker = readCaseIdentityMarker(input.targetPath);
    if (!stat.isDirectory() || marker.state !== 'ok' || !['reissue_new','relocate_existing'].includes(String(input.resolution))) return [];
    const owner = caseId ? getCaseRow(caseId) : undefined;
    if (input.resolution === 'relocate_existing' && (!owner || !input.expectedKeyVersion)) return [];
    return [{ kind: 'identity', id: marker.marker.portableCaseId, ...(caseId ? caseFields(caseId) : {}), title: safe(path.basename(input.targetPath)),
      version: hash([marker.marker, stat.dev, stat.ino, owner?.rootPath]), impact: input.resolution === 'reissue_new' ? '为副本重新生成身份标识' : '将案件登记重绑至该目录' }];
  }
  return [];
}

function resolveTargets(tool: string, key: string, args: unknown): ApprovalTarget[] {
  try {
    const targets = resolve(tool, key, args as Args);
    // 隐藏后无法辨认的对象一律不得签发凭证，批量也不展示可执行的部分清单。
    if (targets.some(t => !t.title.trim() || !t.version || (t.caseId && !t.caseName)
      || Object.values(t).some(value => typeof value === 'string'
        && (value.includes('敏感信息已隐藏') || safe(value, value.length) !== value)))) return [];
    return targets;
  } catch { return []; }
}

export function freezeApprovalTargets(approvalId: string, tool: string, sessionKey: string, args: unknown): void {
  const db = getDb();
  const row = db.prepare('SELECT * FROM agent_approvals WHERE id=?').get(approvalId) as AgentApprovalRow | undefined;
  if (!row) fail(404, 'APPROVAL_NOT_FOUND', '审批单不存在');
  const targets = resolveTargets(tool, sessionKey, args);
  db.prepare(`INSERT INTO ux_approval_targets(approval_id,snapshot_json,target_digest,execution_state)
    VALUES (?,?,?,'unclaimed')`).run(approvalId, JSON.stringify({ format: 2, targets }), digest(row, null, targets));
}

export function approvalVisible(id: string, scopeId: string) {
  const db = getDb();
  const saved = db.prepare('SELECT scope_id FROM ux_approval_targets WHERE approval_id=?').get(id);
  if (saved?.scope_id && saved.scope_id !== scopeId) return false;
  const linked = db.prepare(`SELECT DISTINCT c.scope_id FROM ux_task_approvals a JOIN ux_task_context c ON c.task_id=a.task_id
    WHERE a.approval_id=? AND c.scope_id IS NOT NULL`).all(id);
  return !linked.length || linked.some(item => item.scope_id === scopeId);
}

function snapshot(row: AgentApprovalRow) {
  const saved = getDb().prepare('SELECT * FROM ux_approval_targets WHERE approval_id=?').get(row.id) as Saved | undefined;
  let targets: ApprovalTarget[] = [];
  try {
    const data = JSON.parse(saved?.snapshot_json || '{}');
    if (data.format === 2 && Array.isArray(data.targets) && saved && digest(row, saved.scope_id, data.targets) === saved.target_digest) {
      targets = data.targets;
    }
  } catch { /* 旧单与损坏的快照均只读 */ }
  return { saved, targets };
}

export function publicApproval(row: AgentApprovalRow): AgentApprovalItem {
  const { saved, targets } = snapshot(row);
  const executionState = row.status === 'approved' && !row.result_json && saved?.execution_state !== 'executing'
    ? 'unknown' : saved?.execution_state ?? (row.status === 'approved' ? 'committed' : 'unclaimed');
  const first = targets[0];
  const summary = first ? [first.caseName, first.title, '共 ' + targets.length + ' 项'].filter(Boolean).join(' · ') : '无法核实对象，只能拒绝或人工核查';
  return { id: row.id, tool: row.tool, status: row.status, risk: row.risk, session_kind: row.session_kind,
    created_at: row.created_at, decided_at: row.decided_at, decided_by: row.decided_by ? safe(row.decided_by, 40) : null,
    fingerprint: '', session_key: '', args_json: '{}', result_json: null,
    error: row.status === 'rejected' && row.error ? safe(row.error, 100) : null,
    executionState, summary, canReview: !!targets.length, ...(!targets.length ? { blockedReason: summary } : {}) };
}

function currentReview(approvalId: string, scopeId: string) {
  const row = getDb().prepare('SELECT * FROM agent_approvals WHERE id=?').get(approvalId) as AgentApprovalRow | undefined;
  if (!row || !approvalVisible(approvalId, scopeId)) fail(404, 'APPROVAL_NOT_FOUND', '审批单不存在或不可见');
  const { saved, targets } = snapshot(row);
  const current = targets.length && row.status === 'pending' ? resolveTargets(row.tool, row.session_key, JSON.parse(row.args_json)) : [];
  const canApprove = !!saved && targets.length > 0 && row.risk === 'high' && row.status === 'pending'
    && saved.execution_state === 'unclaimed' && digest(row, saved.scope_id, current) === saved.target_digest;
  const blockedReason = !targets.length ? '旧审批缺少可信快照或对象不可见，只能拒绝或人工核查'
    : row.status !== 'pending' ? '审批已处理或过期' : '对象已变化或无法核实，不能批准';
  return { approval: publicApproval(row), targets, targetDigest: saved?.target_digest ?? '', canApprove,
    ...(canApprove ? {} : { blockedReason }) };
}

export function getApprovalTargetReview(approvalId: string, scopeId: string) {
  const resolved = currentReview(approvalId, scopeId);
  const review = { ...resolved, targets: resolved.targets.map(({ fileIdentity, ...visible }) => visible) };
  if (!review.canApprove) return { ...review, confirmationToken: undefined, expiresAt: undefined };
  for (const [key, token] of confirmationTokens) if (token.expiresAt <= Date.now()) confirmationTokens.delete(key);
  const confirmationToken = crypto.randomBytes(32).toString('base64url');
  const expiresAt = Date.now() + 2 * 60_000;
  confirmationTokens.set(confirmationToken, { approvalId, targetDigest: review.targetDigest, scopeId, expiresAt });
  return { ...review, confirmationToken, expiresAt: new Date(expiresAt).toISOString() };
}

/** 单次核销。对象验证、决定与执行权同时生效，任何失败都不授予执行权。 */
export function claimApprovalTargetExecution(approvalId: string, scopeId: string, targetDigest: string, confirmationToken: string, decidedBy = '律师') {
  const db = getDb();
  db.exec('BEGIN IMMEDIATE');
  try {
    const token = confirmationTokens.get(confirmationToken);
    if (!token || token.approvalId !== approvalId || token.scopeId !== scopeId || token.targetDigest !== targetDigest || token.expiresAt <= Date.now()) {
      fail(409, 'APPROVAL_EXPIRED', '确认凭证无效或已过期，请重新核对对象');
    }
    const review = currentReview(approvalId, scopeId);
    if (!review.canApprove || review.targetDigest !== targetDigest) fail(409, 'TARGET_CHANGED', '审批对象或状态已变化');
    const now = new Date().toISOString();
    const claimed = db.prepare(`UPDATE ux_approval_targets SET execution_state='executing',claim_id=?,claimed_at=?
      WHERE approval_id=? AND execution_state='unclaimed' AND target_digest=?`).run(crypto.randomUUID(), now, approvalId, targetDigest);
    const decided = db.prepare("UPDATE agent_approvals SET status='approved',decided_at=?,decided_by=?,error=NULL WHERE id=? AND status='pending'")
      .run(now, decidedBy.slice(0, 40), approvalId);
    if (claimed.changes !== 1 || decided.changes !== 1) fail(409, 'APPROVAL_EXECUTING', '审批已被处理');
    confirmationTokens.delete(confirmationToken);
    db.exec('COMMIT');
    return { executionState: 'executing' as const, targets: review.targets };
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}

export function completeApprovalTargetExecution(approvalId: string, state: 'committed' | 'unknown' | 'blocked', errorCode?: string): void {
  const changed = getDb().prepare(`UPDATE ux_approval_targets SET execution_state=?,completed_at=?,error_code=?
    WHERE approval_id=? AND execution_state='executing'`).run(state, new Date().toISOString(), errorCode || null, approvalId);
  if (changed.changes !== 1) fail(409, 'APPROVAL_RESULT_UNKNOWN', '已批准，执行结果待核实');
}
