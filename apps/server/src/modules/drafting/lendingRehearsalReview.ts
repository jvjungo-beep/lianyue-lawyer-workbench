import type {
  RehearsalCandidate,
  RehearsalElement,
  RehearsalInput,
  RehearsalIssue,
  RehearsalReview,
} from '@litigation/shared';
import { formatFen } from './lendingClaims.js';
import { lawyers, maturity, plaintiffContacts, repayments, tranches } from './lendingRuleFixture.js';
import { previewLendingRules } from './lendingRulePlan.js';

const AGENCY_SLOTS = ['AGT-01', 'AGT-02', 'AGT-03', 'AGT-04', 'AGT-05', 'AGT-06', 'AGT-07', 'NP-07'];

function paymentSlots(secured: boolean) {
  return [
    'FCT-06', 'FCT-03', 'FCT-18', 'CLM-00', 'CLM-01', 'CLM-02',
    ...(secured ? ['CLM-04'] : []), 'CLM-08',
  ];
}

function fact(
  id: string,
  value: string,
  revision: string,
  source: string,
  page: number,
  quote: string,
  verified = true,
): RehearsalCandidate {
  return { id, value, origin: 'fact', revision, verified, source, page, quote };
}

function element(
  rowId: string,
  label: string,
  slots: string[],
  candidates: RehearsalCandidate[],
  selected: string | null,
): RehearsalElement {
  return { rowId, label, slots, candidates, selected };
}

function sourceIssue(code: string, rowId: string, slots: string[], message: string): RehearsalIssue {
  return { code, rowId, slots, message };
}

function fixedFactElements(input: RehearsalInput, payment2: RehearsalElement) {
  const promisedFen = tranches.reduce((sum, item) => sum + item.principalFen, 0);
  const paymentEvidenceVerified = input.rules.evidence !== 'unverified';
  const payment1 = fact(
    'receipt-1',
    `${tranches[0].disbursed}；${formatFen(tranches[0].principalFen)}元`,
    'r1',
    '虚拟材料/第一笔转账回单.pdf',
    1,
    `${tranches[0].disbursed}转账${formatFen(tranches[0].principalFen)}元。`,
    paymentEvidenceVerified,
  );
  const facts = [
    element('loan-terms', '借款约定', ['FCT-03', 'FCT-04', 'FCT-05'], [
      fact(
        'contract',
        `借款本金${formatFen(promisedFen)}元；${maturity}到期`,
        'r1',
        '虚拟材料/借款合同.pdf',
        2,
        `借款本金为${formatFen(promisedFen)}元，借款期限至${maturity}。`,
      ),
    ], 'contract'),
    element('payment-1', '第一笔放款', paymentSlots(input.rules.secured).filter(slot => slot !== 'CLM-00' && slot !== 'FCT-03'), [
      payment1,
    ], paymentEvidenceVerified ? 'receipt-1' : null),
    payment2,
  ];
  for (const [index, repayment] of repayments.entries()) {
    if (repayment.date > input.rules.cutoff) continue;
    const number = index + 1;
    const id = `repayment-receipt-${number}`;
    facts.push(element(`repayment-${number}`, `第${number}次还本`, ['FCT-08', 'CLM-01', 'CLM-08'], [
      fact(
        id,
        `${repayment.date}；${formatFen(repayment.principalFen)}元`,
        'r1',
        `虚拟材料/第${number}笔还本凭证.pdf`,
        1,
        `${repayment.date}归还本金${formatFen(repayment.principalFen)}元。`,
      ),
    ], id));
  }
  if (input.rules.secured) {
    facts.push(element('guarantee-1', '保证合同', ['FCT-14', 'CLM-00', 'CLM-04'], [
      fact(
        'guarantee-contract', '连带责任保证；仅担保未还本金', 'r1',
        '虚拟材料/保证合同.pdf', 2,
        '保证人对借款人尚欠本金承担连带保证责任。',
      ),
    ], 'guarantee-contract'));
  }
  if (input.rules.fee) {
    facts.push(element('lawyer-fee-1', '实现债权费用凭证', ['FCT-16', 'FCT-18', 'CLM-00', 'CLM-05', 'CLM-08'], [
      fact(
        'lawyer-fee-proof', '律师费2000元；已支付', 'r1',
        '虚拟材料/律师费发票及付款凭证.pdf', 1,
        '律师费金额2000元，已支付。',
      ),
    ], 'lawyer-fee-proof'));
  }
  return facts;
}

