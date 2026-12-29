import crypto from 'node:crypto';
import { getDb } from './db.js';
import { ensureLogLocalSchemaV2, isLogTakenOverByV2 } from './modules/teamCollab/logLocalStoreV2.js';
import { v2TakeoverPortableCaseId } from './modules/teamCollab/logAuthorityV2.js';
import { freezeApprovalTargets } from './modules/system/approvalTargets.js';

export type AgentRiskLevel = 'low' | 'medium' | 'high' | 'critical';
export type AgentApprovalStatus = 'pending' | 'approved' | 'rejected' | 'expired';
export type AgentSessionKind = 'workbench' | 'wechat' | 'mcp';

/** 高危：真实删除/改写律师文件、对外递交、批量写、批准动作本身。以本产品工具面校准。 */
const HIGH_RISK_PATTERNS = [
  'delete', 'remove_', 'destroy', 'forget_', 'send_', 'submit_', 'upload_', 'file_',
  'confirm_', 'approve_', 'rewrite_', 'apply_document_revisions', 'add_document_comments',
  'create_folder_file', 'save_user_skill', 'execute_', 'trigger_', 'batch_', 'dismiss_'
];
/** 紧急：批量清空/重置，硬拒绝，不进审批。 */
const CRITICAL_PATTERNS = ['clear_all', 'reset_and_', 'delete_all', 'bulk_delete'];

export function classifyAgentTool(toolName: string): AgentRiskLevel {
  if (CRITICAL_PATTERNS.some((pattern) => toolName.includes(pattern))) return 'critical';
  if (HIGH_RISK_PATTERNS.some((pattern) => toolName.includes(pattern))) return 'high';
  return 'medium';
}

export type AgentApprovalErrorCode =
  | 'APPROVAL_REQUIRED'
  | 'APPROVAL_REJECTED'
  | 'APPROVAL_CRITICAL'
  | 'APPROVAL_RESULT_UNKNOWN'
  | 'APPROVAL_EXECUTING'
  | 'APPROVAL_EXPIRED';

export class AgentApprovalError extends Error {
  readonly statusCode?: number;
  constructor(
    message: string,
    readonly code: AgentApprovalErrorCode,
    readonly approvalId: string | null,
    readonly risk: AgentRiskLevel,
    statusCode?: number
  ) {
    super(message);
    this.statusCode = statusCode;
  }
}

export interface AgentApprovalRow {
  id: string;
  fingerprint: string;
  tool: string;
  session_kind: AgentSessionKind;
  session_key: string;
  args_json: string;
  risk: AgentRiskLevel;
  status: AgentApprovalStatus;
  result_json: string | null;
  error: string | null;
  created_at: string;
  decided_at: string | null;
  decided_by: string | null;
}

interface ApprovalCall {
  tool: string;
  sessionKind: AgentSessionKind;
  /** caseId、微信 senderKey 或空串；参与指纹，防止同一动作串到别的案件/发送人。 */
  sessionKey?: string;
  args: unknown;
  risk?: AgentRiskLevel;
  /** 律师在 UI 手动发起的操作（已有前端确认），不再挂 agent 审批，直接执行。 */
  userDirect?: boolean;
  /** 仅首次建审批单前执行的前置校验；已批准回放不重复校验已消失的目标，保证幂等返回。 */
  precheck?: () => void | Promise<void>;
}

type Executor = (args: any) => Promise<unknown> | unknown;
const executors = new Map<string, Executor>();

/** 每个高危操作在模块加载时注册真实执行器；初次调用与批准执行共用同一实现。 */
export function registerAgentExecutor(tool: string, executor: Executor): void {
  executors.set(tool, executor);
}

function canonicalizeForFingerprint(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalizeForFingerprint);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const next = (value as Record<string, unknown>)[key];
      if (next !== undefined) out[key] = canonicalizeForFingerprint(next);
    }
    return out;
  }
  return value;
}

function fingerprintOf(tool: string, sessionKey: string, args: unknown): string {
  const canonical = JSON.stringify(canonicalizeForFingerprint(args));
  return crypto.createHash('sha256').update(`${tool}|${sessionKey}|${canonical}`, 'utf8').digest('hex');
}

function nowIso(): string {
  return new Date().toISOString();
}

/** 微信挂起审批超时（惰性过期，读取时判定）。默认 24 小时，可用环境变量覆盖（分钟）。 */
function pendingTtlMs(): number {
  const minutes = Number(process.env.AGENT_APPROVAL_PENDING_MINUTES || 24 * 60);
  return (Number.isFinite(minutes) && minutes > 0 ? minutes : 24 * 60) * 60_000;
}

