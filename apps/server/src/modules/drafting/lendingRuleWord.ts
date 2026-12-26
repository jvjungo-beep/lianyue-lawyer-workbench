import { lawyers, maturity, repayments, tranches } from './lendingRuleFixture.js';
import type {
  LendingRuleCalculation,
  LendingRuleInput,
  LendingRuleItem,
  LendingRulePreview,
} from '@litigation/shared';
import { strFromU8, strToU8 } from 'fflate';
import { formatFen } from './lendingClaims.js';
import { buildLendingParties, round4Parties } from './lendingParties.js';
import {
  fillLendingDocument,
  lendingCommonCells,
  loadLendingDocumentTemplate,
  packageLendingDocument,
} from './lendingTrial.js';
import { encodeXmlText } from './xmlText.js';

const mainPart = 'word/document.xml';
const plaintiffs = round4Parties.plaintiffs.map(party => party.name);
const borrowers = round4Parties.borrowers.map(party => party.name);
const guarantor = round4Parties.guarantors[0].name;
const itemLabels = new Set([
  '尚欠本金', '暂计利息', '违约金', '逾期付款损失', '律师费',
  '诉讼费', '保全费', '同债保证', '后续利息',
]);

type ReadyPreview = LendingRulePreview & {
  calculation: LendingRuleCalculation;
  totalFen: number;
};

function reject(message: string): never {
  throw Object.assign(new Error(message), { statusCode: 422 });
}

function dateText(iso: string) {
  const [year, month, day] = iso.split('-').map(Number);
  return `${year}年${month}月${day}日`;
}

const money = (fen: number) => formatFen(fen) + '元';

function fixedFen(fen: number) {
  if (!Number.isSafeInteger(fen) || fen < 0) reject('计息附表金额不完整');
  const digits = String(fen).padStart(3, '0');
  return digits.slice(0, -2) + '.' + digits.slice(-2);
}

function expectedItem(
  items: Map<string, LendingRuleItem>,
  label: string,
  present: boolean,
  amountFen: number | null,
  included: boolean,
) {
  const item = items.get(label);
  if (!present) {
    if (item) reject(`预览中的${label}与选项不一致`);
    return;
  }
  if (!item || item.amountFen !== amountFen || item.included !== included || !item.reason.trim()) {
    reject(`预览中的${label}内容不完整`);
  }
}

