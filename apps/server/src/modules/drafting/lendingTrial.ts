import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { applyLendingLayout } from './lendingLayout.js';
import { buildLendingParties } from './lendingParties.js';
import { renderScheduleAppendix } from './lendingSchedule.js';
import { formatFen } from './lendingClaims.js';
import { prepareLendingTrial, trialSchema, type TrialInput } from './lendingTrialPlan.js';
import { encodeXmlText } from './xmlText.js';

const template = new URL('../../../vendor/element-complaint-pipeline/skill/element-complaint-pipeline/assets/02-民间借贷纠纷民事起诉状.docx', import.meta.url);
export const lendingTemplateFingerprint = 'a082c286ecf2aff3f641047778d221ef1314b3a337669145dcf8f3d711a28fdb';
export type LendingDocumentParts = Record<string, Uint8Array>;

type Plan = NonNullable<ReturnType<typeof prepareLendingTrial>['plan']>;
const yuan = (n: number) => formatFen(n * 100) + '元';

export const lendingCommonCells = {
  '3.13.2': ['有□                合同条款及内容：', '无☑'],
  '3.14.2': ['是□    保全法院：              保全时间：', '保全案号：', '否☑', '（如申请诉讼保全，请另行提交诉讼保全申请及相关材料）'],
  '4.12.2': ['是□    签订时间：', '否☑'],
  '4.14.2': ['是□ 否☑', '担保债权的确定时间： 担保额度：'],
  '5.1.2': ['是□    正式登记□', '预告登记□', '否☑'],
  '5.3.2': ['是□    形式：    签订时间：', '否☑'],
  '5.6.2': ['详见证据目录'],
};

function round2Facts({ secondPayment, repaid }: TrialInput, { first, advanced: total, balance }: Plan) {
  return {
    '4.2.1': [
      `2025年3月1日，原告林甲与被告陈乙在A市B区签订《借款合同》，约定借款${yuan(total)}，借期自2025年3月2日至2026年3月1日，到期一次还本，借期内和逾期均无息。同日，林甲与被告赵丙签订《保证合同》，约定赵丙仅对未还本金承担连带责任保证，保证期间自2026年3月2日至2028年3月1日。`,
      `林甲于2025年3月2日、3月5日向陈乙分别转账${yuan(first)}、${yuan(secondPayment)}。陈乙于2026年2月10日归还本金${yuan(repaid)}，余款到期未还。2026年3月5日，林甲书面催告陈乙还款并要求赵丙承担保证责任，两人当日分别签收。`,
      `截至2026年3月10日，两被告均未清偿剩余本金${yuan(balance)}。原告请求陈乙偿还该款、赵丙承担连带清偿责任，并由两被告承担本案诉讼费用，不主张任何利息。`,
    ],
    '4.3.2': ['2025年3月1日，林甲与陈乙在A市B区签订《借款合同》（编号：JK-2025-002）。'],
    '4.4.2': ['出借人：林甲　　借款人：陈乙'],
    '4.5.2': [`约定：${yuan(total)}`, `实际提供：${yuan(total)}`, '提供方式：现金□　转账☑　其他：'],
    '4.6.2': ['是否到期：是☑　否□', '约定期限：2025年3月2日起至2026年3月1日止'],
    '4.7.2': ['利率☑ 0%/年（季 / 月）（合同条款：第三条）'],
    '4.8.2': [`2025年3月2日，${yuan(first)}；2025年3月5日，${yuan(secondPayment)}`],
    '4.9.2': ['到期一次性还本付息□', '按月计息、到期一次性还本□　按季计息、到期一次性还本□', '按年计息、到期一次性还本□', '其他：无息，到期一次还本，可提前部分还本。'],
    '4.10.2': [`已还本金：${yuan(repaid)}（2026年2月10日）`, '已还利息：0元，还息至　　　年　　月　　日'],
    '4.11.2': ['是☑　逾期时间：2026年3月2日至3月10日，已逾期9天', '否□'],
    '5.2.2': [
      '是☑　签订时间：2025年3月1日　保证人：赵丙',
      '主要内容：林甲与赵丙签订《保证合同》（BZ-2025-002），仅就未还本金提供保证，保证期间自2026年3月2日至2028年3月1日。',
      '保证方式：一般保证□　连带责任保证☑',
      '否□',
    ],
    '5.4.2': ['2026年3月5日，陈乙签收林甲的还款催告函，赵丙签收林甲要求其承担保证责任的通知书。两人此后均未付款。'],
    '5.5.2': [
      '合同约定：《借款合同》第一条（金额及交付）、第二条（期限及还款）、第三条（借期内及逾期无息），《保证合同》第一条（连带责任保证）、第二条（范围）、第三条（期间）。',
      '法律规定：',
    ],
  };
}

