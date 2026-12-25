export type FilingCaseCategory = 'civil' | 'criminal' | 'retainer' | 'non_litigation';
export type FilingPublicInterestKind = '' | 'non_public' | 'without_subsidy' | 'with_subsidy';
export type FilingProxyPermission = '' | 'general' | 'special';
/** 法援可以是明确是/否；disabled_verified 仅表示已凭真实页面依据确认当前禁用，不表示“非法援”。 */
export type FilingLegalAid = boolean | 'disabled_verified';

export interface FilingParty {
  name: string;
  aliases: string[];
  /** 官方当事人档案逐人唯一匹配后回读的 ID、真实来源与逐人证据；不得按名称猜测。 */
  officialId?: string;
  matchSource?: string;
  matchEvidence?: string;
}

export interface FilingApprover {
  name: string;
  role: string;
  /** 只能来自真实审批人选择后的隐藏字段回读，不允许按姓名猜 ID。 */
  empId: string;
}

export const DEFAULT_FILING_APPROVER: Readonly<FilingApprover> = { name: '叶慧如', role: '风控专员', empId: '' };

export const FILING_PUBLIC_INTEREST_OPTIONS: ReadonlyArray<{ value: Exclude<FilingPublicInterestKind, ''>; label: string; pageValue: '0' | '1' | '2' }> = [
  { value: 'non_public', label: '非公益项目', pageValue: '0' },
  { value: 'without_subsidy', label: '公益项目（无财政补贴）', pageValue: '1' },
  { value: 'with_subsidy', label: '公益项目（有财政补贴）', pageValue: '2' }
];

/** 2026-12-01 在官方新建民事表单实际展开的代理审级多选项。 */
export const FILING_PROXY_TRIAL_OPTIONS = [
  ['1', '一审'], ['2', '二审'], ['9', '重审一审'], ['10', '重审二审'], ['8', '申诉'],
  ['11', '申请抗诉'], ['12', '申请再审'], ['13', '提审'], ['3', '再审一审'], ['4', '再审二审'],
  ['6', '仲裁'], ['28', '撤销仲裁'], ['5', '执行'], ['23', '执行异议'], ['24', '执行异议复议'],
  ['29', '破产'], ['27', '保全'], ['25', '恢复执行'], ['14', '指令再审'], ['19', '调解'], ['21', '特殊程序']
].map(([value, label]) => ({ value, label })) as Array<{ value: string; label: string }>;

export interface FilingFeePlan {
  category: string;
  name: string;
  /** 人民币分；页面不直接透传不精确的浮点金额。 */
  amountCents: number | null;
  expectedDate: string;
  condition: string;
}

export interface FilingDraft {
  applicant: string;
  leadLawyer: string;
  team: string;
  acceptDate: string;
  categoryPath: string[];
  scopeStages: string[];
  businessSupervisor: string;
  sourceOriginator: string;
  allocationReview: string;
  proxyPermission: FilingProxyPermission;
  subjectAmountCents: number | null;
  subjectAmountReason: string;
  feeMode: 'fixed' | 'risk' | 'free' | 'other';
  /** 仅固定收费使用。 */
  feeAmountCents: number | null;
  /** 仅民事固定收费使用：二审阶段律师费（人民币分）；null 表示未填，文书中留空待补。 */
  secondInstanceFeeCents: number | null;
  /** 仅半风险收费使用；旧风险草稿缺值时保留 null，必须补录，不能从费用表述猜回。 */
  upfrontFeeCents: number | null;
  /** 仅风险收费使用，含义为按执行回款的比例。 */
  riskPercent: number | null;
  /** 系统由同一组结构化费用字段生成，不再接受独立手填表述。 */
  feeTerms: string;
  paymentMethod: 'one_time' | 'installments' | '';
  feePlans: FilingFeePlan[];
  planDifferenceReason: string;
  caseFlags: {
    foreign: boolean;
    /** 供既有台账兼容；真实三态以 publicInterestKind 为准。 */
    publicInterest: boolean;
    publicInterestKind: FilingPublicInterestKind;
    legalAid: FilingLegalAid;
    legalAidDisabledEvidence: string;
  };
  approver: FilingApprover;
  clients: FilingParty[];
  opponents: FilingParty[];
  noOpponentReason: string;
  clientMatch: '' | 'matched' | 'created_and_verified';
  clientReference: string;
  conflict: { reviewer: string; evidence: string; checkedAt: string; cleared: boolean };
  duplicate: { outcome: 'unchecked' | 'checked_clear' | 'resume_existing_draft'; evidence: string; existingProjectId: string };
  groupCase: { confirmedNotGroup: boolean; confirmedBy: string; confirmedAt: string };
  formReview: { reviewed: boolean; checkedAt: string };
  testNote: string;
}

