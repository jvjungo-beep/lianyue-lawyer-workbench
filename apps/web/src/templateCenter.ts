import {
  DRAFTING_TEMPLATE_LIMITS as limits,
  draftingWholePartyRole,
  type CaseProfile,
  type DraftingTemplateDocType,
} from '@litigation/shared';
import type { Item } from './api/templateCenter';
import { category } from './personalStyle';
import { confirmedFieldKey, isPartyNameLabel, joinsPartyNames, roleBefore, type Hit } from './templateEvidence';
import { caseValueConflict, currentCaseSlot } from './templateCaseScope';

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

/** 只在新建时读取。等模板全部就绪，再用同一份最新案件概况初始化整批稿件。 */
export async function readDraftInputs(
  items: Item[],
  current: CaseProfile | null,
  readTemplate: (id: string) => Promise<{ lines: string[]; fieldOnlyRows?: number[] }>,
  getCase: (id: string) => Promise<{ profile: CaseProfile }>,
) {
  const templates = await Promise.all(
    items.map(async (item) => {
      const { lines, fieldOnlyRows } = await readTemplate(item.id);
      return { item: fieldOnlyRows ? { ...item, fieldOnlyRows } : item, lines };
    }),
  ).catch((e) => {
    throw Error('模板读取失败，请检查本机模板库后重试。' + (e instanceof Error ? e.message : ''));
  });
  // 仅本案预填栏依赖新概况。其他模板仍在原案中填写、选材，不因概况暂不可读而受阻。
  if (!current || !templates.some(({ lines }) => fieldsFor(lines).some(f => f.caseField)))
    return { templates, profile: current };
  const { caseId } = current;
  try {
    const { profile } = await getCase(caseId);
    if (profile?.caseId !== caseId || typeof profile.court !== 'string' || typeof profile.caseNumber !== 'string')
      throw Error('返回的案件概况与当前案件不符或信息不完整。');
    return { templates, profile };
  } catch (e) {
    throw Error('未能读取本案最新概况，未创建新稿，请重试。' + (e instanceof Error ? e.message : ''));
  }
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

export function fieldsFor(lines: string[], profile?: { caseNumber: string; court: string } | null) {
  const roleCounts = new Map<string, number>();
  const fields = lines.flatMap((line, row) => {
    let previousNameRole = '', previousEnd = 0, previousCurrent = true;
    const wholeRole = draftingWholePartyRole(line);
    return [...line.matchAll(/【[^【】\n]*】/g)].map((m) => {
      const label = m[0].slice(1, -1).trim();
      const after = line.slice(m.index! + m[0].length);
      const before = line.slice(0, m.index);
      const isName = isPartyNameLabel(label) || (!label && !/^[年月日]/.test(after));
      const directRole = roleBefore(line, m.index);
      const parallel = isName && previousNameRole && joinsPartyNames(line.slice(previousEnd, m.index), directRole, label);
      const partyRole = directRole || (parallel ? previousNameRole : '');
      // 并列姓名之间的逗号是人员分隔，不能单独恢复本案作用域。
      const currentCase: boolean = (!parallel || previousCurrent) && currentCaseSlot(before, after, label);
      previousNameRole = isName ? partyRole : '';
      previousEnd = m.index + m[0].length;
      previousCurrent = currentCase;
      if (currentCase && partyRole) roleCounts.set(partyRole, (roleCounts.get(partyRole) || 0) + 1);
      // 住所仅在明确的单主体身份段内继承角色，代理人等后续姓名不得继承行首角色。
      const role = partyRole || (label === '住所地' ? wholeRole : '');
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
      const profileLabel = label === '案号' || label === '法院全称';
      const caseField = profileLabel && currentCase;
      let value = caseField ? (label === '法院全称' ? profile?.court : profile?.caseNumber) : '';
      if (label === '案号' && before.endsWith('（') && after.startsWith('）'))
        value = value?.replace(/^（(.+)）$/, '$1');
      // 更多名称栏参与人数统计与核对，仍只复用原有的明确单栏，不扩展跨稿映射。
      const partyField = currentCase && role &&
        (/^(姓名|名称|姓名或名称)$/.test(label) || hint === '住所地' || hint === role + '姓名');
      const reuseKey = caseField ? label : partyField ? role + '/' + hint : '';
      const reuseNote = !currentCase && (profileLabel || role) ? '有其他案件或审级限定，请逐栏核对，不复用本案信息。' : '';
      return { row, label: hint, value: value || '', role, reuseKey, reuseNote, caseField, currentCase };
    });
  });
  for (const field of fields) {
    if (field.role && roleCounts.get(field.role) !== 1) {
      field.reuseKey = '';
      if (!field.reuseNote) field.reuseNote = '有同角色的多个主体栏，请逐人核对，不按单人复用。';
    }
  }
  return fields;
}

// 仅保存在当前模板中心会话。重读时用原模板和栏位重新判断，不能只相信旧的复用键。
export type ConfirmedSource = Omit<Hit, 'source' | 'index'> & {
  key: string;
  docId: string;
  text: string;
  origin?: { lines: string[]; index: number };
};

/** 材料中的明确异案限定与模板同样处理。不能据“另案”二字断定两份材料是同一案。 */
export function sourceScopeMatches(
  field: ReturnType<typeof fieldsFor>[number] | undefined,
  text: string,
  { quote, value }: Pick<Hit, 'quote' | 'value'>,
) {
  if (!field || (!field.role && field.label !== '案号' && field.label !== '法院全称')) return true;
  if (!field.currentCase || !quote.includes(value) || !text.includes(quote)) return false;
  const offset = text.indexOf(quote) + quote.indexOf(value);
  if (caseValueConflict(value, field.label)) return false;
  return currentCaseSlot(text.slice(0, offset), text.slice(offset + value.length), field.label);
}

export function confirmedSourceMatches(old: ConfirmedSource, text: string, target: ReturnType<typeof fieldsFor>, index: number) {
  const { origin, key, value, quote } = old;
  if (!key || !value || !quote?.includes(value) || old.text !== text || !text.includes(quote)) return false;
  if (!target[index] || confirmedFieldKey(target, index, {}, value) !== key) return false;
  if (!sourceScopeMatches(target[index], text, old)) return false;
  const offset = text.indexOf(quote) + quote.indexOf(value);
  const sourceRole = roleBefore(text, offset);
  const { role, label } = target[index];
  if (role && sourceRole && sourceRole !== role) return false;
  if (origin) {
    const fields = fieldsFor(origin.lines);
    return !!fields[origin.index] && confirmedFieldKey(fields, origin.index, {}, value) === key;
  }
  // 旧会话没有原模板坐标，仅采信原文中唯一且直接标明的角色或案号、法院栏。
  if (text.indexOf(quote) !== text.lastIndexOf(quote) || quote.indexOf(value) !== quote.lastIndexOf(value)) return false;
  const before = text.slice(0, offset);
  if (role) return sourceRole === role && isPartyNameLabel(label);
  return label === '案号' ? /案号\s*[：:]\s*$/.test(before) : /法院(?:全称)?\s*[：:]\s*$/.test(before);
}