function round4Facts({ secondPayment, repaid }: TrialInput, plan: Plan) {
  const { parties, first, advanced, balance, latePayment, schedules, lawyerFeeFen } = plan;
  const lenders = parties.plaintiffs.map(p => p.name).join('、');
  const borrowers = parties.borrowers.map(p => p.name).join('、');
  const guarantor = parties.guarantors[0].name;
  const fee = formatFen(lawyerFeeFen) + '元';
  const transfers = `2026年1月1日转账${yuan(first)}，2月1日转账${yuan(secondPayment)}`;
  const payments = `2026年2月28日归还${yuan(repaid)}，4月10日归还${yuan(latePayment)}`;
  const guarantee = `${guarantor}仅对两借款人的未还本金承担连带保证责任`;
  return {
    '4.2.1': [
      `2026年1月1日，两原告${lenders}与被告${borrowers}签订《借款合同》，约定两原告共同出借${yuan(advanced)}，两借款人于2026年3月31日共同还本付息。借期和逾期年利率分别为3.65%和7.30%。同日签订《保证合同》，约定${guarantee}。`,
      `两原告于${transfers}。两借款人分两次还本，${payments}，未支付利息。按约定，放款当日起息，还本次日调减基数，按实际天数和每年365天计算单利。`,
      `截至2026年4月20日，尚欠本金${yuan(balance)}、借期利息${formatFen(schedules[0].totalFen)}元、逾期利息${formatFen(schedules[1].totalFen)}元。两原告另为诉前催收支付律师费${fee}，依约请求两借款人承担该费用，并请求其负担本案诉讼费、保全费。`,
    ],
    '4.3.2': ['2026年1月1日，各方在A市B区签订《借款合同》（JK-2026-004）及《保证合同》（BZ-2026-004）。'],
    '4.4.2': [`出借人：${lenders}`, `借款人：${borrowers}`],
    '4.5.2': [`约定：${yuan(advanced)}`, `实际提供：${yuan(advanced)}`, '提供方式：现金□　转账☑　其他：'],
    '4.6.2': ['是否到期：是☑　否□', '约定期限：2026年1月1日起至2026年3月31日止'],
    '4.7.2': ['利率☑ 借期年利率3.65%，逾期年利率7.30%（合同第三、四条）'],
    '4.8.2': [transfers + '。'],
    '4.9.2': ['到期一次性还本付息□', '按月计息、到期一次性还本□　按季计息、到期一次性还本□',
      '按年计息、到期一次性还本□', '其他：可提前部分还本，到期结清剩余本息。'],
    '4.10.2': [`已还本金：${yuan(repaid + latePayment)}（${payments}）`, '已还利息：0元，还息至　　　年　　月　　日'],
    '4.11.2': ['是☑　逾期时间：2026年4月1日至4月20日，已逾期20天', '否□'],
    '5.2.2': ['是☑　签订时间：2026年1月1日　保证人：' + guarantor,
      `主要内容：${guarantee}，不含利息和费用。`, '保证方式：一般保证□　连带责任保证☑', '否□'],
    '5.4.2': ['2026年4月3日，两借款人签收催告函，保证人签收要求承担保证责任的通知。4月10日部分还本后未再清偿。'],
    '5.5.2': ['合同约定：《借款合同》第一至六条分别约定交付、期限与还本、借期利率、逾期利率、计息方法及诉前催收律师费负担。《保证合同》第一、二条约定保证方式和范围。', '法律规定：'],
  };
}