function expireStalePending(): void {
  const cutoff = new Date(Date.now() - pendingTtlMs()).toISOString();
  getDb().prepare("UPDATE agent_approvals SET status = 'expired' WHERE status = 'pending' AND created_at < ?").run(cutoff);
}

function getRow(id: string): AgentApprovalRow | undefined {
  return getDb().prepare('SELECT * FROM agent_approvals WHERE id = ?').get(id) as AgentApprovalRow | undefined;
}

function runExecutor(tool: string, args: unknown): unknown {
  const executor = executors.get(tool);
  if (!executor) throw new Error(`未注册的高危操作执行器：${tool}`);
  return executor(args);
}

async function runAndRecord(id: string, tool: string, args: unknown): Promise<unknown> {
  const executionArgs = args && typeof args === 'object' && !Array.isArray(args)
    ? { ...args as Record<string, unknown>, agentApprovalId: id }
    : args;
  const result = await runExecutor(tool, executionArgs);
  getDb().prepare('UPDATE agent_approvals SET result_json = ?, error = NULL WHERE id = ?')
    .run(JSON.stringify(result ?? null), id);
  return result;
}

function approvalRequired(row: Pick<AgentApprovalRow, 'id' | 'risk'>): AgentApprovalError {
  return new AgentApprovalError(
    `该操作属于高危动作，已挂起待律师审批（审批号 ${row.id}）。请到工作台「审批中心」核对参数并批准，不要重复提交、不要自行批准。`,
    'APPROVAL_REQUIRED',
    row.id,
    row.risk
  );
}

/**
 高危操作统一闸门：批准前只建审批单、绝不执行；批准后按同一指纹执行并记录结果。
 指纹 = sha256(tool + sessionKey + 规范化 args)，同一调用的重复发起映射到同一审批单。
 */
function assertV2AgentBoundary(tool: string, args: unknown): void {
  const db = getDb();
  ensureLogLocalSchemaV2(db);
  const record = (args && typeof args === 'object') ? args as Record<string, unknown> : {};
  if (tool === 'delete_case_log' && typeof record.logId === 'string' && isLogTakenOverByV2(db, record.logId)) {
    throw new AgentApprovalError(
      '个人空间日志未开放 Agent 删除；请在桌面端由本人核对对象并二次确认', 'APPROVAL_REJECTED', null, 'high'
    );
  }
  if (tool === 'delete_case_todos_logs' && typeof record.caseId === 'string') {
    if (v2TakeoverPortableCaseId(db, record.caseId)) {
      throw new AgentApprovalError(
        '个人空间同步案件的日志删除未开放 Agent/批量入口，请在桌面端逐条确认', 'APPROVAL_REJECTED', null, 'high'
      );
    }
  }
}

export async function withAgentApproval<T>({ tool, sessionKind, sessionKey = '', args, risk, userDirect, precheck }: ApprovalCall): Promise<T> {
  // V2 个人空间日志边界先于一切审批/直连路径生效；代理不得签发、代点或借用旧凭证。
  assertV2AgentBoundary(tool, args);
  // 律师本人在 UI 的直接操作由本人负责（前端已有确认），不进入 agent 审批。
  if (userDirect) return (await runExecutor(tool, args)) as T;
  const level = risk ?? classifyAgentTool(tool);
  if (level === 'critical') {
    throw new AgentApprovalError('该操作属于禁止自动执行的批量清空/删除类动作，请在工作台手动处理', 'APPROVAL_CRITICAL', null, level);
  }
  if (level !== 'high') {
    return (await runExecutor(tool, args)) as T;
  }
  expireStalePending();
  const fingerprint = fingerprintOf(tool, sessionKey, args);
  const db = getDb();
  const handleExisting = (existing: AgentApprovalRow): T => {
    if (existing.status === 'pending') throw approvalRequired(existing);
    if (existing.status === 'rejected' || existing.status === 'expired') {
      throw new AgentApprovalError(
        existing.status === 'expired' ? '该审批已过期，请重新核对后再次发起' : '该操作已被律师拒绝，如需继续请修改后重试',
        'APPROVAL_REJECTED', existing.id, existing.risk
      );
    }
    if (existing.result_json) return JSON.parse(existing.result_json) as T;
    throw new AgentApprovalError('已批准，执行结果待核实；不会重复执行', 'APPROVAL_RESULT_UNKNOWN', existing.id, existing.risk, 409);
  };
  const existing = db.prepare('SELECT * FROM agent_approvals WHERE fingerprint = ?').get(fingerprint) as AgentApprovalRow | undefined;
  if (!existing) {
    // 只在首次建单前核对目标与摘要，避免伪造摘要污染审批队列；已批准回放直接返回原结果。
    await precheck?.();
    const id = `appr_${crypto.randomUUID().slice(0, 8)}`;
    db.exec('SAVEPOINT agent_approval_insert');
    try {
      db.prepare(`INSERT INTO agent_approvals (id, fingerprint, tool, session_kind, session_key, args_json, risk, status, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?)`)
        .run(id, fingerprint, tool, sessionKind, sessionKey, JSON.stringify(args), level, nowIso());
      freezeApprovalTargets(id, tool, sessionKey, args);
      db.exec('RELEASE SAVEPOINT agent_approval_insert');
    } catch (error) {
      db.exec('ROLLBACK TO SAVEPOINT agent_approval_insert');
      db.exec('RELEASE SAVEPOINT agent_approval_insert');
      // 并发同指纹插入冲突：重读原单并按原单状态判定，避免把唯一约束错误抛给调用方。
      const raced = db.prepare('SELECT * FROM agent_approvals WHERE fingerprint = ?').get(fingerprint) as AgentApprovalRow | undefined;
      if (raced) return handleExisting(raced);
      throw error;
    }
    throw approvalRequired({ id, risk: level });
  }
  return handleExisting(existing);
}

