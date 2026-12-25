import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  FilingParty,
  FilingDraft,
  FilingApprover,
  FilingFeePlan,
  FilingProxyPermission,
  FilingPublicInterestKind,
  KinglexFilingProgress,
  KinglexFilingStep,
  KinglexGateItem,
  KinglexPrepareRequest,
  KinglexPrepareResult,
  KinglexRecordRequest,
  KinglexWorkflowStatus
} from '@litigation/shared';
import { runtimeConfig } from './config.js';
import { DEFAULT_FILING_APPROVER, filingFeeText } from '@litigation/shared';
import { getCaseRow } from './db.js';
import { listLawyers } from './lawyerService.js';
import { executeOfficialFilingApi } from './kinglexApiWorkflow.js';
import { pythonInvocation } from './pythonRuntime.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CHANNEL_SCRIPT = path.join(__dirname, '..', 'vendor', 'kinglex', 'application_channel.py');
const TEMPLATE_PATH = path.join(__dirname, '..', 'vendor', 'kinglex', 'case-filing.template.json');
export const KINGLEX_ORIGIN = 'https://www.kinglex.cn';
const WORKFLOW_STATUSES = new Set<KinglexWorkflowStatus>(['pending', 'approved', 'returned', 'rejected', 'withdrawn', 'other_confirmed']);

const CASE_TYPE_LABELS = { civil: '民事', criminal: '刑事', retainer: '法律顾问', non_litigation: '非诉', bankruptcy: '非诉' } as const;
const POSITION_LABELS = { plaintiff: '原告', defendant: '被告', third_party: '第三人', appellant: '上诉人', appellee: '被上诉人' } as const;

/** 同一案件的所有本地生命周期写入统一串行，浏览器 official I/O 仍由 kinglexBrowser 自有串行队列保护。 */
const caseFilingLocks = new Map<string, Promise<void>>();
async function withCaseFilingLock<T>(caseId: string, action: () => Promise<T>): Promise<T> {
  assertCaseId(caseId);
  const previous = caseFilingLocks.get(caseId) || Promise.resolve();
  const run = previous.catch(() => undefined).then(action);
  const settled = run.then(() => undefined, () => undefined);
  caseFilingLocks.set(caseId, settled);
  try {
    return await run;
  } finally {
    if (caseFilingLocks.get(caseId) === settled) caseFilingLocks.delete(caseId);
  }
}

export interface FilingRunIdentity {
  fingerprint: string;
  runId: string;
}

export interface FilingRevisionLink {
  run_id: string;
  project_id?: string;
  workflow_id?: string;
  workflow_status?: string;
}

export type KinglexFilingSnapshot = KinglexFilingProgress & FilingRunIdentity & { revisionOf?: FilingRevisionLink | null };
export type KinglexPrepareSnapshot = KinglexPrepareResult & { runId?: string };
export type ObservedKinglexRecordRequest = KinglexRecordRequest & FilingRunIdentity;

interface LedgerState {
  status: string;
  fingerprint: string;
  run_id?: string;
  revision_of?: FilingRevisionLink | null;
  issues: string[];
  next_step: KinglexFilingStep | null;
  in_flight: KinglexFilingStep | null;
  workflow_status: unknown;
  final_form_checked: boolean;
  route?: { status?: string; summary?: string; source?: string; approver?: FilingApprover } | null;
  notice: string;
  ids?: { project?: string; workflow?: string };
}

