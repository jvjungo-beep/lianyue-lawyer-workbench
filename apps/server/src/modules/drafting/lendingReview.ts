// 仅核对 ROUND2.md 的无息、保证限同一未还本金、诉费不计入标的额样例。
// 金额为整元。同一字段可有多个来源，分笔放款则每笔各占一行。
type Candidate = Readonly<{ yuan: number; source?: string }>;
type Amount = readonly Candidate[];

export interface LendingReviewInput {
  readonly agreed: Amount; // FCT-03 约定
  readonly advances: readonly Amount[]; // FCT-06 按交付顺序
  readonly repaid: Amount; // FCT-08 已还本金
  readonly claimed: Amount; // CLM-01 律师主张，独立于事实核算
  readonly total: Amount; // CLM-08 律师填写
  readonly clauses: readonly { contract: string; article?: string; terms: string; rateClause?: boolean }[];
  readonly evidence: readonly { name: string; count?: number }[]; // 一组内各项分别列出
  readonly agency?: 'present' | 'none' | 'unknown';
  readonly agent?: { name: string; firm: string; title: string; phone: string; authority: '特别授权' | '一般授权'; note?: string };
}

export type LendingReviewIssue = {
  path: string;
  slots: readonly string[]; // FCT-summary 表示未单独编号的“事实与理由”总述
} & (
  | { code: 'missing' | 'invalid' }
  | { code: 'conflict'; candidates: Candidate[] }
  | { code: 'difference'; supplied: number; checked: number; delta: number }
);

const balanceSlots = Object.freeze(['CLM-00', 'CLM-01', 'CLM-04', 'CLM-08', 'FCT-summary']);
const advanceSlots = Object.freeze(['FCT-03', 'FCT-06', ...balanceSlots]);
const agentSlots = Object.freeze(['AGT-01', 'AGT-02', 'AGT-03', 'AGT-04', 'AGT-05', 'AGT-06', 'AGT-07', 'NP-07']);

// 只返回本次可用的核对材料和差异。检查值不写回诉请或事实，不供自动填表。
export function reviewLending(input: LendingReviewInput) {
  const issues: LendingReviewIssue[] = [];
  function amount(path: string, candidates: Amount, slots: readonly string[]) {
    if (!candidates.length) {
      issues.push({ code: 'missing', path, slots });
    } else if (new Set(candidates.map(c => c.yuan)).size > 1) {
      issues.push({ code: 'conflict', path, slots, candidates: candidates.map(c => ({ ...c })) });
    } else if (!Number.isSafeInteger(candidates[0].yuan) || candidates[0].yuan < 0) {
      issues.push({ code: 'invalid', path, slots });
    } else {
      return candidates[0].yuan;
    }
  }

  function compare(path: string, supplied: number | undefined, checked: number | undefined, slots: readonly string[]) {
    if (supplied !== undefined && checked !== undefined && supplied !== checked) {
      issues.push({ code: 'difference', path, slots, supplied, checked, delta: supplied - checked });
    }
  }

  const agreed = amount('agreed', input.agreed, ['FCT-03', 'FCT-summary']);
  const repaid = amount('repaid', input.repaid, ['FCT-08', ...balanceSlots]);
  const claimed = amount('claimed', input.claimed, balanceSlots);
  const total = amount('total', input.total, ['CLM-08']);
  let advanced: number | undefined = 0;
  if (!input.advances.length) {
    issues.push({ code: 'missing', path: 'advances', slots: advanceSlots });
    advanced = undefined;
  }
  for (const [index, row] of input.advances.entries()) {
    const value = amount(`advances[${index}]`, row, advanceSlots);
    if (advanced === undefined || value === undefined) {
      advanced = undefined;
    } else if (!Number.isSafeInteger(advanced + value)) {
      issues.push({ code: 'invalid', path: 'advances', slots: advanceSlots });
      advanced = undefined;
    } else {
      advanced += value;
    }
  }
  let balance: number | undefined;
  if (advanced !== undefined && repaid !== undefined) {
    if (repaid > advanced) {
      issues.push({ code: 'invalid', path: 'repaid', slots: [...advanceSlots, 'FCT-08'] });
    } else {
      balance = advanced - repaid;
    }
  }
  compare('agreed', agreed, advanced, ['FCT-03', 'FCT-06', 'FCT-summary']);
  compare('claimed', claimed, balance, [...advanceSlots, 'FCT-08']);
  compare('total', total, claimed, ['CLM-01', 'CLM-08']);

  const clauses = input.clauses.map(({ contract, article, terms, rateClause }, index) => {
    if (article?.trim()) return { contract, article, terms };
    const slots = ['FCT-17', 'FCT-summary', 'CLM-00'];
    if (rateClause) slots.push('FCT-05');
    issues.push({ code: 'missing', path: `clauses[${index}].article`, slots });
    return { contract, terms };
  });
  const evidence = input.evidence.map(({ name, count }, index) => {
    if (count !== undefined && Number.isSafeInteger(count) && count > 0) return { name, count };
    issues.push({ code: count === undefined ? 'missing' : 'invalid', path: `evidence[${index}].count`, slots: ['FCT-18'] });
    return { name };
  });

  const agency = input.agency ?? 'unknown';
  const agent = agency === 'present' ? input.agent : undefined;
  if (agency === 'unknown' || (agency === 'present' && !agent)) {
    issues.push({ code: 'missing', path: agency === 'unknown' ? 'agency' : 'agent', slots: agentSlots });
  }
  const representation = {
    'AGT-01': agency === 'present' ? '有' : agency === 'none' ? '无' : '',
    'AGT-02': agent?.name ?? '',
    'AGT-03': agent?.firm ?? '',
    'AGT-04': agent?.title ?? '',
    'AGT-05': agent?.phone ?? '',
    'AGT-06': agent?.authority ?? '',
    'AGT-07': agent?.authority === '特别授权' ? agent.note ?? '' : '',
    'NP-07': agent?.phone ?? '',
  };
  return { issues, advanced, balance, clauses, evidence, representation };
}