export interface FilingOverridesInput {
  applicant: string;
  leadLawyer: string;
  category: FilingCaseCategory;
  caseTitle: string;
  causeOfAction: string;
  stage: string;
  position: 'plaintiff' | 'defendant' | 'third_party' | 'appellant' | 'appellee';
  attorney: string;
  team: string;
  acceptDate: string;
  categoryPath: string;
  scopeStages: string;
  businessSupervisor: string;
  sourceOriginator: string;
  allocationReview: string;
  proxyPermission?: FilingProxyPermission;
  subjectAmount: string;
  subjectAmountReason: string;
  feeMode: FilingDraft['feeMode'];
  feeAmount: string;
  /** 固定收费可选：二审阶段律师费（元）；缺省/空串为不填。 */
  secondInstanceFee?: string;
  upfrontFee: string;
  riskRate: string;
  paymentMethod: FilingDraft['paymentMethod'];
  receivableCondition: string;
  feePlans: FilingFeePlan[];
  planDifferenceReason: string;
  foreign: boolean;
  publicInterest: boolean;
  publicInterestKind?: FilingPublicInterestKind;
  legalAid: FilingLegalAid;
  legalAidDisabledEvidence: string;
  approver?: FilingApprover;
  clients: FilingParty[];
  opponents: FilingParty[];
  noOpponentReason: string;
  clientMatch: FilingDraft['clientMatch'];
  clientReference: string;
  conflictCleared: boolean;
  conflictEvidence: string;
  duplicateOutcome: FilingDraft['duplicate']['outcome'];
  duplicateEvidence: string;
  existingProjectId: string;
  groupConfirmed: boolean;
  formReviewed: boolean;
  reviewer: string;
  localDate: string;
  testNote: string;
}

export class FilingInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FilingInputError';
  }
}

/** 严格按十进制文本换算为分；千分位只能每三位一组，拒绝任意去逗号和超过两位的精度。 */
export function parseMoneyToCents(value: string): number | null {
  const clean = value.trim().replace(/，/g, ',');
  if (!clean) return null;
  const match = clean.match(/^(\d[\d,]*)(?:\.(\d{1,2}))?(万?元|万|元)?$/);
  if (!match) throw new FilingInputError(`金额“${value}”无法完整识别，请使用纯数字、合法千分位、元或万元`);
  const grouped = match[1].includes(',');
  if (grouped ? !/^\d{1,3}(?:,\d{3})+$/.test(match[1]) : !/^\d+$/.test(match[1])) {
    throw new FilingInputError(`金额“${value}”的千分位不合法，应写成如 80,000.00`);
  }
  const integer = BigInt(match[1].replace(/,/g, ''));
  const fraction = BigInt((match[2] || '').padEnd(2, '0'));
  const cents = (integer * 100n + fraction) * (match[3]?.startsWith('万') ? 10000n : 1n);
  if (cents > BigInt(Number.MAX_SAFE_INTEGER)) throw new FilingInputError('金额超出可处理范围');
  return Number(cents);
}

export function formatMoneyCents(cents: number | null): string {
  if (cents === null) return '';
  const remainder = Math.abs(cents % 100);
  const yuan = `${cents < 0 ? '-' : ''}${Math.floor(Math.abs(cents) / 100)}`;
  return remainder ? `${yuan}.${String(remainder).padStart(2, '0')}` : yuan;
}

export function localDateString(date = new Date()): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export function splitList(value: string, pattern: RegExp): string[] {
  return value.split(pattern).map((item) => item.trim()).filter(Boolean);
}

export interface FilingFeeText {
  feeDesc: string;
  upfrontFee: string;
  riskRate: string;
  feeTerms: string;
}

/** 所有费用文字都只从已按分保存的金额和数值比例生成。 */
export function filingFeeText(
  feeMode: FilingDraft['feeMode'],
  feeAmountCents: number | null,
  upfrontFeeCents: number | null,
  riskPercent: number | null
): FilingFeeText {
  if (feeMode === 'fixed' && feeAmountCents !== null) {
    const feeDesc = `${formatMoneyCents(feeAmountCents)}元`;
    return { feeDesc, upfrontFee: '', riskRate: '', feeTerms: `固定收费：${feeDesc}` };
  }
  if (feeMode === 'risk' && upfrontFeeCents !== null && riskPercent !== null) {
    const upfrontFee = `${formatMoneyCents(upfrontFeeCents)}元`;
    const riskRate = `${riskPercent}%`;
    const feeDesc = `前期${upfrontFee}，按执行回款${riskRate}`;
    return { feeDesc, upfrontFee, riskRate, feeTerms: feeDesc };
  }
  if (feeMode === 'free') return { feeDesc: '免费', upfrontFee: '', riskRate: '', feeTerms: '免费' };
  return { feeDesc: '', upfrontFee: '', riskRate: '', feeTerms: '' };
}

