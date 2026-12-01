import { resolveFilingFee } from '@litigation/shared';
import type {
  CaseBusinessCategory,
  FilingDraft,
  LawyerProfile,
  RetainerGenerateResult
} from '@litigation/shared';

export type IntakePartyType = '' | 'individual' | 'organization';
export type IntakePartyRole = 'client' | 'opponent';

export interface IntakePartyMatch {
  role: IntakePartyRole;
  name: string;
  officialId: string;
  matchEvidence: string;
}

export interface IntakeObservedParties {
  allMatched: boolean;
  clientMatch: 'matched' | '';
  clientReference: string;
  allocationReview?: string;
  sourceOriginator?: string;
  parties: IntakePartyMatch[];
}

export interface IntakeOpenFormFacts {
  message: string;
  disabledFields?: string[];
  routeSummary?: string;
  observedParties?: IntakeObservedParties;
}

export function parseIntakePartyNames(value: string): string[] {
  return value.split(/[、;；\n]/).map((name) => name.trim()).filter(Boolean);
}

export function intakeCaseError(input: {
  caseName: string;
  category: CaseBusinessCategory;
  causeOfAction: string;
  stage: string;
  opponentNames: string;
}): string {
  if (!input.caseName.trim()) return '请填写案件名称';
  if ((input.category === 'civil' || input.category === 'criminal') && !input.causeOfAction.trim()) {
    return input.category === 'criminal' ? '刑事辩护必须先填写罪名' : '民事 / 商事诉讼必须先填写案由';
  }
  if (input.category === 'criminal' && !input.opponentNames.trim()) return '刑事辩护必须先填写犯罪嫌疑人 / 被告人';
  if (input.category !== 'non_litigation' && !input.stage.trim()) return '请填写当前阶段；系统不再默认一审';
  return '';
}

export function intakeDocumentError(input: {
  category: CaseBusinessCategory;
  clientNames: string;
  opponentNames: string;
  causeOfAction: string;
  stage: string;
  partyType: IntakePartyType;
  lawyerCount: number;
  counselStart: string;
  counselEnd: string;
  counselTerm: string;
}): string {
  if (!input.lawyerCount) return '请勾选至少一名承办律师';
  if (!input.clientNames.trim()) return '请填写委托方 / 签约方';
  if (!input.stage.trim()) return '请先在第一步填写当前阶段，不使用默认一审';
  if (input.category === 'civil') {
    if (!input.causeOfAction.trim()) return '民事委托手续必须先填写案由';
    if (!input.partyType) return '请选择民事主体类型，不默认个人或公司';
  }
  if (input.category === 'criminal') {
    if (!input.opponentNames.trim()) return '刑事委托手续必须填写犯罪嫌疑人 / 被告人';
    if (!input.causeOfAction.trim()) return '刑事委托手续必须填写罪名';
  }
  if (input.category === 'retainer' && (!input.counselStart || !input.counselEnd || !input.counselTerm.trim())) {
    return '常年法律顾问必须填写服务起止日期和顾问期限';
  }
  return '';
}

