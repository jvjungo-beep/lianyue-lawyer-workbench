import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_FILING_APPROVER, FILING_PROXY_TRIAL_OPTIONS, FILING_PUBLIC_INTEREST_OPTIONS,
  defaultFilingDraft, localDateString, makeFilingDraft, parseMoneyToCents, resolveFilingFee
} from '@litigation/shared';
import type { LawyerProfile } from '@litigation/shared';
import {
  KINGLEX_CATEGORY_OPTIONS, categoryOptionsFor, makeFixedFeePlan, moneyFromCents,
  uniqueCategoryPathForCause, workflowStatusFromPage
} from './kinglexFiling';
import {
  attachPartyMatches, buildConflictEvidence, buildDuplicateEvidence, buildFinalFormSummary,
  confirmedSaveTarget, currentGenerationResult, defaultRetainerTargetDir, generatedDirectory,
  generatedFilePath, generationInputFingerprint, intakeCaseError, intakeDocumentError, intakeFeeError,
  legalAidEvidenceFromOpenForm, observedPartyDefaults, resolveSelectedLawyerIds, restorePartyMatches,
  type IntakeObservedParties
} from './intake';

function syntheticInput() {
  return {
    applicant: '合成承办', leadLawyer: '合成律师', category: 'civil' as const, caseTitle: '合成案', causeOfAction: '服务合同纠纷',
    stage: '一审', position: 'plaintiff' as const, attorney: '合成承办', team: '合成团队', acceptDate: '2026-11-30',
    categoryPath: '民事/合同纠纷/服务合同纠纷', scopeStages: '一审、二审', businessSupervisor: '合成主管', sourceOriginator: '合成开拓人',
    allocationReview: '合成无分配', proxyPermission: 'general' as const, subjectAmount: '120000.55', subjectAmountReason: '', feeMode: 'fixed' as const, feeAmount: '80,000.00',
    upfrontFee: '', riskRate: '', paymentMethod: 'one_time' as const, receivableCondition: '合成约定',
    feePlans: makeFixedFeePlan(8000000, '合成约定'), planDifferenceReason: '', foreign: false, publicInterest: false, publicInterestKind: 'non_public' as const, legalAid: false, legalAidDisabledEvidence: '',
    clients: [{ name: '合成甲', aliases: [] }], opponents: [{ name: '合成乙', aliases: [] }], noOpponentReason: '',
    clientMatch: 'matched' as const, clientReference: '合成档案', conflictCleared: false, conflictEvidence: '',
    duplicateOutcome: 'unchecked' as const, duplicateEvidence: '', existingProjectId: '', groupConfirmed: false, formReviewed: false,
    reviewer: '合成承办', localDate: '2026-11-30', testNote: '合成测试标记'
  };
}

test('金额按分精确保留，接受常见千分位和万元，拒绝不完整解析', () => {
  assert.equal(parseMoneyToCents('80,000元'), 8000000);
  assert.equal(parseMoneyToCents('1280.50元'), 128050);
  assert.equal(parseMoneyToCents('0.01'), 1);
  assert.equal(parseMoneyToCents('0.1万元'), 100000);
  assert.equal(parseMoneyToCents('8万'), 8000000);
  assert.equal(parseMoneyToCents(''), null);
  for (const value of ['1.005', '1e5', '-1', '前期3万元加回款5%', '八十万', '0x10']) {
    assert.throws(() => parseMoneyToCents(value), /金额/);
  }
  assert.equal(moneyFromCents(128050), '1280.50');
  assert.deepEqual(makeFixedFeePlan(128050, '合成条件')[0].amountCents, 128050);
});

test('受理日期使用本机日历日，而非 UTC 前一天', () => {
  assert.equal(localDateString(new Date(2026, 10, 30, 1)), '2026-11-30');
});

test('页面和批准共用同一完整字段来源，不编造查重或利冲依据', () => {
  const base = syntheticInput();
  const draft = makeFilingDraft(base);
  assert.equal(draft.feeAmountCents, 8000000);
  assert.equal(draft.subjectAmountCents, 12000055);
  assert.equal(draft.businessSupervisor, '合成主管');
  assert.deepEqual(draft.scopeStages, ['一审', '二审']);
  assert.equal(draft.duplicate.evidence, '');
  assert.equal(draft.conflict.reviewer, '');
  assert.equal(draft.conflict.checkedAt, '');
  assert.equal(draft.testNote, '合成测试标记');
  assert.deepEqual(makeFilingDraft({ ...base, category: 'retainer', opponents: [], noOpponentReason: '合成常法无对方' }).opponents, []);
  assert.throws(() => makeFilingDraft({ ...base, riskRate: '101', feeMode: 'risk' }), /风险比例/);
});