function reviewPayment2(input: RehearsalInput) {
  const issues: RehearsalIssue[] = [];
  const slots = paymentSlots(input.rules.secured);
  const receiptRevision = input.scenario === 'changed' ? 'r2' : 'r1';
  const receipt = fact(
    'receipt',
    `${tranches[1].disbursed}；${formatFen(tranches[1].principalFen)}元`,
    receiptRevision,
    '虚拟材料/第二笔转账回单.pdf',
    1,
    `${tranches[1].disbursed}转账${formatFen(tranches[1].principalFen)}元。`,
    input.scenario !== 'unverified',
  );
  let candidates: RehearsalCandidate[] = [receipt];
  let selected: string | null = 'receipt';

  if (input.scenario === 'duplicate') {
    candidates.push(fact(
      'ledger',
      `${tranches[1].disbursed}；${formatFen(tranches[1].principalFen)}元`,
      'r1',
      '虚拟材料/借款台账.pdf',
      3,
      `第二笔于${tranches[1].disbursed}交付${formatFen(tranches[1].principalFen)}元。`,
    ));
  } else if (input.scenario === 'conflict' || input.scenario === 'changed') {
    candidates.push({
      id: 'manual', value: `${tranches[1].disbursed}；30000元`, origin: 'manual', revision: receiptRevision,
      verified: false, source: '虚拟手填/未附来源',
    });
    selected = null;
    if (!input.decision) {
      issues.push(sourceIssue(
        'VALUE_CONFLICT', 'payment-2', [...slots],
        '第二笔放款存在40000元回单与30000元手填值，请明确选择当前来源版本。',
      ));
    } else if (input.decision.revision !== receiptRevision) {
      issues.push(sourceIssue(
        'DECISION_STALE', 'payment-2', [...slots],
        '第二笔放款来源已更新，原选择不是当前版本，请重新选择。',
      ));
    } else if (input.decision.candidateId === 'manual') {
      selected = 'manual';
      issues.push(sourceIssue(
        'SELECTION_UNVERIFIED', 'payment-2', [...slots],
        '手填30000元未附核验来源，不能用于生成诉请和事实。',
      ));
    } else {
      selected = 'receipt';
    }
  } else {
    if (input.scenario === 'missing') {
      candidates = [];
      selected = null;
      issues.push(sourceIssue(
        'SOURCE_MISSING', 'payment-2', [...slots],
        '第二笔放款缺少来源，不能据此核算或起草。',
      ));
    } else if (input.scenario === 'unverified') {
      selected = null;
      issues.push(sourceIssue(
        'SOURCE_UNVERIFIED', 'payment-2', [...slots],
        '第二笔放款来源尚未核验，不能据此核算或起草。',
      ));
    } else if (input.scenario === 'foreign') {
      candidates = [{ ...receipt, source: '另一虚拟案件/第二笔转账回单.pdf', verified: false }];
      selected = null;
      issues.push(sourceIssue(
        'SOURCE_FOREIGN', 'payment-2', [...slots],
        '第二笔放款来源属于另一虚拟案件，禁止跨案复用。',
      ));
    }
  }
  if (input.scenario !== 'conflict' && input.scenario !== 'changed' && input.decision) {
    issues.push(sourceIssue(
      'UNEXPECTED_DECISION', 'payment-2', [...slots],
      '当前场景没有待选择的金额冲突，拒绝意外的来源决定。',
    ));
  }
  if (input.rules.evidence === 'unverified') {
    candidates = candidates.map(candidate => ({ ...candidate, verified: false }));
    selected = null;
  }

  return {
    element: element('payment-2', '第二笔放款', [...slots], candidates, selected),
    issues,
  };
}

function scaled(value: number, scale: number) {
  const digits = String(value).padStart(scale + 1, '0');
  const integer = digits.slice(0, -scale);
  const fraction = digits.slice(-scale).replace(/0+$/, '');
  return fraction ? `${integer}.${fraction}` : integer;
}

