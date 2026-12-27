import { parseCaseNumber, type RetainerPartyFact } from '@litigation/shared';

/**
 * R-10：委托手续「当事人明细」的表单草稿与校验。
 *
 * 一条草稿 = 一位当事人；提交前必须逐人转成 RetainerPartyFact，
 * 禁止用分隔符把多人并成一条，也禁止用默认值补齐证件或法定代表人。
 * 全部草稿为空时不提交 parties，调用方继续走旧的 plaintiff/defendant 字段（向后兼容）。
 */

/** 空字符串表示尚未选择主体类型；只有明确选择后才允许提交。 */
export type RetainerPartyKind = '' | 'individual' | 'organization';

export interface RetainerPartyDraft {
  /** 仅用于 React key 与增删行，不进入请求。 */
  id: string;
  partyType: RetainerPartyKind;
  name: string;
  /** 自然人证件号码（身份证等） */
  idNo: string;
  /** 组织统一社会信用代码 */
  creditCode: string;
  /** 组织法定代表人姓名 */
  legalRep: string;
  /** 组织法定代表人职务 */
  legalRepPosition: string;
  /** 与委托人关系（如 本人 / 父子 / 同一事故受害人） */
  relationship: string;
}

export interface RetainerPartiesBuildResult {
  /** 校验通过后的逐人事实；未填任何明细或存在错误时为空数组。 */
  parties: RetainerPartyFact[];
  /** 逐条可读的中文错误；非空时调用方必须阻断提交。 */
  errors: string[];
  /** 逐人姓名（与 parties 顺序一致），用于回填委托方名单。 */
  names: string[];
}

/** 与服务端 retainerService 的上限保持一致，避免前端超限后才被拒绝。 */
export const RETAINER_PARTY_LIMIT = 10;
/** 与服务端一致：当事人姓名中出现分隔符即视为把多人并成一条。 */
export const PARTY_NAME_SEPARATORS = /[、，,；;/／\\|\r\n]/;
/** 证件、信用代码、法定代表人与关系等可选事实的服务端长度上限。 */
export const RETAINER_PARTY_FACT_LIMIT = 60;

const FACT_LABELS: Record<'idNo' | 'creditCode' | 'legalRep' | 'legalRepPosition' | 'relationship', string> = {
  idNo: '身份证号',
  creditCode: '统一社会信用代码',
  legalRep: '法定代表人',
  legalRepPosition: '法定代表人职务',
  relationship: '与委托人关系'
};

export function createPartyDraft(id: string, patch: Partial<Omit<RetainerPartyDraft, 'id'>> = {}): RetainerPartyDraft {
  return {
    id,
    partyType: patch.partyType ?? '',
    name: patch.name ?? '',
    idNo: patch.idNo ?? '',
    creditCode: patch.creditCode ?? '',
    legalRep: patch.legalRep ?? '',
    legalRepPosition: patch.legalRepPosition ?? '',
    relationship: patch.relationship ?? ''
  };
}

/** 整行皆为空白时不算一位当事人；只有类型而没姓名仍要报错，不能静默丢弃。 */
export function isBlankPartyDraft(draft: RetainerPartyDraft): boolean {
  return !draft.partyType
    && ![draft.name, draft.idNo, draft.creditCode, draft.legalRep, draft.legalRepPosition, draft.relationship]
      .some((value) => value.trim());
}

export function filledPartyDrafts(drafts: RetainerPartyDraft[]): RetainerPartyDraft[] {
  return drafts.filter((draft) => !isBlankPartyDraft(draft));
}

/**
 * 逐人校验：返回全部问题而不是只报第一条，便于界面逐条显示。
 * 没有填写任何明细时返回空数组（保持旧行为）。
 */