test('流程状态只允许明确映射，不能靠包含文字猜测', () => {
  assert.equal(workflowStatusFromPage('审批中'), 'pending');
  assert.equal(workflowStatusFromPage('状态：已通过'), 'approved');
  assert.throws(() => workflowStatusFromPage('某案审批中，请查看'), /准确选择/);
});

test('固定与半风险共用费用来源，字段互斥且旧风险草稿不猜前期金额', () => {
  const base = syntheticInput();
  const fixed = makeFilingDraft({ ...base, feeAmount: '80000', upfrontFee: '999', riskRate: '88' });
  assert.equal(fixed.feeAmountCents, 8000000);
  assert.equal(fixed.secondInstanceFeeCents, null);
  assert.equal(fixed.upfrontFeeCents, null);
  assert.equal(fixed.riskPercent, null);
  assert.equal(fixed.feeTerms, '固定收费：80000元');

  const fee = resolveFilingFee({ feeMode: 'risk', feeAmount: '999999', upfrontFee: '30000', riskRate: '5%' });
  const risk = makeFilingDraft({ ...base, feeMode: 'risk', feeAmount: '999999', upfrontFee: '30000', riskRate: '5%', paymentMethod: 'installments' });
  assert.equal(risk.feeAmountCents, null);
  assert.equal(risk.upfrontFeeCents, 3000000);
  assert.equal(risk.riskPercent, 5);
  assert.equal(risk.paymentMethod, '');
  assert.deepEqual(risk.feePlans, []);
  assert.equal(fee.feeDesc, '前期30000元，按执行回款5%');
  assert.equal(fee.upfrontFee, '30000元');
  assert.equal(fee.riskRate, '5%');
  assert.equal(risk.feeTerms, fee.feeDesc);

  const legacy = makeFilingDraft({ ...base, feeMode: 'risk', upfrontFee: '', riskRate: '5%' });
  assert.equal(legacy.upfrontFeeCents, null);
  assert.equal(legacy.feeTerms, '', '缺前期金额时不生成看似完整的费用条款');
});

test('固定收费二审阶段律师费按分保存，JSON 草稿往返不丢；风险收费不携带', () => {
  const base = syntheticInput();
  const fixed = makeFilingDraft({ ...base, secondInstanceFee: '18,000元' });
  assert.equal(fixed.feeAmountCents, 8000000);
  assert.equal(fixed.secondInstanceFeeCents, 1800000);
  const restored = JSON.parse(JSON.stringify(fixed)) as typeof fixed;
  assert.equal(restored.secondInstanceFeeCents, 1800000);
  assert.equal(makeFilingDraft({ ...base, secondInstanceFee: '' }).secondInstanceFeeCents, null);
  const risk = makeFilingDraft({ ...base, feeMode: 'risk', upfrontFee: '30000', riskRate: '5%', secondInstanceFee: '18000' });
  assert.equal(risk.secondInstanceFeeCents, null, '风险收费草案不得携带固定二审阶段字段');
  assert.throws(() => makeFilingDraft({ ...base, secondInstanceFee: '待定' }), /二审阶段律师费/);
  assert.throws(() => makeFilingDraft({ ...base, secondInstanceFee: '0' }), /二审阶段律师费必须大于 0/);
});

test('真实类别、审级、公益三态与默认审批人均有结构化来源', () => {
  assert.equal(KINGLEX_CATEGORY_OPTIONS.length, 143);
  assert.equal(new Set(KINGLEX_CATEGORY_OPTIONS).size, 143);
  assert.ok(categoryOptionsFor('civil').includes('民事案件>合同纠纷>服务合同纠纷'));
  assert.equal(uniqueCategoryPathForCause('civil', '服务合同纠纷'), '民事案件>合同纠纷>服务合同纠纷');
  assert.equal(uniqueCategoryPathForCause('civil', '不存在的合成案由'), '');
  const nonLit = makeFilingDraft({ ...syntheticInput(), category: 'non_litigation', categoryPath: '非诉/专项>公司业务>其他公司业务' });
  assert.deepEqual(nonLit.categoryPath, ['非诉/专项', '公司业务', '其他公司业务']);
  assert.equal(FILING_PROXY_TRIAL_OPTIONS.length, 21);
  assert.equal(new Set(FILING_PROXY_TRIAL_OPTIONS.map((option) => option.label)).size, 21);
  assert.deepEqual(FILING_PUBLIC_INTEREST_OPTIONS.map((option) => option.pageValue), ['0', '1', '2']);
  const publicInterest = makeFilingDraft({ ...syntheticInput(), publicInterest: false, publicInterestKind: 'with_subsidy' });
  assert.equal(publicInterest.caseFlags.publicInterest, true);
  assert.equal(publicInterest.caseFlags.publicInterestKind, 'with_subsidy');
  assert.deepEqual(defaultFilingDraft('civil').approver, { ...DEFAULT_FILING_APPROVER });
  assert.deepEqual(defaultFilingDraft('civil').scopeStages, [], '无当前阶段时不擅自默认审级');
});