function rulesElement(input: RehearsalInput, calculated: boolean): RehearsalElement {
  const rules = input.rules;
  const usable = calculated && !(rules.unit !== 'lpr' && rules.rate === 0 && rules.continuing);
  const unitNames = { year: '年利率', quarter: '季利率', month: '月利率', day: '日利率', lpr: '一年期LPR' } as const;
  const quote = rules.lpr === 'complete' ? '报价完整'
    : calculated ? '4月报价缺失，本期未用到' : '4月报价缺失，无法核算';
  const rate = rules.unit === 'lpr'
    ? `${unitNames.lpr}${scaled(rules.lprFactor, 2)}倍；${quote}；首期自1月1日起适用，此后每季首月${rules.lprReset ?? '未选'}日生效`
    : `${unitNames[rules.unit]}${scaled(rules.rate, 4)}%`;
  const candidate: RehearsalCandidate = {
    id: 'selected-rules',
    value: [
      `暂计日${rules.cutoff}`,
      `首日${rules.includeStart ? '计入' : '不计入'}`,
      `尾日${rules.includeEnd ? '计入' : '不计入'}`,
      `还款${rules.reduction === 'same' ? '当日' : '次日'}减本`,
      `抵扣${rules.allocation === 'oldest' ? '先放款' : '后放款'}本金`,
      rules.unit === 'day' ? '按日直接计算' : `${rules.basis}天折算`,
      `${rules.rounding === 'segment' ? '逐段' : '汇总'}取分`,
      rate,
    ].join('；'),
    origin: 'choice', revision: 'r1', verified: usable, source: '第五轮虚拟演练选项',
  };
  return element(
    'rules',
    '计息与核算选项',
    ['FCT-04', 'FCT-05', 'FCT-07', 'FCT-09', 'FCT-13', 'CLM-02', 'CLM-03', 'CLM-07', 'CLM-08'],
    [candidate],
    usable ? candidate.id : null,
  );
}

function agencyElements(input: RehearsalInput) {
  const issues: RehearsalIssue[] = [];
  const modeNames = {
    shared: '两原告共用一名代理人', separate: '两原告分别委托', multiple: '两名原告共同委托多名代理人',
    none: '明确无代理', unknown: '代理情况待核对',
  } as const;
  const modeId = `agency-${input.rules.agency}`;
  const mode: RehearsalCandidate = {
    id: modeId, value: modeNames[input.rules.agency], origin: 'choice', revision: 'r1',
    verified: input.rules.agency !== 'unknown', source: '第五轮虚拟代理选项',
  };
  const elements = [element(
    'agency-mode', '代理方式', [...AGENCY_SLOTS], [mode], input.rules.agency === 'unknown' ? null : modeId,
  )];
  const count = input.rules.agency === 'shared' ? 1
    : input.rules.agency === 'separate' || input.rules.agency === 'multiple' ? 2 : 0;

  for (let index = 0; index < count; index += 1) {
    const number = index + 1;
    const rosterId = `roster-${number}`;
    const mandateId = `mandate-${number}`;
    const lawyer = lawyers[index];
    const roster: RehearsalCandidate = {
      id: rosterId,
      value: `${lawyer.name}；A市示例律师事务所；${lawyer.phone}`,
      origin: 'roster', revision: 'r1', verified: true,
      source: '模拟律师名册', page: number,
      quote: `${lawyer.name}，律师，联系电话${lawyer.phone}。`,
    };
    const clients = input.rules.agency === 'separate' ? `第${number}名原告` : '两名原告';
    const authority = lawyer.power.includes('特别授权☑') ? '特别授权，具体详见授权委托书' : '一般授权';
    const mandate = fact(
      mandateId,
      `${clients}委托；${authority}`,
      'r1',
      `虚拟材料/授权委托书-${number}.pdf`,
      1,
      `${clients}委托名册序号${number}所列律师，代理权限为${authority}。`,
    );
    const rosterCandidates = input.scenario === 'noRoster' ? [] : [roster];
    const mandateCandidates = input.scenario === 'noMandate' ? [] : [mandate];
    elements.push(element(`agent-${number}`, `代理人${number}`, [...AGENCY_SLOTS], rosterCandidates,
      rosterCandidates.length ? rosterId : null));
    elements.push(element(`mandate-${number}`, `代理授权${number}`, [...AGENCY_SLOTS], mandateCandidates,
      mandateCandidates.length ? mandateId : null));
    if (!rosterCandidates.length) {
      issues.push(sourceIssue(
        'ROSTER_MISSING', `agent-${number}`, [...AGENCY_SLOTS],
        `第${number}名代理人缺少模拟律师名册记录，不能填入姓名和联系电话。`,
      ));
    }
    if (!mandateCandidates.length) {
      issues.push(sourceIssue(
        'MANDATE_MISSING', `mandate-${number}`, [...AGENCY_SLOTS],
        `第${number}名代理人缺少委托及授权事实，不能推定代理权限。`,
      ));
    }
  }
  if (input.rules.agency === 'multiple' && !issues.length) {
    const designated = plaintiffContacts(input.rules.agency)[0]!;
    mode.value += `；虚拟样例指定${designated.name}为两名原告的联系人（${designated.phone}）`;
  }
  return { elements, issues };
}

