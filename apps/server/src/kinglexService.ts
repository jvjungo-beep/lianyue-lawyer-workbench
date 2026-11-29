import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { KinglexGateItem, KinglexPrepareRequest, KinglexPrepareResult, KinglexRecordRequest } from '@litigation/shared';
import { runtimeConfig } from './config.js';
import { getCaseRow } from './db.js';
import { listLawyers } from './lawyerService.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CHANNEL_SCRIPT = path.join(__dirname, '..', 'vendor', 'kinglex', 'application_channel.py');
const TEMPLATE_PATH = path.join(__dirname, '..', 'vendor', 'kinglex', 'case-filing.template.json');

export const KINGLEX_BASE_URL = process.env.KINGLEX_BASE_URL || 'https://www.kinglex.cn';
export const LAW_FIRM_NAME = '广东连越（深圳）律师事务所';

const CASE_TYPE_LABELS: Record<string, string> = {
  civil: '民事',
  criminal: '刑事',
  retainer: '法律顾问',
  non_litigation: '非诉',
  administrative: '行政',
  arbitration: '仲裁'
};

const POSITION_LABELS: Record<string, string> = {
  plaintiff: '原告',
  defendant: '被告',
  third_party: '第三人'
};

function runChannel(args: string[], timeoutMs = 30000): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile('python3', [CHANNEL_SCRIPT, ...args], { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
      const exitCode = err && typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : null;
      if (err && exitCode === null) {
        reject(new Error(`台账脚本执行失败：${err.message}`));
        return;
      }
      resolve({ code: exitCode ?? 0, stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

interface LedgerState {
  status: string;
  fingerprint: string;
  issues: string[];
  next_step: string;
  in_flight: { step?: string } | null;
  workflow_status: unknown;
  final_form_checked: boolean;
  route?: { status?: string; summary?: string; source?: string };
  notice: string;
}

async function readLedgerState(runDir: string): Promise<LedgerState> {
  const statePath = path.join(runDir, 'state.json');
  const raw = await fs.promises.readFile(statePath, 'utf-8');
  return JSON.parse(raw) as LedgerState;
}

/** 金助理立案准备单：从案件画像 + 律师勾选自动映射，显式 overrides 优先 */
export function buildPreparation(caseId: string, request: KinglexPrepareRequest): Record<string, unknown> {
  const row = getCaseRow(caseId);
  if (!row) throw new Error('案件不存在');
  const profile = row.profile;
  const template = JSON.parse(fs.readFileSync(TEMPLATE_PATH, 'utf-8')) as Record<string, unknown>;
  const lawyers = listLawyers();
  const leadLawyer = lawyers.find((l) => l.isDefault) || lawyers[0];

  const businessCategory = profile.businessCategory || 'civil';
  const caseTypeLabel = CASE_TYPE_LABELS[businessCategory] || '民事';
  const engagementBasis =
    businessCategory === 'criminal' ? '刑事辩护委托合同'
      : businessCategory === 'retainer' ? '常年法律顾问服务合同'
        : '委托代理合同';

  const preparation: Record<string, unknown> = {
    ...template,
    kind: 'case_filing',
    organization: LAW_FIRM_NAME,
    applicant: profile.attorney || '',
    case_title: profile.caseName || '',
    case_type: caseTypeLabel,
    matter: profile.causeOfAction || '',
    clients: (profile.ourParties || []).map((p) => ({ name: p.name, match_status: 'unresolved', reference: '' })),
    opponents: (profile.opponentParties || []).map((p) => ({ name: p.name, match_status: 'unresolved', reference: '' })),
    stage: profile.stage || '',
    position: POSITION_LABELS[profile.ourPosition] || '',
    accept_date: '',
    engagement_basis: engagementBasis,
    team: '',
    lead_lawyer: leadLawyer?.name || profile.attorney || '',
    other_roles: {},
    allocation: [],
    fee: {
      mode: '',
      amount: null,
      risk_percent: null,
      unit: '',
      terms: '',
      payment_method: '',
      receivables: [],
      plan_difference_reason: ''
    },
    subject_amount: null,
    subject_amount_reason: '',
    case_source: '',
    conflict: { status: 'unresolved', checked_parties: [], reviewer: '', evidence: '', checked_at: '' },
    duplicate: { status: 'unresolved', evidence: '', existing_project_id: '' },
    approval_route: { status: 'unresolved', summary: '', source: '' },
    notes: '',
    group_case: { status: 'unresolved', confirmed_by: '', confirmed_at: '', basis: '' },
    form_review: { status: 'unresolved', source: '', checked_at: '', items: [] },
    category_path: [],
    scope_stages: profile.stage ? [profile.stage] : [],
    case_flags: { foreign: null, public_interest: null, legal_aid: null, legal_aid_disabled_evidence: '' },
    ...(request.overrides || {})
  };
  return preparation;
}

function gatesFromLedger(state: LedgerState, preparation: Record<string, unknown>): KinglexGateItem[] {
  const gates: KinglexGateItem[] = state.issues.map((issue, index) => ({
    id: `issue_${index}`,
    label: issue,
    status: 'pending' as const
  }));
  const group = preparation.group_case as { status?: string } | undefined;
  if (group?.status === 'confirmed') {
    const target = gates.find((g) => g.label.includes('群体性'));
    if (target) target.status = 'confirmed';
  }
  return gates;
}

export async function prepareFiling(request: KinglexPrepareRequest): Promise<KinglexPrepareResult> {
  const caseRow = getCaseRow(request.caseId);
  if (!caseRow) throw new Error('案件不存在');
  const preparation = buildPreparation(request.caseId, request);
  const runsRoot = path.join(runtimeConfig.caseStorageRoot, '.kinglex-runs', request.caseId);
  await fs.promises.mkdir(runsRoot, { recursive: true });
  const runDir = path.join(runsRoot, `run_${new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)}`);
  await fs.promises.mkdir(runDir, { recursive: true });
  const inputPath = path.join(runDir, 'application.json');
  await fs.promises.writeFile(inputPath, JSON.stringify(preparation, null, 2), 'utf-8');
  const result = await runChannel(['prepare', inputPath, runDir]);
  if (result.code !== 0 && !fs.existsSync(path.join(runDir, 'state.json'))) {
    return { ok: false, gates: [], message: `准备单预检失败：${result.stderr || result.stdout}`.slice(0, 800) };
  }
  const state = await readLedgerState(runDir);
  return {
    ok: true,
    runDir,
    fingerprint: state.fingerprint,
    preparation,
    gates: gatesFromLedger(state, preparation)
  };
}

export async function filingStatus(runDir: string): Promise<LedgerState> {
  const resolved = path.resolve(runDir);
  const runsRoot = path.resolve(path.join(runtimeConfig.caseStorageRoot, '.kinglex-runs'));
  if (!resolved.startsWith(runsRoot + path.sep)) throw new Error('非法的台账目录');
  const result = await runChannel(['status', resolved]);
  if (result.stdout.trim()) {
    try { return JSON.parse(result.stdout) as LedgerState; } catch { /* fallthrough */ }
  }
  return readLedgerState(resolved);
}

export async function approveFiling(runDir: string, fingerprint: string): Promise<LedgerState> {
  const resolved = guardRunDir(runDir);
  const result = await runChannel(['approve', resolved, '--fingerprint', fingerprint]);
  if (result.code !== 0) throw new Error(`批准失败：${(result.stderr || result.stdout || '').slice(0, 400)}`);
  return readLedgerState(resolved);
}

export async function confirmFinalForm(runDir: string, fingerprint: string, evidence: string): Promise<LedgerState> {
  const resolved = guardRunDir(runDir);
  if (!evidence?.trim()) throw new Error('必须提供真实表单核验依据');
  const result = await runChannel(['confirm-final-form', resolved, '--source', 'product_ui', '--evidence', evidence.slice(0, 500), '--fingerprint', fingerprint]);
  if (result.code !== 0) throw new Error(`登记最终表单核验失败：${(result.stderr || result.stdout || '').slice(0, 400)}`);
  return readLedgerState(resolved);
}

export async function confirmRoute(runDir: string, fingerprint: string, summary: string): Promise<LedgerState> {
  const resolved = guardRunDir(runDir);
  if (!summary?.trim()) throw new Error('必须提供真实审批链摘要');
  const result = await runChannel(['confirm-route', resolved, '--source', 'product_ui', '--summary', summary.slice(0, 500), '--fingerprint', fingerprint]);
  if (result.code !== 0) throw new Error(`登记审批链失败：${(result.stderr || result.stdout || '').slice(0, 400)}`);
  return readLedgerState(resolved);
}

export async function beginStep(runDir: string, step: string): Promise<LedgerState> {
  const resolved = guardRunDir(runDir);
  const result = await runChannel(['begin', resolved, '--step', step]);
  if (result.code !== 0) throw new Error(`登记 begin(${step}) 失败：${(result.stderr || result.stdout || '').slice(0, 400)}`);
  return readLedgerState(resolved);
}

export async function recordStep(request: KinglexRecordRequest): Promise<LedgerState> {
  const resolved = guardRunDir(request.runDir);
  const args = [
    'record', resolved,
    '--step', request.step,
    '--source', request.source || 'product_ui',
    '--id', request.id,
    '--status', request.status
  ];
  if (request.relatedId) args.push('--related-id', request.relatedId);
  if (request.version) args.push('--version', request.version);
  if (request.evidence) args.push('--evidence', request.evidence.slice(0, 500));
  const result = await runChannel(args);
  if (result.code !== 0) throw new Error(`登记回执失败：${(result.stderr || result.stdout || '').slice(0, 400)}`);
  return readLedgerState(resolved);
}

function guardRunDir(runDir: string): string {
  const resolved = path.resolve(runDir);
  const runsRoot = path.resolve(path.join(runtimeConfig.caseStorageRoot, '.kinglex-runs'));
  if (!resolved.startsWith(runsRoot + path.sep)) throw new Error('非法的台账目录');
  return resolved;
}
