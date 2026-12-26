import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { lendingRuleDefaults, type LendingRuleInput, type LendingRulePreview } from '@litigation/shared';
import { strFromU8, unzipSync } from 'fflate';
import { previewLendingRules } from '../modules/drafting/lendingRulePlan.js';
import { generateLendingRuleWord } from '../modules/drafting/lendingRuleWord.js';
import { generateLendingTrial } from '../modules/drafting/lendingTrial.js';
import { scanXmlElementTags } from '../modules/drafting/xmlText.js';

const input: LendingRuleInput = {
  cutoff: '2026-04-20', includeStart: true, includeEnd: true, reduction: 'next', allocation: 'oldest',
  basis: 365, rounding: 'segment', unit: 'lpr', rate: 36500, lprFactor: 100, lpr: 'complete', lprReset: 1,
  secured: true, agency: 'shared', evidence: 'generate', special: 'none', fee: true, penalty: true,
  loss: true, costs: true, continuing: true,
};

const sharedAgency = [
  '有☑', '委托人：沈甲、阿依古丽·星河·云杉·海棠·示例乙', '姓名：程己',
  '单位：A市示例律师事务所　职务：律师　联系电话：010-00000001',
  '代理权限：一般授权□　特别授权☑ 具体详见授权委托书', '无□',
];

function preview(overrides: Partial<LendingRulePreview> = {}): LendingRulePreview {
  return {
    calculation: {
      principalFen: 10_000_000, interestFen: 100_000, differenceFen: 0, matured: true, overdueDays: 20,
      rateLabel: '按一年期LPR×1.00（2026年1月1日3.00%，2026年4月1日3.10%）',
      notes: ['借期与逾期适用同一计息规则', '内部边界不重复计日'],
      rows: [
        { tranche: 1, start: '2026-01-01', end: '2026-01-31', days: 31, baseFen: 8_000_000,
          rateLabel: '一年期LPR×1.00（3.00%）', amountFen: 20_000 },
        { tranche: 2, start: '2026-02-01', end: '2026-02-28', days: 28, baseFen: 4_000_000,
          rateLabel: '一年期LPR×1.00（3.00%）', amountFen: 30_000 },
        { tranche: 1, start: '2026-03-01', end: '2026-03-31', days: 31, baseFen: 7_000_000,
          rateLabel: '一年期LPR×1.00（3.00%）', amountFen: 25_000 },
        { tranche: 1, start: '2026-04-01', end: '2026-04-20', days: 20, baseFen: 6_000_000,
          rateLabel: '一年期LPR×1.00（3.10%）', amountFen: 25_000 },
      ],
    },
    items: [
      { label: '尚欠本金', amountFen: 10_000_000, included: true, reason: '两笔放款扣除已还本金' },
      { label: '暂计利息', amountFen: 100_000, included: true, reason: '按附表计算至指定截止日' },
      { label: '违约金', amountFen: 20_000, included: true, reason: '独立违约金' },
      { label: '逾期付款损失', amountFen: 30_000, included: true, reason: '独立损失' },
      { label: '律师费', amountFen: 200_000, included: true, reason: '金额明确' },
      { label: '诉讼费', amountFen: 50_000, included: false, reason: '另列负担人' },
      { label: '保全费', amountFen: 10_000, included: false, reason: '另列负担人' },
      { label: '同债保证', amountFen: 10_000_000, included: false, reason: '只覆盖本金' },
      { label: '后续利息', amountFen: null, included: false, reason: '暂计范围以外' },
    ],
    totalFen: 10_350_000,
    issues: [],
    claims: [
      '1、判令被告顾丙、魏丁共同向两原告偿还借款本金100,000元。',
      '2、判令被告顾丙、魏丁共同向两原告支付利息暂计1,000元（具体计算方式详见附表）。',
      '3、判令被告顾丙、魏丁共同向两原告支付违约金200元。',
      '4、判令被告顾丙、魏丁共同向两原告支付逾期付款损失300元。',
      '5、判令被告顾丙、魏丁共同向两原告支付律师费2,000元。',
      '6、判令被告方戊仅就尚欠本金向两原告承担连带保证责任。',
      '7、判令被告顾丙、魏丁共同负担本案诉讼费500元、保全费100元。',
    ],
    summary: '以上诉讼请求暂计人民币103,500元（截至2026年4月20日）。',
    agency: sharedAgency,
    evidence: [
      '借款合同（1份）　证明借款期限、利率及还款约定。',
      '放款转账回单（2份）　证明两笔款项的交付。',
      '还本凭证（2份）　证明2月28日及4月10日的还本。',
      '保证合同（1份）　证明方戊的保证方式和本金范围。',
    ],
    ...overrides,
  };
}

