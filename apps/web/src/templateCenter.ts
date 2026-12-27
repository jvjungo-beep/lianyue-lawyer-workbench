import {
  DRAFTING_TEMPLATE_LIMITS as limits,
  draftingWholePartyRole,
  type CaseProfile,
  type DraftingTemplateDocType,
} from '@litigation/shared';
import type { Item } from './api/templateCenter';
import { category } from './personalStyle';
import { isPartyNameLabel, roleBefore } from './templateEvidence';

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
  readTemplate: (id: string) => Promise<{ lines: string[] }>,
  getCase: (id: string) => Promise<{ profile: CaseProfile }>,
) {
  const templates = await Promise.all(
    items.map(async (item) => ({ item, lines: (await readTemplate(item.id)).lines })),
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

/** 只识别槽位所属的明确语境。同一行可以分别有本案和另案字段。 */
function currentCaseSlot(before: string, after: string) {
  const otherCase = /原审|一审|二审|另案|他案|前案|原案|关联案|其他案/;
  // 紧邻括注只修饰本槽，包括“（【案号】）（系原审案号）”。
  const suffix = after.match(/^\s*[）)]?\s*(?:[（(](?=[^（()）【】]*[）)])\s*[为是系]?|[为是系])\s*(本案|当前案)?/);
  if (suffix) {
    if (after.slice(suffix[0].length).search(otherCase) === 0) return false;
    if (suffix[1]) return true;
  }

  // 去掉前一槽的括注，保留“法院（原审）”这类栏名注释。用【】标记含槽的括号组。
  const prefix = before.replace(/\s/g, '')
    .replace(/【[^【】]*】([）)]?)(?:[（(][^（()）【】]*[）)])?/g, '【】$1')
    .replace(/[（(]([^（()）【】]*)[）)]/g, '$1');
  // 括号中的逗号不截断“另案（案号…，法院…）”。嵌套括号退出后恢复外组。
  const scopes: boolean[] = [];
  let current = true;
  for (const part of prefix.split(/([（()）；;。，,]|【】)/)) {
    if (part === '（' || part === '(') scopes.push(current);
    else if (part === '）' || part === ')') {
      scopes.pop();
      current = scopes.at(-1) ?? true;
    } else if (part === '【】') {
      if (scopes.length) scopes[scopes.length - 1] = current;
    } else if (/[；;。，,]/.test(part)) {
      if (!scopes.length) current = true;
    } else {
      const clauses = part.split(/本案|当前案/);
      if (clauses.length > 1) current = true;
      if (otherCase.test(clauses.at(-1)!)) current = false;
    }
  }
  return current;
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
      const isName = isPartyNameLabel(label);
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
      // 更多名称栏参与人数统计与核对，仍只复用原有的明确单栏，不扩展跨稿映射。
      const partyField = currentCase && role &&
        (/^(姓名|名称|姓名或名称)$/.test(label) || hint === '住所地' || hint === role + '姓名');
      const reuseKey = caseField ? label : partyField ? role + '/' + hint : '';
      return { row, label: hint, value: value || '', role, reuseKey, caseField };
    });
  });
  for (const field of fields) {
    if (field.role && roleCounts.get(field.role) !== 1) field.reuseKey = '';
  }
  return fields;
}
