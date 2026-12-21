import type { DraftingTemplateDocType } from '@litigation/shared';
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

/** Share a style library only for a reliable document category; isolate every unknown template. */
export function styleKind(item: Pick<Item, 'id' | 'name' | 'docType'>): string {
  if (item.docType !== 'other') return item.docType;
  const recognized = category(item.name);
  return recognized === '未分类' ? `template:${item.id}` : recognized;
}

export function fieldsFor(lines: string[], profile?: { caseNumber: string; court: string } | null) {
  return lines.flatMap((line, row) =>
    [...line.matchAll(/【[^【】\n]*】/g)].map((m) => {
      const label = m[0].slice(1, -1).trim();
      const after = line.slice(m.index! + m[0].length);
      const before = line.slice(0, m.index);
      const role = roleBefore(line, m.index);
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
      let value = label === '法院全称' ? profile?.court : label === '案号' ? profile?.caseNumber : '';
      if (label === '案号' && before.endsWith('（') && after.startsWith('）'))
        value = value?.replace(/^（(.+)）$/, '$1');
      return { row, label: hint, value: value || '', role };
    }),
  );
}