function renumberClaims(claims: string[]) {
  return claims.map((claim, index) => claim.replace(/^\d+、/, `${index + 1}、`));
}

function documentXml(buffer: Buffer) {
  const files = unzipSync(buffer);
  const xml = strFromU8(files['word/document.xml']);
  scanXmlElementTags(xml);
  return { files, xml };
}

function text(xml: string) {
  return Array.from(xml.matchAll(/<w:t\b[^>]*>(.*?)<\/w:t>/gs), match => match[1]).join('');
}

function cellTexts(xml: string) {
  return Array.from(xml.matchAll(/<w:tc\b.*?<\/w:tc>/gs), ([cell]) => text(cell));
}

test('第五轮虚拟预览生成连续主表、同源计息附表和另附证据目录', () => {
  const word = generateLendingRuleWord(input, preview());
  assert.deepEqual(word, generateLendingRuleWord(input, preview()));
  const { files, xml } = documentXml(word);
  const tables = xml.match(/<w:tbl>.*?<\/w:tbl>/gs)!;
  assert.equal(tables.length, 3);
  assert.equal(xml.match(/<w:sectPr\b/g)?.length, 1);
  assert.match(text(tables[0]), /1、判令.*2、判令.*7、判令.*以上诉讼请求暂计人民币103,500元/s);
  assert.match(text(tables[0]), /本金100,000元.*利息1,000元.*违约金200元.*逾期付款损失300元.*律师费2,000元/s);
  assert.match(text(tables[0]), /诉讼费500元、保全费100元.*103,500元/s);
  assert.match(text(tables[0]), /详见证据目录/);
  assert.match(xml, /附表一　计息明细表/);
  assert.match(text(tables[1]), /2026-01-01.*2026-04-20.*1000\.00/);
  assert.match(text(tables[2]), /序号.*证据名称、份数及证明目的.*借款合同.*保证合同/s);
  assert.match(xml, /具状人（签字、盖章）：.*日期：.*附表一　计息明细表.*证据目录/s);
  assert.equal(xml.match(/<w:pageBreakBefore\/>/g)?.length, 2);
  for (const [run] of xml.matchAll(/<w:r>.*?<\/w:r>/gs)) {
    assert.match(run, /w:ascii="宋体" w:hAnsi="宋体" w:eastAsia="宋体" w:cs="宋体"/);
  }
  assert.doesNotMatch(strFromU8(files['word/settings.xml']), /docVar|commondata/);
  assert.doesNotMatch(strFromU8(files['docProps/core.xml']), /creator|lastModifiedBy/);
  assert.doesNotMatch(strFromU8(files['docProps/custom.xml']), /<property/);
});

