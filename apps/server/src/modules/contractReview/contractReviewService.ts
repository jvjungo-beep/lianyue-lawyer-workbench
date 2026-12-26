import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { unzipSync, strFromU8 } from 'fflate';
import {
  QWEN_REASONING_EFFORTS,
  type ContractReviewConversionArtifactSelection,
  type ContractReviewConversionPlanFile,
  type ContractReviewConversionPlanView,
  type ContractReviewConversionRequest,
  type ContractReviewConversionResponse,
  type ContractReviewEngine,
  type ContractReviewMode,
  type ContractReviewScale,
  type ContractReviewRecord,
  type ContractReviewRiskSummary,
  type ContractReviewRole,
  type ContractReviewSkippedItem,
  type QwenReasoningEffort,
  type TempProjectConversionMode,
  type TempProjectRecord
} from '@litigation/shared';
import { runtimeConfig, WORKSPACE_ROOT } from '../../config.js';
import { getCaseRow, getDb } from '../../db.js';
import { createNewCase } from '../../caseManager.js';
import { assertSafeLocalSqliteRoot } from '../../nutstoreGuard.js';
import { MODEL_TASK_TIMEOUT_MS } from '../../modelProvider.js';
import { execPythonAsync } from '../../pythonRuntime.js';
import {
  ContractReviewModelError,
  resolveContractReviewCompletion,
  runContractReviewModel,
  type ContractReviewCompletion
} from './llmReviewer.js';

export class ContractReviewError extends Error {
  statusCode: number;
  code: string;
  reviewId?: string;
  details?: Record<string, unknown>;
  constructor(
    message: string,
    statusCode = 400,
    code = 'CONTRACT_REVIEW_ERROR',
    reviewId?: string,
    details?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'ContractReviewError';
    this.statusCode = statusCode;
    this.code = code;
    this.reviewId = reviewId;
    this.details = details;
  }
}

export type ContractReviewOutputMissingCode = 'CONTRACT_REDLINE_MISSING' | 'CONTRACT_CLEAN_INVALID';

/**
 * G-15 output-location gate: the declared redline/clean DOCX must exist and its real path
 * must stay inside the current temp project. A missing file maps to the contracted 422
 * error (not a generic 500 wrapped from fs.realpathSync ENOENT); an escaping path is 422
 * CONTRACT_OUTPUT_ESCAPE. Exported for the deterministic unit test.
 */
export function assertContractOutputInsideProject(outputsRoot: string, target: string, missingCode: ContractReviewOutputMissingCode): void {
  // Python 的 Path.resolve() 会展开 macOS /tmp -> /private/tmp 等符号链接；
  // 这里用真实路径比较，避免合法的报告/修订版被误判为“逃出临时项目目录”。
  let realTarget: string;
  try {
    realTarget = fs.realpathSync(target);
  } catch {
    throw new ContractReviewError(
      missingCode === 'CONTRACT_REDLINE_MISSING'
        ? '合同审查声明的修订版 DOCX 不存在，拒绝登记'
        : '合同审查声明的清洁版 DOCX 不存在，拒绝登记',
      422,
      missingCode
    );
  }
  const rel = path.relative(outputsRoot, realTarget);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new ContractReviewError('合同审查输出路径超出临时项目目录，拒绝登记', 422, 'CONTRACT_OUTPUT_ESCAPE');
  }
}

export interface SubmitContractReviewInput {
  fileName: string;
  buffer: Buffer;
  role: ContractReviewRole;
  mode: ContractReviewMode;
  contractType?: string;
  tempProjectName?: string;
  clientName?: string;
  /** llm（默认）= LLM 按技能主审协议自主审查/起草，脚本只校验定位与写回；rules = 旧关键词规则筛查（仅辅助/兼容，不是主审）。 */
  reviewEngine?: ContractReviewEngine;
  /** v0.2 审查尺度请求（缺省 auto）。llm 路径由 Skill Gate Resolver 解析 effective_scale。 */
  reviewScale?: ContractReviewScale;
  /** 本次合同审查思考档位覆盖；选 deep 尺度且未显式指定时默认 high。 */
  reasoningEffort?: QwenReasoningEffort;
  onProgress?: (message: string) => void;
}

const CONTRACT_SKILL_ROOT = path.join(WORKSPACE_ROOT, 'skills', 'contract-review-3.4.1');
const ROLES: readonly ContractReviewRole[] = ['甲方', '乙方', '通用'];
const MODES: readonly ContractReviewMode[] = ['full-fix', 'partial'];
// 历史记录可能含 partial（旧版本失败记录）；只有 full-fix 是当前可提交的有通路模式。
const SUBMITTABLE_MODES: readonly ContractReviewMode[] = ['full-fix'];
const REVIEW_SCALES: readonly ContractReviewScale[] = ['auto', 'concise', 'standard', 'deep'];
const SKIP_ITEM_REASON_MAX = 500;

function isTempProjectStateChangedError(error: unknown): boolean {
  return error instanceof ContractReviewError && error.code === 'TEMP_PROJECT_STATE_CHANGED';
}

function nowIso(): string {
  return new Date().toISOString();
}

function sha256(data: Buffer | string): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function sha256File(filePath: string): string {
  return sha256(fs.readFileSync(filePath));
}

function tempProjectsRoot(): string {
  const base = path.join(runtimeConfig.caseStorageRoot, '.litigation_index', 'temp-projects');
  assertSafeLocalSqliteRoot(base);
  return base;
}

function safeFileComponent(name: string, fallback = '合同.docx'): string {
  const base = path.basename(String(name || '')).replace(/[\x00-\x1f<>:"/\\|?*]/g, '_').trim();
  return base && base !== '.' && base !== '..' ? base : fallback;
}

function safeStem(name: string): string {
  const base = safeFileComponent(name);
  return base.replace(/\.[^.]+$/, '').slice(0, 80) || '合同';
}

function parseJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || !raw) return fallback;
  try { return JSON.parse(raw) as T; } catch { return fallback; }
}

function safeParseJson<T>(text: string, fallback: T): T {
  try { return JSON.parse(text) as T; } catch { return fallback; }
}

interface ReviewRow extends Record<string, unknown> {
  id: string;
  temp_project_id: string;
  case_id?: string | null;
  role: string;
  review_mode: string;
  contract_type: string;
  status: string;
  error?: string | null;
  original_file_name: string;
  original_sha256: string;
  report_path: string;
  redline_path: string;
  clean_path: string;
  redline_sha256: string;
  clean_sha256: string;
  risks_json: string;
  skipped_json: string;
  report_json: string;
  applied: number;
  appended: number;
  created_at: string;
  updated_at: string;
  temp_project_name?: string;
  temp_project_status?: string;
}

interface TempProjectRow extends Record<string, unknown> {
  id: string;
  name: string;
  client_name: string;
  original_file_name: string;
  original_sha256: string;
  original_file_path: string;
  temp_root_path: string;
  status: string;
  converted_case_id?: string | null;
  converted_case_name: string;
  conversion_mode?: string | null;
  converted_artifacts_json: string;
  converted_at?: string | null;
  created_at: string;
  updated_at: string;
  review_count?: number;
}

function mapRiskSummaries(raw: unknown): ContractReviewRiskSummary[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((item) => {
    const risk = (item || {}) as Record<string, unknown>;
    // Idempotent: raw Python risks use snake_case; already-mapped summaries in DB use camelCase.
    const issueNature = typeof risk.issue_nature === 'string' ? risk.issue_nature : (typeof risk.issueNature === 'string' ? risk.issueNature : '');
    const opinionType = typeof risk.opinion_type === 'string' ? risk.opinion_type : (typeof risk.opinionType === 'string' ? risk.opinionType : '');
    return {
      id: String(risk.id || ''),
      name: String(risk.title || risk.category || risk.id || '未命名风险'),
      ...(risk.category ? { category: String(risk.category) } : {}),
      ...(typeof risk.title === 'string' && risk.title ? { title: risk.title } : {}),
      severity: ['high', 'medium', 'low'].includes(String(risk.severity)) ? String(risk.severity) : 'medium',
      ...(typeof risk.recommendation === 'string' ? { recommendation: risk.recommendation } : {}),
      ...(typeof risk.revised === 'string' ? { revised: risk.revised } : {}),
      ...(Array.isArray(risk.clause) ? { clause: risk.clause.map(String) } : {}),
      ...(typeof risk.action === 'string' ? { action: risk.action } : {}),
      ...(typeof risk.priority === 'string' ? { priority: risk.priority } : {}),
      ...(typeof risk.module === 'string' ? { module: risk.module } : {}),
      ...(issueNature ? { issueNature } : {}),
      ...(opinionType ? { opinionType } : {}),
      ...(risk.options && typeof risk.options === 'object' ? {
        options: {
          ...(typeof (risk.options as Record<string, unknown>).primary === 'string' ? { primary: String((risk.options as Record<string, unknown>).primary) } : {}),
          ...(typeof (risk.options as Record<string, unknown>).fallback === 'string' ? { fallback: String((risk.options as Record<string, unknown>).fallback) } : {}),
          ...(typeof (risk.options as Record<string, unknown>).bottom_line === 'string' ? { bottom_line: String((risk.options as Record<string, unknown>).bottom_line) } : {})
        }
      } : {}),
      ...(typeof risk.origin === 'string' ? { origin: risk.origin } : {})
    };
  });
}

function mapSkipped(raw: unknown): ContractReviewSkippedItem[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((item) => {
    const row = (item || {}) as Record<string, unknown>;
    return {
      ...(row.id ? { id: String(row.id) } : {}),
      ...(row.category ? { category: String(row.category) } : {}),
      reason: String(row.reason || '未执行（原因未载明）').slice(0, SKIP_ITEM_REASON_MAX)
    };
  });
}

function getReviewRow(reviewId: string): ReviewRow | null {
  return getDb()
    .prepare(
      `SELECT cr.*, tp.name AS temp_project_name, tp.status AS temp_project_status
         FROM contract_reviews cr
         JOIN temp_projects tp ON tp.id = cr.temp_project_id
        WHERE cr.id = ?`
    )
    .get(reviewId) as ReviewRow | undefined || null;
}

