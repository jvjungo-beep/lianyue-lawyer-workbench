import type { Hit } from './templateEvidence';
const rules: [string, RegExp][] = [
  ['合同协议', /合同|协议/],
  ['裁判文书', /判决|裁定|调解书/],
  ['身份证明', /身份证|营业执照|护照|户口簿/],
  ['付款凭证', /转账|回单|付款凭证|收据|汇款/],
  ['诉讼文书', /起诉状|答辩状|申请书|上诉状/],
];
export const categories = ['待分类', ...rules.map(([name]) => name), '其他'];
export function category(path: string) {
  const matches = rules.filter(([, pattern]) => pattern.test(path.split('/').at(-1)!));
  return matches.length === 1 ? matches[0][0] : '待分类';
}
const states = ['有差异', '待补充', '待核对', '已有填写', '事实摘录', '整段核对'];
export function review(
  values: string[],
  hits: Hit[],
  multiple: (i: number) => boolean,
  whole: boolean[] = [],
) {
  const groups = Array.from({ length: values.length + 1 }, () => new Map<string, number[]>());
  hits.forEach((h, i) => {
    const group = groups[h.index];
    if (!group.has(h.value)) group.set(h.value, []);
    group.get(h.value)!.push(i);
  });
  return groups
    .map((group, index) => {
      const current = values[index]?.trim() || '';
      const fact = index === values.length;
      const differs = current && [...group.keys()].some((v) => v !== current);
      const priority = fact
        ? 4
        : whole[index]
          ? 5
          : !group.size
            ? current
              ? 3
              : 1
            : differs || (group.size > 1 && !multiple(index))
              ? 0
              : 2;
      return { index, current, options: [...group.entries()], priority, state: states[priority] };
    })
    .filter((r) => r.priority !== 4 || r.options.length)
    .sort((a, b) => a.priority - b.priority);
}