function testLawyer(id: string, name: string, isDefault = false): LawyerProfile {
  return {
    id, name, isDefault, phone: '10000000000', title: '律师', sortOrder: 0,
    createdAt: '2026-12-01', updatedAt: '2026-12-01'
  };
}

test('利冲与查重依据只生成真实对象、日期和实际返回条数，不自动生成人工结论', () => {
  const conflict = buildConflictEvidence({
    checkedParties: ['合成甲', '合成乙'], resultText: '合成页面结果原文'
  }, '2026-12-01');
  assert.match(conflict, /实际回读 2 人/);
  assert.match(conflict, /合成甲、合成乙/);
  assert.match(conflict, /2026-12-01/);
  assert.match(conflict, /合成页面结果原文/);
  assert.equal(buildConflictEvidence({ checkedParties: [] }, '2026-12-01'), '');

  const empty = buildDuplicateEvidence({ caseName: '合成案', total: 0, records: [] }, '2026-12-01');
  assert.match(empty, /实际返回记录：0 条/);
  assert.match(empty, /是否重复由承办律师另行勾选结论/);
  assert.doesNotMatch(empty, /确认不是重复项目/);
  const records = [{ caseId: 'P-1', caseName: '候选一' }, { caseId: 'P-2', caseName: '候选二' }];
  const duplicate = buildDuplicateEvidence({ caseName: '合成案', total: 5, records }, '2026-12-01');
  assert.match(duplicate, /实际返回记录：2 条；接口报告总数：5 条/);
  assert.match(duplicate, /候选二（P-2）/);
});

test('保存位置一次确认使用预填本案目录，文书输入、律师或目录变化均作废旧结果', () => {
  const defaultDir = defaultRetainerTargetDir('/临时仓/合成案/');
  assert.equal(defaultDir, '/临时仓/合成案/01_基础信息与代理手续/01_委托合同与授权委托书');
  assert.equal(confirmedSaveTarget('/临时仓/合成案', ''), defaultDir);
  assert.equal(confirmedSaveTarget('/临时仓/合成案', ' /其他目录 '), '/其他目录');
  assert.throws(() => confirmedSaveTarget('', ''), /本案目录/);

  const result = {
    success: true, batchDirRelPath: '01_基础信息与代理手续/01_委托合同与授权委托书',
    files: [{ fileName: '委托书.docx', kind: 'docx', role: '授权', relPath: '01_基础信息与代理手续/01_委托合同与授权委托书/委托书.docx' }],
    pendingItems: ['法定代表人待补'], errors: []
  };
  assert.equal(generatedDirectory('/临时仓/合成案', result), `${defaultDir}`);
  assert.equal(generatedFilePath('/临时仓/合成案', result, result.files[0]), `${defaultDir}/委托书.docx`);
  const external = { ...result, batchDirRelPath: '/外置合成目录', files: [{ ...result.files[0], relPath: '' }] };
  assert.equal(generatedFilePath('/临时仓/合成案', external, external.files[0]), '/外置合成目录/委托书.docx');

  const base = { client: '甲', lawyerIds: ['L1'], targetDir: defaultDir, feeAmount: '80000' };
  const fingerprint = generationInputFingerprint(base);
  assert.equal(currentGenerationResult('当前结果', fingerprint, generationInputFingerprint({ ...base })), '当前结果');
  for (const changed of [{ ...base, client: '乙' }, { ...base, lawyerIds: ['L2'] }, { ...base, targetDir: '/其他目录' }]) {
    assert.equal(currentGenerationResult('过期结果', fingerprint, generationInputFingerprint(changed)), null);
  }
});