function mapReviewRow(row: ReviewRow): ContractReviewRecord {
  const status = row.status === 'succeeded' ? 'succeeded' : row.status === 'failed' ? 'failed' : 'running';
  const reportMeta = parseJson<Record<string, unknown>>(row.report_json, {});
  const reviewEngine: ContractReviewEngine = reportMeta.review_engine === 'llm' ? 'llm' : 'rules';
  const reviewer = reportMeta.reviewer && typeof reportMeta.reviewer === 'object' ? reportMeta.reviewer as Record<string, unknown> : null;
  const reviewerLabel = typeof reviewer?.label === 'string' && reviewer.label.trim() ? reviewer.label.trim() : '';
  const recommendedNextStep = typeof reportMeta.recommended_next_step === 'string' && reportMeta.recommended_next_step.trim() ? reportMeta.recommended_next_step.trim() : '';
  const gateProfile = reportMeta.gate_profile && typeof reportMeta.gate_profile === 'object' ? reportMeta.gate_profile as Record<string, unknown> : null;
  const rawRequestedScale = gateProfile?.requested_scale ?? reportMeta.review_scale;
  const reviewScale: ContractReviewScale | undefined = rawRequestedScale === 'auto' || rawRequestedScale === 'concise' || rawRequestedScale === 'standard' || rawRequestedScale === 'deep' ? rawRequestedScale : undefined;
  const rawEffectiveScale = reportMeta.effective_scale;
  const effectiveScale = rawEffectiveScale === 'concise' || rawEffectiveScale === 'standard' || rawEffectiveScale === 'deep' ? rawEffectiveScale : undefined;
  return {
    id: row.id,
    tempProjectId: row.temp_project_id,
    caseId: row.case_id || null,
    tempProjectName: String(row.temp_project_name || ''),
    tempProjectStatus: row.temp_project_status === 'converted' ? 'converted' : 'active',
    originalFileName: row.original_file_name,
    originalSha256: row.original_sha256,
    role: ROLES.includes(row.role as ContractReviewRole) ? row.role as ContractReviewRole : '通用',
    mode: MODES.includes(row.review_mode as ContractReviewMode) ? row.review_mode as ContractReviewMode : 'full-fix',
    contractType: row.contract_type || '',
    reviewEngine,
    ...(reviewerLabel ? { reviewerLabel } : {}),
    ...(recommendedNextStep ? { recommendedNextStep } : {}),
    ...(reviewScale ? { reviewScale } : {}),
    ...(effectiveScale ? { effectiveScale } : {}),
    status,
    ...(row.error ? { error: row.error } : {}),
    risks: mapRiskSummaries(parseJson<unknown[]>(row.risks_json, [])),
    applied: Number(row.applied || 0),
    appended: Number(row.appended || 0),
    skipped: mapSkipped(parseJson<unknown[]>(row.skipped_json, [])),
    redlineAvailable: status === 'succeeded' && Boolean(row.redline_path) && fs.existsSync(row.redline_path),
    cleanAvailable: status === 'succeeded' && Boolean(row.clean_path) && fs.existsSync(row.clean_path),
    reportAvailable: status === 'succeeded' && Boolean(row.report_path) && fs.existsSync(row.report_path),
    reportMarkdownAvailable: status === 'succeeded' && Boolean(row.report_path) && fs.existsSync(path.join(path.dirname(row.report_path), '审查底稿.md')),
    ...(row.redline_sha256 ? { redlineSha256: row.redline_sha256 } : {}),
    ...(row.clean_sha256 ? { cleanSha256: row.clean_sha256 } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

export function getContractReview(reviewId: string): ContractReviewRecord | null {
  const row = getReviewRow(reviewId);
  return row ? mapReviewRow(row) : null;
}

export function listContractReviews(filters: { caseId?: string; tempProjectId?: string } = {}): ContractReviewRecord[] {
  const where: string[] = [];
  const params: string[] = [];
  if (filters.caseId) { where.push('cr.case_id = ?'); params.push(filters.caseId); }
  if (filters.tempProjectId) { where.push('cr.temp_project_id = ?'); params.push(filters.tempProjectId); }
  const sql = `SELECT cr.*, tp.name AS temp_project_name, tp.status AS temp_project_status
                 FROM contract_reviews cr
                 JOIN temp_projects tp ON tp.id = cr.temp_project_id
                ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
                ORDER BY cr.created_at DESC`;
  return (getDb().prepare(sql).all(...params) as ReviewRow[]).map(mapReviewRow);
}

function mapTempProjectRow(row: TempProjectRow): TempProjectRecord {
  const artifacts = parseJson<Array<{ kind: 'original' | 'redline' | 'clean' | 'report'; fileName: string; caseRelPath: string }>>(
    row.converted_artifacts_json, []
  );
  return {
    id: row.id,
    name: row.name,
    ...(row.client_name ? { clientName: row.client_name } : {}),
    originalFileName: row.original_file_name,
    originalSha256: row.original_sha256,
    status: row.status === 'converted' ? 'converted' : 'active',
    convertedCaseId: row.converted_case_id || null,
    ...(row.converted_case_name ? { convertedCaseName: row.converted_case_name } : {}),
    conversionMode: row.conversion_mode === 'link_case' || row.conversion_mode === 'new_retainer' ? row.conversion_mode : null,
    convertedAt: row.converted_at || null,
    convertedArtifacts: artifacts,
    reviewCount: Number(row.review_count || 0),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

export function listTempProjects(): TempProjectRecord[] {
  const rows = getDb()
    .prepare(
      `SELECT tp.*, (SELECT COUNT(*) FROM contract_reviews cr WHERE cr.temp_project_id = tp.id) AS review_count
         FROM temp_projects tp ORDER BY tp.updated_at DESC`
    )
    .all() as TempProjectRow[];
  return rows.map(mapTempProjectRow);
}

export function getTempProject(tempProjectId: string): TempProjectRecord | null {
  const row = getDb()
    .prepare(
      `SELECT tp.*, (SELECT COUNT(*) FROM contract_reviews cr WHERE cr.temp_project_id = tp.id) AS review_count
         FROM temp_projects tp WHERE tp.id = ?`
    )
    .get(tempProjectId) as TempProjectRow | undefined;
  return row ? mapTempProjectRow(row) : null;
}

function cleanupRunningReview(reviewId: string, errorMessage: string): void {
  try {
    getDb().prepare(
      `UPDATE contract_reviews SET status = 'failed', error = ?, updated_at = ? WHERE id = ? AND status = 'running'`
    ).run(errorMessage.slice(0, 1200), nowIso(), reviewId);
  } catch { /* best effort */ }
}

/**
 * 服务启动时登记路由前调用一次：上一个服务进程若在合同审查途中退出，留下的 running 记录
 * 再也不会完成。没有这一步，它会永久显示“审查中”，既不能下载也不能按失败记录复核。
 * 只在进程启动阶段调用；正常进行中的请求不应触发此函数。
 */
export function failInterruptedContractReviews(): number {
  const changed = getDb().prepare(
    `UPDATE contract_reviews SET status = 'failed', error = ?, updated_at = ? WHERE status = 'running'`
  ).run('服务在合同审查完成前中断（已重启）；本次未生成可交付的修订成果，请重新提交审查。', nowIso());
  return Number(changed.changes || 0);
}

function assertRealTrackedChanges(
  redlinePath: string,
  cleanPath: string,
  options: { requireDeletion?: boolean } = {}
): {
  insertions: number;
  deletions: number;
  comments: number;
} {
  const requireDeletion = options.requireDeletion !== false;
  if (!fs.existsSync(redlinePath) || !fs.existsSync(cleanPath)) {
    throw new ContractReviewError(
      '合同审查未同时生成带修订痕迹的 DOCX 与清洁版，不能把意见表当作修订成果',
      422,
      'CONTRACT_REDLINE_MISSING'
    );
  }
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(new Uint8Array(fs.readFileSync(redlinePath)));
  } catch {
    throw new ContractReviewError('输出的修订版 DOCX 不是合法 Word 包', 422, 'CONTRACT_REDLINE_INVALID');
  }
  const documentXml = entries['word/document.xml'] ? strFromU8(entries['word/document.xml']) : '';
  const commentsXml = entries['word/comments.xml'] ? strFromU8(entries['word/comments.xml']) : '';
  const insertions = (documentXml.match(/<w:ins(?:\s|>)/g) || []).length;
  const deletions = (documentXml.match(/<w:del(?:\s|>)/g) || []).length;
  const comments = (commentsXml.match(/<w:comment(?:\s|>)/g) || []).length;
  // 修订版必须确有真实修订痕迹（插入或删除至少一种）和批注。删除标记只在本次确有替换/删除型修订时要求：
  // 仅追加条款时只有 w:ins 没有 w:del 属于真实修订，不得为了过门禁伪造删除；仅删除（delete）同样属于真实修订。
  if ((insertions === 0 && deletions === 0) || (requireDeletion && deletions === 0) || comments === 0) {
    const deletionNote = requireDeletion ? '' : '；本次为新增/插入型修订，不要求出现删除标记';
    throw new ContractReviewError(
      `D-D3 要求真实 Word 修订痕迹（w:ins=${insertions}、w:del=${deletions}、批注=${comments}${deletionNote}）；当前结果不足，已明确失败而不是降级为清洁版/意见表`,
      422,
      'CONTRACT_REDLINE_MISSING'
    );
  }
  let cleanEntries: Record<string, Uint8Array>;
  try {
    cleanEntries = unzipSync(new Uint8Array(fs.readFileSync(cleanPath)));
  } catch {
    throw new ContractReviewError('输出的清洁版 DOCX 不是合法 Word 包', 422, 'CONTRACT_CLEAN_INVALID');
  }
  const cleanDocXml = cleanEntries['word/document.xml'] ? strFromU8(cleanEntries['word/document.xml']) : '';
  if (!cleanDocXml.trim()) {
    throw new ContractReviewError('输出的清洁版 DOCX 缺少正文', 422, 'CONTRACT_CLEAN_INVALID');
  }
  return { insertions, deletions, comments };
}

/**
 * 提交一份合同审查：原件写入临时项目私有目录，由技能主审并产出底稿；确有可执行修订时
 * 生成真修订版/清洁版/报告。写入数据库前必须通过 D-D3 真修订痕迹校验（无修订结论不伪造修订件）。
 * 默认 reviewEngine='llm'：文本模型按技能《LLM 主审协议》自主读懂、审查、分析并起草；
 * 确定性脚本只校验证据/目标定位、生成计划、写回与回读。规则引擎降为显式 'rules' 辅助/兼容路径。
 * 本函数绝不向 cases 表写入临时项目，也不自动转正。
 */
export async function submitContractReview(input: SubmitContractReviewInput): Promise<ContractReviewRecord> {
  const role = ROLES.includes(input.role) ? input.role : null;
  if (!role) throw new ContractReviewError('审查立场必须是甲方、乙方或通用', 400, 'CONTRACT_ROLE_INVALID');
  if (input.mode === 'partial') {
    throw new ContractReviewError(
      'partial 需要先圈定具体风险项；当前工作台尚未提供圈选入口，不能提交一个必然无法写回的请求。请选择 full-fix（可写回项尽量修订）。',
      400,
      'CONTRACT_PARTIAL_MODE_UNAVAILABLE'
    );
  }
  const mode = SUBMITTABLE_MODES.includes(input.mode) ? input.mode : null;
  if (!mode) {
    throw new ContractReviewError('当前仅支持 full-fix（可写回项尽量修订；有可执行修订时必须生成真实修订痕迹）；risk-only 不满足 D-D3', 400, 'CONTRACT_MODE_INVALID');
  }
  const requestedEngine = input.reviewEngine === undefined ? 'llm' : input.reviewEngine;
  if (requestedEngine !== 'llm' && requestedEngine !== 'rules') {
    throw new ContractReviewError("审查方式只能是 llm（模型主审，默认）或 rules（旧规则筛查，仅辅助/兼容）", 400, 'CONTRACT_REVIEW_ENGINE_INVALID');
  }
  const engine: ContractReviewEngine = requestedEngine;
  const requestedReviewScale = input.reviewScale === undefined ? 'auto' : input.reviewScale;
  if (!REVIEW_SCALES.includes(requestedReviewScale)) {
    throw new ContractReviewError('审查尺度必须是 auto、concise、standard 或 deep', 400, 'CONTRACT_REVIEW_SCALE_INVALID');
  }
  const originalName = safeFileComponent(input.fileName || '合同.docx');
  if (path.extname(originalName).toLowerCase() !== '.docx') {
    throw new ContractReviewError('合同审查当前仅接受 .docx 合同（旧 .doc/.wps 请先转换）', 400, 'CONTRACT_FORMAT_INVALID');
  }
  if (!input.buffer?.length) throw new ContractReviewError('合同文件为空', 400, 'CONTRACT_FILE_EMPTY');
  if (input.buffer.length > 30 * 1024 * 1024) throw new ContractReviewError('合同文件超过 30MiB 限制', 400, 'CONTRACT_FILE_TOO_LARGE');
  const requiredScript = engine === 'llm' ? 'llm_review.py' : 'risk_engine.py';
  if (!fs.existsSync(path.join(CONTRACT_SKILL_ROOT, 'scripts', requiredScript))) {
    throw new ContractReviewError('未找到合同审查技能脚本，无法执行本次审查', 500, 'CONTRACT_SKILL_MISSING');
  }
  let llmCompletion: ContractReviewCompletion | null = null;
  let reviewerLabel = '';
  const requestedEffort: QwenReasoningEffort | undefined = QWEN_REASONING_EFFORTS.includes(input.reasoningEffort as QwenReasoningEffort)
    ? input.reasoningEffort
    : (requestedReviewScale === 'deep' ? 'high' : undefined);
  if (engine === 'llm') {
    // Input validation (G-01) runs before the model precheck (G-02); both still run
    // before any temp project/review row is created, so a missing model or privacy
    // block fails explicitly without falling back to rules or writing the database.
    const resolved = resolveContractReviewCompletion(requestedEffort);
    if (!resolved.complete) {
      throw new ContractReviewError(resolved.blockedMessage || '文本模型通道不可用，无法发起 LLM 主审', 503, 'CONTRACT_LLM_UNAVAILABLE');
    }
    llmCompletion = resolved.complete;
    reviewerLabel = resolved.label;
  }

  const db = getDb();
  const tempProjectId = `tproj_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const reviewId = `crev_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const now = nowIso();
  const projectName = (input.tempProjectName || '').trim().slice(0, 160) || `${safeStem(originalName)} 合同审查（临时）`;
  const clientName = (input.clientName || '').trim().slice(0, 160);
  const projectRoot = path.join(tempProjectsRoot(), tempProjectId);
  const originalDir = path.join(projectRoot, 'original');
  fs.mkdirSync(originalDir, { recursive: true });
  const originalPath = path.join(originalDir, originalName);
  fs.writeFileSync(originalPath, input.buffer, { flag: 'wx' });
  const originalSha = sha256(input.buffer);

  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare(
      `INSERT INTO temp_projects
        (id, name, client_name, original_file_name, original_sha256, original_file_path, temp_root_path,
         status, converted_case_id, converted_case_name, conversion_mode, converted_artifacts_json, converted_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'active', NULL, '', NULL, '[]', NULL, ?, ?)`
    ).run(tempProjectId, projectName, clientName, originalName, originalSha, originalPath, projectRoot, now, now);
    db.prepare(
      `INSERT INTO contract_reviews
        (id, temp_project_id, case_id, role, review_mode, contract_type, status, original_file_name, original_sha256,
         report_json, created_at, updated_at)
       VALUES (?, ?, NULL, ?, ?, ?, 'running', ?, ?, ?, ?, ?)`
    ).run(reviewId, tempProjectId, role, mode, (input.contractType || '').trim(), originalName, originalSha,
      JSON.stringify({ review_engine: engine, ...(engine === 'llm' ? { review_scale: requestedReviewScale } : {}) }), now, now);
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* ignore */ }
    throw error;
  }

  const outputDir = path.join(projectRoot, 'reviews', reviewId);
  fs.mkdirSync(outputDir, { recursive: true });
  const reportPath = path.join(outputDir, '审查底稿.json');
  let stdoutResult: Record<string, unknown> = {};

  try {
    if (engine === 'llm') {
      input.onProgress?.('正在按技能《LLM 主审协议》准备合同正文块并标注模型...');
      try {
        await runContractReviewModel({
          sourcePath: originalPath,
          draftPath: path.join(outputDir, '模型原始输出.draft.json'),
          reportPath,
          role,
          mode,
          contractType: input.contractType,
          reviewScale: requestedReviewScale,
          reviewerLabel,
          complete: llmCompletion!,
          onAttempt: (attempt, max) => {
            input.onProgress?.(attempt === 1
              ? '模型正在自主完成读懂交易、实质审查、法律分析与修订起草/追问，并通过工具校验定位与写回…'
              : `模型输出未通过工具校验，已反馈具体错误并请模型修正（第 ${attempt}/${max} 次尝试）…`);
          }
        });
      } catch (error) {
        if (error instanceof ContractReviewModelError) {
          throw new ContractReviewError(error.message, error.statusCode, error.code);
        }
        throw error;
      }
    } else {
      input.onProgress?.('正在按旧规则筛查路径生成底稿（仅辅助/兼容，不是 LLM 主审）…');
      const pythonArgs = [
        '-B',
        path.join(CONTRACT_SKILL_ROOT, 'scripts', 'risk_engine.py'),
        '--file', originalPath,
        '--role', role,
        '--mode', mode,
        '--format', 'json',
        '--out', reportPath,
        '--emit-docx'
      ];
      if ((input.contractType || '').trim()) pythonArgs.push('--type', String(input.contractType).trim());
      let stdout = '';
      try {
        const result = await execPythonAsync(pythonArgs, {
          cwd: CONTRACT_SKILL_ROOT,
          timeout: MODEL_TASK_TIMEOUT_MS,
          maxBuffer: 32 * 1024 * 1024,
          env: {
            ...process.env,
            PYTHONUTF8: '1',
            PYTHONIOENCODING: 'utf-8',
            PYTHONDONTWRITEBYTECODE: '1'
          }
        });
        stdout = result.stdout;
      } catch (error) {
        const failure = error as Error & { stdout?: string | Buffer; stderr?: string | Buffer };
        stdout = String(failure.stdout || '');
        const detail = String(failure.stderr || '').trim() || stdout.trim() || failure.message || String(error);
        throw new ContractReviewError(`合同审查规则脚本执行失败：${detail.slice(-800)}`, 500, 'CONTRACT_SKILL_FAILED');
      }
      stdoutResult = safeParseJson<Record<string, unknown>>(stdout.trim().split(/\r?\n/).filter(Boolean).pop() || '{}', {});
      if (stdoutResult.success === false) {
        throw new ContractReviewError(`合同审查技能未生成成果：${String(stdoutResult.error || '未知错误')}`, 422, 'CONTRACT_SKILL_REJECTED');
      }
    }
    if (!fs.existsSync(reportPath)) {
      throw new ContractReviewError('合同审查技能未写出审查底稿 JSON，不能把空结果当作成功', 500, 'CONTRACT_REPORT_MISSING');
    }
    const envelope = safeParseJson<Record<string, unknown>>(fs.readFileSync(reportPath, 'utf-8'), {});
    if (envelope.success === false) {
      throw new ContractReviewError(`合同审查底稿报告失败：${String(envelope.error || '未知错误')}`, 422, 'CONTRACT_SKILL_REJECTED');
    }
    const data = (envelope.data && typeof envelope.data === 'object' ? envelope.data : envelope) as Record<string, unknown>;
    const emitted = (data.emitted && typeof data.emitted === 'object' ? data.emitted : stdoutResult.emitted) as Record<string, unknown> | undefined;
    const redline = (emitted?.redline || {}) as Record<string, unknown>;
    const clean = (emitted?.clean || {}) as Record<string, unknown>;
    const redlinePath = typeof redline.path === 'string' && redline.path ? path.resolve(redline.path) : '';
    const cleanPath = typeof clean.path === 'string' && clean.path ? path.resolve(clean.path) : '';
    const outputsRoot = fs.realpathSync(projectRoot);
    const assertInsideOutputs = (target: string, missingCode: ContractReviewOutputMissingCode) => assertContractOutputInsideProject(outputsRoot, target, missingCode);
    let tracked = { insertions: 0, deletions: 0, comments: 0 };
    let redlineSha = '';
    let cleanSha = '';
    let applied = 0;
    let appended = 0;
    let skipped: ContractReviewSkippedItem[] = [];
    if (engine === 'llm') {
      const outcome = String(data.outcome || '');
      if (outcome !== 'revisions_emitted' && outcome !== 'no_revisions') {
        throw new ContractReviewError(`LLM 审查底稿缺少有效产出状态（${outcome || '空'}），拒绝登记`, 422, 'CONTRACT_LLM_OUTCOME_INVALID');
      }
      const declaredRisks = Array.isArray(data.risks) ? data.risks as Array<Record<string, unknown>> : [];
      const expectedEdits = declaredRisks.filter((risk) => risk && risk.fix_scope === 'in').length;
      if (outcome === 'no_revisions') {
        if (redlinePath || cleanPath) throw new ContractReviewError('LLM 底稿为无修订结论但声明了修订文件，拒绝登记', 422, 'CONTRACT_LLM_OUTCOME_INVALID');
        if (expectedEdits > 0 || (Array.isArray(data.edits) && data.edits.length > 0)) {
          throw new ContractReviewError('LLM 底稿为无修订结论但包含可执行编辑，拒绝登记', 422, 'CONTRACT_LLM_OUTCOME_INVALID');
        }
      } else {
        if (!redlinePath || !cleanPath) {
          throw new ContractReviewError('LLM 审查声称已写回修订但未返回修订版与清洁版 DOCX 路径', 422, 'CONTRACT_REDLINE_MISSING');
        }
        assertInsideOutputs(redlinePath, 'CONTRACT_REDLINE_MISSING');
        assertInsideOutputs(cleanPath, 'CONTRACT_CLEAN_INVALID');
        const declaredEdits = Array.isArray(data.edits) ? data.edits as Array<Record<string, unknown>> : [];
        const hasRangeEdit = declaredEdits.some((edit) => edit && (edit.action === 'replace' || edit.action === 'delete'));
        tracked = assertRealTrackedChanges(redlinePath, cleanPath, { requireDeletion: hasRangeEdit });
        if (sha256File(originalPath) !== originalSha) {
          throw new ContractReviewError('合同审查过程中原件摘要发生变化，拒绝登记修订成果', 409, 'CONTRACT_SOURCE_CHANGED');
        }
        if (redline.readback_verified !== true || clean.readback_verified !== true) {
          throw new ContractReviewError('合同审查技能未通过写回后最终可见文本回读核验', 422, 'CONTRACT_READBACK_UNVERIFIED');
        }
        skipped = mapSkipped(redline.skipped);
        applied = Number(redline.applied || 0);
        appended = Number(redline.appended || 0);
        if (skipped.length > 0 || applied + appended !== expectedEdits || expectedEdits === 0) {
          const reasons = skipped.map((item) => `${item.id || ''}:${item.reason}`).join('；');
          throw new ContractReviewError(`模型修订未完整写回（计划 ${expectedEdits} 项，实际替换 ${applied}、新增 ${appended}、未执行 ${skipped.length} 项${reasons ? '：' + reasons : ''}），拒绝按成功登记`, 422, 'CONTRACT_LLM_WRITEBACK_INCOMPLETE');
        }
        redlineSha = sha256File(redlinePath);
        cleanSha = sha256File(cleanPath);
      }
    } else {
      if (!redlinePath || !cleanPath) {
        throw new ContractReviewError('合同审查技能未返回修订版与清洁版 DOCX 路径', 422, 'CONTRACT_REDLINE_MISSING');
      }
      assertInsideOutputs(redlinePath, 'CONTRACT_REDLINE_MISSING');
      assertInsideOutputs(cleanPath, 'CONTRACT_CLEAN_INVALID');
      tracked = assertRealTrackedChanges(redlinePath, cleanPath);
      if (sha256File(originalPath) !== originalSha) {
        throw new ContractReviewError('合同审查过程中原件摘要发生变化，拒绝登记修订成果', 409, 'CONTRACT_SOURCE_CHANGED');
      }
      if (redline.readback_verified !== true) {
        throw new ContractReviewError('合同审查技能未通过写回后最终可见文本回读核验', 422, 'CONTRACT_READBACK_UNVERIFIED');
      }
      skipped = mapSkipped(redline.skipped);
      applied = Number(redline.applied || 0);
      appended = Number(redline.appended || 0);
      redlineSha = sha256File(redlinePath);
      cleanSha = sha256File(cleanPath);
    }
    const risks = mapRiskSummaries(data.risks);
    const contractType = String(data.contract_type || input.contractType || '').trim();
    const reportForStorage = {
      ...data,
      ...(engine === 'rules' ? { review_engine: 'rules' } : {}),
      workbench: {
        trackedChanges: tracked,
        sourceFileSha256: originalSha,
        redlineSha256: redlineSha,
        cleanSha256: cleanSha
      }
    };
    db.prepare(
      `UPDATE contract_reviews SET
         case_id = NULL, status = 'succeeded', error = NULL, contract_type = ?,
         report_path = ?, redline_path = ?, clean_path = ?,
         redline_sha256 = ?, clean_sha256 = ?,
         risks_json = ?, skipped_json = ?, report_json = ?,
         applied = ?, appended = ?, updated_at = ?
       WHERE id = ?`
    ).run(
      contractType, reportPath, redlinePath, cleanPath, redlineSha, cleanSha,
      JSON.stringify(risks), JSON.stringify(skipped), JSON.stringify(reportForStorage),
      applied, appended, nowIso(), reviewId
    );
    const row = getReviewRow(reviewId);
    if (!row) throw new ContractReviewError('合同审查成功后未找到登记记录', 500);
    const record = mapReviewRow(row);
    if (engine === 'llm') {
      input.onProgress?.(redlinePath
        ? `模型主审完成：已按通过工具校验的修订建议写回 ${applied} 处替换、${appended} 处新增，修订版与清洁版回读通过`
        : '模型主审完成：模型未提出可执行修订（仅意见/追问/无需修改），已生成审查底稿，不伪造修订文件');
    } else {
      input.onProgress?.(`规则筛查完成：已应用 ${applied} 处、追加 ${appended} 处（旧规则路径仅辅助/兼容）`);
    }
    return record;
  } catch (error) {
    const wrapped = error instanceof ContractReviewError
      ? new ContractReviewError(error.message, error.statusCode, error.code, reviewId)
      : new ContractReviewError(error instanceof Error ? error.message : String(error), 500, 'CONTRACT_REVIEW_FAILED', reviewId);
    cleanupRunningReview(reviewId, wrapped.message);
    throw wrapped;
  }
}

export interface ContractReviewDownload {
  absPath: string;
  fileName: string;
  mimeType: string;
  sha256: string;
}

export function getContractReviewDownload(reviewId: string, kind: string): ContractReviewDownload {
  const row = getReviewRow(reviewId);
  if (!row || row.status !== 'succeeded') {
    throw new ContractReviewError('合同审查记录不存在或尚未成功生成成果', 404, 'CONTRACT_REVIEW_NOT_FOUND');
  }
  const key = kind === 'clean' ? 'clean' : kind === 'report' ? 'report' : kind === 'report_md' ? 'report_md' : kind === 'redline' ? 'redline' : '';
  if (!key) throw new ContractReviewError('下载类型必须是 redline、clean、report 或 report_md', 400, 'CONTRACT_DOWNLOAD_KIND_INVALID');
  if (key === 'report') {
    const absPath = row.report_path;
    if (!absPath || !fs.existsSync(absPath)) throw new ContractReviewError('审查底稿文件不存在', 404, 'CONTRACT_ARTIFACT_MISSING');
    return { absPath, fileName: `${safeStem(row.original_file_name)}_审查底稿.json`, mimeType: 'application/json; charset=utf-8', sha256: sha256File(absPath) };
  }
  if (key === 'report_md') {
    const absPath = row.report_path ? path.join(path.dirname(row.report_path), '审查底稿.md') : '';
    if (!absPath || !fs.existsSync(absPath)) throw new ContractReviewError('内部审查报告 Markdown 不存在', 404, 'CONTRACT_ARTIFACT_MISSING');
    return { absPath, fileName: `${safeStem(row.original_file_name)}_审查底稿.md`, mimeType: 'text/markdown; charset=utf-8', sha256: sha256File(absPath) };
  }
  const absPath = key === 'redline' ? row.redline_path : row.clean_path;
  if (!absPath || !fs.existsSync(absPath)) throw new ContractReviewError('合同审查成果文件不存在', 404, 'CONTRACT_ARTIFACT_MISSING');
  const suffix = key === 'redline' ? '审查修订版' : '审查清洁版';
  return {
    absPath,
    fileName: `${safeStem(row.original_file_name)}_${suffix}.docx`,
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    sha256: sha256File(absPath)
  };
}

export interface ContractReviewReportPartMeta {
  part_id: string;
  index: number;
  scope: string;
  title?: string;
  block_ids?: string[];
  content_sha256: string;
  file_name: string;
  required: boolean;
}

export interface ContractReviewReportPartView {
  manifest: Record<string, unknown>;
  part: ContractReviewReportPartMeta;
  payload: unknown;
}

function reportPartsBase(reviewId: string): { row: ReviewRow; base: string; manifestPath: string } {
  const row = getReviewRow(reviewId);
  if (!row || row.status !== 'succeeded') {
    throw new ContractReviewError('合同审查记录不存在或尚未成功生成成果', 404, 'CONTRACT_REVIEW_NOT_FOUND');
  }
  if (!row.report_path) throw new ContractReviewError('审查底稿文件不存在', 404, 'CONTRACT_ARTIFACT_MISSING');
  const base = path.dirname(row.report_path);
  const manifestPath = path.join(base, 'internal_report_manifest.json');
  if (!fs.existsSync(manifestPath)) throw new ContractReviewError('该审查记录没有分节内部底稿清单（旧记录或非 LLM 记录）', 404, 'CONTRACT_ARTIFACT_MISSING');
  return { row, base, manifestPath };
}

export function getContractReviewReportManifest(reviewId: string): Record<string, unknown> {
  const { manifestPath } = reportPartsBase(reviewId);
  try {
    return JSON.parse(fs.readFileSync(manifestPath, 'utf-8')) as Record<string, unknown>;
  } catch (error) {
    throw new ContractReviewError('内部底稿分节清单不是合法 JSON：' + (error instanceof Error ? error.message : String(error)), 500, 'CONTRACT_ARTIFACT_MISSING');
  }
}

export function getContractReviewReportPart(reviewId: string, index: number): ContractReviewReportPartView {
  const { base, manifestPath } = reportPartsBase(reviewId);
  let manifest: Record<string, unknown>;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8')) as Record<string, unknown>;
  } catch (error) {
    throw new ContractReviewError('内部底稿分节清单不是合法 JSON：' + (error instanceof Error ? error.message : String(error)), 500, 'CONTRACT_ARTIFACT_MISSING');
  }
  const parts = Array.isArray(manifest.parts) ? manifest.parts as Array<Record<string, unknown>> : [];
  const entry = parts.find((item) => Number(item.index) === index);
  if (!entry) throw new ContractReviewError('内部底稿分节不存在：' + index, 404, 'CONTRACT_ARTIFACT_MISSING');
  const fileName = typeof entry.file_name === 'string' ? entry.file_name : '';
  // Only the manifest-generated shape is accepted; never resolve an arbitrary path.
  if (!/^report_parts\/part-[0-9]{2,}\.json$/.test(fileName)) throw new ContractReviewError('内部底稿分节文件名非法，拒绝读取', 422, 'CONTRACT_ARTIFACT_MISSING');
  const target = path.join(base, fileName);
  if (!fs.existsSync(target)) throw new ContractReviewError('内部底稿分节文件不存在：' + index, 404, 'CONTRACT_ARTIFACT_MISSING');
  const rel = path.relative(fs.realpathSync(base), fs.realpathSync(target));
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw new ContractReviewError('内部底稿分节路径超出审查目录，拒绝读取', 422, 'CONTRACT_OUTPUT_ESCAPE');
  let payload: unknown;
  try {
    payload = JSON.parse(fs.readFileSync(target, 'utf-8'));
  } catch (error) {
    throw new ContractReviewError('内部底稿分节不是合法 JSON：' + (error instanceof Error ? error.message : String(error)), 500, 'CONTRACT_ARTIFACT_MISSING');
  }
  return { manifest, part: entry as unknown as ContractReviewReportPartMeta, payload };
}

export interface ContractReviewReportDataView {
  data: Record<string, unknown>;
  sha256: string;
}

/** 人类可读内部报告页面使用：返回已脱敏的完整底稿 data（与下载同一文件、同 SHA）。 */
export function getContractReviewReportData(reviewId: string): ContractReviewReportDataView {
  const download = getContractReviewDownload(reviewId, 'report');
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(download.absPath, 'utf-8'));
  } catch (error) {
    throw new ContractReviewError('审查底稿 JSON 解析失败：' + (error instanceof Error ? error.message : String(error)), 500, 'CONTRACT_ARTIFACT_MISSING');
  }
  const envelope = parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : {};
  const data = envelope.data && typeof envelope.data === 'object' ? envelope.data as Record<string, unknown> : envelope;
  return { data, sha256: download.sha256 };
}