test('代理模式逐名替换原告联系电话，并完整使用预览代理栏', () => {
  const modes: Array<[LendingRuleInput['agency'], string[], string[]]> = [
    ['shared', ['010-00000001', '010-00000001'], sharedAgency],
    ['separate', ['010-00000001', '010-00000002'], ['有☑', '委托人：沈甲', '姓名：程己',
      '单位：A市示例律师事务所　职务：律师　联系电话：010-00000001', '代理权限：一般授权□　特别授权☑ 具体详见授权委托书',
      '委托人：阿依古丽·星河·云杉·海棠·示例乙', '姓名：许庚',
      '单位：A市示例律师事务所　职务：律师　联系电话：010-00000002', '代理权限：一般授权☑　特别授权□', '无□']],
    ['multiple', ['010-00000002', '010-00000002'], ['有☑', '委托人：沈甲、阿依古丽·星河·云杉·海棠·示例乙',
      '姓名：程己', '单位：A市示例律师事务所　职务：律师　联系电话：010-00000001',
      '代理权限：一般授权□　特别授权☑ 具体详见授权委托书', '委托人：沈甲、阿依古丽·星河·云杉·海棠·示例乙',
      '姓名：许庚', '单位：A市示例律师事务所　职务：律师　联系电话：010-00000002',
      '代理权限：一般授权☑　特别授权□', '无□']],
    ['none', ['', ''], ['有□', '姓名：', '单位：　　　职务：　　　联系电话：', '代理权限：一般授权□　特别授权□', '无☑']],
  ];
  for (const [agency, phones, agencyLines] of modes) {
    const xml = documentXml(generateLendingRuleWord({ ...input, agency }, preview({ agency: agencyLines }))).xml;
    const cells = cellTexts(xml.match(/<w:tbl>.*?<\/w:tbl>/s)![0]);
    const plaintiffs = ['沈甲', '阿依古丽·星河·云杉·海棠·示例乙'].map(name => cells.find(cell => cell.startsWith('姓名：' + name))!);
    phones.forEach((phone, index) => assert.match(plaintiffs[index], new RegExp('联系电话：' + phone + '住所地')));
    const agent = cells.find(cell => cell.includes(agencyLines.join('')))!;
    assert.ok(agent);
  }
});

test('截止日前未发生的第二次还本不进入正文，非生成模式不附证据目录', () => {
  const earlyInput = { ...input, cutoff: '2026-04-05', evidence: 'existing' as const };
  const earlyPreview = preview({
    evidence: ['借款合同（1份）　证明借款期限、利率及还款约定。'],
    summary: '以上诉讼请求暂计人民币103,500元（截至2026年4月5日）。',
  });
  const xml = documentXml(generateLendingRuleWord(earlyInput, earlyPreview)).xml;
  assert.match(xml, /2026年2月28日.*归还本金10,000元/);
  assert.doesNotMatch(xml, /2026年4月10日.*归还本金/);
  assert.doesNotMatch(xml, /两次还款均只抵扣本金/);
  assert.match(xml, /上述还款均只抵扣本金/);
  assert.equal(xml.match(/<w:tbl>/g)?.length, 2);
  assert.doesNotMatch(xml, /证据名称、份数及证明目的/);
});

test('无担保输入不残留保证人、保证诉请或保证事实', () => {
  const unsecured = { ...input, secured: false };
  const p = preview({
    items: preview().items.filter(item => item.label !== '同债保证'),
    claims: renumberClaims(preview().claims.filter(claim => !claim.includes('方戊'))),
    evidence: preview().evidence.filter(line => !line.includes('保证合同')),
  });
  const xml = documentXml(generateLendingRuleWord(unsecured, p)).xml;
  assert.doesNotMatch(xml, /方戊|保证合同（|连带保证责任/);
  assert.ok(cellTexts(xml).some(cell => cell.startsWith('是□　签订时间：　保证人：') && cell.endsWith('否☑')));
  assert.ok(cellTexts(xml).some(cell => cell === '担保人：担保物：'));
});