function claimElements(input: RehearsalInput, preview: RehearsalReview['preview']) {
  const calculation = preview.calculation;
  const principal: RehearsalCandidate[] = calculation ? [{
    id: 'calculated-principal', value: `${formatFen(calculation.principalFen)}元`, origin: 'choice' as const,
    revision: 'r1', verified: true, source: '第五轮已核验事实与所选规则的确定性核算',
  }] : [];
  const interest: RehearsalCandidate[] = calculation ? [{
    id: 'calculated-interest', value: `${formatFen(calculation.interestFen)}元`, origin: 'choice' as const,
    revision: 'r1', verified: true, source: '第五轮已核验事实与所选规则的确定性核算',
  }] : [];
  const total: RehearsalCandidate[] = preview.totalFen === null ? [] : [{
    id: 'calculated-total', value: `${formatFen(preview.totalFen)}元`, origin: 'choice' as const,
    revision: 'r1', verified: true, source: '第五轮诉请分项核算',
  }];
  if (input.rules.claimedFen !== undefined) {
    total.push({
      id: 'claimed-total', value: `${formatFen(input.rules.claimedFen)}元`, origin: 'choice',
      revision: 'r1', verified: preview.totalFen !== null && input.rules.claimedFen === preview.totalFen,
      source: '第五轮律师明确输入的主张总额',
    });
  }
  const elements = [
    element('claim-principal', '尚欠本金请求',
      ['CLM-00', 'CLM-01', ...(input.rules.secured ? ['CLM-04'] : []), 'CLM-08'], principal,
      principal.length ? 'calculated-principal' : null),
    element('claim-interest', '暂计利息请求', ['CLM-00', 'CLM-02', 'CLM-08'], interest,
      interest.length ? 'calculated-interest' : null),
    element('claim-total', '诉请暂计总额', ['CLM-00', 'CLM-08'], total,
      total.length
        ? input.rules.claimedFen === undefined ? 'calculated-total'
          : preview.totalFen !== null && input.rules.claimedFen === preview.totalFen ? 'claimed-total' : null
        : null),
  ];
  const mappings: Record<string, { rowId: string; slots: string[] }> = {
    '违约金': { rowId: 'claim-penalty', slots: ['CLM-00', 'CLM-07', 'CLM-08'] },
    '逾期付款损失': { rowId: 'claim-loss', slots: ['CLM-00', 'CLM-07', 'CLM-08'] },
    '律师费': { rowId: 'claim-lawyer-fee', slots: ['FCT-16', 'FCT-18', 'CLM-00', 'CLM-05', 'CLM-08'] },
    '诉讼费': { rowId: 'claim-litigation-cost', slots: ['CLM-00', 'CLM-06'] },
    '保全费': { rowId: 'claim-preservation-cost', slots: ['CLM-00', 'CLM-06'] },
    '同债保证': { rowId: 'claim-guarantee', slots: ['FCT-14', 'CLM-00', 'CLM-04'] },
    '后续利息': { rowId: 'claim-continuing-interest', slots: ['CLM-00', 'CLM-02'] },
  };
  for (const item of preview.items) {
    if (item.label === '尚欠本金' || item.label === '暂计利息') continue;
    const mapping = mappings[item.label];
    if (!mapping) continue;
    const id = `${mapping.rowId}-selected`;
    const candidate: RehearsalCandidate = {
      id,
      value: `${item.amountFen === null ? '按所选规则续计' : `${formatFen(item.amountFen)}元`}；${item.reason}；${item.included ? '计入' : '不计入'}暂计总额`,
      origin: 'choice', revision: 'r1', verified: true, source: '第五轮诉请选项与确定性核算',
    };
    elements.push(element(mapping.rowId, item.label, mapping.slots, [candidate], id));
  }
  return elements;
}