export interface SupplementPreviewView {
  previewId: string;
  reviewId: string;
  outcome: string;
  applied: number;
  appended: number;
  skipped: ContractReviewSkippedItem[];
  reportData: Record<string, unknown>;
  reportSha256: string;
  questionsAnswered: number;
}

interface SupplementValidation {
  outcome: string;
  applied: number;
  appended: number;
  skipped: ContractReviewSkippedItem[];
  redlinePath: string;
  cleanPath: string;
  redlineSha: string;
  cleanSha: string;
  tracked: { insertions: number; deletions: number; comments: number };
}

function validateSupplementPreviewData(data: Record<string, unknown>, tempRoot: string, originalPath: string, originalSha: string): SupplementValidation {
  const outcome = String(data.outcome || '');
  if (outcome !== 'revisions_emitted' && outcome !== 'no_revisions') {
    throw new ContractReviewError('补参数重审底稿缺少有效产出状态（' + (outcome || '空') + '），拒绝生成预览', 422, 'CONTRACT_LLM_OUTCOME_INVALID');
  }
  const emitted = (data.emitted && typeof data.emitted === 'object' ? data.emitted : {}) as Record<string, unknown>;
  const redline = (emitted.redline || {}) as Record<string, unknown>;
  const clean = (emitted.clean || {}) as Record<string, unknown>;
  const redlinePath = typeof redline.path === 'string' && redline.path ? path.resolve(redline.path) : '';
  const cleanPath = typeof clean.path === 'string' && clean.path ? path.resolve(clean.path) : '';
  const declaredRisks = Array.isArray(data.risks) ? data.risks as Array<Record<string, unknown>> : [];
  const expectedEdits = declaredRisks.filter((risk) => risk && risk.fix_scope === 'in').length;
  const skipped = outcome === 'no_revisions' ? [] : mapSkipped(redline.skipped);
  const applied = outcome === 'no_revisions' ? 0 : Number(redline.applied || 0);
  const appended = outcome === 'no_revisions' ? 0 : Number(redline.appended || 0);
  let tracked = { insertions: 0, deletions: 0, comments: 0 };
  let redlineSha = '';
  let cleanSha = '';
  if (outcome === 'no_revisions') {
    if (redlinePath || cleanPath) throw new ContractReviewError('补参数重审为无修订结论却声明了修订文件，拒绝生成预览', 422, 'CONTRACT_LLM_OUTCOME_INVALID');
    if (expectedEdits > 0 || (Array.isArray(data.edits) && data.edits.length > 0)) {
      throw new ContractReviewError('补参数重审为无修订结论却包含可执行编辑，拒绝生成预览', 422, 'CONTRACT_LLM_OUTCOME_INVALID');
    }
  } else {
    if (!redlinePath || !cleanPath) throw new ContractReviewError('补参数重审声称已写回修订但未返回修订版与清洁版 DOCX 路径', 422, 'CONTRACT_REDLINE_MISSING');
    const outputsRoot = fs.realpathSync(tempRoot);
    assertContractOutputInsideProject(outputsRoot, redlinePath, 'CONTRACT_REDLINE_MISSING');
    assertContractOutputInsideProject(outputsRoot, cleanPath, 'CONTRACT_CLEAN_INVALID');
    if (sha256File(originalPath) !== originalSha) throw new ContractReviewError('补参数重审过程中原件摘要发生变化，拒绝生成预览', 409, 'CONTRACT_SOURCE_CHANGED');
    if (redline.readback_verified !== true || clean.readback_verified !== true) {
      throw new ContractReviewError('补参数重审未通过写回后最终可见文本回读核验', 422, 'CONTRACT_READBACK_UNVERIFIED');
    }
    const declaredEdits = Array.isArray(data.edits) ? data.edits as Array<Record<string, unknown>> : [];
    const hasRangeEdit = declaredEdits.some((edit) => edit && (edit.action === 'replace' || edit.action === 'delete'));
    tracked = assertRealTrackedChanges(redlinePath, cleanPath, { requireDeletion: hasRangeEdit });
    if (skipped.length > 0 || applied + appended !== expectedEdits || expectedEdits === 0) {
      throw new ContractReviewError('补参数重审未完整写回（计划 ' + expectedEdits + ' 项，实际 ' + applied + '/' + appended + '，未执行 ' + skipped.length + ' 项），拒绝生成预览', 422, 'CONTRACT_LLM_WRITEBACK_INCOMPLETE');
    }
    redlineSha = sha256File(redlinePath);
    cleanSha = sha256File(cleanPath);
  }
  return { outcome, applied, appended, skipped, redlinePath, cleanPath, redlineSha, cleanSha, tracked };
}

