export type FilingCaseCategory = 'civil' | 'criminal' | 'retainer' | 'non_litigation';

export interface FilingParty {
  name: string;
  aliases: string[];
}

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
  subjectAmountCents: number | null;
  subjectAmountReason: string;
  feeMode: 'fixed' | 'risk' | 'free' | 'other';
  feeAmountCents: number | null;
  riskPercent: number | null;
  feeTerms: string;
  paymentMethod: 'one_time' | 'installments' | '';
  feePlans: FilingFeePlan[];
  planDifferenceReason: string;
  caseFlags: { foreign: boolean; publicInterest: boolean; legalAid: boolean; legalAidDisabledEvidence: string };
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
  subjectAmount: string;
  subjectAmountReason: string;
  feeMode: FilingDraft['feeMode'];
  feeAmount: string;
  upfrontFee: string;
  riskRate: string;
  paymentMethod: FilingDraft['paymentMethod'];
  receivableCondition: string;
  feePlans: FilingFeePlan[];
  planDifferenceReason: string;
  foreign: boolean;
  publicInterest: boolean;
  legalAid: boolean;
  legalAidDisabledEvidence: string;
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

/** 严格按十进制文本换算为分，拒绝千分位歧义和超过两位的精度。 */
export function parseMoneyToCents(value: string): number | null {
  const clean = value.replace(/[\s,，]/g, '').trim();
  if (!clean) return null;
  const match = clean.match(/^(\d+)(?:\.(\d{1,2}))?(万?元|万|元)?$/);
  if (!match) throw new FilingInputError(`金额“${value}”无法完整识别，请使用纯数字、元或万元`);
  const integer = BigInt(match[1]);
  const fraction = BigInt((match[2] || '').padEnd(2, '0'));
  const cents = (integer * 100n + fraction) * (match[3]?.startsWith('万') ? 10000n : 1n);
  if (cents > BigInt(Number.MAX_SAFE_INTEGER)) throw new FilingInputError('金额超出可处理范围');
  return Number(cents);
}

export function localDateString(date = new Date()): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export function splitList(value: string, pattern: RegExp): string[] {
  return value.split(pattern).map((item) => item.trim()).filter(Boolean);
}

export function makeFilingDraft(input: FilingOverridesInput): FilingDraft {
  const subjectAmountCents = parseMoneyToCents(input.subjectAmount);
  const feeAmountCents = parseMoneyToCents(input.feeAmount);
  if (input.subjectAmount.trim() && subjectAmountCents === null) throw new FilingInputError('标的额不能为空值以外的无效内容');
  if (input.feeAmount.trim() && feeAmountCents === null) throw new FilingInputError('律师费不能为空值以外的无效内容');
  const riskPercent = input.riskRate.trim() ? Number(input.riskRate.replace('%', '').trim()) : null;
  if (riskPercent !== null && (!Number.isFinite(riskPercent) || riskPercent <= 0 || riskPercent > 100)) {
    throw new FilingInputError('风险比例应为大于 0 且不超过 100 的数字');
  }
  return {
    applicant: input.applicant.trim() || input.attorney.trim(),
    leadLawyer: input.leadLawyer.trim() || input.attorney.trim(),
    team: input.team.trim(),
    acceptDate: input.acceptDate,
    categoryPath: splitList(input.categoryPath, /[/／、]/),
    scopeStages: splitList(input.scopeStages || input.stage, /[,，、]/),
    businessSupervisor: input.businessSupervisor.trim(),
    sourceOriginator: input.sourceOriginator.trim(),
    allocationReview: input.allocationReview.trim(),
    subjectAmountCents,
    subjectAmountReason: subjectAmountCents === null ? input.subjectAmountReason.trim() : '',
    feeMode: input.feeMode,
    feeAmountCents,
    riskPercent,
    feeTerms: input.feeMode === 'risk' ? `前期${input.upfrontFee.trim()}，回款${input.riskRate.trim()}` : '',
    paymentMethod: input.feeMode === 'fixed' ? input.paymentMethod : '',
    feePlans: input.feePlans.map((plan) => ({ ...plan, amountCents: plan.amountCents ?? parseMoneyToCents(input.feeAmount) })),
    planDifferenceReason: input.planDifferenceReason.trim(),
    caseFlags: { foreign: input.foreign, publicInterest: input.publicInterest, legalAid: input.legalAid, legalAidDisabledEvidence: input.legalAid ? '' : input.legalAidDisabledEvidence.trim() },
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
    subjectAmount: '', subjectAmountReason: '', feeMode: 'fixed', feeAmount: '', upfrontFee: '', riskRate: '', paymentMethod: 'one_time',
    receivableCondition: '', feePlans: [], planDifferenceReason: '', foreign: false, publicInterest: false, legalAid: false, legalAidDisabledEvidence: '',
    clients: [], opponents: [], noOpponentReason: '', clientMatch: '', clientReference: '', conflictCleared: false, conflictEvidence: '',
    duplicateOutcome: 'unchecked', duplicateEvidence: '', existingProjectId: '', groupConfirmed: false, formReviewed: false,
    reviewer: '', localDate: '', testNote: ''
  });
}