export interface ResolveFilingFeeInput {
  feeMode: FilingDraft['feeMode'];
  feeAmount: string;
  upfrontFee: string;
  riskRate: string;
}

export interface ResolvedFilingFee extends FilingFeeText {
  feeAmountCents: number | null;
  upfrontFeeCents: number | null;
  riskPercent: number | null;
}

export function resolveFilingFee(input: ResolveFilingFeeInput): ResolvedFilingFee {
  const feeAmountCents = input.feeMode === 'fixed' ? parseMoneyToCents(input.feeAmount) : null;
  const upfrontFeeCents = input.feeMode === 'risk' ? parseMoneyToCents(input.upfrontFee) : null;
  let riskPercent: number | null = null;
  if (input.feeMode === 'risk' && input.riskRate.trim()) {
    const riskRate = input.riskRate.trim();
    // 只接受完整十进制文本，最多两位小数；Number() 会误收科学计数、十六进制和混合内容。
    if (!/^\d+(?:\.\d{1,2})?[%％]?$/.test(riskRate)) {
      throw new FilingInputError('风险比例应为大于 0 且不超过 100 的十进制数字，最多两位小数，可带百分号');
    }
    riskPercent = Number(riskRate.replace(/[%％]/, ''));
    if (!Number.isFinite(riskPercent) || riskPercent <= 0 || riskPercent > 100) {
      throw new FilingInputError('风险比例应为大于 0 且不超过 100 的数字');
    }
  }
  if (feeAmountCents !== null && feeAmountCents <= 0) throw new FilingInputError('固定收费金额必须大于 0');
  if (upfrontFeeCents !== null && upfrontFeeCents <= 0) throw new FilingInputError('风险前期金额必须大于 0');
  return {
    feeAmountCents, upfrontFeeCents, riskPercent,
    ...filingFeeText(input.feeMode, feeAmountCents, upfrontFeeCents, riskPercent)
  };
}

function normalizedApprover(value: FilingApprover | undefined): FilingApprover {
  const approver = value || DEFAULT_FILING_APPROVER;
  const result = { name: approver.name.trim(), role: approver.role.trim(), empId: approver.empId.trim() };
  if (!result.name || !result.role) throw new FilingInputError('默认审批人必须同时明确姓名和角色');
  return result;
}

function normalizedLegalAid(value: FilingLegalAid, disabledEvidence: string): { value: FilingLegalAid; disabledEvidence: string } {
  if (value !== true && value !== false && value !== 'disabled_verified') {
    throw new FilingInputError('是否法援必须是明确布尔值或 disabled_verified');
  }
  const evidence = disabledEvidence.trim();
  if (value === 'disabled_verified' && !evidence) {
    throw new FilingInputError('法援标记为 disabled_verified 时必须填写真实页面禁用依据');
  }
  // 旧调用仍可用 false + 依据；只有明确传入 disabled_verified 且证据齐全时才产生新三态值。
  return { value, disabledEvidence: value === true ? '' : evidence };
}