function readReportEnvelopeData(reportPath: string): Record<string, unknown> {
  const envelope = safeParseJson<Record<string, unknown>>(fs.readFileSync(reportPath, 'utf-8'), {});
  if (envelope.success === false) throw new ContractReviewError('补参数重审底稿报告失败：' + String(envelope.error || '未知错误'), 422, 'CONTRACT_SKILL_REJECTED');
  return (envelope.data && typeof envelope.data === 'object' ? envelope.data : envelope) as Record<string, unknown>;
}

function supplementPreviewDir(reviewRow: ReviewRow, previewId: string): string {
  if (!/^prev_[a-z0-9]{4,40}$/.test(previewId)) throw new ContractReviewError('补参数预览标识非法', 400, 'CONTRACT_SUPPLEMENT_INVALID');
  return path.join(path.dirname(reviewRow.report_path), 'supplement_previews', previewId);
}

/** 逐项补参数后的“补参数重审预览”：不登记新审查、不改原报告；结果留在私有 preview 目录。 */
export async function previewSupplementReview(reviewId: string, answers: unknown): Promise<SupplementPreviewView> {
  const row = getReviewRow(reviewId);
  if (!row || row.status !== 'succeeded' || !row.report_path) {
    throw new ContractReviewError('补参数重审要求原审查已成功完成', 409, 'CONTRACT_SUPPLEMENT_UNAVAILABLE');
  }
  const reportMeta = parseJson<Record<string, unknown>>(row.report_json, {});
  if (reportMeta.review_engine !== 'llm') throw new ContractReviewError('仅 LLM 主审记录支持补参数重审', 409, 'CONTRACT_SUPPLEMENT_UNAVAILABLE');
  const questions = Array.isArray(reportMeta.questions) ? reportMeta.questions as Array<Record<string, unknown>> : [];
  if (!questions.length) throw new ContractReviewError('该审查没有待确认 questions，无需补参数重审', 409, 'CONTRACT_SUPPLEMENT_UNAVAILABLE');
  const questionById = new Map<string, Record<string, unknown>>();
  for (const q of questions) { const qid = typeof q.id === 'string' ? q.id.trim() : ''; if (qid) questionById.set(qid, q); }
  const rawAnswers = Array.isArray(answers) ? answers as Array<Record<string, unknown>> : [];
  if (!rawAnswers.length) throw new ContractReviewError('至少填写一项补参数答案', 400, 'CONTRACT_SUPPLEMENT_INVALID');
  const byId = new Map<string, { question_id: string; issue: string; ask: string; answer: string }>();
  for (const item of rawAnswers) {
    const qid = typeof item.question_id === 'string' ? item.question_id.trim() : '';
    const ans = typeof item.answer === 'string' ? item.answer.trim() : '';
    const q = qid ? questionById.get(qid) : undefined;
    if (!q) throw new ContractReviewError('未知的 questions.id：' + (qid || '（空）'), 400, 'CONTRACT_SUPPLEMENT_INVALID');
    if (!ans) throw new ContractReviewError('补参数答案不得为空：' + qid, 400, 'CONTRACT_SUPPLEMENT_INVALID');
    if (ans.length > 4000) throw new ContractReviewError('补参数答案过长（≤4000 字符）：' + qid, 400, 'CONTRACT_SUPPLEMENT_INVALID');
    byId.set(qid, { question_id: qid, issue: typeof q.issue === 'string' ? q.issue : '', ask: typeof q.ask === 'string' ? q.ask : '', answer: ans });
  }
  const normalized = [...byId.values()];
  const temp = getDb().prepare('SELECT * FROM temp_projects WHERE id = ?').get(row.temp_project_id) as TempProjectRow | undefined;
  if (!temp) throw new ContractReviewError('临时项目不存在', 404, 'TEMP_PROJECT_NOT_FOUND');
  if (!temp.original_file_path || !fs.existsSync(temp.original_file_path)) throw new ContractReviewError('补参数重审找不到原件', 404, 'CONTRACT_ARTIFACT_MISSING');
  if (sha256File(temp.original_file_path) !== row.original_sha256) throw new ContractReviewError('原件摘要已变化，拒绝补参数重审', 409, 'CONTRACT_SOURCE_CHANGED');
  const gateProfile = reportMeta.gate_profile && typeof reportMeta.gate_profile === 'object' ? reportMeta.gate_profile as Record<string, unknown> : {};
  const prevScaleRaw = gateProfile.requested_scale;
  const previewScale: ContractReviewScale = prevScaleRaw === 'auto' || prevScaleRaw === 'concise' || prevScaleRaw === 'standard' || prevScaleRaw === 'deep' ? prevScaleRaw : 'auto';
  const resolved = resolveContractReviewCompletion(previewScale === 'deep' ? 'high' : undefined);
  if (!resolved.complete) throw new ContractReviewError(resolved.blockedMessage || '文本模型通道不可用，无法补参数重审', 503, 'CONTRACT_LLM_UNAVAILABLE');
  const previewId = 'prev_' + crypto.randomUUID().replace(/-/g, '').slice(0, 12);
  const previewDir = supplementPreviewDir(row, previewId);
  fs.mkdirSync(previewDir, { recursive: true });
  const supplementPath = path.join(previewDir, 'supplement_answers.json');
  fs.writeFileSync(supplementPath, JSON.stringify(normalized, null, 2), 'utf8');
  const previewReportPath = path.join(previewDir, '审查底稿.json');
  const previewDraftPath = path.join(previewDir, '模型原始输出.draft.json');
  try {
    await runContractReviewModel({
      sourcePath: temp.original_file_path,
      draftPath: previewDraftPath,
      reportPath: previewReportPath,
      role: row.role,
      mode: 'full-fix',
      contractType: row.contract_type || undefined,
      reviewScale: previewScale,
      reviewerLabel: resolved.label,
      complete: resolved.complete,
      supplementPath
    });
  } catch (error) {
    if (error instanceof ContractReviewModelError) throw new ContractReviewError(error.message, error.statusCode, error.code);
    throw error;
  }
  if (!fs.existsSync(previewReportPath)) throw new ContractReviewError('补参数重审未写出预览底稿', 500, 'CONTRACT_REPORT_MISSING');
  const data = readReportEnvelopeData(previewReportPath);
  const validation = validateSupplementPreviewData(data, temp.temp_root_path || path.dirname(previewDir), temp.original_file_path, row.original_sha256);
  const meta = {
    preview_id: previewId, review_id: reviewId, created_at: nowIso(), answers: normalized,
    outcome: validation.outcome, applied: validation.applied, appended: validation.appended,
    report_path: previewReportPath, report_sha256: sha256File(previewReportPath)
  };
  fs.writeFileSync(path.join(previewDir, 'preview_meta.json'), JSON.stringify(meta, null, 2), 'utf8');
  return {
    previewId, reviewId, outcome: validation.outcome, applied: validation.applied, appended: validation.appended,
    skipped: validation.skipped, reportData: data, reportSha256: meta.report_sha256, questionsAnswered: normalized.length
  };
}