// 仅填已锁定原件中的坐标。两处总述保留提示，重排在填值完成后进行。
export function fillLendingDocument(xml: string, cells: Record<string, string[]>) {
  let table = 0;
  let filled = 0;
  const result = xml.replace(/<w:tbl\b.*?<\/w:tbl>/gs, block => {
    table++;
    let row = 0;
    return block.replace(/<w:tr\b.*?<\/w:tr>/gs, source => {
      row++;
      let column = 0;
      return source.replace(/<w:tc\b.*?<\/w:tc>/gs, cell => {
        const lines = cells[`${table}.${row}.${++column}`];
        if (!lines) return cell;
        filled++;
        const body = lines.map(s => '<w:p><w:r><w:t xml:space="preserve">' + encodeXmlText(s) + '</w:t></w:r></w:p>').join('');
        return column === 1 ? cell.replace('</w:tc>', () => body + '</w:tc>') : cell.replace(/<w:p\b.*<\/w:p>/s, () => body);
      });
    });
  });
  if (table !== 6 || filled !== Object.keys(cells).length) throw new Error('候选模板填表位置不完整');
  return result.replace('（民间借贷纠纷）</w:t>', '（民间借贷纠纷）</w:t><w:br/><w:t>虚拟测试，禁止提交</w:t>');
}

/** 只读取并校验已锁定的候选模板，不接受调用方传入模板或路径。 */
export function loadLendingDocumentTemplate(): LendingDocumentParts {
  const source = readFileSync(template);
  if (createHash('sha256').update(source).digest('hex') !== lendingTemplateFingerprint) {
    throw new Error('候选模板版本不符');
  }
  return unzipSync(source);
}

/** 统一连续表格、宋体、元数据清理和确定性打包；附页须为已转义的受控 OOXML。 */
export function packageLendingDocument(files: LendingDocumentParts, appendix = ''): Buffer {
  const main = 'word/document.xml';
  applyLendingLayout(files);
  if (appendix) {
    files[main] = strToU8(strFromU8(files[main]).replace('<w:sectPr>', () => appendix + '<w:sectPr>'));
  }
  // 候选稿的 WPS 文档标识不继承到虚拟副本。
  files['word/settings.xml'] = strToU8(strFromU8(files['word/settings.xml']).replace(/<w:docVars>.*?<\/w:docVars>/s, ''));
  files['docProps/core.xml'] = strToU8('<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties"/>');
  files['docProps/custom.xml'] = strToU8('<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties"/>');
  return Buffer.from(zipSync(files, { mtime: new Date(2026, 11, 26) }));
}

export function generateLendingTrial(input: TrialInput): Buffer {
  const parsed = trialSchema.safeParse(input);
  if (!parsed.success) {
    const error = new RangeError('仅允许虚拟场景和范围内的正整数金额，独立主张可为零');
    throw Object.assign(error, { statusCode: 400 });
  }
  const { plan, preview } = prepareLendingTrial(parsed.data);
  if (!plan) throw Object.assign(new Error(preview.issues.map(i => i.message).join('') || '请重新核对输入'), { statusCode: 422 });
  const files = loadLendingDocumentTemplate();
  const main = 'word/document.xml';
  const expanded = buildLendingParties(strFromU8(files[main]), plan.parties);
  const facts = parsed.data.scenario === 'round4' ? round4Facts(input, plan) : round2Facts(input, plan);
  files[main] = strToU8(fillLendingDocument(expanded.xml, { ...lendingCommonCells, ...expanded.cells, ...plan.cells, ...facts }));
  const appendix = plan.schedules.length ? renderScheduleAppendix(plan.schedules) : '';
  return packageLendingDocument(files, appendix);
}
