import {
  DRAFTING_TEMPLATE_LIMITS as limits,
  draftingWholePartyRole,
  type DraftingTemplateDocType,
} from '@litigation/shared';
import type { Item } from './api/templateCenter';
import { category } from './personalStyle';
import { roleBefore } from './templateEvidence';

/** @deprecated 新组件应使用 docTypeOf(item)，名称推断仅保留给尚未接线的旧组件。 */
export function kindOf(name: string) {
  if (name === '申请书（申请诉讼财产保全用）') return 'preserve';
  if (name === '申请书（申请撤回起诉用）') return 'withdraw';
  return 'other';
}

/** The library's confirmed server classification is the only source of truth. */
export function docTypeOf(item: Pick<Item, 'docType'>): DraftingTemplateDocType {
  return item.docType;
}

export function templateLimitIssue(values: string[], parties: Record<string, string[]>) {
  const index = values.findIndex((value) => value.length > limits.value);
  if (index >= 0)
    return '第 ' + (index + 1) + ' 项共 ' + values[index].length + ' 字，每项最多 ' + limits.value + ' 字。';
  for (const [row, names] of Object.entries(parties)) {
    if (names.length > limits.partiesPerRow) return '每个身份段最多 ' + limits.partiesPerRow + ' 位主体。';
    const party = names.findIndex((name) => name.trim().length > limits.party);
    if (party >= 0)
      return '第 ' + (Number(row) + 1) + ' 段第 ' + (party + 1) + ' 位主体最多 ' + limits.party + ' 字。';
  }
  return '';
}

/** Share a style library only for a reliable document category; isolate every unknown template. */
export function styleKind(item: Pick<Item, 'id' | 'name' | 'docType'>): string {
  if (item.docType !== 'other') return item.docType;
  const recognized = category(item.name);
  return recognized === '未分类' ? `template:${item.id}` : recognized;
}

/** 只识别槽位所属的明确语境。同一行可以分别有本案和另案字段。 */
function currentCaseSlot(before: string, after: string) {
  const otherCase = /原审|一审|二审|另案|他案|前案|原案|关联案|其他案/;
  const previous = before.lastIndexOf('】');
  const local = before.slice(previous + 1).replace(/\s/g, '');
  // 前一槽紧跟的括注属于前一槽，即便两栏之间没有逗号。
  const prefix = previous === -1 ? local : local.replace(/^[）)]?[（(][^）)]*[）)]/, '');
  if (otherCase.test(prefix.split(/[；;。，,]|本案|当前案/).at(-1)!)) return false;
  // 兼容“（【案号】）（另案）”和“【案号】为原审案号”，不跨到下一栏。
  const suffix = after.match(/^\s*[）)]?\s*(?:[（(]|为|是)\s*/);
  return !suffix || after.slice(suffix[0].length).search(otherCase) !== 0;
}

export function fieldsFor(lines: string[], profile?: { caseNumber: string; court: string } | null) {
  const roleCounts = new Map<string, number>();
  const fields = lines.flatMap((line, row) => {
    let previousNameRole = '';
    return [...line.matchAll(/【[^【】\n]*】/g)].map((m) => {
      const label = m[0].slice(1, -1).trim();
      const after = line.slice(m.index! + m[0].length);
      const before = line.slice(0, m.index);
      // 仅紧邻的并列姓名沿用上一格角色，二者都参与比对和人数统计。
      const isName = /^(姓名|名称|姓名或名称)$/.test(label);
      const parallel = isName && /】\s*[、，,和与及]\s*$/.test(before);
      const partyRole = roleBefore(line, m.index) || (parallel ? previousNameRole : '');
      previousNameRole = isName ? partyRole : '';
      if (partyRole) roleCounts.set(partyRole, (roleCounts.get(partyRole) || 0) + 1);
      // 住所仅在明确的单主体身份段内继承角色，代理人等后续姓名不得继承行首角色。
      const role = partyRole || (label === '住所地' ? draftingWholePartyRole(line) : '');
      const proseHint = /(事实与理由|事实|理由|依据|经过|请求事项|事项|财产线索|财产|说明)[：:]\s*$/.exec(before)?.[1];
      const hint =
        label ||
        (/身份证号码[：:]$/.test(before)
          ? '身份证号码'
          : /^[年月日]/.test(after)
            ? after[0]
            : proseHint
              ? proseHint
              : role
                ? role + '姓名'
                : '待填写');
      const currentCase = currentCaseSlot(before, after);
      const caseField = (label === '案号' || label === '法院全称') && currentCase;
      let value = caseField ? (label === '法院全称' ? profile?.court : profile?.caseNumber) : '';
      if (label === '案号' && before.endsWith('（') && after.startsWith('）'))
        value = value?.replace(/^（(.+)）$/, '$1');
      const partyField = currentCase && role && (isName || hint === '住所地' || hint === role + '姓名');
      const reuseKey = caseField ? label : partyField ? role + '/' + hint : '';
      return { row, label: hint, value: value || '', role, reuseKey };
    });
  });
  for (const field of fields) {
    if (field.role && roleCounts.get(field.role) !== 1) field.reuseKey = '';
  }
  return fields;
}
