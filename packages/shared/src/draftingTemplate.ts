export const DRAFTING_TEMPLATE_DOC_TYPES = ['preserve', 'withdraw', 'other'] as const;
export const DRAFTING_TEMPLATE_LIMITS = { value: 20000, party: 1500, partiesPerRow: 50 } as const;
export type DraftingTemplateDocType = (typeof DRAFTING_TEMPLATE_DOC_TYPES)[number];

export function isDraftingTemplateDocType(value: unknown): value is DraftingTemplateDocType {
  return typeof value === 'string' && (DRAFTING_TEMPLATE_DOC_TYPES as readonly string[]).includes(value);
}

export const DRAFTING_PARTY_ROLES = ['申请人', '被申请人', '原告', '被告', '上诉人', '被上诉人', '申请执行人', '被执行人'] as const;
// 整段和逐栏共用角色文字匹配。Word 制表符可拆开角色文字，不改显示原文。
export const DRAFTING_PARTY_ROLE_PATTERN = DRAFTING_PARTY_ROLES.map(role => [...role].join('\\t*')).join('|');
const partyHead = new RegExp('^(' + DRAFTING_PARTY_ROLE_PATTERN + ')\\t*[：:]\\s*【([^【】\\n]*)】');
const partyName = /^(?:姓名|名称|姓名或名称|姓名或者名称|单位名称|主体全称|主体名称|身份信息|完整身份信息)?$/;
const partyDetail = /^(?:性别|民族|出生日期|出生年月日|身份证号(?:码)?|公民身份号码|证件号码|统一社会信用代码|住所地?|住址|地址|联系地址|联系方式|联系电话|电话|法定代表人|负责人)$/;

/** 只有一个明确主体，余下字段全是可识别的身份信息，才可用完整身份替换整段。 */
export function draftingWholePartyRole(line: string): string {
  const head = partyHead.exec(line);
  if (!head || !partyName.test(head[2].trim())) return '';
  const seen = new Set<string>();
  for (const part of line.slice(head[0].length).split(/[，,；;。、]/)) {
    if (!part.trim()) continue;
    const slot = /^([^：:【】]*)[：:]?\s*【([^【】]*)】$/.exec(part.trim());
    if (!slot) return '';
    const prefix = slot[1].trim(), label = slot[2].trim();
    const field = prefix || label;
    if (!partyDetail.test(field) || (label && label !== field) || seen.has(field)) return '';
    seen.add(field);
  }
  return head[1].replace(/\t/g, '');
}

function officialTemplateName(fileName: string) {
  let name = fileName.normalize('NFC').trim().replace(/\.docx$/i, '').trim();
  const copySuffix = /(?:\s*[（(]\d+[）)]|\s*[（(](?:副本|复制)[）)]|\s*[-_–—]?\s*(?:副本|复制)(?:\s*\d+)?)$/;
  while (copySuffix.test(name)) name = name.replace(copySuffix, '').trim();
  return name.replace(/\(/g, '（').replace(/\)/g, '）');
}

/** Classify only exact official template names; document body text is deliberately not consulted. */
export function inferDraftingTemplateDocType(fileName: string): DraftingTemplateDocType {
  const name = officialTemplateName(fileName);
  if (name === '申请书（申请诉讼财产保全用）') return 'preserve';
  if (name === '申请书（申请撤回起诉用）') return 'withdraw';
  return 'other';
}