function validatePreview(input: LendingRuleInput, preview: LendingRulePreview): ReadyPreview {
  if (input.unit === 'lpr' && input.lprReset === undefined) {
    reject('LPR 调整生效日缺失');
  }
  if (preview.issues.length) {
    reject(preview.issues.map(issue => issue.message).filter(Boolean).join('；') || '请核对规则预览');
  }
  const calculation = preview.calculation;
  if (!calculation || !Number.isSafeInteger(preview.totalFen) || preview.totalFen! < 0) {
    reject('规则预览缺失计算结果或标的总额');
  }
  if (!calculation.matured) reject('借款尚未到期，本轮暂停下载');
  if (!Number.isSafeInteger(calculation.principalFen) || calculation.principalFen < 0 ||
      !Number.isSafeInteger(calculation.interestFen) || calculation.interestFen < 0 ||
      !Number.isSafeInteger(calculation.differenceFen) ||
      !Number.isSafeInteger(calculation.overdueDays) || calculation.overdueDays < 0 ||
      !calculation.rateLabel.startsWith('按') || !calculation.rows.length || !calculation.notes.length ||
      calculation.notes.some(note => !note.trim())) {
    reject('规则预览缺失完整的本金、利息、利率或计息分段');
  }
  let rowTotal = 0;
  for (const row of calculation.rows) {
    if (!Number.isInteger(row.tranche) || row.tranche < 1 ||
        !/^2026-\d\d-\d\d$/.test(row.start) || !/^2026-\d\d-\d\d$/.test(row.end) ||
        !Number.isInteger(row.days) || row.days < 0 || !Number.isSafeInteger(row.baseFen) || row.baseFen < 0 ||
        !Number.isSafeInteger(row.amountFen) || row.amountFen < 0 || !row.rateLabel.trim()) {
      reject('规则预览的计息附表行不完整');
    }
    rowTotal += row.amountFen;
    if (!Number.isSafeInteger(rowTotal)) reject('规则预览的计息附表金额超出范围');
  }
  if (calculation.interestFen - rowTotal !== calculation.differenceFen) {
    reject('规则预览的计息附表与暂计利息不一致');
  }
  if (!preview.items.length) reject('规则预览缺失标的明细');
  const items = new Map<string, LendingRuleItem>();
  for (const item of preview.items) {
    if (!itemLabels.has(item.label) || items.has(item.label) ||
        (item.amountFen !== null && (!Number.isSafeInteger(item.amountFen) || item.amountFen < 0)) ||
        !item.reason.trim()) {
      reject('规则预览的标的明细不完整或重复');
    }
    items.set(item.label, item);
  }
  expectedItem(items, '尚欠本金', true, calculation.principalFen, true);
  expectedItem(items, '暂计利息', true, calculation.interestFen, true);
  expectedItem(items, '违约金', input.penalty, 20_000, true);
  expectedItem(items, '逾期付款损失', input.loss, 30_000, true);
  expectedItem(items, '律师费', input.fee, 200_000, true);
  expectedItem(items, '诉讼费', input.costs, 50_000, false);
  expectedItem(items, '保全费', input.costs, 10_000, false);
  expectedItem(items, '同债保证', input.secured, calculation.principalFen, false);
  const continuing = input.continuing && (input.unit === 'lpr' || input.rate > 0);
  if (input.continuing && !continuing) reject('零利率不能生成继续计息请求');
  expectedItem(items, '后续利息', continuing, null, false);
  if ((input.penalty || input.loss) && input.cutoff < '2026-04-01') {
    reject('违约金和逾期付款损失在截止日前尚未发生');
  }
  const total = preview.items.reduce((sum, item) => {
    if (!item.included) return sum;
    if (item.amountFen === null) reject('计入标的总额的项目缺失金额');
    const next = sum + item.amountFen;
    if (!Number.isSafeInteger(next)) reject('标的总额超出范围');
    return next;
  }, 0);
  if (total !== preview.totalFen) reject('标的明细与标的总额不一致');

  if (!preview.claims.length || !preview.claims.every((claim, index) =>
    claim.trim().startsWith(`${index + 1}、`) && claim.trim().length > 3)) {
    reject('诉讼请求缺失或编号不连续');
  }
  const claims = preview.claims.join('\n');
  if (!claims.includes('借款本金') || !claims.includes(formatFen(calculation.principalFen)) ||
      ((calculation.interestFen > 0 || continuing) && !claims.includes('利息')) ||
      (input.penalty && !claims.includes('违约金')) || (input.loss && !claims.includes('逾期付款损失')) ||
      (input.fee && !claims.includes('律师费')) ||
      (input.secured && (!claims.includes(guarantor) || !claims.includes('保证责任'))) ||
      (!input.secured && (claims.includes(guarantor) || claims.includes('保证责任'))) ||
      (input.costs && (!claims.includes('诉讼费') || !claims.includes('保全费'))) ||
      (!input.continuing && /续计|实际清偿之日/.test(claims))) {
    reject('诉讼请求与标的明细或责任范围不一致');
  }
  if (!preview.summary.trim() || !preview.summary.includes(formatFen(preview.totalFen)) ||
      !preview.summary.includes(dateText(input.cutoff))) {
    reject('诉讼请求末行与标的总额或截止日不一致');
  }
  if (!preview.agency.length || preview.agency.some(line => !line.trim()) || input.agency === 'unknown') {
    reject('代理人栏内容不完整');
  }
  const represented = input.agency === 'none'
    ? preview.agency[0] === '有□' && preview.agency.at(-1) === '无☑'
    : preview.agency[0] === '有☑' && preview.agency.at(-1) === '无□';
  if (!represented) reject('代理人栏勾选与委托方式不一致');
  if (input.evidence === 'generate' && (!preview.evidence.length || preview.evidence.some(line => !line.trim()))) {
    reject('生成证据目录所需内容缺失');
  }
  if (!input.secured && preview.evidence.some(line => line.includes(guarantor) || line.includes('保证合同'))) {
    reject('无担保预览仍残留保证证据');
  }
  return preview as ReadyPreview;
}

function plaintiffPhones(mode: LendingRuleInput['agency']) {
  if (mode === 'shared') return [lawyers[0].phone, lawyers[0].phone];
  if (mode === 'separate') return [lawyers[0].phone, lawyers[1].phone];
  if (mode === 'multiple') return [lawyers[1].phone, lawyers[1].phone];
  return ['', ''];
}