/** 确认补参数重审预览并写回：新登记一条同临时项目的 succeeded 审查记录，不改原记录。 */
export function confirmSupplementPreview(reviewId: string, previewId: string): ContractReviewRecord {
  const row = getReviewRow(reviewId);
  if (!row || row.status !== 'succeeded' || !row.report_path) throw new ContractReviewError('补参数重审要求原审查已成功完成', 409, 'CONTRACT_SUPPLEMENT_UNAVAILABLE');
  const previewDir = supplementPreviewDir(row, previewId);
  const metaPath = path.join(previewDir, 'preview_meta.json');
  if (!fs.existsSync(metaPath)) throw new ContractReviewError('补参数预览不存在或已失效', 404, 'CONTRACT_ARTIFACT_MISSING');
  const meta = parseJson<Record<string, unknown>>(fs.readFileSync(metaPath, 'utf-8'), {});
  if (meta.review_id !== reviewId) throw new ContractReviewError('补参数预览不属于该审查记录', 400, 'CONTRACT_SUPPLEMENT_INVALID');
  if (typeof meta.confirmed_review_id === 'string' && meta.confirmed_review_id) {
    const existing = getContractReview(meta.confirmed_review_id);
    if (existing) return existing;
  }
  const previewReportPath = path.join(previewDir, '审查底稿.json');
  if (!fs.existsSync(previewReportPath)) throw new ContractReviewError('补参数预览底稿不存在', 404, 'CONTRACT_ARTIFACT_MISSING');
  const temp = getDb().prepare('SELECT * FROM temp_projects WHERE id = ?').get(row.temp_project_id) as TempProjectRow | undefined;
  if (!temp) throw new ContractReviewError('临时项目不存在', 404, 'TEMP_PROJECT_NOT_FOUND');
  if (!temp.original_file_path || sha256File(temp.original_file_path) !== row.original_sha256) {
    throw new ContractReviewError('原件摘要已变化，不能确认补参数预览', 409, 'CONTRACT_SOURCE_CHANGED');
  }
  const data = readReportEnvelopeData(previewReportPath);
  const validation = validateSupplementPreviewData(data, temp.temp_root_path || path.dirname(previewDir), temp.original_file_path, row.original_sha256);
  const newId = 'crev_' + crypto.randomUUID().replace(/-/g, '').slice(0, 16);
  const now = nowIso();
  const contractType = String(data.contract_type || row.contract_type || '').trim();
  const risks = mapRiskSummaries(data.risks);
  const reportForStorage = {
    ...data,
    workbench: { trackedChanges: validation.tracked, sourceFileSha256: row.original_sha256, redlineSha256: validation.redlineSha, cleanSha256: validation.cleanSha },
    supplement: { source_review_id: reviewId, preview_id: previewId, answers: meta.answers || [], confirmed_at: now }
  };
  const db = getDb();
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare(
      "INSERT INTO contract_reviews (id, temp_project_id, case_id, role, review_mode, contract_type, status, original_file_name, original_sha256, report_json, created_at, updated_at) VALUES (?, ?, NULL, ?, ?, ?, 'running', ?, ?, ?, ?, ?)"
    ).run(newId, row.temp_project_id, row.role, row.review_mode || 'full-fix', contractType, row.original_file_name, row.original_sha256, JSON.stringify({ review_engine: 'llm' }), now, now);
    db.prepare(
      "UPDATE contract_reviews SET case_id = NULL, status = 'succeeded', error = NULL, contract_type = ?, report_path = ?, redline_path = ?, clean_path = ?, redline_sha256 = ?, clean_sha256 = ?, risks_json = ?, skipped_json = ?, report_json = ?, applied = ?, appended = ?, updated_at = ? WHERE id = ?"
    ).run(contractType, previewReportPath, validation.redlinePath, validation.cleanPath, validation.redlineSha, validation.cleanSha, JSON.stringify(risks), JSON.stringify(validation.skipped), JSON.stringify(reportForStorage), validation.applied, validation.appended, now, newId);
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* ignore */ }
    throw error;
  }
  try {
    meta.confirmed_review_id = newId;
    meta.confirmed_at = now;
    fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2), 'utf8');
  } catch { /* preview meta is auxiliary */ }
  const record = getContractReview(newId);
  if (!record) throw new ContractReviewError('补参数重审确认后未找到新记录', 500);
  return record;
}