export function makeFilingDraft(input: FilingOverridesInput): FilingDraft {
  const subjectAmountCents = parseMoneyToCents(input.subjectAmount);
  if (input.subjectAmount.trim() && subjectAmountCents === null) throw new FilingInputError('标的额不能为空值以外的无效内容');
  const fee = resolveFilingFee(input);
  const secondInstanceRaw = (input.secondInstanceFee ?? '').trim();
  let secondInstanceFeeCents: number | null = null;
  if (input.feeMode === 'fixed' && secondInstanceRaw) {
    try {
      secondInstanceFeeCents = parseMoneyToCents(secondInstanceRaw);
    } catch (error) {
      throw new FilingInputError(`二审阶段律师费格式无效：${error instanceof Error ? error.message : String(error)}`);
    }
    if (secondInstanceFeeCents === null) throw new FilingInputError('二审阶段律师费不能为空值以外的无效内容');
  }
  if (secondInstanceFeeCents !== null && secondInstanceFeeCents <= 0) {
    throw new FilingInputError('二审阶段律师费必须大于 0');
  }
  const legalAid = normalizedLegalAid(input.legalAid, input.legalAidDisabledEvidence);
  const proxyPermission = input.proxyPermission || '';
  if (!['', 'general', 'special'].includes(proxyPermission)) throw new FilingInputError('代理权限不受支持');
  const publicInterestKind = input.publicInterestKind ?? (input.publicInterest ? '' : 'non_public');
  if (!['', 'non_public', 'without_subsidy', 'with_subsidy'].includes(publicInterestKind)) throw new FilingInputError('公益项目类型不受支持');
  const publicInterest = publicInterestKind ? publicInterestKind !== 'non_public' : input.publicInterest;
  return {
    applicant: input.applicant.trim() || input.attorney.trim(),
    leadLawyer: input.leadLawyer.trim() || input.attorney.trim(),
    team: input.team.trim(),
    acceptDate: input.acceptDate,
    categoryPath: splitList(input.categoryPath, input.categoryPath.includes('>') ? /[>＞]/ : /[/／、]/),
    scopeStages: splitList(input.scopeStages || input.stage, /[,，、]/),
    businessSupervisor: input.businessSupervisor.trim(),
    sourceOriginator: input.sourceOriginator.trim(),
    allocationReview: input.allocationReview.trim(),
    proxyPermission,
    subjectAmountCents,
    subjectAmountReason: subjectAmountCents === null ? input.subjectAmountReason.trim() : '',
    feeMode: input.feeMode,
    feeAmountCents: fee.feeAmountCents,
    secondInstanceFeeCents,
    upfrontFeeCents: fee.upfrontFeeCents,
    riskPercent: fee.riskPercent,
    feeTerms: fee.feeTerms,
    paymentMethod: input.feeMode === 'fixed' ? input.paymentMethod : '',
    feePlans: input.feeMode === 'risk' ? [] : input.feePlans.map((plan) => ({
      ...plan,
      // 只有旧一次性单计划允许回填合同总额；分期空白金额必须保持 null，由各层明确阻断。
      amountCents: plan.amountCents ?? (input.paymentMethod === 'one_time' && input.feePlans.length === 1 ? fee.feeAmountCents : null),
      condition: plan.condition
    })),
    planDifferenceReason: input.feeMode === 'risk' ? '' : input.planDifferenceReason.trim(),
    caseFlags: {
      foreign: input.foreign, publicInterest, publicInterestKind,
      legalAid: legalAid.value,
      legalAidDisabledEvidence: legalAid.disabledEvidence
    },
    approver: normalizedApprover(input.approver),
    clients: input.clients,
    opponents: input.opponents,
    noOpponentReason: input.noOpponentReason.trim(),
    clientMatch: input.clientMatch,
    clientReference: input.clientReference.trim(),
    conflict: {
      reviewer: input.conflictCleared ? input.reviewer.trim() : '',
      evidence: input.conflictCleared ? input.conflictEvidence.trim() : '',
      checkedAt: input.conflictCleared ? input.localDate : '',
      cleared: input.conflictCleared
    },
    duplicate: {
      outcome: input.duplicateOutcome,
      evidence: input.duplicateEvidence.trim(),
      existingProjectId: input.existingProjectId.trim()
    },
    groupCase: {
      confirmedNotGroup: input.groupConfirmed,
      confirmedBy: input.groupConfirmed ? input.reviewer.trim() : '',
      confirmedAt: input.groupConfirmed ? input.localDate : ''
    },
    formReview: { reviewed: input.formReviewed, checkedAt: input.formReviewed ? input.localDate : '' },
    testNote: input.testNote.trim()
  };
}

export function defaultFilingDraft(category: FilingCaseCategory): FilingDraft {
  return makeFilingDraft({
    applicant: '', leadLawyer: '', category, caseTitle: '', causeOfAction: '', stage: '', position: 'plaintiff', attorney: '',
    team: '', acceptDate: '', categoryPath: '', scopeStages: '', businessSupervisor: '', sourceOriginator: '', allocationReview: '',
    proxyPermission: '', subjectAmount: '', subjectAmountReason: '', feeMode: 'fixed', feeAmount: '', upfrontFee: '', riskRate: '', paymentMethod: 'one_time',
    receivableCondition: '', feePlans: [], planDifferenceReason: '', foreign: false, publicInterest: false, publicInterestKind: 'non_public', legalAid: false, legalAidDisabledEvidence: '',
    approver: { ...DEFAULT_FILING_APPROVER }, clients: [], opponents: [], noOpponentReason: '', clientMatch: '', clientReference: '', conflictCleared: false, conflictEvidence: '',
    duplicateOutcome: 'unchecked', duplicateEvidence: '', existingProjectId: '', groupConfirmed: false, formReviewed: false,
    reviewer: '', localDate: '', testNote: ''
  });
}