function partyCells(input: LendingRuleInput, preview: ReadyPreview, xml: string) {
  const parties = {
    ...round4Parties,
    guarantors: input.secured ? round4Parties.guarantors : [],
  };
  const expanded = buildLendingParties(xml, parties);
  const phones = plaintiffPhones(input.agency);
  for (let index = 0; index < plaintiffs.length; index++) {
    const key = `1.${index + 3}.2`;
    const lines = expanded.cells[key];
    if (!lines) reject('原告栏位置不完整');
    const contact = lines.findIndex(line => line.startsWith('工作单位：'));
    if (contact < 0) reject('原告联系电话栏位置不完整');
    lines[contact] = lines[contact].replace(/联系电话：.*$/, '联系电话：' + phones[index]);
  }
  expanded.cells['2.1.2'] = [...preview.agency];
  return expanded;
}

function mainClaimCells(input: LendingRuleInput, preview: ReadyPreview) {
  const calc = preview.calculation;
  const cutoff = dateText(input.cutoff);
  const has = (label: string) => preview.items.some(item => item.label === label);
  const guarantee = `${guarantor}仅就${borrowers.join('、')}尚欠本金${money(calc.principalFen)}承担连带保证责任`;
  const other = [
    ...(has('违约金') ? ['违约金200元（自2026年4月1日起发生）'] : []),
    ...(has('逾期付款损失') ? ['逾期付款损失300元（自2026年4月1日起发生）'] : []),
  ];
  return {
    '3.3.1': [...preview.claims, preview.summary],
    '3.4.2': [`截至${cutoff}止，尚欠本金${money(calc.principalFen)}（人民币，下同；如外币需特别注明）`],
    '3.5.2': [
      `截至${cutoff}止，尚欠利息${money(calc.interestFen)}；`,
      `计算方式：借期与逾期均${calc.rateLabel}，具体计算方式详见附表一。`,
      `是否请求支付至实际清偿之日止：${input.continuing ? '是☑　否□' : '是□　否☑'}`,
    ],
    '3.6.2': ['是□    提前还款（加速到期）□ / 解除合同□', '否☑'],
    '3.7.2': input.secured ? [`是☑　内容：${guarantee}。`, '否□'] : ['是□　内容：', '否☑'],
    '3.8.2': input.fee
      ? [`是☑　明细：${borrowers.join('、')}共同向两原告支付律师费2,000元。`, '否□']
      : ['是□　明细：', '否☑'],
    '3.9.2': input.costs
      ? [`是☑ 否□　${borrowers.join('、')}共同负担本案诉讼费500元、保全费100元。`]
      : ['是□ 否☑'],
    '3.10.2': [other.length ? other.join('；') + '。' : '无'],
    '3.11.2': [money(preview.totalFen)],
  };
}

