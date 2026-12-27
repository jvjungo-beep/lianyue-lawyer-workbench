import { DRAFTING_PARTY_ROLES, DRAFTING_PARTY_ROLE_PATTERN, draftingRoleText, draftingWholePartyRole } from '@litigation/shared';
import type { DraftingSourceMeta } from './sourceExcerpt';
import { caseValueConflict, caseWord } from './templateCaseScope';

export type Source = { name: string; text: string; docId?: string; meta?: DraftingSourceMeta };
export type Hit = { index: number; value: string; quote: string; location: string; source: number };
export const TEMPLATE_PARTY_ROLES = DRAFTING_PARTY_ROLES;
const casePrefix = '(?:' + caseWord + '|[（(]\\s*' + caseWord + '\\s*[）)])\\s*';
const caseNote = new RegExp('[（(]' + caseWord + '[）)]', 'g');
const numeral = '[一二三四五六七八九十百零〇0-9０-９]{1,6}';
const numberNote = '[（(]\\s*' + numeral + '\\s*[）)]';
const identityKind = '(?:自然人|法人|非法人组织|男|女)';
const identityNote = '[（(]\\s*' + identityKind + '(?:\\s*[,，、]\\s*' + identityKind + ')*\\s*[）)]';
// 可移动到连接词任一侧的人员标注。保留其他括注，防止跨过代理人或说明文字。
const partyNote = '(?:(?:' + identityNote + '|' + numberNote + ')\\s*)*';
const rolePrefix = '(?:(?:' + numberNote + '|' + numeral + '[、.．]|第' + numeral + '名?|另一名?|共同)\\s*)?';
const roleNumber = '(?:第?' + numeral + '\\s*)?';
const nameLabels = '姓名|名称|姓名或名称|姓名或者名称|单位名称|主体全称|主体名称';
const nameLabel = new RegExp('^(?:' + nameLabels + ')$');
const labelPrefix = '(?:(' + nameLabels + ')\\s*[：:]\\s*)?';
// 序号是角色的边界。角色后的标注和姓名栏名是格式，不应让“被申请人姓名”丢失角色。
const roleHead = '(?:' + rolePrefix + casePrefix + ')?' + rolePrefix
  + '(' + DRAFTING_PARTY_ROLE_PATTERN + ')\\s*' + roleNumber + partyNote
  + '(?:(' + nameLabels + ')\\s*[：:]\\s*|[：:]\\s*' + partyNote + labelPrefix + ')';
const leadingRole = new RegExp('^' + roleHead + '【');
const embeddedRole = new RegExp('^' + roleHead);
const adjacentRole = new RegExp(roleHead + '$');
const explicitScope = new RegExp(casePrefix);
const connector = '(?:[、，,]?(?:以及|及|与|和)|[、，,])';
const afterParty = new RegExp('】' + partyNote + '(?:' + connector + partyNote + ')?$');
const parallelName = new RegExp('^' + partyNote + '(?:' + connector + '|[；;／/])' + partyNote + labelPrefix + '$');

// 只检查两个相邻占位之间的连接词和身份短注，代理人、一般说明和独立栏位均会中断。
export function joinsPartyNames(between: string, nextRole: string, label: string) {
  // 明示新角色及案别时重新按该栏判断，不沿用逗号前一人的案件。
  const next = nextRole && adjacentRole.exec(between);
  if (next && explicitScope.test(next[0])) return false;
  const gap = next ? between.slice(0, next.index) : between;
  if (nextRole && /[；;／/]/.test(gap)) return false;
  // 仅两个连续名称栏时，斜线等也不能证明首人是唯一主体。保留两栏供核对。
  const match = parallelName.exec(gap.replace(/\s/g, '').replace(caseNote, ''));
  return !!match && (!match[1] || match[1] === label);
}
export function roleAt(line: string) {
  return draftingRoleText(leadingRole.exec(line)?.[1] ?? '');
}