function copyImmutable(sourcePath: string, targetPath: string): { sha256: string } {
  if (!fs.existsSync(sourcePath)) throw new ContractReviewError(`待转交文件不存在：${path.basename(sourcePath)}`, 500, 'CONTRACT_ARTIFACT_MISSING');
  const sourceSha = sha256File(sourcePath);
  if (fs.existsSync(targetPath)) {
    const stat = fs.lstatSync(targetPath);
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new ContractReviewError(`目标位置不是普通文件，拒绝覆盖：${path.basename(targetPath)}`, 409, 'CONTRACT_CONVERT_CONFLICT');
    }
    if (sha256File(targetPath) !== sourceSha) {
      throw new ContractReviewError(`目标案件目录已有不同内容的同名文件，拒绝覆盖：${path.basename(targetPath)}`, 409, 'CONTRACT_CONVERT_CONFLICT');
    }
    return { sha256: sourceSha };
  }
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  try {
    fs.copyFileSync(sourcePath, targetPath, fs.constants.COPYFILE_EXCL);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    // 并发转正同一目标时另一请求可能刚发布相同文件；仅摘要相同才视为幂等成功。
    if (fs.existsSync(targetPath) && sha256File(targetPath) === sourceSha) return { sha256: sourceSha };
    throw new ContractReviewError('目标案件目录已有不同内容的同名文件，拒绝覆盖：' + path.basename(targetPath), 409, 'CONTRACT_CONVERT_CONFLICT');
  }
  if (sha256File(targetPath) !== sourceSha) throw new ContractReviewError('转交文件复制后摘要不一致', 500, 'CONTRACT_COPY_VERIFY_FAILED');
  return { sha256: sourceSha };
}

function mapConversionArtifacts(raw: unknown): ContractReviewConversionResponse['artifacts'] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item) => {
    const row = (item || {}) as Record<string, unknown>;
    const kind = row.kind;
    if ((kind !== 'original' && kind !== 'redline' && kind !== 'clean' && kind !== 'report') || typeof row.fileName !== 'string' || typeof row.caseRelPath !== 'string') {
      return [];
    }
    return [{
      kind,
      fileName: row.fileName,
      caseRelPath: row.caseRelPath,
      ...(typeof row.reviewId === 'string' && row.reviewId ? { reviewId: row.reviewId } : {}),
      ...(typeof row.sha256 === 'string' && row.sha256 ? { sha256: row.sha256 } : {}),
      ...(row.status === 'pending' || row.status === 'completed' || row.status === 'unverified' ? { status: row.status } : {})
    }];
  });
}

interface ConversionPlanRow {
  temp_project_id: string;
  operation_id: string;
  target_case_id: string;
  target_case_name: string;
  target_root_path: string;
  mode: string;
  status: string;
  files_json: string;
  created_at: string;
  updated_at: string;
}

interface InternalConversionPlanFile extends ContractReviewConversionPlanFile {
  sourcePath: string;
}

function ensureConversionPlanTable(): void {
  getDb().exec(`
    CREATE TABLE IF NOT EXISTS contract_review_conversion_plans (
      temp_project_id TEXT PRIMARY KEY,
      operation_id TEXT NOT NULL UNIQUE,
      target_case_id TEXT NOT NULL,
      target_case_name TEXT NOT NULL,
      target_root_path TEXT NOT NULL,
      mode TEXT NOT NULL,
      status TEXT NOT NULL,
      files_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `);
}

function parseInternalPlanFiles(raw: string): InternalConversionPlanFile[] {
  const parsed = parseJson<unknown[]>(raw, []);
  if (!Array.isArray(parsed)) return [];
  return parsed.flatMap((item) => {
    const row = (item || {}) as Record<string, unknown>;
    const kind = row.kind;
    if ((kind !== 'original' && kind !== 'redline' && kind !== 'clean') ||
      typeof row.artifactKey !== 'string' || typeof row.fileName !== 'string' ||
      typeof row.caseRelPath !== 'string' || typeof row.sourcePath !== 'string' ||
      typeof row.sourceSha256 !== 'string') return [];
    const status = row.status === 'completed' || row.status === 'unverified' ? row.status : 'pending';
    return [{
      artifactKey: row.artifactKey,
      kind,
      ...(typeof row.reviewId === 'string' && row.reviewId ? { reviewId: row.reviewId } : {}),
      fileName: row.fileName,
      caseRelPath: row.caseRelPath,
      sourcePath: row.sourcePath,
      sourceSha256: row.sourceSha256,
      status
    }];
  });
}

function mapConversionPlanView(plan: ConversionPlanRow): ContractReviewConversionPlanView {
  const files = parseInternalPlanFiles(plan.files_json).map(({ sourcePath: _sourcePath, ...file }) => file);
  return {
    operationId: plan.operation_id,
    tempProjectId: plan.temp_project_id,
    targetCaseId: plan.target_case_id,
    targetCaseName: plan.target_case_name,
    targetRootPath: plan.target_root_path,
    mode: plan.mode === 'new_retainer' ? 'new_retainer' : 'link_case',
    status: plan.status === 'completed' || plan.status === 'failed' ? plan.status : 'in_progress',
    files,
    createdAt: plan.created_at,
    updatedAt: plan.updated_at
  };
}

function getConversionPlanRow(tempProjectId: string): ConversionPlanRow | null {
  ensureConversionPlanTable();
  const row = getDb().prepare('SELECT * FROM contract_review_conversion_plans WHERE temp_project_id = ?').get(tempProjectId) as ConversionPlanRow | undefined;
  return row || null;
}

export function getConversionPlan(tempProjectId: string): ContractReviewConversionPlanView | null {
  const row = getConversionPlanRow(tempProjectId);
  return row ? mapConversionPlanView(row) : null;
}

function saveConversionPlanFiles(
  operationId: string,
  files: InternalConversionPlanFile[],
  status: 'in_progress' | 'completed' | 'failed'
): void {
  getDb().prepare(
    'UPDATE contract_review_conversion_plans SET status = ?, files_json = ?, updated_at = ? WHERE operation_id = ?'
  ).run(status, JSON.stringify(files), nowIso(), operationId);
}

function artifactKeyForSelection(selection: ContractReviewConversionArtifactSelection): string {
  if (selection.kind === 'original') return 'original';
  return `${selection.reviewId || ''}:${selection.kind}`;
}

function artifactSelectionKeys(selections: ContractReviewConversionArtifactSelection[]): string[] {
  if (!Array.isArray(selections) || selections.length === 0) {
    throw new ContractReviewError('转正必须逐件明确选择要随案带入的文件', 400, 'TEMP_PROJECT_ARTIFACTS_REQUIRED');
  }
  const keys = new Set<string>();
  for (const raw of selections) {
    const selection = (raw || {}) as Partial<ContractReviewConversionArtifactSelection>;
    const kind = selection.kind;
    if (kind !== 'original' && kind !== 'redline' && kind !== 'clean') {
      throw new ContractReviewError(
        kind === 'report' ? '内部审查底稿 JSON 只保留在本机，禁止随案转正' : '仅允许选择原件、修订批注版或清洁版',
        400,
        kind === 'report' ? 'TEMP_PROJECT_ARTIFACT_KIND_FORBIDDEN' : 'TEMP_PROJECT_ARTIFACT_KIND_INVALID'
      );
    }
    const reviewId = kind === 'original' ? undefined : (typeof selection.reviewId === 'string' ? selection.reviewId.trim() : '');
    if (kind !== 'original' && !reviewId) {
      throw new ContractReviewError('选择修订批注版或清洁版必须指明所属审查轮次', 400, 'TEMP_PROJECT_REVIEW_REQUIRED');
    }
    const key = artifactKeyForSelection({ kind, ...(reviewId ? { reviewId } : {}) });
    if (keys.has(key)) throw new ContractReviewError('转正文件选择存在重复项', 400, 'TEMP_PROJECT_ARTIFACT_DUPLICATE');
    keys.add(key);
  }
  return Array.from(keys).sort();
}