function factCells(input: LendingRuleInput, preview: ReadyPreview) {
  const calc = preview.calculation;
  const cutoff = dateText(input.cutoff);
  const paid = repayments.filter(item => item.date <= input.cutoff);
  const repaymentFacts = paid.map(item => dateText(item.date) + '明确归还本金' + money(item.principalFen));
  const repaidFen = paid.reduce((sum, item) => sum + item.principalFen, 0);
  const disbursements = tranches.map(item => dateText(item.disbursed) + '，' + money(item.principalFen));
  const delivery = tranches.map((item, i) => {
    const date = dateText(item.disbursed);
    return (i ? date.replace(/^2026年/, '') : date) + '放款' + money(item.principalFen);
  }).join('、');
  const deliveredFen = tranches.reduce((sum, item) => sum + item.principalFen, 0);
  const reduction = input.reduction === 'same' ? '还本当日减本' : '还本次日减本';
  const allocation = input.allocation === 'oldest' ? '先抵首笔' : '先抵第二笔';
  const boundaries = `${input.includeStart ? '含' : '不含'}各笔起息首日，${input.includeEnd ? '含' : '不含'}暂计截止日`;
  const guarantee = input.secured ? `；${guarantor}仅对剩余本金承担连带保证责任` : '';
  const feeFacts = [
    ...(input.fee ? ['两原告主张律师费2,000元'] : []),
    ...(input.penalty ? ['自2026年4月1日起主张独立违约金200元'] : []),
    ...(input.loss ? ['自2026年4月1日起主张独立逾期付款损失300元'] : []),
  ];
  const overdue = calc.overdueDays > 0
    ? [`是☑　逾期时间：2026年4月1日至${cutoff}，按本次口径计${calc.overdueDays}天`, '否□']
    : ['是□　逾期时间：', '否☑'];
  const requestSummary = [`截至${cutoff}，尚欠本金${money(calc.principalFen)}、暂计利息${money(calc.interestFen)}`,
    ...feeFacts].join('；') + '。';
  return {
    '4.2.1': [
      `2026年1月1日，两原告${plaintiffs.join('、')}与两借款人${borrowers.join('、')}签订《借款合同》，约定借款总额120,000元，于${dateText(maturity)}到期，借期与逾期适用同一计息规则${guarantee}。`,
      `两原告于${delivery}；两借款人${repaymentFacts.join('，')}。上述还款均只抵扣本金，${allocation}，${reduction}。`,
      `本案${calc.rateLabel}计息，${input.unit === 'day' ? '按日利率直接计算' : `按一年${input.basis}天折算`}，${boundaries}。${requestSummary}`,
    ],
    '4.3.2': [`2026年1月1日签订《借款合同》。${input.secured ? '同日签订《保证合同》。' : ''}`],
    '4.4.2': [`出借人：${plaintiffs.join('、')}`, `借款人：${borrowers.join('、')}`],
    '4.5.2': ['约定：120,000元', '实际提供：' + money(deliveredFen), '提供方式：现金□　转账☑　其他：'],
    '4.6.2': [calc.matured ? '是否到期：是☑　否□' : '是否到期：是□　否☑', '约定期限：2026年1月1日起至' + dateText(maturity) + '止'],
    '4.7.2': [`利率☑ ${calc.rateLabel}（借期与逾期相同）${input.unit === 'lpr' ? '，各期报价及生效日详见附表一。' : ''}`],
    '4.8.2': [disbursements.join('；') + '。'],
    '4.9.2': ['到期一次性还本付息☑', '按月计息、到期一次性还本□　按季计息、到期一次性还本□',
      '按年计息、到期一次性还本□', `其他：允许提前部分还本；${allocation}；${reduction}。`],
    '4.10.2': [`已还本金：${money(repaidFen)}（${repaymentFacts.join('；')}）`, '已还利息：0元，还息至　　　年　　月　　日'],
    '4.11.2': overdue,
    '4.13.2': input.secured ? [`担保人：${guarantor}`, '担保物：'] : ['担保人：', '担保物：'],
    '5.2.2': input.secured ? [
      `是☑　签订时间：2026年1月1日　保证人：${guarantor}`,
      `主要内容：仅就尚欠本金承担连带保证责任，不含利息和费用。`,
      '保证方式：一般保证□　连带责任保证☑', '否□',
    ] : ['是□　签订时间：　保证人：', '主要内容：', '保证方式：一般保证□　连带责任保证□', '否☑'],
    '5.4.2': [feeFacts.length ? feeFacts.join('；') + '。' : ''],
    '5.5.2': [
      `合同约定：《借款合同》约定借款期限、还本及计息方式。${input.secured ? '《保证合同》仅担保剩余本金。' : ''}`,
      '法律规定：',
    ],
    '5.6.2': ['详见证据目录'],
  };
}

const fonts = '<w:rFonts w:ascii="宋体" w:hAnsi="宋体" w:eastAsia="宋体" w:cs="宋体"/>';

function appendixParagraph(value: string, options: {
  size?: number;
  bold?: boolean;
  align?: 'left' | 'center' | 'right';
  keep?: boolean;
  page?: boolean;
} = {}) {
  const { size = 20, bold = false, align = 'left', keep = false, page = false } = options;
  const style = fonts + (bold ? '<w:b/>' : '') + `<w:sz w:val="${size}"/><w:szCs w:val="${size}"/>`;
  return '<w:p><w:pPr>' + (keep ? '<w:keepNext/>' : '') + '<w:keepLines/>' +
    (page ? '<w:pageBreakBefore/>' : '') + '<w:snapToGrid w:val="0"/>' +
    `<w:spacing w:before="${size > 22 ? 180 : 40}" w:after="40" w:line="260" w:lineRule="auto"/>` +
    `<w:jc w:val="${align}"/><w:rPr>${style}</w:rPr></w:pPr>` +
    `<w:r><w:rPr>${style}</w:rPr><w:t xml:space="preserve">${encodeXmlText(value)}</w:t></w:r></w:p>`;
}

function tableShell(widths: number[], rows: string) {
  const width = widths.reduce((sum, value) => sum + value, 0);
  const grid = widths.map(value => `<w:gridCol w:w="${value}"/>`).join('');
  const borders = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV']
    .map(side => `<w:${side} w:val="single" w:sz="4" w:color="000000"/>`).join('');
  return `<w:tbl><w:tblPr><w:tblW w:w="${width}" w:type="dxa"/><w:jc w:val="center"/>` +
    `<w:tblBorders>${borders}</w:tblBorders><w:tblLayout w:type="fixed"/>` +
    '<w:tblCellMar><w:top w:w="45" w:type="dxa"/><w:left w:w="75" w:type="dxa"/>' +
    '<w:bottom w:w="45" w:type="dxa"/><w:right w:w="75" w:type="dxa"/></w:tblCellMar>' +
    `</w:tblPr><w:tblGrid>${grid}</w:tblGrid>${rows}</w:tbl>`;
}