/** Identify the role label immediately before this placeholder, never a signature/caption role. */
export function roleBefore(line: string, offset: number) {
  const before = line.slice(0, offset);
  // 先匹配完整角色再检查左侧边界，不能在“被”后的软换行处退回匹配另一方。
  const match = adjacentRole.exec(before);
  if (!match) return '';
  const label = match[2] || match[3];
  if (label && line[offset] === '【' && label !== line.slice(offset).match(/^【\s*([^【】]+?)\s*】/)?.[1]) return '';
  const left = before.slice(0, match.index);
  if (left && !/[\s，,。；;、：:（(]$/.test(left) && !afterParty.test(left.replace(/\s/g, ''))) return '';
  return draftingRoleText(match[1]);
}

export function canUseWholePartyLine(line: string) {
  return !!draftingWholePartyRole(line);
}

type Field = { row: number; label: string; role: string; reuseKey: string };
const identityLabels = [
  '性别', '民族', '出生日期', '出生年月日', '身份证号', '身份证号码', '公民身份号码', '证件号码',
  '统一社会信用代码', '住所', '住所地', '住址', '现住址', '地址', '联系地址', '送达地址', '办公地址',
  '经常居住地', '居住地', '现居住地', '现住地', '户籍地', '户口所在地', '家庭住址', '居住地址', '通信地址',
  '注册地址', '通讯地址', '户籍地址', '经营地址', '联系方式', '联系电话', '电话', '法定代表人', '负责人',
];

export function isPartyNameLabel(label: string) {
  return nameLabel.test(label.replace(/\s/g, ''));
}

/** 只认有明确标签的身份信息或同段独立栏位，不按逗号拆人名、单位名。 */
export function nameFieldConflict(fields: Field[], index: number, value: string) {
  const field = fields[index];
  if (!field || (!isPartyNameLabel(field.label) && field.label !== field.role + '姓名') || !/[：:]/.test(value)) return '';
  const role = embeddedRole.exec(value.trimStart());
  if (role) return draftingRoleText(role[1]);
  const labels = new Map(identityLabels.map(label => [label, label]));
  for (const other of fields) {
    if (other !== field && other.row === field.row) labels.set(other.label.replace(/\s/g, ''), other.label);
  }
  // 从每个冒号向前找最长的完整标签。仅匹配时忽略标签内部的空白，保留原文中的词界。
  const longest = Math.max(...Array.from(labels.keys(), label => label.length));
  function matchLabel(text: string, opening?: RegExp) {
    let key = '', matched = '';
    for (let i = text.length - 1; i >= 0 && key.length < longest; i--) {
      if (/\s/.test(text[i])) continue;
      key = text[i] + key;
      if (!labels.has(key)) continue;
      if (opening) {
        if (!opening.test(text.slice(0, i).trimEnd())) continue;
      } else if (i && !/[\s，,。；;、（）()【】\[\]／/｜|]/.test(text[i - 1])) continue;
      matched = labels.get(key)!;
    }
    return matched;
  }
  for (const prefix of value.split(/[：:]/).slice(0, -1)) {
    const text = prefix.trimEnd();
    // 先保留“金额（元）”等完整栏名，再处理“（住所地）：”一类成对包裹的标签。
    const opening = /[）)]$/.test(text) ? /[（(]$/ : /[】\]]$/.test(text) ? /[【\[]$/ : undefined;
    const matched = matchLabel(text) || (opening && matchLabel(text.slice(0, -1), opening));
    if (matched) return matched;
  }
  return '';
}

/** 按实际填入方式记忆。整段身份借用姓名栏的序号，不能作为单栏值复用。 */
export function confirmedFieldKey(
  fields: Field[],
  index: number,
  parties: Record<number, string[]>,
  value: string,
) {
  const { row, reuseKey, label } = fields[index];
  if (parties[row] || !reuseKey || caseValueConflict(value, label) || nameFieldConflict(fields, index, value)) return '';
  return fields.filter((f) => f.reuseKey === reuseKey).length === 1 ? reuseKey : '';
}

export function rank(name: string, file: string) {
  const patterns = [
    /起诉状|受理通知|传票|身份证|营业执照/,
    /保全/.test(name)
      ? /保单|担保|财产|账户|查控|银行/
      : /撤回|撤诉/.test(name)
        ? /和解|收款|履行|调解|回单/
        : /执行/.test(name)
          ? /判决|裁定|生效|执行/
          : /合同|通知|裁定|判决/,
  ];
  return patterns.filter((p) => p.test(file)).length;
}
export function evidence(
  raw: string,
  src: Source[],
  labels: string[],
  fields: Field[] = labels.map((label, row) => ({ row, label, role: '', reuseKey: '' })),
  wholeIdentity: (index: number) => boolean = () => false,
) {
  const data = JSON.parse(
    raw
      .trim()
      .replace(/^\x60\x60\x60(?:json)?/i, '')
      .replace(/\x60\x60\x60$/, ''),
  );
  if (!Array.isArray(data)) throw Error('模型未返回字段清单，请重试');
  const hits: Hit[] = [];
  for (const r of data.slice(0, 600)) {
    if (!r || !Number.isInteger(r.index) || !Number.isInteger(r.source) || !src[r.source] || !labels[r.index])
      continue;
    if (/^(年|月|日)$|期限|担保|保全财产|理由|请求事项|签名|日期/.test(labels[r.index])) continue;
    if (typeof r.quote !== 'string' || typeof r.value !== 'string') continue;
    const q = r.quote.trim(),
      v = r.value.trim(),
      s = src[r.source];
    if (!v || v.length > 1500 || !q.includes(v) || q.length > 2000 || q.includes('〔第 ')) continue;
    const where = s.text.indexOf(q);
    if (where < 0) continue;
    const role = fields[r.index]?.role;
    const sourceRole = role && roleBefore(s.text, where + q.indexOf(v));
    // 模板已提供角色，即使按整段填写也不能再把材料里的角色标签当成人名写入。
    if ((sourceRole && sourceRole !== role) || (role && embeddedRole.test(v))) continue;
    if (nameFieldConflict(fields, r.index, v) && !wholeIdentity(r.index)) continue;
    const page = s.text
      .slice(0, where)
      .match(/〔第 \d+ 页〕/g)
      ?.at(-1);
    hits.push({
      index: r.index,
      source: r.source,
      value: v,
      quote: q,
      location: s.name + (s.text.indexOf(q, where + 1) >= 0 ? ' · 多处匹配' : page || ' · 手填或无页码'),
    });
  }
  return hits;
}
export function grouped(hits: Hit[]) {
  return hits.map((h) => ({ ...h, conflict: hits.some((a) => a.index === h.index && a.value !== h.value) }));
}

export function evidenceMaterialKey(sources: Source[]): string {
  return JSON.stringify(sources.map(({ name, text, docId }) => ({ name, text, docId: docId || '' })));
}

export function isEvidencePanelDirty({
  manual = '',
  materials = [],
  sources = [],
  candidateCount = 0,
  reason = '',
}: {
  manual?: string;
  materials?: readonly { autoListed?: boolean; selected?: boolean; classified?: boolean }[];
  sources?: readonly unknown[];
  candidateCount?: number;
  reason?: string;
}): boolean {
  return Boolean(
    manual.trim() ||
      sources.length ||
      candidateCount > 0 ||
      reason ||
      materials.some((material) => !material.autoListed || material.selected || material.classified),
  );
}

export type EvidenceReviewState = {
  /** Caller-computed identity of the actual selected material contents, not just their count. */
  materialKey: string;
  sources: Source[];
  hits: Hit[];
  picks: number[];
  reason: string;
  picksRevision: number;
  styleKey?: string;
};
export type EvidenceReviewAction =
  | { type: 'materials/changed'; materialKey: string; sources: Source[] }
  | { type: 'extract/succeeded'; materialKey: string; hits: Hit[] }
  | { type: 'extract/failed' }
  | { type: 'picks/changed'; picks: number[] }
  | { type: 'styles/changed'; styleKey: string }
  | { type: 'reason/succeeded'; materialKey: string; picksRevision: number; styleKey?: string; reason: string }
  | { type: 'reason/failed' };

/** Commit only successful, still-current results; a successful empty hit list deliberately clears old hits. */
export function evidenceReviewReducer(
  state: EvidenceReviewState,
  action: EvidenceReviewAction,
): EvidenceReviewState {
  switch (action.type) {
    case 'materials/changed':
      if (action.materialKey === state.materialKey) return state;
      return {
        ...state,
        materialKey: action.materialKey,
        sources: action.sources,
        hits: [],
        picks: [],
        reason: '',
        picksRevision: (state.picksRevision ?? 0) + 1,
      };
    case 'extract/succeeded':
      if (action.materialKey !== state.materialKey) return state;
      return { ...state, hits: action.hits, picks: [], reason: '', picksRevision: (state.picksRevision ?? 0) + 1 };
    case 'picks/changed':
      return { ...state, picks: action.picks, reason: '', picksRevision: (state.picksRevision ?? 0) + 1 };
    case 'styles/changed':
      if (action.styleKey === (state.styleKey ?? '')) return state;
      return { ...state, styleKey: action.styleKey, reason: '', picksRevision: (state.picksRevision ?? 0) + 1 };
    case 'reason/succeeded':
      if (
        action.materialKey !== state.materialKey ||
        action.picksRevision !== state.picksRevision ||
        (action.styleKey ?? '') !== (state.styleKey ?? '')
      )
        return state;
      return { ...state, reason: action.reason };
    case 'extract/failed':
    case 'reason/failed':
      return state;
  }
}
