import type { LendingRuleInput } from '@litigation/shared';

export type RuleDownload = { file: File; input: LendingRuleInput };
export type RuleVersion = Readonly<{
  id: number;
  parent?: number;
  file: File;
  input: Readonly<LendingRuleInput>;
}>;

// 第 0 步只在试填页面保留不可变快照。相同输入两次生成仍是两版。
export function recordRuleVersion(
  versions: readonly RuleVersion[], source: RuleDownload | { parent: number; file: File },
): readonly RuleVersion[] {
  const parent = 'parent' in source ? versions.find(v => v.id === source.parent) : undefined;
  if ('parent' in source && !parent) throw Error('找不到排版副本的来源版本。');
  if (!source.file.size) throw Error('文书为空，未生成新版本。');
  if (versions.some(v => v.file === source.file)) return versions;
  const input = 'input' in source ? Object.freeze({ ...source.input }) : parent!.input;
  const version = Object.freeze({ id: versions.length + 1, parent: parent?.id, input, file: source.file });
  return Object.freeze([version, ...versions]);
}

export function checkRuleMark(xml: string) {
  // 本模板的三段标题独立于表格。只接受正文文首的可见文字，修订痕迹不能代替警示。
  const header = xml.split(/<w:tbl\b/, 1)[0].replace(/<!--[\s\S]*?-->/g, '');
  const lines = [...header.matchAll(/<w:p\b[^>]*?(?<!\/)>(.*?)<\/w:p>/gs)].map(([, p]) =>
    [...p.matchAll(/<w:t\b[^>]*?(?<!\/)>(.*?)<\/w:t>/gs)].map(m => m[1]).join('').replace(/\s/g, ''),
  ).filter(Boolean);
  if (/<w:(?:del|delText|moveFrom|vanish|webHidden|specVanish|instrText|txbxContent)\b/.test(header) ||
      lines[0] !== '民事起诉状' || lines[1] !== '（民间借贷纠纷）' || lines[2] !== '虚拟测试，禁止提交') {
    throw Error('请保留民间借贷起诉状标题和“虚拟测试，禁止提交”标记。');
  }
}