export function validateRetainerPartyDrafts(drafts: RetainerPartyDraft[]): string[] {
  const filled = filledPartyDrafts(drafts);
  if (!filled.length) return [];
  const errors: string[] = [];
  if (filled.length > RETAINER_PARTY_LIMIT) {
    errors.push(`当事人明细最多 ${RETAINER_PARTY_LIMIT} 位，当前 ${filled.length} 位；请拆分案件或核对后重填`);
    return errors;
  }
  const seen = new Map<string, number>();
  filled.forEach((draft, index) => {
    const position = index + 1;
    const name = draft.name.trim();
    if (!name) {
      errors.push(`第 ${position} 位当事人缺少姓名/名称；若该行不适用请删除，系统不会自动丢弃已填内容`);
    } else if (PARTY_NAME_SEPARATORS.test(draft.name)) {
      errors.push(`第 ${position} 位当事人姓名“${name}”包含分隔符（顿号、逗号、分号等）；请逐人各建一行，不要把多人写成一条`);
    } else if (name.length > RETAINER_PARTY_FACT_LIMIT) {
      errors.push(`第 ${position} 位当事人姓名超过 ${RETAINER_PARTY_FACT_LIMIT} 个字符，请核对是否误把多人或说明写进姓名`);
    }
    if (name && !PARTY_NAME_SEPARATORS.test(draft.name)) {
      const previous = seen.get(name);
      if (previous !== undefined) {
        errors.push(`当事人姓名重复：第 ${previous} 位与第 ${position} 位均为“${name}”；请合并或改用可区分的完整名称`);
      } else {
        seen.set(name, position);
      }
    }
    if (!draft.partyType) {
      errors.push(`第 ${position} 位当事人${name ? `“${name}”` : ''}未选择主体类型（个人/组织），系统不默认主体类型`);
    } else if (draft.partyType === 'organization') {
      if (!draft.creditCode.trim()) {
        errors.push(`组织当事人“${name || `第 ${position} 位`}”缺少统一社会信用代码；请补填后再生成，文书不会编造`);
      }
      if (!draft.legalRep.trim()) {
        errors.push(`组织当事人“${name || `第 ${position} 位`}”缺少法定代表人姓名；请补填后再生成，文书不会编造`);
      }
    }
    const facts: Array<[keyof typeof FACT_LABELS, string]> = [
      ['idNo', draft.idNo], ['creditCode', draft.creditCode], ['legalRep', draft.legalRep],
      ['legalRepPosition', draft.legalRepPosition], ['relationship', draft.relationship]
    ];
    for (const [key, raw] of facts) {
      const value = raw.trim();
      if (!value) continue;
      if (value.length > RETAINER_PARTY_FACT_LIMIT) {
        errors.push(`第 ${position} 位当事人“${name || `第 ${position} 位`}”的${FACT_LABELS[key]}超过 ${RETAINER_PARTY_FACT_LIMIT} 个字符，请核对后重填`);
      }
      if ((key === 'idNo' || key === 'creditCode') && /\s/.test(value)) {
        errors.push(`第 ${position} 位当事人“${name || `第 ${position} 位`}”的${FACT_LABELS[key]}包含空格或换行，请核对后重填`);
      }
    }
  });
  return errors;
}

function optionalFact(value: string): string | undefined {
  const text = value.trim();
  return text ? text : undefined;
}

/**
 * 生成 parties[]：校验失败时返回空数组 + errors，调用方不得继续提交；
 * 未填明细时 parties 为空数组，调用方继续使用旧的 plaintiff/defendant。
 */
export function buildRetainerParties(drafts: RetainerPartyDraft[]): RetainerPartiesBuildResult {
  const errors = validateRetainerPartyDrafts(drafts);
  if (errors.length) return { parties: [], errors, names: [] };
  const parties = filledPartyDrafts(drafts).map((draft): RetainerPartyFact => ({
    name: draft.name.trim(),
    partyType: draft.partyType === 'organization' ? 'organization' : 'individual',
    idNo: optionalFact(draft.idNo),
    creditCode: optionalFact(draft.creditCode),
    legalRep: optionalFact(draft.legalRep),
    legalRepPosition: optionalFact(draft.legalRepPosition),
    relationship: optionalFact(draft.relationship)
  }));
  return { parties, errors: [], names: parties.map((party) => party.name) };
}

/** 已填明细里的姓名（去空白、跳过空姓名），用于同步委托方名单。 */
export function partyDraftNames(drafts: RetainerPartyDraft[]): string[] {
  return filledPartyDrafts(drafts).map((draft) => draft.name.trim()).filter(Boolean);
}

/** 按既有委托方名单预填逐人明细；主体类型留空，必须由律师逐人明确选择。 */
export function partyDraftsFromNames(names: string[], nextId: (index: number) => string): RetainerPartyDraft[] {
  return names.map((name, index) => createPartyDraft(nextId(index), { name: name.trim() }));
}

/** 民事委托含组织当事人时服务端按组织分支渲染，partyType 必须与逐人事实一致。 */
export function retainerPartyType(parties: RetainerPartyFact[]): 'individual' | 'organization' {
  return parties.some((party) => party.partyType === 'organization') ? 'organization' : 'individual';
}

/** 服务端要求显式 plaintiff 与逐人姓名按顿号合并后完全一致，否则拒绝生成。 */
export function retainerPartyPlaintiff(parties: RetainerPartyFact[]): string {
  return parties.map((party) => party.name).join('、');
}

/** 委托方输入框与明细不一致时给明确提示，不静默改名或丢名。 */
export function partyNamesMismatchError(declaredNames: string[], partyNames: string[]): string {
  if (!partyNames.length) return '';
  const same = declaredNames.length === partyNames.length
    && declaredNames.every((name, index) => name === partyNames[index]);
  if (same) return '';
  return `委托方名单与当事人明细不一致：委托方=${declaredNames.join('、') || '空'}；明细=${partyNames.join('、')}；请先统一（可点击“同步委托方名单”）再生成`;
}

