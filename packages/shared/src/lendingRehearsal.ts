import type { LendingRuleInput, LendingRulePreview } from './lendingRules.js';

// 只允许选用服务端固定的虚拟来源组合。选择引用具体修订，不能上传事实或声明核验结果。
export const rehearsalScenarios = ['matched', 'duplicate', 'conflict', 'changed', 'missing', 'unverified', 'foreign', 'noRoster', 'noMandate'] as const;
export type RehearsalScenario = typeof rehearsalScenarios[number];
export interface RehearsalInput {
  rules: LendingRuleInput;
  scenario: RehearsalScenario;
  decision?: { candidateId: 'receipt' | 'manual'; revision: 'r1' | 'r2' };
}
export interface RehearsalCandidate {
  id: string;
  value: string;
  origin: 'fact' | 'roster' | 'manual' | 'choice';
  revision: string;
  verified: boolean;
  source: string;
  page?: number;
  quote?: string;
}
export interface RehearsalElement {
  rowId: string;
  label: string;
  slots: string[];
  candidates: RehearsalCandidate[];
  selected: string | null;
}
export interface RehearsalIssue {
  code: string;
  rowId: string;
  slots: string[];
  message: string;
}
export interface RehearsalReview {
  elements: RehearsalElement[];
  issues: RehearsalIssue[];
  preview: LendingRulePreview;
}
export interface RehearsalRecord {
  id: string; // 一次显式操作一个 UUID，原样重试幂等
  parent: string | null; // 重放时保留原版本
  created: string;
  status: 'generated' | 'blocked' | 'failed';
  input: RehearsalInput;
  review: RehearsalReview;
  versions: { template: string; schema: string; mapping: string; rules: string; renderer: string; dependencies: string };
  result: { sha256: string; visibleSha256: string } | null;
}
export type RehearsalSummary = Pick<RehearsalRecord, 'id' | 'parent' | 'created' | 'status'> & {
  cutoff: string; scenario: RehearsalScenario; totalFen: number | null;
};
export interface RehearsalList {
  items: RehearsalSummary[];
  unavailable: number;
}