export function getAgentApproval(id: string): AgentApprovalRow | undefined {
  expireStalePending();
  return getRow(id);
}

export function listAgentApprovals(status?: AgentApprovalStatus): AgentApprovalRow[] {
  expireStalePending();
  const db = getDb();
  const rows = (status
    ? db.prepare('SELECT * FROM agent_approvals WHERE status = ? ORDER BY created_at DESC').all(status)
    : db.prepare('SELECT * FROM agent_approvals ORDER BY created_at DESC LIMIT 200').all()) as unknown as AgentApprovalRow[];
  return rows;
}

export function countPendingAgentApprovals(): number {
  expireStalePending();
  const row = getDb().prepare("SELECT COUNT(*) AS n FROM agent_approvals WHERE status = 'pending'").get() as { n: number };
  return row.n;
}

type WechatNotifier = (sessionKey: string, payload: { tool: string; result: unknown; error?: string }) => void | Promise<void>;
let wechatNotifier: WechatNotifier | null = null;
/** 由微信服务启动时注册：批准后把执行结果回执给原发送人。 */
export function setAgentApprovalWechatNotifier(notifier: WechatNotifier | null): void {
  wechatNotifier = notifier;
}

/** 已取得批准的审批单执行一次并记录结果；不重复执行，通知失败不回滚结果。 */
export async function executeApprovedAgentApproval(id: string): Promise<unknown> {
  expireStalePending();
  const row = getRow(id);
  if (!row) throw new AgentApprovalError('审批单不存在', 'APPROVAL_REJECTED', id, 'high', 404);
  if (row.result_json) return JSON.parse(row.result_json);
  if (row.status !== 'approved') {
    throw new AgentApprovalError('该审批单尚未批准，不能执行', 'APPROVAL_REJECTED', id, row.risk, 409);
  }
  try {
    const result = await runAndRecord(id, row.tool, JSON.parse(row.args_json));
    if (row.session_kind === 'wechat' && wechatNotifier) {
      try { await wechatNotifier(row.session_key, { tool: row.tool, result }); } catch { /* 通知失败不改变原回执 */ }
    }
    return result;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    getDb().prepare('UPDATE agent_approvals SET error = ? WHERE id = ?').run(message, id);
    if (row.session_kind === 'wechat' && wechatNotifier) {
      try { await wechatNotifier(row.session_key, { tool: row.tool, result: null, error: message }); } catch { /* ignore */ }
    }
    throw error;
  }
}