test('名册恢复只接受唯一精确姓名，必填和费用由 UI 纯函数先行阻断', () => {
  const lawyers = [testLawyer('L1', '合成律师', true), testLawyer('L2', '重名'), testLawyer('L3', '重名')];
  assert.deepEqual(resolveSelectedLawyerIds('合成律师', lawyers), ['L1']);
  assert.throws(() => resolveSelectedLawyerIds('重名', lawyers), /唯一精确匹配/);
  assert.throws(() => resolveSelectedLawyerIds('缺失律师', lawyers), /唯一精确匹配/);
  assert.deepEqual(resolveSelectedLawyerIds('', lawyers), ['L1']);

  assert.match(intakeCaseError({ caseName: '合成案', category: 'civil', causeOfAction: '', stage: '一审', opponentNames: '乙' }), /案由/);
  assert.match(intakeCaseError({ caseName: '合成案', category: 'criminal', causeOfAction: '诈骗罪', stage: '侦查', opponentNames: '' }), /被告人/);
  assert.match(intakeCaseError({ caseName: '合成案', category: 'civil', causeOfAction: '服务合同纠纷', stage: '', opponentNames: '乙' }), /不再默认一审/);
  const documentBase = {
    clientNames: '甲', opponentNames: '乙', causeOfAction: '服务合同纠纷', stage: '一审',
    lawyerCount: 1, counselStart: '', counselEnd: '', counselTerm: ''
  };
  assert.match(intakeDocumentError({ ...documentBase, category: 'civil', partyType: '' }), /主体类型/);
  assert.equal(intakeDocumentError({ ...documentBase, category: 'civil', partyType: 'individual' }), '');
  assert.match(intakeDocumentError({ ...documentBase, category: 'retainer', partyType: '' }), /起止日期和顾问期限/);
  assert.equal(intakeFeeError({ feeMode: 'fixed', feeAmount: '80000', upfrontFee: '', riskRate: '' }), '');
  assert.match(intakeFeeError({ feeMode: 'fixed', feeAmount: '0', upfrontFee: '', riskRate: '' }), /大于 0/);
  assert.match(intakeFeeError({ feeMode: 'risk', feeAmount: '', upfrontFee: '', riskRate: '5' }), /前期金额/);
});

const observedParties: IntakeObservedParties = {
  allMatched: true, clientMatch: '', clientReference: '官方客户档案 C-1',
  allocationReview: '无另行分配', sourceOriginator: '真实回读开拓人',
  parties: [
    { role: 'client', name: '合成甲', officialId: 'C-1', matchSource: '模拟官方档案', matchEvidence: '官方唯一精确匹配' },
    { role: 'opponent', name: '合成乙', officialId: 'O-1', matchSource: '模拟官方档案', matchEvidence: '官方对方档案回读' }
  ]
};

test('open-form 逐人回读写入并恢复草稿，最终摘要缺任一真实回读都阻断', () => {
  const defaults = observedPartyDefaults(observedParties);
  assert.equal(defaults.clientMatch, 'matched');
  assert.equal(defaults.allocationReview, '无另行分配');
  assert.equal(defaults.sourceOriginator, '真实回读开拓人');
  assert.equal(observedPartyDefaults({ ...observedParties, allMatched: false }).clientMatch, '');
  assert.equal(observedPartyDefaults({ ...observedParties, allocationReview: '合办人员：合成丙' }).allocationReview, '');

  const attached = attachPartyMatches([{ name: '合成甲', aliases: [] }], [{ name: '合成乙', aliases: [] }], observedParties.parties);
  assert.equal(attached.clients[0].officialId, 'C-1');
  assert.equal(attached.opponents[0].matchEvidence, '官方对方档案回读');
  const draft = makeFilingDraft({ ...syntheticInput(), clients: attached.clients, opponents: attached.opponents });
  assert.deepEqual(restorePartyMatches(draft), observedParties.parties);

  const binding = { fingerprint: 'fixture-fingerprint', runId: 'fixture-run', projectId: 'fixture-project' };
  const savedParties = observedParties.parties.map((party) => ({
    ...party, matchEvidence: `回读 ${party.name} ${party.officialId} ${binding.fingerprint} ${binding.runId} ${binding.projectId}`
  }));
  const facts = {
    message: '真实表单原文', routeSummary: '审批链：合成审批人',
    observedParties: { ...observedParties, binding, parties: savedParties },
    ...binding, formFacts: { casebrief: '模拟案件', acceptDate: '2026-12-01' }
  };
  const summary = buildFinalFormSummary(facts);
  assert.match(summary, /真实表单原文/);
  assert.match(summary, /C-1/);
  assert.match(summary, /审批链：合成审批人/);
  assert.equal(buildFinalFormSummary({ ...facts, routeSummary: '' }), '');
  assert.equal(buildFinalFormSummary({ ...facts, observedParties: { ...observedParties, allMatched: false } }), '');
  assert.equal(buildFinalFormSummary({ ...facts, message: '' }), '');
  assert.equal(buildFinalFormSummary({ ...facts, projectId: 'previous-project' }), '');
  assert.equal(buildFinalFormSummary({ ...facts, formFacts: {} }), '');
});

test('法援禁用依据只能来自真实提示，禁用不映射成非法援', () => {
  const evidence = legalAidEvidenceFromOpenForm({ message: '官方提示：请先选择公益项目', disabledFields: ['是否法援'] });
  assert.match(evidence, /官方提示：请先选择公益项目/);
  assert.equal(legalAidEvidenceFromOpenForm({ message: '普通表单说明', disabledFields: [] }), '');
});