function evidenceElement(input: RehearsalInput, paymentUsable: boolean): RehearsalElement {
  let candidate: RehearsalCandidate | undefined;
  if (input.rules.evidence === 'existing') {
    candidate = fact(
      'evidence-existing', paymentUsable ? '引用模拟证据目录' : '模拟目录中的第二笔放款项待核',
      'r1', '虚拟材料/模拟证据目录.pdf', 1,
      paymentUsable
        ? '借款合同1份；放款转账回单2份；还本凭证按暂计日列明。'
        : '第二笔放款对应目录项待核，不能作为交付证明。',
      paymentUsable,
    );
  } else if (input.rules.evidence === 'generate') {
    candidate = {
      id: 'evidence-generated',
      value: paymentUsable ? '生成模拟证据目录附件' : '待核第二笔放款后生成模拟目录',
      origin: 'choice', revision: 'r1', verified: paymentUsable, source: '第五轮虚拟证据目录选项',
    };
  } else if (input.rules.evidence === 'noCount') {
    candidate = fact(
      'evidence-no-count', '模拟目录中的放款回单份数待核', 'r1', '虚拟材料/模拟证据目录.pdf', 1,
      '放款转账回单（份数待核）。', false,
    );
  } else if (input.rules.evidence === 'unverified') {
    candidate = fact(
      'evidence-unverified', '放款依据待核验', 'r1', '虚拟材料/模拟证据目录.pdf', 1,
      '放款依据待核验。', false,
    );
  }
  const candidates = candidate ? [candidate] : [];
  return element('evidence-directory', '证据目录', ['FCT-18'], candidates,
    candidate?.verified ? candidate.id : null);
}

function ruleRowId(slots: string[]) {
  if (slots.some(slot => slot.startsWith('AGT-') || slot === 'NP-07')) return 'agency-mode';
  if (slots.includes('FCT-18')) return 'evidence-directory';
  if (slots.includes('CLM-00')) return 'claim-total';
  return 'rules';
}

const paymentDependencyCodes = new Set([
  'VALUE_CONFLICT', 'DECISION_STALE', 'SELECTION_UNVERIFIED',
  'SOURCE_MISSING', 'SOURCE_UNVERIFIED', 'SOURCE_FOREIGN',
]);

/**
 * 只重建服务端固定的虚拟来源并作确定性核对；不读取案卷、名册、网络、系统日期或模型。
 */
export function reviewRehearsal(input: RehearsalInput): RehearsalReview {
  const preview = previewLendingRules(input.rules);
  // 先核对规则本身，避免清空受阻金额时将完整的报价也误判为缺失。
  const rules = rulesElement(input, preview.calculation !== null);
  const payment = reviewPayment2(input);
  const agency = agencyElements(input);
  const paymentBlocked = payment.issues.some(issue => paymentDependencyCodes.has(issue.code)) ||
    input.rules.evidence === 'unverified';
  if (paymentBlocked) {
    if (input.rules.claimedFen !== undefined) {
      preview.issues = preview.issues.filter(issue => !issue.message.startsWith('独立主张总额'));
      preview.issues.push({
        message: `独立主张总额${formatFen(input.rules.claimedFen)}元已保留；放款来源待核，暂不能核算分项或差额。`,
        slots: ['CLM-00', 'CLM-08'],
      });
    }
    preview.calculation = null;
    preview.items = [];
    preview.totalFen = null;
    preview.claims = [];
    preview.summary = '';
    preview.evidence = preview.evidence.filter(line => !line.includes('放款转账回单'));
  }
  if (agency.issues.length) preview.agency = [];
  const elements = [
    ...fixedFactElements(input, payment.element),
    rules,
    ...agency.elements,
    ...claimElements(input, preview),
    evidenceElement(input, !paymentBlocked),
  ];
  const issues = [...payment.issues, ...agency.issues];
  for (const ruleIssue of preview.issues) {
    issues.push({
      code: 'RULE_BLOCKED', rowId: ruleRowId(ruleIssue.slots),
      slots: [...ruleIssue.slots], message: ruleIssue.message,
    });
  }
  if (issues.length) {
    preview.claims = [];
    preview.summary = '';
  }
  return { elements, issues, preview };
}