// 报价日和生效日已逐一列在附表说明。表内分两行写清倍数和折算后的年利率。
function rateLines(value: string) {
  const lpr = /^按[0-9-]+一年期LPR ([0-9.]+%)的([0-9.]+)倍（自[0-9-]+生效，年利率([0-9.]+%)）$/.exec(value);
  return lpr ? [`LPR ${lpr[1]} × ${lpr[2]}`, `年利率 ${lpr[3]}`] : [value];
}

function tableRow(widths: number[], values: string[], kind: 'header' | 'detail' | 'total') {
  const header = kind === 'header';
  const total = kind === 'total';
  const cells = values.map((value, index) => {
    const span = total && index === 0 ? widths.length - 1 : 1;
    const width = total ? (index === 0
      ? widths.slice(0, -1).reduce((sum, current) => sum + current, 0)
      : widths.at(-1)!) : widths[index];
    const rate = kind === 'detail' && index === 6;
    const lines = rate ? rateLines(value) : [value];
    const align = header || rate ? 'center' : index >= (total ? 1 : 4) ? 'right' : 'center';
    return `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/>` +
      (span > 1 ? `<w:gridSpan w:val="${span}"/>` : '') + '<w:vAlign w:val="center"/></w:tcPr>' +
      lines.map(line => appendixParagraph(line, { bold: header || total, align, keep: header })).join('') + '</w:tc>';
  }).join('');
  return '<w:tr><w:trPr><w:cantSplit/>' + (header ? '<w:tblHeader/>' : '') + '</w:trPr>' + cells + '</w:tr>';
}

function calculationAppendix(preview: ReadyPreview) {
  const calc = preview.calculation;
  const widths = [650, 650, 1320, 1320, 580, 1390, 2590, 1440];
  const header = tableRow(widths, ['序号', '笔次', '起始日', '截止日', '天数', '基数（元）', '利率标准', '金额（元）'], 'header');
  const details = calc.rows.map((row, index) => tableRow(widths, [
    String(index + 1), String(row.tranche), row.start, row.end, String(row.days), fixedFen(row.baseFen),
    row.rateLabel, fixedFen(row.amountFen),
  ], 'detail')).join('');
  const total = tableRow(widths, ['合计（元）', fixedFen(calc.interestFen)], 'total');
  const notes = calc.notes.map(value => {
    const line = value.trim();
    return /[。！？]$/.test(line) ? line : line + '。';
  });
  return appendixParagraph('附表一　计息明细表', { size: 28, bold: true, align: 'center', keep: true, page: true }) +
    appendixParagraph('虚拟测试，禁止提交。', { size: 18, align: 'center', keep: true }) +
    notes.map(note => appendixParagraph(note, { size: 18, keep: true })).join('') +
    tableShell(widths, header + details + total);
}

function evidenceAppendix(lines: string[]) {
  const widths = [900, 9040];
  const header = tableRow(widths, ['序号', '证据名称、份数及证明目的'], 'header');
  const details = lines.map((line, index) => tableRow(widths, [String(index + 1), line], 'detail')).join('');
  return appendixParagraph('证据目录', { size: 28, bold: true, align: 'center', keep: true, page: true }) +
    appendixParagraph('虚拟测试，禁止提交。', { size: 18, align: 'center', keep: true }) +
    tableShell(widths, header + details);
}

/** 第五轮规则演练专用 Word。输入及预览均只允许共享虚拟类型，不接收模板、路径或真实案情。 */
export function generateLendingRuleWord(input: LendingRuleInput, supplied: LendingRulePreview): Buffer {
  const preview = validatePreview(input, supplied);
  const files = loadLendingDocumentTemplate();
  const expanded = partyCells(input, preview, strFromU8(files[mainPart]));
  const cells = {
    ...lendingCommonCells,
    ...expanded.cells,
    ...mainClaimCells(input, preview),
    ...factCells(input, preview),
  };
  files[mainPart] = strToU8(fillLendingDocument(expanded.xml, cells));
  const appendix = calculationAppendix(preview) +
    (input.evidence === 'generate' ? evidenceAppendix(preview.evidence) : '');
  return packageLendingDocument(files, appendix);
}