function runChannel(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    // 只运行仓库内的确定性台账程序，参数不经过 shell，不允许它访问网络。
    const python = pythonInvocation(['-I', '-B', CHANNEL_SCRIPT, ...args]);
    execFile(python.file, python.args, {
      timeout: 30000,
      maxBuffer: 2 * 1024 * 1024,
      env: { PATH: process.env.PATH || '/usr/bin:/bin', PYTHONIOENCODING: 'utf-8' }
    }, (err, stdout, stderr) => {
      const exitCode = err && typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : null;
      if (err && exitCode === null) {
        reject(new Error(`本地立案台账执行失败：${err.message}`));
        return;
      }
      resolve({ code: exitCode ?? 0, stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

async function readLedgerState(runDir: string): Promise<LedgerState> {
  return JSON.parse(await fs.promises.readFile(path.join(runDir, 'state.json'), 'utf-8')) as LedgerState;
}

async function channelDisplay(runDir: string): Promise<LedgerState> {
  const result = await runChannel(['status', runDir]);
  if (result.code !== 0) throw new Error('无法读取立案台账，请保留当前页面并联系管理员');
  return JSON.parse(result.stdout) as LedgerState;
}

function centsToYuan(cents: number | null): number | null {
  return cents === null ? null : cents / 100;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function stringList(value: unknown, maxLength = 10): string[] {
  if (!Array.isArray(value) || value.length > maxLength) throw new Error('列表字段格式不正确');
  return value.map(text);
}

function optionalDate(value: unknown): string {
  const result = text(value);
  if (result && !/^\d{4}-\d{2}-\d{2}$/.test(result)) throw new Error('日期格式应为 YYYY-MM-DD');
  return result;
}

function cents(value: unknown, label: string): number | null {
  if (value === null || value === undefined) return null;
  if (!Number.isSafeInteger(value) || (value as number) < 0) throw new Error(`${label}必须是人民币分表示的非负整数`);
  return value as number;
}

type FilingPartyWithEvidence = FilingParty & { officialId?: string; matchSource?: string; matchEvidence?: string };

function partyList(value: unknown): FilingPartyWithEvidence[] {
  if (!Array.isArray(value) || value.length > 100) throw new Error('当事人必须是长度适当的列表');
  return value.map((party) => {
    if (!party || typeof party !== 'object') throw new Error('当事人格式不正确');
    const item = party as { name?: unknown; aliases?: unknown; officialId?: unknown; matchSource?: unknown; matchEvidence?: unknown };
    const name = text(item.name);
    const officialId = text(item.officialId);
    const matchSource = text(item.matchSource);
    const matchEvidence = text(item.matchEvidence);
    if (!name || name.length > 500) throw new Error('当事人名称不能为空且不得超过 500 字');
    if (officialId.length > 500 || matchSource.length > 1000 || matchEvidence.length > 2000) throw new Error('当事人官方编号、真实来源或匹配依据长度不正确');
    return {
      name,
      aliases: Array.isArray(item.aliases) ? item.aliases.map(text).filter(Boolean).slice(0, 50) : [],
      officialId,
      matchSource,
      matchEvidence
    };
  });
}

function verbatim(value: unknown, label: string): string {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw new Error(`${label}必须是文本`);
  return value;
}

function feePlans(value: unknown): FilingFeePlan[] {
  if (!Array.isArray(value) || value.length > 100) throw new Error('应收款计划格式不正确');
  return value.map((plan) => ({
    category: text(plan?.category), name: text(plan?.name),
    amountCents: cents(plan?.amountCents, '应收款金额'), expectedDate: optionalDate(plan?.expectedDate), condition: verbatim(plan?.condition, '收款条件')
  }));
}

function approver(value: unknown): FilingApprover {
  const raw = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const result = {
    name: text(raw.name) || DEFAULT_FILING_APPROVER.name,
    role: text(raw.role) || DEFAULT_FILING_APPROVER.role,
    empId: text(raw.empId)
  };
  if (result.name.length > 100 || result.role.length > 100 || result.empId.length > 150) throw new Error('审批人字段长度不正确');
  return result;
}

function publicInterestKind(value: unknown, legacyValue: boolean): FilingPublicInterestKind {
  const kind = value === undefined ? (legacyValue ? '' : 'non_public') : text(value);
  if (!['', 'non_public', 'without_subsidy', 'with_subsidy'].includes(kind)) throw new Error('公益项目类型不受支持');
  return kind as FilingPublicInterestKind;
}

/** 不把浏览器 JSON 当事实直接入库；这里重新验证每个字段和业务枚举。 */
export function parseFilingDraft(raw: unknown): FilingDraft {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('请提供完整的结构化立案内容');
  const d = raw as Record<string, unknown>;
  const flags = (d.caseFlags && typeof d.caseFlags === 'object' ? d.caseFlags : {}) as Record<string, unknown>;
  for (const key of ['foreign', 'publicInterest']) if (typeof flags[key] !== 'boolean') throw new Error('案件事实标记必须明确为是或否');
  if (typeof flags.legalAid !== 'boolean' && flags.legalAid !== 'disabled_verified') throw new Error('是否法援必须是布尔值或有依据的 disabled_verified 状态');
  const conflict = (d.conflict && typeof d.conflict === 'object' ? d.conflict : {}) as Record<string, unknown>;
  const duplicate = (d.duplicate && typeof d.duplicate === 'object' ? d.duplicate : {}) as Record<string, unknown>;
  const group = (d.groupCase && typeof d.groupCase === 'object' ? d.groupCase : {}) as Record<string, unknown>;
  const review = (d.formReview && typeof d.formReview === 'object' ? d.formReview : {}) as Record<string, unknown>;
  const feeMode = d.feeMode;
  if (!['fixed', 'risk', 'free', 'other'].includes(String(feeMode))) throw new Error('收费方式不受支持');
  const paymentMethod = d.paymentMethod;
  if (!['', 'one_time', 'installments'].includes(String(paymentMethod))) throw new Error('付款方式不受支持');
  const proxyPermission = text(d.proxyPermission) as FilingProxyPermission;
  if (!['', 'general', 'special'].includes(proxyPermission)) throw new Error('代理权限不受支持');
  const outcome = duplicate.outcome;
  if (!['unchecked', 'checked_clear', 'resume_existing_draft'].includes(String(outcome))) throw new Error('查重状态不受支持');
  if (!['', 'matched', 'created_and_verified'].includes(String(d.clientMatch))) throw new Error('客户档案核对状态不受支持');
  for (const [key, value] of [['conflict', conflict.cleared], ['groupCase', group.confirmedNotGroup], ['formReview', review.reviewed]]) {
    if (typeof value !== 'boolean') throw new Error(`${key} 必须明确勾选，不能由系统代答`);
  }
  const riskPercent = feeMode === 'risk' ? d.riskPercent : null;
  if (riskPercent !== null && (typeof riskPercent !== 'number' || !Number.isFinite(riskPercent) || riskPercent <= 0 || riskPercent > 100)) throw new Error('风险比例不在允许范围内');
  const feeAmountCents = feeMode === 'fixed' ? cents(d.feeAmountCents, '固定收费金额') : null;
  const secondInstanceFeeCents = feeMode === 'fixed' ? cents(d.secondInstanceFeeCents, '二审阶段律师费') : null;
  const upfrontFeeCents = feeMode === 'risk' ? cents(d.upfrontFeeCents, '风险前期金额') : null;
  if (feeAmountCents !== null && feeAmountCents <= 0) throw new Error('固定收费金额必须大于 0');
  if (secondInstanceFeeCents !== null && secondInstanceFeeCents <= 0) throw new Error('二审阶段律师费必须大于 0');
  if (upfrontFeeCents !== null && upfrontFeeCents <= 0) throw new Error('风险前期金额必须大于 0');
  const parsedPlans = feeMode === 'risk' ? [] : feePlans(d.feePlans).map((plan) => ({
    ...plan,
    amountCents: plan.amountCents ?? (feeMode === 'fixed' && paymentMethod === 'one_time' && (d.feePlans as unknown[]).length === 1 ? feeAmountCents : null)
  }));
  if (feeMode === 'fixed' && paymentMethod === 'installments') {
    parsedPlans.forEach((plan, index) => {
      if (plan.amountCents === null || plan.amountCents <= 0) throw new Error(`第 ${index + 1} 期金额必须明确且大于 0，空白不得回填合同总额`);
    });
  }
  const feeText = filingFeeText(feeMode as FilingDraft['feeMode'], feeAmountCents, upfrontFeeCents, riskPercent as number | null);
  const interestKind = publicInterestKind(flags.publicInterestKind, flags.publicInterest as boolean);
  return {
    applicant: text(d.applicant), leadLawyer: text(d.leadLawyer), team: text(d.team),
    acceptDate: optionalDate(d.acceptDate), categoryPath: stringList(d.categoryPath), scopeStages: stringList(d.scopeStages, 50),
    businessSupervisor: text(d.businessSupervisor), sourceOriginator: text(d.sourceOriginator), allocationReview: text(d.allocationReview), proxyPermission,
    subjectAmountCents: cents(d.subjectAmountCents, '标的额'), subjectAmountReason: text(d.subjectAmountReason),
    feeMode: feeMode as FilingDraft['feeMode'], feeAmountCents, secondInstanceFeeCents, upfrontFeeCents, riskPercent: riskPercent as number | null,
    feeTerms: feeText.feeTerms, paymentMethod: feeMode === 'risk' ? '' : paymentMethod as FilingDraft['paymentMethod'],
    feePlans: parsedPlans,
    planDifferenceReason: feeMode === 'risk' ? '' : text(d.planDifferenceReason),
    caseFlags: {
      foreign: flags.foreign as boolean,
      publicInterest: interestKind ? interestKind !== 'non_public' : flags.publicInterest as boolean,
      publicInterestKind: interestKind,
      legalAid: flags.legalAid as FilingDraft['caseFlags']['legalAid'],
      legalAidDisabledEvidence: text(flags.legalAidDisabledEvidence)
    },
    approver: approver(d.approver),
    clients: partyList(d.clients), opponents: partyList(d.opponents), noOpponentReason: text(d.noOpponentReason),
    clientMatch: d.clientMatch as FilingDraft['clientMatch'], clientReference: text(d.clientReference),
    conflict: { reviewer: text(conflict.reviewer), evidence: text(conflict.evidence), checkedAt: optionalDate(conflict.checkedAt), cleared: conflict.cleared as boolean },
    duplicate: { outcome: outcome as FilingDraft['duplicate']['outcome'], evidence: text(duplicate.evidence), existingProjectId: text(duplicate.existingProjectId) },
    groupCase: { confirmedNotGroup: group.confirmedNotGroup as boolean, confirmedBy: text(group.confirmedBy), confirmedAt: optionalDate(group.confirmedAt) },
    formReview: { reviewed: review.reviewed as boolean, checkedAt: optionalDate(review.checkedAt) }, testNote: text(d.testNote)
  };
}

function fromDraft(draft: FilingDraft, preparation: Record<string, unknown>): Record<string, unknown> {
  const parties = (list: FilingDraft['clients']) => list.map((party) => {
    const observed = party as FilingPartyWithEvidence;
    const officialId = text(observed.officialId);
    const matchSource = text(observed.matchSource);
    const matchEvidence = text(observed.matchEvidence);
    const hasOfficialReadback = Boolean(officialId && matchSource && matchEvidence);
    return {
      name: party.name,
      official_id: officialId,
      match_source: matchSource,
      match_status: hasOfficialReadback && draft.clientMatch ? draft.clientMatch : '',
      reference: hasOfficialReadback ? matchEvidence : ''
    };
  });
  const legalAid = draft.caseFlags.legalAid as boolean | 'disabled_verified';
  return {
    ...preparation,
    applicant: draft.applicant, lead_lawyer: draft.leadLawyer, team: draft.team, accept_date: draft.acceptDate,
    category_path: draft.categoryPath, scope_stages: draft.scopeStages,
    other_roles: { lead_acquirer: draft.applicant, business_supervisor: draft.businessSupervisor, source_originator: draft.sourceOriginator },
    allocation_review: draft.allocationReview, proxy_permission: draft.proxyPermission,
    approval_assignee: { ...draft.approver },
    subject_amount: centsToYuan(draft.subjectAmountCents), subject_amount_reason: draft.subjectAmountReason,
    clients: parties(draft.clients), opponents: parties(draft.opponents), no_opponent_reason: draft.noOpponentReason,
    case_flags: {
      foreign: draft.caseFlags.foreign, public_interest: draft.caseFlags.publicInterest, public_interest_kind: draft.caseFlags.publicInterestKind,
      legal_aid: legalAid,
      legal_aid_disabled_evidence: draft.caseFlags.legalAidDisabledEvidence
    },
    fee: {
      mode: draft.feeMode, amount: centsToYuan(draft.feeAmountCents), upfront_amount: centsToYuan(draft.upfrontFeeCents), risk_percent: draft.riskPercent, unit: '',
      terms: draft.feeTerms, payment_method: draft.paymentMethod,
      receivables: draft.feePlans.map((plan) => ({
        category: plan.category, name: plan.name, amount: centsToYuan(plan.amountCents), expected_date: plan.expectedDate, condition: plan.condition
      })),
      plan_difference_reason: draft.planDifferenceReason
    },
    conflict: {
      status: draft.conflict.cleared ? 'cleared' : 'unresolved',
      checked_parties: [...draft.clients, ...draft.opponents].map((party) => party.name),
      reviewer: draft.conflict.reviewer, evidence: draft.conflict.evidence, checked_at: draft.conflict.checkedAt
    },
    duplicate: {
      status: draft.duplicate.outcome === 'unchecked' ? 'unresolved' : draft.duplicate.outcome,
      evidence: draft.duplicate.evidence, existing_project_id: draft.duplicate.existingProjectId
    },
    group_case: {
      status: draft.groupCase.confirmedNotGroup ? 'confirmed_not_group_case' : 'unresolved',
      confirmed_by: draft.groupCase.confirmedBy, confirmed_at: draft.groupCase.confirmedAt,
      basis: draft.groupCase.confirmedNotGroup ? '承办人在工作台明确确认' : ''
    },
    form_review: {
      status: draft.formReview.reviewed ? 'initial_reviewed' : 'unresolved',
      source: draft.formReview.reviewed ? 'product_ui' : '',
      checked_at: draft.formReview.checkedAt, items: []
    },
    approval_route: { status: 'confirm_after_save', summary: '', source: '' },
    notes: draft.testNote
  };
}

/** 仅测试可继续使用旧 overrides；HTTP 生产路径必须传结构化 draft。 */
export function buildPreparation(caseId: string, request: KinglexPrepareRequest): Record<string, unknown> {
  const row = getCaseRow(caseId);
  if (!row) throw new Error('案件不存在');
  const profile = row.profile;
  const template = JSON.parse(fs.readFileSync(TEMPLATE_PATH, 'utf-8')) as Record<string, unknown>;
  const category = profile.businessCategory || 'civil';
  const lawyers = listLawyers();
  const explicitLead = (profile.attorney || '').trim();
  const leadLawyer = explicitLead ? { name: explicitLead } : lawyers.find((lawyer) => lawyer.isDefault) || lawyers[0];
  const preparation: Record<string, unknown> = {
    ...template, kind: 'case_filing', organization: '广东连越（深圳）律师事务所', applicant: profile.attorney || '',
    case_title: profile.caseName, case_type: CASE_TYPE_LABELS[category], matter: profile.causeOfAction,
    clients: (profile.ourParties || []).map((party) => ({ name: party.name, match_status: 'unresolved', reference: '' })),
    opponents: (profile.opponentParties || []).map((party) => ({ name: party.name, match_status: 'unresolved', reference: '' })),
    stage: profile.stage, position: POSITION_LABELS[profile.ourPosition], accept_date: '',
    engagement_basis: category === 'criminal' ? '刑事辩护委托合同' : category === 'retainer' ? '常年法律顾问服务合同' : '委托代理合同',
    team: '', lead_lawyer: leadLawyer?.name || profile.attorney || '', other_roles: {}, allocation: [], proxy_permission: '',
    approval_assignee: { ...DEFAULT_FILING_APPROVER },
    fee: { mode: '', amount: null, upfront_amount: null, risk_percent: null, unit: '', terms: '', payment_method: '', receivables: [], plan_difference_reason: '' },
    subject_amount: null, subject_amount_reason: '', case_source: '',
    conflict: { status: 'unresolved', checked_parties: [], reviewer: '', evidence: '', checked_at: '' },
    duplicate: { status: 'unresolved', evidence: '', existing_project_id: '' },
    approval_route: { status: 'unresolved', summary: '', source: '' }, notes: '',
    group_case: { status: 'unresolved', confirmed_by: '', confirmed_at: '', basis: '' },
    form_review: { status: 'unresolved', source: '', checked_at: '', items: [] }, category_path: [],
    scope_stages: profile.stage ? [profile.stage] : [], case_flags: { foreign: null, public_interest: null, public_interest_kind: '', legal_aid: null, legal_aid_disabled_evidence: '' },
    ...(request.overrides || {})
  };
  return request.draft ? fromDraft(parseFilingDraft(request.draft), preparation) : preparation;
}

export function kinglexStorageRoot(): string {
  // 独立于案件目录与同步盘；可在隔离测试或迁移时明确指定本机路径。
  return path.resolve(process.env.KINGLEX_DATA_ROOT?.trim() || path.join(os.homedir(), '.kinglex-workbench', 'filings'));
}

function assertCaseId(caseId: string): void {
  if (!/^case_[a-f0-9]{8}$/.test(caseId)) throw new Error('案件编号格式不正确');
}

function currentRunDir(caseId: string): string {
  assertCaseId(caseId);
  return path.join(kinglexStorageRoot(), 'cases', `${caseId}.json`);
}

function writeCurrentRun(caseId: string, runDir: string): void {
  const pointer = currentRunDir(caseId);
  fs.mkdirSync(path.dirname(pointer), { recursive: true, mode: 0o700 });
  const tmp = `${pointer}.${process.pid}.${crypto.randomUUID()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ caseId, runDir }, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, pointer);
}

export async function latestFiling(caseId: string): Promise<KinglexFilingSnapshot | null> {
  if (!getCaseRow(caseId)) throw new Error('案件不存在');
  const pointer = currentRunDir(caseId);
  if (!fs.existsSync(pointer)) return null;
  const raw = JSON.parse(await fs.promises.readFile(pointer, 'utf-8')) as { runDir?: string };
  const runDir = guardRunDir(raw.runDir || '');
  const state = await channelDisplay(runDir);
  const stored = await readLedgerState(runDir) as LedgerState & { request?: Record<string, unknown> };
  return {
    caseId, status: state.status, fingerprint: state.fingerprint, runId: stored.run_id || state.run_id || '', revisionOf: stored.revision_of || state.revision_of || null,
    nextStep: state.next_step,
    inFlight: state.in_flight, ids: stored.ids || {},
    workflowStatus: typeof state.workflow_status === 'string' ? state.workflow_status : null,
    finalFormChecked: state.final_form_checked, route: stored.route || state.route || null, notice: state.notice,
    preparation: stored.request,
    draft: fs.existsSync(path.join(runDir, 'draft.json')) ? parseFilingDraft(JSON.parse(await fs.promises.readFile(path.join(runDir, 'draft.json'), 'utf-8'))) : undefined
  };
}

function gatesFromLedger(state: LedgerState): KinglexGateItem[] {
  return state.issues.map((issue, index) => ({ id: `issue_${index}`, label: issue, status: 'pending' }));
}

function canCreateRevision(latest: KinglexFilingSnapshot | null): boolean {
  return Boolean(latest && !latest.inFlight && ['returned', 'rejected', 'withdrawn'].includes(latest.workflowStatus || '')
    && (latest.status === 'revision_available' || latest.status === 'verified'));
}

function assertPreparationReplaceable(latest: KinglexFilingSnapshot | null): void {
  if (latest?.inFlight) throw new Error('已有线上写入待回执核对，请先续办或回查，不能重新生成申请');
  if (canCreateRevision(latest)) return;
  if (latest && (latest.ids.project || latest.ids.workflow || latest.route?.status === 'confirmed' || latest.finalFormChecked || latest.nextStep === 'verify' || ['verified', 'monitoring', 'revision_available'].includes(latest.status))) {
    throw new Error('本案已有项目编号、流程编号、审批链或最终表单核对进度；禁止重新准备并重置线上进度。只有已退回、已拒绝或已撤回申请可在保留旧 run 的前提下新建关联修订');
  }
}

async function prepareFilingLocked(request: KinglexPrepareRequest): Promise<KinglexPrepareSnapshot> {
  const row = getCaseRow(request.caseId);
  if (!row) throw new Error('案件不存在');
  const latest = await latestFiling(request.caseId);
  assertPreparationReplaceable(latest);
  const revision = canCreateRevision(latest);
  const previousRunDir = revision ? await requireRunDir(request.caseId) : '';
  const preparation = buildPreparation(request.caseId, request);
  const root = kinglexStorageRoot();
  const caseRoot = path.join(root, 'runs', request.caseId);
  await fs.promises.mkdir(caseRoot, { recursive: true, mode: 0o700 });
  const runDir = await fs.promises.mkdtemp(path.join(caseRoot, `${new Date().toISOString().replace(/[-:.TZ]/g, '')}-`));
  await fs.promises.chmod(runDir, 0o700);
  const inputPath = path.join(runDir, 'application.json');
  await fs.promises.writeFile(inputPath, JSON.stringify(preparation, null, 2), { encoding: 'utf-8', mode: 0o600 });
  if (request.draft) {
    await fs.promises.writeFile(path.join(runDir, 'draft.json'), JSON.stringify(parseFilingDraft(request.draft), null, 2), { encoding: 'utf-8', mode: 0o600 });
  }
  const prepareArgs = ['prepare', inputPath, runDir];
  if (previousRunDir) prepareArgs.push('--revision-of', previousRunDir);
  const result = await runChannel(prepareArgs);
  if (result.code !== 0) {
    const detail = (result.stderr || result.stdout).slice(0, 400);
    return { ok: false, gates: [], message: `准备单预检失败：${detail}` };
  }
  const state = await channelDisplay(runDir);
  if (!state.fingerprint) throw new Error('台账未返回申请指纹，停止办理');
  try {
    assertPreparationReplaceable(await latestFiling(request.caseId));
  } catch (error) {
    await fs.promises.rm(runDir, { recursive: true, force: true });
    throw error;
  }
  writeCurrentRun(request.caseId, runDir);
  await fs.promises.unlink(inputPath);
  return { ok: true, runDir, fingerprint: state.fingerprint, runId: state.run_id, preparation, gates: gatesFromLedger(state) };
}

export async function prepareFiling(request: KinglexPrepareRequest): Promise<KinglexPrepareSnapshot> {
  return withCaseFilingLock(request.caseId, () => prepareFilingLocked(request));
}

export async function approveFiling(caseId: string, fingerprint: string): Promise<KinglexFilingSnapshot> {
  return withCaseFilingLock(caseId, async () => {
    const runDir = await requireRunDir(caseId);
    await runChecked(['approve', runDir, '--fingerprint', fingerprint], '批准');
    return (await latestFiling(caseId))!;
  });
}

export async function confirmFinalForm(caseId: string, evidence: string): Promise<KinglexFilingSnapshot> {
  if (!evidence.trim()) throw new Error('必须提供真实表单核验依据');
  return withCaseFilingLock(caseId, async () => {
    const runDir = await requireRunDir(caseId);
    await runChecked(['confirm-final-form', runDir, '--source', 'product_ui', '--evidence', evidence.slice(0, 2000), '--fingerprint', await currentFingerprint(runDir)], '最终表单核验');
    return (await latestFiling(caseId))!;
  });
}

export async function confirmRoute(caseId: string, summary: string, observedApprover?: FilingApprover): Promise<KinglexFilingSnapshot> {
  if (!summary.trim()) throw new Error('必须从真实页面回读审批链摘要');
  return withCaseFilingLock(caseId, async () => {
    const current = await latestFiling(caseId);
    const expected = current?.draft?.approver;
    if (!expected) throw new Error('缺少结构化默认审批人，请重新生成准备单');
    const actual = observedApprover ? {
      name: text(observedApprover.name), role: text(observedApprover.role), empId: text(observedApprover.empId)
    } : null;
    if (!actual?.empId || actual.name !== expected.name || actual.role !== expected.role) {
      throw new Error(`必须在真实页面按“${expected.name} + ${expected.role}”唯一选择并回读 empId，不能手输审批链替代`);
    }
    const runDir = await requireRunDir(caseId);
    await runChecked([
      'confirm-route', runDir, '--source', 'product_ui', '--summary', summary.slice(0, 2000),
      '--fingerprint', await currentFingerprint(runDir), '--approver-name', actual.name,
      '--approver-role', actual.role, '--approver-emp-id', actual.empId
    ], '审批链');
    return (await latestFiling(caseId))!;
  });
}

function assertObservedIdentity(current: KinglexFilingSnapshot | null, identity: FilingRunIdentity): asserts current is KinglexFilingSnapshot {
  if (!current || !identity?.fingerprint || !identity.runId || current.fingerprint !== identity.fingerprint || current.runId !== identity.runId) {
    throw new Error('刚观察的 fingerprint/runId 与当前台账不一致，已停止；请重新打开当前真实表单核对');
  }
}

export async function beginStep(caseId: string, step: KinglexFilingStep, identity: FilingRunIdentity): Promise<KinglexFilingSnapshot> {
  if (step === 'verify') throw new Error('独立回查不需要开始写入');
  return withCaseFilingLock(caseId, async () => {
    assertObservedIdentity(await latestFiling(caseId), identity);
    const runDir = await requireRunDir(caseId);
    await runChecked(['begin', runDir, '--step', step, '--fingerprint', identity.fingerprint, '--run-id', identity.runId], '开始步骤');
    return (await latestFiling(caseId))!;
  });
}

export async function reconcileAbsent(caseId: string, evidence: string): Promise<KinglexFilingSnapshot> {
  if (!evidence.trim()) throw new Error('必须提供线上明确未执行的证明');
  return withCaseFilingLock(caseId, async () => {
    const runDir = await requireRunDir(caseId);
    const fingerprint = await currentFingerprint(runDir);
    await runChecked(['reconcile-absent', runDir, '--source', 'product_ui', '--evidence', evidence.trim().slice(0, 500), '--fingerprint', fingerprint], '未执行回查');
    return (await latestFiling(caseId))!;
  });
}

/** 工作台一次调用：begin → 官方同源 API 线上动作 → 自动 record；失败保留未决状态。 */
export async function executeFilingStep(
  caseId: string,
  step: Exclude<KinglexFilingStep, 'verify'>,
  identity: FilingRunIdentity
): Promise<KinglexFilingSnapshot> {
  const current = await latestFiling(caseId);
  assertObservedIdentity(current, identity);
  if (current.status !== 'authorized' || current.inFlight || current.nextStep !== step) {
    throw new Error('当前进度不允许自动执行该线上动作；请先核对准备单或回查未决步骤');
  }
  if (step === 'submit_case' && (!current.finalFormChecked || current.route?.status !== 'confirmed')) {
    throw new Error('申请立案前必须完成真实最终表单与审批链回读确认');
  }
  const marker = String(current.draft?.testNote || current.preparation?.notes || '').trim();
  if (!marker) throw new Error('准备单缺少本次测试或办理标记，无法独立回查回执');
  const projectId = current.ids.project || '';
  await beginStep(caseId, step, identity);
  const outcome = await executeOfficialFilingApi({ caseId, step, marker, projectId });
  if (!outcome.ok || !outcome.id) {
    throw new Error('线上动作未取得回执，已保留未决状态；请先独立回查，不要重复提交');
  }
  return recordStep({
    caseId, step, id: outcome.id, status: outcome.status,
    relatedId: step === 'save_case' ? outcome.id : projectId,
    evidence: outcome.evidence, fingerprint: identity.fingerprint, runId: identity.runId
  });
}

export async function recordStep(request: ObservedKinglexRecordRequest): Promise<KinglexFilingSnapshot> {
  if (!request.id.trim() || !request.evidence?.trim()) throw new Error('必须填写线上真实编号与回执/核对依据');
  if (request.step === 'save_case' && request.status !== 'saved') throw new Error('保存项目状态应为 saved');
  if (request.step !== 'save_case' && !WORKFLOW_STATUSES.has(request.status as KinglexWorkflowStatus)) throw new Error('请选择金助理显示的明确流程状态');
  return withCaseFilingLock(request.caseId, async () => {
    const current = await latestFiling(request.caseId);
    assertObservedIdentity(current, request);
    const recordId = request.id.trim();
    const relatedId = request.step === 'save_case' ? (request.relatedId || recordId).trim() : (request.relatedId || current.ids.project || '').trim();
    if (request.step === 'save_case' && relatedId !== recordId) throw new Error('save_case 的 relatedId 必须与项目 recordId 完全一致');
    const runDir = await requireRunDir(request.caseId);
    const args = [
      'record', runDir, '--step', request.step, '--source', 'product_ui', '--id', recordId,
      '--status', request.status, '--evidence', request.evidence!.trim().slice(0, 500),
      '--fingerprint', request.fingerprint, '--run-id', request.runId, '--related-id', relatedId
    ];
    await runChecked(args, '回执登记');
    return (await latestFiling(request.caseId))!;
  });
}

async function currentFingerprint(runDir: string): Promise<string> {
  return (await readLedgerState(runDir)).fingerprint;
}

async function runChecked(args: string[], action: string): Promise<void> {
  const result = await runChannel(args);
  if (result.code !== 0) throw new Error(`${action}失败：${(result.stderr || result.stdout).slice(0, 400)}`);
}

async function requireRunDir(caseId: string): Promise<string> {
  if (!getCaseRow(caseId)) throw new Error('案件不存在');
  const pointer = currentRunDir(caseId);
  if (!fs.existsSync(pointer)) throw new Error('本案尚无已生成的立案准备单');
  const raw = JSON.parse(await fs.promises.readFile(pointer, 'utf-8')) as { runDir?: string };
  return guardRunDir(raw.runDir || '');
}

function guardRunDir(runDir: string): string {
  const resolved = path.resolve(runDir);
  const root = path.join(kinglexStorageRoot(), 'runs') + path.sep;
  if (!resolved.startsWith(root)) throw new Error('非法的台账目录');
  const realRoot = fs.realpathSync(path.dirname(root));
  if (!fs.realpathSync(resolved).startsWith(realRoot + path.sep)) throw new Error('台账目录不能使用软链接或指向外部目录');
  return resolved;
}