function buildArtifactPlanFiles(
  row: TempProjectRow,
  reviews: ReviewRow[],
  selections: ContractReviewConversionArtifactSelection[],
  tempProjectId: string
): InternalConversionPlanFile[] {
  if (!Array.isArray(selections) || selections.length === 0) {
    throw new ContractReviewError('转正必须逐件明确选择要随案带入的文件', 400, 'TEMP_PROJECT_ARTIFACTS_REQUIRED');
  }
  if (selections.length > 500) {
    throw new ContractReviewError('转正文件选择数量超过限制', 400, 'TEMP_PROJECT_ARTIFACTS_INVALID');
  }
  const relDir = `05_办案工作底稿/04_合同审查/${tempProjectId}`;
  const files: InternalConversionPlanFile[] = [];
  const seenKeys = new Set<string>();
  const seenPaths = new Set<string>();
  for (const raw of selections) {
    const selection = (raw || {}) as Partial<ContractReviewConversionArtifactSelection>;
    const kind = selection.kind;
    if (kind !== 'original' && kind !== 'redline' && kind !== 'clean') {
      throw new ContractReviewError(
        kind === 'report' ? '内部审查底稿 JSON 只保留在本机，禁止随案转正' : '仅允许选择原件、修订批注版或清洁版',
        400,
        kind === 'report' ? 'TEMP_PROJECT_ARTIFACT_KIND_FORBIDDEN' : 'TEMP_PROJECT_ARTIFACT_KIND_INVALID'
      );
    }
    const reviewId = kind === 'original' ? undefined : (typeof selection.reviewId === 'string' ? selection.reviewId.trim() : '');
    if (kind !== 'original' && !reviewId) {
      throw new ContractReviewError('选择修订批注版或清洁版必须指明所属审查轮次', 400, 'TEMP_PROJECT_REVIEW_REQUIRED');
    }
    const artifactKey = kind === 'original' ? 'original' : `${reviewId}:${kind}`;
    if (seenKeys.has(artifactKey)) {
      throw new ContractReviewError('转正文件选择存在重复项', 400, 'TEMP_PROJECT_ARTIFACT_DUPLICATE');
    }
    seenKeys.add(artifactKey);
    let sourcePath = '';
    let fileName = '';
    let sourceShaCheck = '';
    if (kind === 'original') {
      sourcePath = row.original_file_path;
      fileName = `原件_${safeFileComponent(row.original_file_name)}`;
      sourceShaCheck = row.original_sha256;
    } else {
      const review = reviews.find((item) => item.id === reviewId);
      if (!review || review.status !== 'succeeded') {
        throw new ContractReviewError('所选审查轮次不存在或尚未成功生成成果', 409, 'TEMP_PROJECT_REVIEW_NOT_SUCCEEDED');
      }
      const stem = safeStem(review.original_file_name);
      if (kind === 'redline') {
        sourcePath = review.redline_path || '';
        fileName = `${review.id}_${stem}_审查修订版.docx`;
        sourceShaCheck = review.redline_sha256 || '';
      } else {
        sourcePath = review.clean_path || '';
        fileName = `${review.id}_${stem}_审查清洁版.docx`;
        sourceShaCheck = review.clean_sha256 || '';
      }
    }
    if (!sourcePath || !fs.existsSync(sourcePath) || !fs.statSync(sourcePath).isFile()) {
      throw new ContractReviewError(`待转交文件不存在：${fileName}`, 409, 'CONTRACT_ARTIFACT_MISSING');
    }
    const actualSha = sha256File(sourcePath);
    if (sourceShaCheck && actualSha !== sourceShaCheck) {
      throw new ContractReviewError(`待转交文件摘要与审查登记不一致：${fileName}`, 409, 'CONTRACT_ARTIFACT_CHANGED');
    }
    const caseRelPath = `${relDir}/${fileName}`;
    if (seenPaths.has(caseRelPath)) {
      throw new ContractReviewError('转正目标文件路径重复，请重新选择', 400, 'TEMP_PROJECT_ARTIFACT_DUPLICATE');
    }
    seenPaths.add(caseRelPath);
    files.push({
      artifactKey,
      kind,
      ...(reviewId ? { reviewId } : {}),
      fileName,
      caseRelPath,
      sourcePath,
      sourceSha256: actualSha,
      status: 'pending'
    });
  }
  return files;
}

function validateTargetCaseForPlan(targetCaseId: string, expectedRootPath?: string): { caseName: string; rootPath: string } {
  const target = getCaseRow(targetCaseId);
  if (!target) throw new ContractReviewError('所选正式案件不存在或已消失', 409, 'TEMP_PROJECT_CASE_NOT_FOUND');
  if (target.profile.excluded) {
    throw new ContractReviewError('所选案件已从工作台排除，不能作为合同审查转正目标', 409, 'TEMP_PROJECT_CASE_EXCLUDED');
  }
  const rootPath = path.resolve(target.rootPath);
  if (expectedRootPath && rootPath !== path.resolve(expectedRootPath)) {
    throw new ContractReviewError('目标案件目录已变更，原转正计划停止；请核对原目标，不会写入新目录', 409, 'TEMP_PROJECT_CONVERSION_ROOT_CHANGED');
  }
  if (!fs.existsSync(rootPath) || !fs.statSync(rootPath).isDirectory()) {
    throw new ContractReviewError('目标案件目录不存在或不可访问', 409, 'TEMP_PROJECT_ROOT_UNAVAILABLE');
  }
  try {
    fs.accessSync(rootPath, fs.constants.R_OK | fs.constants.W_OK);
  } catch {
    throw new ContractReviewError('目标案件目录无读写权限，不能转正', 403, 'TEMP_PROJECT_ROOT_NO_PERMISSION');
  }
  return { caseName: target.profile.caseName, rootPath };
}

function planError(
  message: string,
  statusCode: number,
  code: string,
  plan: ConversionPlanRow,
  files: InternalConversionPlanFile[],
  markFileKey?: string,
  markStatus: 'unverified' | 'pending' | 'completed' = 'unverified',
  markPlanStatus?: 'in_progress' | 'failed'
): ContractReviewError {
  const nextFiles = files.map((file) => file.artifactKey === markFileKey ? { ...file, status: markStatus } : file);
  if (markFileKey || markPlanStatus) {
    saveConversionPlanFiles(plan.operation_id, nextFiles, markPlanStatus || (plan.status === 'completed' ? 'in_progress' : plan.status as any) || 'in_progress');
  }
  const view = mapConversionPlanView({
    ...plan,
    files_json: JSON.stringify(nextFiles),
    status: markPlanStatus || plan.status
  });
  return new ContractReviewError(message, statusCode, code, undefined, { conversionPlan: view });
}

async function executeConversionPlan(
  row: TempProjectRow,
  plan: ConversionPlanRow,
  filesInput: InternalConversionPlanFile[]
): Promise<ContractReviewConversionResponse> {
  const tempProjectId = row.id;
  const mode = plan.mode === 'new_retainer' ? 'new_retainer' : 'link_case';
  const target = validateTargetCaseForPlan(plan.target_case_id, plan.target_root_path);
  const targetRoot = target.rootPath;
  const files = filesInput.map((file) => ({ ...file }));

  // 1) 全批复核源文件摘要，任何变化整批停止且不写目标案件。
  for (const file of files) {
    if (!file.sourcePath || !fs.existsSync(file.sourcePath) || !fs.statSync(file.sourcePath).isFile()) {
      throw planError(`待转交源文件已缺失：${file.fileName}`, 409, 'CONTRACT_ARTIFACT_CHANGED', plan, files, file.artifactKey, 'unverified', 'failed');
    }
    if (sha256File(file.sourcePath) !== file.sourceSha256) {
      throw planError(`待转交源文件摘要已变化：${file.fileName}`, 409, 'CONTRACT_ARTIFACT_CHANGED', plan, files, file.artifactKey, 'unverified', 'failed');
    }
  }

  // 2) 写入前逐件复核目标：已存在且摘要相同视为已完成；同名异内容/符号链接立即整批停止，零新写入。
  const artifactDir = path.join(targetRoot, '05_办案工作底稿', '04_合同审查', tempProjectId);
  const targetRootReal = fs.realpathSync(targetRoot);
  if (fs.existsSync(artifactDir)) {
    const dirStat = fs.lstatSync(artifactDir);
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
      throw planError('目标案件转正目录不是普通目录，拒绝写入', 409, 'CONTRACT_CONVERT_CONFLICT', plan, files, undefined, 'unverified', 'failed');
    }
    const dirReal = fs.realpathSync(artifactDir);
    const rel = path.relative(targetRootReal, dirReal);
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      throw planError('目标案件转正目录通过符号链接跳到案外，拒绝写入', 409, 'CONTRACT_CONVERT_CONFLICT', plan, files, undefined, 'unverified', 'failed');
    }
  }
  const targetAbsFor = (file: InternalConversionPlanFile) => {
    const abs = path.resolve(targetRoot, ...file.caseRelPath.split('/'));
    const rel = path.relative(targetRoot, abs);
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new ContractReviewError('转正目标路径越界，拒绝写入', 500, 'CONTRACT_CONVERT_PATH_INVALID');
    }
    return abs;
  };
  for (const file of files) {
    const targetAbs = targetAbsFor(file);
    if (!fs.existsSync(targetAbs)) {
      file.status = 'pending';
      continue;
    }
    const stat = fs.lstatSync(targetAbs);
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw planError(`目标位置不是普通文件，拒绝覆盖：${file.fileName}`, 409, 'CONTRACT_CONVERT_CONFLICT', plan, files, file.artifactKey, 'unverified', 'failed');
    }
    const targetSha = sha256File(targetAbs);
    if (targetSha !== file.sourceSha256) {
      throw planError(`目标案件目录已有不同内容的同名文件：${file.fileName}`, 409, 'CONTRACT_CONVERT_CONFLICT', plan, files, file.artifactKey, 'unverified', 'failed');
    }
    // 目标摘要一致：视为上次中断已完成，不重复复制。
    file.status = 'completed';
  }
  saveConversionPlanFiles(plan.operation_id, files, 'in_progress');

  // 3) 只补缺失件；每完成一件持久化状态，断点重启后只补未完成项。
  const pendingFiles = files.filter((file) => file.status !== 'completed');
  if (pendingFiles.length > 0) {
    fs.mkdirSync(artifactDir, { recursive: true });
    const dirReal = fs.realpathSync(artifactDir);
    const rel = path.relative(targetRootReal, dirReal);
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      throw planError('目标案件转正目录越界，拒绝写入', 409, 'CONTRACT_CONVERT_CONFLICT', plan, files, undefined, 'unverified', 'failed');
    }
  }
  for (const file of files) {
    if (file.status === 'completed') continue;
    const targetAbs = targetAbsFor(file);
    try {
      copyImmutable(file.sourcePath, targetAbs);
    } catch (error) {
      saveConversionPlanFiles(plan.operation_id, files, 'failed');
      if (error instanceof ContractReviewError) {
        const view = mapConversionPlanView({
          ...plan,
          files_json: JSON.stringify(files),
          status: 'failed',
          updated_at: nowIso()
        });
        throw new ContractReviewError(error.message, error.statusCode, error.code, error.reviewId, { ...(error.details || {}), conversionPlan: view });
      }
      throw error;
    }
    file.status = 'completed';
    saveConversionPlanFiles(plan.operation_id, files, 'in_progress');
  }

  // 4) 全部文件登记/回读完成后才把临时项目置为已转正并关联审查记录。
  const convertedAt = nowIso();
  const artifacts: ContractReviewConversionResponse['artifacts'] = files.map((file) => ({
    kind: file.kind,
    fileName: file.fileName,
    caseRelPath: file.caseRelPath,
    ...(file.reviewId ? { reviewId: file.reviewId } : {}),
    sha256: file.sourceSha256,
    status: 'completed'
  }));
  const db = getDb();
  db.exec('BEGIN IMMEDIATE');
  try {
    const changed = db.prepare(
      `UPDATE temp_projects SET status = 'converted', converted_case_id = ?, converted_case_name = ?,
         conversion_mode = ?, converted_artifacts_json = ?, converted_at = ?, updated_at = ?
       WHERE id = ? AND status = 'active'`
    ).run(plan.target_case_id, plan.target_case_name, mode, JSON.stringify(artifacts), convertedAt, convertedAt, tempProjectId);
    if (Number(changed.changes) !== 1) {
      throw new ContractReviewError('临时项目状态已变化，不能重复转正', 409, 'TEMP_PROJECT_STATE_CHANGED');
    }
    db.prepare('UPDATE contract_reviews SET case_id = ?, updated_at = ? WHERE temp_project_id = ?').run(plan.target_case_id, convertedAt, tempProjectId);
    db.prepare(
      `UPDATE contract_review_conversion_plans SET status = 'completed', files_json = ?, updated_at = ?
       WHERE operation_id = ?`
    ).run(JSON.stringify(files), convertedAt, plan.operation_id);
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* ignore */ }
    throw error;
  }
  const updated = getTempProject(tempProjectId);
  if (!updated) throw new ContractReviewError('转正后未找到临时项目', 404);
  const finalPlan = getConversionPlanRow(tempProjectId);
  return {
    tempProject: updated,
    caseId: plan.target_case_id,
    caseName: plan.target_case_name,
    mode: mode as TempProjectConversionMode,
    alreadyConverted: false,
    artifacts,
    conversionPlan: finalPlan ? mapConversionPlanView(finalPlan) : null
  };
}