/** 仅工作台 UI 调用：批准并按原参数执行。重复批准幂等，不重复执行。 */
export async function approveAgentApproval(id: string, decidedBy: string): Promise<unknown> {
  expireStalePending();
  const db = getDb();
  let claimNeeded = false;
  db.exec('BEGIN IMMEDIATE');
  try {
    const row = getRow(id);
    if (!row) throw new AgentApprovalError('审批单不存在', 'APPROVAL_REJECTED', id, 'high', 404);
    if (row.status === 'approved' && row.result_json) {
      db.exec('COMMIT');
      return JSON.parse(row.result_json);
    }
    if (row.status === 'approved' && !row.result_json) {
      throw new AgentApprovalError('已批准，执行结果待核实；不会重复执行', 'APPROVAL_RESULT_UNKNOWN', id, row.risk, 409);
    }
    if (row.status !== 'pending') {
      throw new AgentApprovalError('该审批单已处理，不能重复批准', 'APPROVAL_REJECTED', id, row.risk, 409);
    }
    const target = db.prepare('SELECT execution_state FROM ux_approval_targets WHERE approval_id=?').get(id) as { execution_state?: string } | undefined;
    if (target && target.execution_state !== 'unclaimed') {
      const code = target.execution_state === 'executing' ? 'APPROVAL_EXECUTING' : 'APPROVAL_RESULT_UNKNOWN';
      throw new AgentApprovalError(code === 'APPROVAL_EXECUTING' ? '审批正在执行，请稍后回查' : '已批准，执行结果待核实；不会重复执行', code, id, row.risk, 409);
    }
    const now = nowIso();
    const decided = db.prepare("UPDATE agent_approvals SET status = 'approved', decided_at = ?, decided_by = ?, error = NULL WHERE id = ? AND status = 'pending'")
      .run(now, decidedBy, id);
    if (decided.changes !== 1) throw new AgentApprovalError('该审批单已处理，不能重复批准', 'APPROVAL_REJECTED', id, row.risk, 409);
    if (target) {
      const claimed = db.prepare("UPDATE ux_approval_targets SET execution_state='executing',claim_id=?,claimed_at=? WHERE approval_id=? AND execution_state='unclaimed'")
        .run(crypto.randomUUID(), now, id);
      if (claimed.changes !== 1) throw new AgentApprovalError('审批正在执行或结果待核实', 'APPROVAL_EXECUTING', id, row.risk, 409);
      claimNeeded = true;
    }
    db.exec('COMMIT');
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
  try {
    const result = await executeApprovedAgentApproval(id);
    if (claimNeeded) {
      getDb().prepare("UPDATE ux_approval_targets SET execution_state='committed',completed_at=? WHERE approval_id=? AND execution_state='executing'")
        .run(nowIso(), id);
    }
    return result;
  } catch (error) {
    if (claimNeeded) {
      getDb().prepare("UPDATE ux_approval_targets SET execution_state='unknown',completed_at=?,error_code='EXECUTION_RESULT_UNKNOWN' WHERE approval_id=? AND execution_state='executing'")
        .run(nowIso(), id);
    }
    throw error;
  }
}

export function rejectAgentApproval(id: string, decidedBy: string, reason = ''): void {
  expireStalePending();
  const db = getDb();
  db.exec('BEGIN IMMEDIATE');
  let row: AgentApprovalRow | undefined;
  try {
    row = getRow(id);
    if (!row) throw new AgentApprovalError('审批单不存在', 'APPROVAL_REJECTED', id, 'high', 404);
    if (row.status === 'rejected') { db.exec('COMMIT'); return; }
    if (row.status !== 'pending') {
      throw new AgentApprovalError('只有待审批的单据才能拒绝', 'APPROVAL_REJECTED', id, row.risk, 409);
    }
    const target = db.prepare('SELECT execution_state FROM ux_approval_targets WHERE approval_id=?').get(id) as { execution_state?: string } | undefined;
    if (target && target.execution_state !== 'unclaimed') {
      const code = target.execution_state === 'executing' ? 'APPROVAL_EXECUTING' : 'APPROVAL_RESULT_UNKNOWN';
      throw new AgentApprovalError('审批正在执行或已有结果，不能再拒绝', code, id, row.risk, 409);
    }
    const now = nowIso();
    const changed = db.prepare("UPDATE agent_approvals SET status = 'rejected', decided_at = ?, decided_by = ?, error = ? WHERE id = ? AND status = 'pending'")
      .run(now, decidedBy, reason || '律师拒绝', id);
    if (changed.changes !== 1) throw new AgentApprovalError('该审批单已处理', 'APPROVAL_REJECTED', id, row.risk, 409);
    if (target) {
      db.prepare("UPDATE ux_approval_targets SET execution_state='blocked',completed_at=?,error_code='REJECTED' WHERE approval_id=? AND execution_state='unclaimed'")
        .run(now, id);
    }
    db.exec('COMMIT');
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
  if (row.session_kind === 'wechat' && wechatNotifier) {
    void Promise.resolve(wechatNotifier(row.session_key, { tool: row.tool, result: null, error: reason || '律师已拒绝该操作' })).catch(() => undefined);
  }
}
