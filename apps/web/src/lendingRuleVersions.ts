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