export function intakeFeeError(input: {
  feeMode: 'fixed' | 'risk';
  feeAmount: string;
  upfrontFee: string;
  riskRate: string;
}): string {
  try {
    const fee = resolveFilingFee(input);
    return fee.feeDesc ? '' : input.feeMode === 'risk' ? '半风险收费必须填写前期金额与执行回款比例' : '请填写固定收费金额';
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/** 恢复名册时只接受姓名唯一的精确匹配；没有匹配才使用默认律师。 */
export function resolveSelectedLawyerIds(attorney: string, lawyers: LawyerProfile[]): string[] {
  const ids: string[] = [];
  for (const name of attorney.split(/[、,，;；\n]/).map((item) => item.trim()).filter(Boolean)) {
    const matches = lawyers.filter((lawyer) => lawyer.name === name);
    if (matches.length === 1 && !ids.includes(matches[0].id)) ids.push(matches[0].id);
    if (ids.length === 2) break;
  }
  if (ids.length) return ids;
  return lawyers.filter((lawyer) => lawyer.isDefault).slice(0, 1).map((lawyer) => lawyer.id);
}

export function defaultRetainerTargetDir(caseRoot: string): string {
  const root = caseRoot.trim().replace(/[\\/]+$/, '');
  return root ? `${root}/01_基础信息与代理手续/01_委托合同与授权委托书` : '';
}

/** 点击主按钮即构成对当前显示目录的确认；空值只回落到本案默认目录。 */
export function confirmedSaveTarget(caseRoot: string, displayedTarget: string): string {
  const target = displayedTarget.trim() || defaultRetainerTargetDir(caseRoot);
  if (!target) throw new Error('缺少本案目录，无法确认文书保存位置');
  return target;
}

function joinPath(left: string, right: string): string {
  if (!left) return right;
  if (!right) return left;
  return `${left.replace(/[\\/]+$/, '')}/${right.replace(/^[\\/]+/, '')}`;
}

export function generatedDirectory(caseRoot: string, result: RetainerGenerateResult): string {
  const batch = result.batchDirRelPath.trim();
  if (!batch) return caseRoot;
  return batch.startsWith('/') ? batch : joinPath(caseRoot, batch);
}

export function generatedFilePath(
  caseRoot: string,
  result: RetainerGenerateResult,
  file: RetainerGenerateResult['files'][number]
): string {
  return file.relPath ? joinPath(caseRoot, file.relPath) : joinPath(generatedDirectory(caseRoot, result), file.fileName);
}

/** 固定键顺序由调用方构造；任一文书输入、律师或目录改变都会得到不同指纹。 */
export function generationInputFingerprint(input: unknown): string {
  return JSON.stringify(input);
}

export function currentGenerationResult<T>(
  result: T | null,
  generatedFingerprint: string,
  currentFingerprint: string
): T | null {
  return result && generatedFingerprint && generatedFingerprint === currentFingerprint ? result : null;
}

export function buildConflictEvidence(input: {
  checkedParties: string[];
  resultText?: string;
}, checkedDate: string): string {
  const parties = [...new Set(input.checkedParties.map((name) => name.trim()).filter(Boolean))];
  if (!parties.length || !checkedDate.trim()) return '';
  return [
    `利冲检索对象（实际回读 ${parties.length} 人）：${parties.join('、')}`,
    `核对日期：${checkedDate.trim()}`,
    `实际返回结果：${input.resultText?.trim() || '接口成功，但未提供结果原文'}`
  ].join('\n');
}

export function buildDuplicateEvidence(input: {
  caseName: string;
  total?: number;
  records: Array<{ caseId: string; caseName: string }>;
}, checkedDate: string): string {
  if (!input.caseName.trim() || !checkedDate.trim()) return '';
  const lines = [
    `查重对象：${input.caseName.trim()}`,
    `核对日期：${checkedDate.trim()}`,
    `实际返回记录：${input.records.length} 条；接口报告总数：${input.total ?? input.records.length} 条`
  ];
  if (input.records.length) {
    lines.push(`返回项目：${input.records.map((record) => `${record.caseName}（${record.caseId}）`).join('；')}`);
  }
  lines.push('以上仅为真实返回事实；是否重复由承办律师另行勾选结论。');
  return lines.join('\n');
}

/** 仅真实结果明确写明无另行分配时自动填；合办人员或不确定描述仍留人工核对。 */
export function automaticAllocationReview(value: string | undefined): string {
  const text = value?.trim() || '';
  return /^(?:无|未)(?:另行分配|合办人员|其他合办人员|其他合办)[。；;]?$/.test(text) ? text : '';
}

export function observedPartyDefaults(observed: IntakeObservedParties): {
  clientMatch: '' | 'matched';
  clientReference: string;
  allocationReview: string;
  sourceOriginator?: string;
} {
  return {
    clientMatch: observed.allMatched ? 'matched' : '',
    clientReference: observed.clientReference.trim(),
    allocationReview: automaticAllocationReview(observed.allocationReview),
    sourceOriginator: observed.sourceOriginator === undefined ? undefined : observed.sourceOriginator.trim()
  };
}

/** 同一角色、同一姓名只有一条真实回读时才附带档案 ID，重名不猜。 */
export function attachPartyMatches<T extends { name: string; aliases: string[] }>(
  clients: T[],
  opponents: T[],
  matches: IntakePartyMatch[]
): {
  clients: Array<T & { officialId?: string; matchEvidence?: string }>;
  opponents: Array<T & { officialId?: string; matchEvidence?: string }>;
} {
  const attach = (party: T, role: IntakePartyRole): T & { officialId?: string; matchEvidence?: string } => {
    const found = matches.filter((match) => match.role === role && match.name === party.name);
    if (found.length !== 1) return party;
    return { ...party, officialId: found[0].officialId, matchEvidence: found[0].matchEvidence };
  };
  return { clients: clients.map((party) => attach(party, 'client')), opponents: opponents.map((party) => attach(party, 'opponent')) };
}

type DraftPartyWithMatch = FilingDraft['clients'][number] & { officialId?: unknown; matchEvidence?: unknown };

export function restorePartyMatches(draft: FilingDraft): IntakePartyMatch[] {
  const restore = (parties: DraftPartyWithMatch[], role: IntakePartyRole): IntakePartyMatch[] => parties.flatMap((party) => {
    const officialId = typeof party.officialId === 'string' ? party.officialId : '';
    const matchEvidence = typeof party.matchEvidence === 'string' ? party.matchEvidence : '';
    return officialId || matchEvidence ? [{ role, name: party.name, officialId, matchEvidence }] : [];
  });
  return [...restore(draft.clients as DraftPartyWithMatch[], 'client'), ...restore(draft.opponents as DraftPartyWithMatch[], 'opponent')];
}

export function legalAidEvidenceFromOpenForm(facts: {
  message?: string;
  disabledFields?: string[];
}, forceDisabled = false): string {
  const disabled = forceDisabled || Boolean(facts.disabledFields?.includes('是否法援'));
  const message = facts.message?.trim() || '';
  if (!disabled || !message) return '';
  return `真实表单提示（只读回读）：${message}`;
}

/** 缺表单原文、全部当事人唯一匹配或审批链任一项，都不生成可提交的最终摘要。 */
export function buildFinalFormSummary(facts: IntakeOpenFormFacts): string {
  const observed = facts.observedParties;
  if (!facts.message.trim() || !facts.routeSummary?.trim() || !observed?.allMatched || !observed.clientReference.trim() || !observed.parties.length) return '';
  if (observed.parties.some((party) => !party.name.trim() || !party.officialId.trim() || !party.matchEvidence.trim())) return '';
  return [
    '最终表单真实回读摘要',
    `表单：${facts.message.trim()}`,
    `当事人：全部唯一匹配；${observed.parties.map((party) => `${party.role === 'client' ? '委托方' : '对方'}${party.name}（档案 ${party.officialId}；${party.matchEvidence}）`).join('；')}`,
    `客户档案：${observed.clientReference.trim()}`,
    `审批链：${facts.routeSummary.trim()}`
  ].join('\n');
}