test('零固定利率且不续计可以下载，主表不生成继续计息请求', () => {
  const zeroInput = { ...input, unit: 'year' as const, rate: 0, continuing: false };
  const base = preview();
  const zeroPreview = preview({
    calculation: {
      ...base.calculation!, interestFen: 0, rateLabel: '按固定年利率0%',
      rows: base.calculation!.rows.map(row => ({ ...row, rateLabel: '固定年利率0%', amountFen: 0 })),
    },
    items: base.items
      .filter(item => item.label !== '后续利息')
      .map(item => item.label === '暂计利息' ? { ...item, amountFen: 0 } : item),
    totalFen: 10_250_000,
    claims: renumberClaims(base.claims.filter(claim => !claim.includes('利息暂计')),
    ),
    summary: '以上诉讼请求暂计人民币102,500元（截至2026年4月20日）。',
  });
  const xml = documentXml(generateLendingRuleWord(zeroInput, zeroPreview)).xml;
  assert.match(xml, /尚欠利息0元/);
  assert.match(xml, /是否请求支付至实际清偿之日止：是□　否☑/);
  assert.doesNotMatch(xml, /续计|自2026年4月21日起|至本金实际清偿之日止/);
});

test('日利率附表直接按日计算，不写一年天数折算', () => {
  const dailyInput = { ...input, unit: 'day' as const, rate: 100 };
  const base = preview();
  const dailyPreview = preview({
    calculation: {
      ...base.calculation!, rateLabel: '按固定日利率0.01%',
      rows: base.calculation!.rows.map(row => ({ ...row, rateLabel: '固定日利率0.01%' })),
    },
  });
  const xml = documentXml(generateLendingRuleWord(dailyInput, dailyPreview)).xml;
  assert.match(xml, /按日利率直接计算/);
  assert.doesNotMatch(xml, /按一年365天折算/);
});

test('LPR 在4月15日重定价时，只写截止日前实际使用的1月报价', () => {
  const lprInput: LendingRuleInput = {
    ...lendingRuleDefaults, cutoff: '2026-04-10', unit: 'lpr', lpr: 'missing', lprReset: 15,
    continuing: false,
  };
  const actual = previewLendingRules(lprInput);
  assert.deepEqual(actual.issues, []);
  const xml = documentXml(generateLendingRuleWord(lprInput, actual)).xml;
  assert.match(xml, /2026-01-01一年期LPR 3\.00%/);
  assert.doesNotMatch(xml, /3\.10%|2026-04-01一年期LPR/);
  const [main, sheet] = xml.match(/<w:tbl>.*?<\/w:tbl>/gs)!;
  assert.match(text(main), /各期报价及生效日详见附表一/);
  assert.match(text(sheet), /LPR 3\.00% × 1\.00年利率 3\.00%/);
  const notes = Array.from(xml.matchAll(/<w:p\b.*?<\/w:p>/gs), ([paragraph]) => text(paragraph))
    .filter(line => line.includes('一年期LPR') || line.startsWith('2026-01-01放款'));
  assert.ok(notes.length >= 2);
  assert.doesNotMatch(notes.join(''), /。；|。。/);
});

test('存在问题或关键预览内容缺失时拒绝下载', () => {
  const bad: LendingRulePreview[] = [
    preview({ issues: [{ message: '请核对', slots: ['CLM-00'] }] }),
    preview({ calculation: null }), preview({ items: [] }), preview({ totalFen: null }),
    preview({ claims: [] }), preview({ summary: '' }), preview({ agency: [] }), preview({ evidence: [] }),
  ];
  for (const value of bad) assert.throws(() => generateLendingRuleWord(input, value), /核对|缺失|完整|不一致/);
});

test('抽取公共模板与打包逻辑后旧试填下载件保持字节不变', () => {
  const sha = (value: Buffer) => createHash('sha256').update(value).digest('hex');
  assert.equal(sha(generateLendingTrial({ secondPayment: 80000, repaid: 50000 })),
    'a2e61a74ef0ffa44e0ee8a2279ff0e86748d2f6dde4364dbe5e3d9e5259df6c4');
  assert.equal(sha(generateLendingTrial({ secondPayment: 80000, repaid: 50000, scenario: 'round4' })),
    '05f7a9fcb1a8d5a703065b2a78741f1a559d596703d348d8c4d7e936ba375284');
});