/** 生成请求里由当事人明细决定的字段；component 与单测共用同一个组装函数。 */
export interface RetainerPartyComposeInput {
  caseType: 'civil' | 'criminal' | 'legal_counsel';
  drafts: RetainerPartyDraft[];
  /** 委托方输入框解析出的姓名（保持顺序）。 */
  declaredClientNames: string[];
  /** 声明的主体类型；有明细时以明细判定的结果为准。 */
  declaredPartyType: RetainerPartyKind;
  /** 案件真实案号；空值不提交。 */
  caseNumber: string;
  legacyClientIdNo?: string;
  legacyClientRelationship?: string;
}

export interface RetainerPartyComposeResult {
  /** 阻断提交的问题（含明细校验与名单不一致）。 */
  errors: string[];
  /** 民事有明细时为逐人姓名按顿号合并的委托方文本；空串表示沿用旧输入。 */
  plaintiff: string;
  partyType?: 'individual' | 'organization';
  parties?: RetainerPartyFact[];
  caseNo?: string;
  clientIdNo?: string;
  clientRelationship?: string;
}

/**
 * 只有真正像案号的值才显式提交；占位或明显不是案号的值不传，
 * 让服务端按旧规则回退到案件资料并在文书中留空占位，避免旧案件被新校验挡住。
 */
export function usableCaseNo(value: string): string {
  const text = value.trim();
  if (!text || text.includes('______') || ['待填', '待补充', '待核实', '无'].includes(text)) return '';
  if (text.length > 80 || /[\r\n\0]/.test(text)) return '';
  const parsed = parseCaseNumber(text);
  // 和服务端 retainerCaseNoIssue 一样按整栏核对。规范化仅用于比较，提交仍保留原文。
  const whole = parsed.raw.replace(/^\(?(\d{4})\)?/, '$1').replace(/号$/, '');
  if (!parsed.year || !parsed.courtCode || !parsed.caseType || !parsed.serial ||
      whole !== parsed.year + parsed.courtCode + parsed.caseType + parsed.serial ||
      /待填|待补|待核|待确认|待定|未填|另案|本案|原审|案号/.test(whole)) return '';
  return text;
}

/**
 * 组装生成请求的 caseNo / parties / plaintiff / partyType：
 * - 民事：有明细才提交 parties，且 plaintiff 必须等于逐人姓名合并；无明细回退旧字段。
 * - 刑事：服务端不接受 parties，明细只补位证件号与关系。
 * - 常年顾问：不提交 caseNo / parties，继续走旧字段。
 */
export function composeRetainerPartyFields(input: RetainerPartyComposeInput): RetainerPartyComposeResult {
  const active = input.caseType === 'civil' || input.caseType === 'criminal';
  const build = buildRetainerParties(active ? input.drafts : []);
  const result: RetainerPartyComposeResult = { errors: [...build.errors], plaintiff: '' };
  const caseNo = usableCaseNo(input.caseNumber);
  if (input.caseType !== 'legal_counsel' && caseNo) result.caseNo = caseNo;
  if (input.caseType === 'criminal') {
    result.clientIdNo = optionalFact(input.legacyClientIdNo ?? '');
    result.clientRelationship = optionalFact(input.legacyClientRelationship ?? '');
    if (build.parties.length && (!result.clientIdNo || !result.clientRelationship)) {
      const fallback = criminalClientFieldsFromParties(build.parties, input.declaredClientNames);
      if (!fallback) {
        result.errors.push('请核对刑事签约方与当事人明细。仅能从唯一同名的自然人明细补填证件号和关系，也可直接填写这两项。');
      } else {
        result.clientIdNo ??= fallback.clientIdNo;
        result.clientRelationship ??= fallback.clientRelationship;
      }
    }
    return result;
  }
  if (input.caseType !== 'civil') return result;
  if (build.parties.length) {
    const mismatch = partyNamesMismatchError(input.declaredClientNames, build.names);
    if (mismatch) result.errors.push(mismatch);
    result.parties = build.parties;
    result.plaintiff = retainerPartyPlaintiff(build.parties);
    result.partyType = retainerPartyType(build.parties);
  } else if (input.declaredPartyType) {
    result.partyType = input.declaredPartyType;
  }
  return result;
}

/**
 * 刑事委托服务端只收单一委托方字段、不接受 parties，
 * 因此明细里的证件号与关系只在旧字段留空时补位，界面上同步展示补位结果。
 */
export function criminalClientFieldsFromParties(parties: RetainerPartyFact[], clientNames: string[]): {
  clientIdNo?: string;
  clientRelationship?: string;
} | undefined {
  if (clientNames.length !== 1) return;
  const matches = parties.filter((party) => party.partyType === 'individual' && party.name === clientNames[0].trim());
  if (matches.length !== 1) return;
  return { clientIdNo: matches[0].idNo, clientRelationship: matches[0].relationship };
}