/**
 * 临时项目转正（D-D4 / R13 / N13）：必须由律师显式 confirm=true 触发；服务端不自动建案。
 * - 必须明确选择目标（已有案件或新建常年顾问）并提交逐件白名单（原件/修订批注版/清洁版）；
 * - 内部审查底稿 JSON 只留本机，禁止随案带入；
 * - 写首件前冻结目标、计划、逐件摘要与操作号；目标变更 409 且新目标零写，断点按原号只补缺件。
 */
export async function convertTempProject(
  tempProjectId: string,
  request: ContractReviewConversionRequest
): Promise<ContractReviewConversionResponse> {
  if (request?.confirm !== true) {
    throw new ContractReviewError('转正必须先经律师二次确认（confirm=true）；系统不会自动建案或自动转正', 400, 'TEMP_PROJECT_CONFIRM_REQUIRED');
  }
  const mode = request.mode;
  if (mode !== 'link_case' && mode !== 'new_retainer') {
    throw new ContractReviewError('转正方式必须是关联已有案件或新建/归入常年顾问容器', 400, 'TEMP_PROJECT_MODE_INVALID');
  }
  if (typeof request.operationId === 'string' && request.operationId.trim().length > 200) {
    throw new ContractReviewError('转正操作号超过长度限制', 400, 'TEMP_PROJECT_OPERATION_INVALID');
  }
  const row = getDb().prepare(
    `SELECT tp.*, (SELECT COUNT(*) FROM contract_reviews cr WHERE cr.temp_project_id = tp.id) AS review_count
       FROM temp_projects tp WHERE tp.id = ?`
  ).get(tempProjectId) as TempProjectRow | undefined;
  if (!row) throw new ContractReviewError('临时项目不存在', 404, 'TEMP_PROJECT_NOT_FOUND');
  const storedArtifacts = mapConversionArtifacts(parseJson<unknown[]>(row.converted_artifacts_json, []));
  const db = getDb();

  if (row.status === 'converted') {
    const storedMode = row.conversion_mode === 'link_case' || row.conversion_mode === 'new_retainer' ? row.conversion_mode : null;
    if (storedMode && storedMode !== mode) {
      throw new ContractReviewError('该临时项目已按另一种方式转正，不能再次转正', 409, 'TEMP_PROJECT_ALREADY_CONVERTED');
    }
    if (mode === 'link_case' && request.caseId && request.caseId !== row.converted_case_id) {
      throw new ContractReviewError('该临时项目已关联其他案件，不能重复转正', 409, 'TEMP_PROJECT_ALREADY_CONVERTED');
    }
    if (storedMode === 'new_retainer') {
      const requestedName = (request.caseName || '').trim().slice(0, 120);
      if (requestedName && requestedName !== row.converted_case_name) {
        throw new ContractReviewError('该临时项目已归入其他常法容器，不能按另一个名称重复转正', 409, 'TEMP_PROJECT_ALREADY_CONVERTED');
      }
    }
    if (!row.converted_case_id) throw new ContractReviewError('临时项目已标记转正但缺少关联案件', 500);
    return {
      tempProject: mapTempProjectRow(row),
      caseId: row.converted_case_id,
      caseName: row.converted_case_name,
      mode: storedMode || mode,
      alreadyConverted: true,
      artifacts: storedArtifacts,
      conversionPlan: getConversionPlan(tempProjectId)
    };
  }

  const reviews = db.prepare('SELECT * FROM contract_reviews WHERE temp_project_id = ? ORDER BY created_at ASC').all(tempProjectId) as ReviewRow[];
  if (!reviews.some((review) => review.status === 'succeeded')) {
    throw new ContractReviewError('该临时项目尚无成功生成的合同审查成果，不能转正；请先完成一次 full-fix 审查并核对结果', 409, 'TEMP_PROJECT_NO_SUCCESSFUL_REVIEW');
  }
  if (!Array.isArray(request.artifacts) || request.artifacts.length === 0) {
    throw new ContractReviewError('转正必须逐件明确选择要随案带入的文件（原件、修订批注版或清洁版）', 400, 'TEMP_PROJECT_ARTIFACTS_REQUIRED');
  }

  try {
    const existingPlan = getConversionPlanRow(tempProjectId);
    if (existingPlan) {
      const requestedOperationId = typeof request.operationId === 'string' ? request.operationId.trim() : '';
      if (requestedOperationId && requestedOperationId !== existingPlan.operation_id) {
        throw new ContractReviewError(
          '该临时项目已有原转正计划，必须沿用原操作号恢复或先核实结果',
          409,
          'TEMP_PROJECT_CONVERSION_OPERATION_CONFLICT',
          undefined,
          { conversionPlan: mapConversionPlanView(existingPlan) }
        );
      }
      const lockedError = (message: string) => new ContractReviewError(
        message, 409, 'TEMP_PROJECT_CONVERSION_TARGET_LOCKED', undefined,
        { conversionPlan: mapConversionPlanView(existingPlan) }
      );
      if (existingPlan.mode !== mode) {
        throw lockedError('原转正计划已锁定转正方式，不能更换为其他方式；请按原操作号恢复或保留原计划核对');
      }
      if (mode === 'link_case') {
        const requestedCaseId = (request.caseId || '').trim();
        if (!requestedCaseId || requestedCaseId !== existingPlan.target_case_id) {
          throw lockedError('原转正计划已锁定目标案件，不能改选其他案件；新目标零写入，请按原目标恢复');
        }
      } else {
        const requestedName = (request.caseName || '').trim().slice(0, 120);
        if (requestedName && requestedName !== existingPlan.target_case_name) {
          throw lockedError('原转正计划已锁定常年顾问容器，不能更换为其他名称；新目标零写入');
        }
        if (!requestedName && row.name.trim().slice(0, 120) !== existingPlan.target_case_name) {
          throw lockedError('恢复原转正计划必须使用原目标名称或原操作号');
        }
      }
      // 恢复时不让源文件当前摘要提前覆盖原计划核对；先比对逐件键，再由 executeConversionPlan 全批复核源摘要并标待核实。
      const existingFiles = parseInternalPlanFiles(existingPlan.files_json);
      const requestedKeys = artifactSelectionKeys(request.artifacts);
      const existingKeys = existingFiles.map((file) => file.artifactKey).sort();
      if (requestedKeys.length !== existingKeys.length || !requestedKeys.every((key, index) => key === existingKeys[index])) {
        throw new ContractReviewError(
          '恢复转正必须与已冻结的逐件计划一致，不能增减或夹带文件',
          409,
          'TEMP_PROJECT_CONVERSION_PLAN_CHANGED',
          undefined,
          { conversionPlan: mapConversionPlanView(existingPlan) }
        );
      }
      return await executeConversionPlan(row, existingPlan, existingFiles);
    }

    // 新计划：先校验逐件选择与源摘要，再解析/创建目标，最后冻结计划后才开始写文件。
    const planFiles = buildArtifactPlanFiles(row, reviews, request.artifacts, tempProjectId);
    let targetCaseId = '';
    let targetCaseName = '';
    let targetRootPath = '';
    if (mode === 'link_case') {
      const caseId = (request.caseId || '').trim();
      if (!caseId) throw new ContractReviewError('关联已有案件时必须选择案件', 400, 'TEMP_PROJECT_CASE_REQUIRED');
      const target = validateTargetCaseForPlan(caseId);
      targetCaseId = caseId;
      targetCaseName = target.caseName;
      targetRootPath = target.rootPath;
    } else {
      const caseName = (request.caseName || row.name || '').trim().slice(0, 120);
      if (!caseName) throw new ContractReviewError('新建常年顾问容器需要案件/容器名称', 400, 'TEMP_PROJECT_NAME_REQUIRED');
      try {
        const created = createNewCase({
          caseName,
          businessCategory: 'retainer',
          causeOfAction: '常年法律顾问',
          stage: '常年法律顾问',
          ourParties: row.client_name ? [{ name: row.client_name, aliases: [] }] : [],
          templateKey: 'civil_first',
          notes: `由合同审查临时项目 ${tempProjectId} 经律师确认转正；审查记录与所选文件已随案带入`,
          operationId: `contract-review-temp-convert:${tempProjectId}:new_retainer`
        });
        targetCaseId = created.profile.caseId;
        targetCaseName = created.profile.caseName;
        targetRootPath = path.resolve(created.rootPath);
      } catch (error) {
        throw new ContractReviewError(`新建常年顾问容器失败：${error instanceof Error ? error.message : String(error)}`, 409, 'TEMP_PROJECT_CREATE_CASE_FAILED');
      }
    }

    const operationId = (typeof request.operationId === 'string' && request.operationId.trim())
      ? request.operationId.trim()
      : `contract-review-temp-convert:${tempProjectId}`;
    ensureConversionPlanTable();
    const now = nowIso();
    const filesJson = JSON.stringify(planFiles);
    try {
      db.prepare(
        `INSERT INTO contract_review_conversion_plans
          (temp_project_id, operation_id, target_case_id, target_case_name, target_root_path, mode, status, files_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'in_progress', ?, ?, ?)`
      ).run(tempProjectId, operationId, targetCaseId, targetCaseName, targetRootPath, mode, filesJson, now, now);
    } catch (error) {
      const existing = getConversionPlanRow(tempProjectId);
      if (existing) {
        throw new ContractReviewError(
          '该临时项目已有在途转正计划，请按原操作号核实恢复',
          409,
          'TEMP_PROJECT_CONVERSION_TARGET_LOCKED',
          undefined,
          { conversionPlan: mapConversionPlanView(existing) }
        );
      }
      if (String((error as Error).message || '').includes('UNIQUE')) {
        throw new ContractReviewError('该转正操作号已被其他临时项目占用', 409, 'TEMP_PROJECT_CONVERSION_OPERATION_CONFLICT');
      }
      throw error;
    }
    const plan = getConversionPlanRow(tempProjectId)!;
    return await executeConversionPlan(row, plan, planFiles);
  } catch (error) {
    if (error instanceof ContractReviewError) throw error;
    const detail = error instanceof Error ? error.message : String(error);
    throw new ContractReviewError(`转正失败（${detail}）`, 500, 'TEMP_PROJECT_CONVERT_FAILED');
  }
}
