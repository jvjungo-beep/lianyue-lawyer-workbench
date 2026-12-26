import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { encodeXmlText } from './xmlText.js';

const template = new URL('../../../vendor/element-complaint-pipeline/skill/element-complaint-pipeline/assets/02-民间借贷纠纷民事起诉状.docx', import.meta.url);
const fingerprint = 'a082c286ecf2aff3f641047778d221ef1314b3a337669145dcf8f3d711a28fdb';
type TrialInput = { secondPayment: number; repaid: number };

// ROUND2.md 虚拟数据。坐标按插入第二被告后的表、行、格编号，从 1 开始。
function trialCells({ secondPayment, repaid }: TrialInput): Record<string, string[]> {
  const total = 120000 + secondPayment;
  const balance = total - repaid;
  return {
    '1.3.2': [
      '姓名：林甲',
      '性别：男☑　女□',
      '出生日期：1986年4月8日　　　民族：汉族',
      '工作单位：　　　　职务：　　　　联系电话：010-00000000',
      '住所地（户籍所在地）：A市B区青禾路8号',
      '经常居住地：A市B区青禾路8号',
      '证件类型：居民身份证',
      '证件号码：000000198604080010',
    ],
    '2.1.2': ['有☑', '姓名：周丁', '单位：A市示例律师事务所　职务：律师　联系电话：010-00000000', '代理权限：一般授权□　特别授权☑ 具体详见授权委托书', '无□'],
    '2.2.2': [
      '姓名：陈乙',
      '性别：男☑　女□',
      '出生日期：1989年7月9日　　　民族：汉族',
      '工作单位：　　　　职务：　　　　联系电话：',
      '住所地（户籍所在地）：A市C区望月路6号',
      '经常居住地：A市C区望月路6号',
      '证件类型：居民身份证',
      '证件号码：000000198907090030',
    ],
    '2.3.2': [
      '姓名：赵丙',
      '性别：男□　女☑',
      '出生日期：1991年8月2日　　　民族：汉族',
      '工作单位：　　　　职务：　　　　联系电话：',
      '住所地（户籍所在地）：A市C区新荷路5号',
      '经常居住地：A市C区新荷路5号',
      '证件类型：居民身份证',
      '证件号码：000000199108020020',
    ],
    '3.3.1': [
      `1. 判令被告陈乙向原告林甲偿还借款本金人民币${balance}元。`,
      `2. 判令被告赵丙对被告陈乙的上述${balance}元本金债务承担连带清偿责任。`,
      '3. 判令被告陈乙、赵丙承担本案诉讼费用。',
    ],
    '3.4.2': [`截至2026年3月10日止，尚欠本金${balance}元（人民币，下同；如外币需特别注明）`],
    '3.5.2': ['截至2026年3月10日止，尚欠利息0元；', '计算方式：借期内和逾期均无息，不主张任何利息。', '是否请求支付至实际清偿之日止：是□　否☑'],
    '3.6.2': ['是□    提前还款（加速到期）□ / 解除合同□', '否☑'],
    '3.7.2': [`是☑　内容：赵丙对陈乙尚欠本金${balance}元承担连带清偿责任。`, '否□'],
    '3.8.2': ['是□    明细：', '否☑'],
    '3.9.2': ['是☑ 否□'],
    '3.10.2': ['无'],
    '3.11.2': [`${balance}元`],
    '3.13.2': ['有□                合同条款及内容：', '无☑'],
    '3.14.2': ['是□    保全法院：              保全时间：', '保全案号：', '否☑', '（如申请诉讼保全，请另行提交诉讼保全申请及相关材料）'],
    '4.2.1': [
      `2025年3月1日，原告林甲与被告陈乙在A市B区签订《借款合同》，约定借款${total}元，借期自2025年3月2日至2026年3月1日，到期一次还本，借期内和逾期均无息。同日，林甲与被告赵丙签订《保证合同》，约定赵丙仅对未还本金承担连带责任保证，保证期间自2026年3月2日至2028年3月1日。`,
      `林甲于2025年3月2日、3月5日向陈乙分别转账120000元、${secondPayment}元。陈乙于2026年2月10日归还本金${repaid}元，余款到期未还。2026年3月5日，林甲书面催告陈乙还款并要求赵丙承担保证责任，两人当日分别签收。`,
      `截至2026年3月10日，两被告均未清偿剩余本金${balance}元。原告请求陈乙偿还该款、赵丙承担连带清偿责任，并由两被告承担本案诉讼费用，不主张任何利息。`,
    ],
    '4.3.2': ['2025年3月1日，林甲与陈乙在A市B区签订《借款合同》（编号：JK-2025-002）。'],
    '4.4.2': ['出借人：林甲　　借款人：陈乙'],
    '4.5.2': [`约定：${total}元`, `实际提供：${total}元`, '提供方式：现金□　转账☑　其他：'],
    '4.6.2': ['是否到期：是☑　否□', '约定期限：2025年3月2日起至2026年3月1日止'],
    '4.7.2': ['利率☑ 0%/年（季 / 月）（合同条款：第三条）'],
    '4.8.2': [`2025年3月2日，120000元；2025年3月5日，${secondPayment}元`],
    '4.9.2': ['到期一次性还本付息□', '按月计息、到期一次性还本□　按季计息、到期一次性还本□', '按年计息、到期一次性还本□', '其他：无息，到期一次还本，可提前部分还本。'],
    '4.10.2': [`已还本金：${repaid}元（2026年2月10日）`, '已还利息：0元，还息至　　　年　　月　　日'],
    '4.11.2': ['是☑　逾期时间：2026年3月2日至3月10日，已逾期9天', '否□'],
    '4.12.2': ['是□    签订时间：', '否☑'],
    '4.14.2': ['是□ 否☑', '担保债权的确定时间： 担保额度：'],
    '5.1.2': ['是□    正式登记□', '预告登记□', '否☑'],
    '5.2.2': [
      '是☑　签订时间：2025年3月1日　保证人：赵丙',
      '主要内容：林甲与赵丙签订《保证合同》（BZ-2025-002），仅就未还本金提供保证，保证期间自2026年3月2日至2028年3月1日。',
      '保证方式：一般保证□　连带责任保证☑',
      '否□',
    ],
    '5.3.2': ['是□    形式：    签订时间：', '否☑'],
    '5.4.2': ['2026年3月5日，陈乙签收林甲的还款催告函，赵丙签收林甲要求其承担保证责任的通知书。两人此后均未付款。'],
    '5.5.2': [
      '合同约定：《借款合同》第一条（金额及交付）、第二条（期限及还款）、第三条（借期内及逾期无息），《保证合同》第一条（连带责任保证）、第二条（范围）、第三条（期间）。',
      '法律规定：',
    ],
    '5.6.2': [
      '1. 《借款合同》1份；2. 《保证合同》1份；',
      '3. 放款转账回单2份；4. 还本转账回单1份；',
      '5. 还款催告函及陈乙签收回执各1份；',
      '6. 承担保证责任通知书及赵丙签收回执各1份。',
    ],
  };
}

function paragraph(text: string) {
  const runs = text.split(/([☑□])/).filter(Boolean).map(part => {
    const font = /^[☑□]$/.test(part)
      ? '<w:rPr><w:rFonts w:ascii="Segoe UI Symbol" w:hAnsi="Segoe UI Symbol" w:eastAsia="Segoe UI Symbol"/></w:rPr>'
      : '';
    return `<w:r>${font}<w:t xml:space="preserve">${encodeXmlText(part)}</w:t></w:r>`;
  });
  return '<w:p><w:pPr><w:pStyle w:val="TableText"/><w:spacing w:before="0" w:after="0" w:line="300" w:lineRule="exact"/>' +
    '<w:ind w:left="80" w:right="40"/></w:pPr>' + runs.join('') + '</w:p>';
}

// 仅适配指纹锁定的候选原件（六张表，无嵌套表）。保留两处原提示及所有未提供的空栏。
function fillDocument(xml: string, cells: Record<string, string[]>) {
  let table = 0;
  let filled = 0;
  const result = xml.replace(/<w:tbl\b.*?<\/w:tbl>/gs, block => {
    table++;
    let row = 0;
    function fillRow(source: string) {
      row++;
      const height = table === 2 ? [1640, 2620, 2620, 3680, 3120][row - 1]
        : table === 4 && row >= 3 ? 400 : undefined;
      if (height) source = source.replace(/<w:trHeight[^>]*\/>/, `<w:trHeight w:val="${height}" w:hRule="atLeast"/>`);
      if (table === 4 && row <= 2) source = source.replace('</w:trPr>', '<w:cantSplit/></w:trPr>');
      let column = 0;
      return source.replace(/<w:tc\b.*?<\/w:tc>/gs, cell => {
        const lines = cells[`${table}.${row}.${++column}`];
        if (!lines) return cell;
        filled++;
        const body = lines.map(paragraph).join('');
        if (column === 1) return cell.replace('</w:tc>', body + '</w:tc>');
        return cell.replace(/<w:p\b.*<\/w:p>/s, body);
      });
    }
    return block.replace(/<w:tr\b.*?<\/w:tr>/gs, source => {
      const duplicate = table === 2 && row === 1;
      return fillRow(source) + (duplicate ? fillRow(source) : '');
    });
  });
  if (table !== 6 || filled !== Object.keys(cells).length) throw new Error('候选模板填表位置不完整');
  return result
    .replace('<w:t>（民间借贷纠纷）</w:t>', '<w:t>（民间借贷纠纷）</w:t></w:r><w:r><w:rPr><w:b/><w:color w:val="C00000"/><w:sz w:val="24"/></w:rPr><w:br/><w:t>虚拟测试，禁止提交</w:t>')
    .replace('w:start="5379" w:end="888"', 'w:start="4100" w:end="0"')
    .replace(/<w:t>日期：<\/w:t><\/w:r><\/w:p>/, '<w:br/><w:t>日期：</w:t></w:r></w:p>');
}

/** 仅供离线试填。拒绝任何附加字段，不接受模板、案卷或自行填写的其他事实。 */
export function generateLendingTrial(input: TrialInput): Buffer {
  if (!input || typeof input !== 'object' || Reflect.ownKeys(input).length !== 2 ||
      !Object.hasOwn(input, 'secondPayment') || !Object.hasOwn(input, 'repaid')) {
    throw new TypeError('仅允许填写第二笔放款和已还本金');
  }
  const { secondPayment, repaid } = input;
  if (!Number.isInteger(secondPayment) || secondPayment < 1 || secondPayment > 80000 ||
      !Number.isInteger(repaid) || repaid < 1 || repaid > 120000 || repaid >= 120000 + secondPayment) {
    throw new RangeError('试填金额必须为范围内的正整数元');
  }
  const source = readFileSync(template);
  if (createHash('sha256').update(source).digest('hex') !== fingerprint) throw new Error('候选模板版本不符');
  const files = unzipSync(source);
  const xml = fillDocument(strFromU8(files['word/document.xml']), trialCells({ secondPayment, repaid }));
  files['word/document.xml'] = strToU8(xml);
  files['docProps/core.xml'] = strToU8('<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties"/>');
  files['docProps/custom.xml'] = strToU8('<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties"/>');
  return Buffer.from(zipSync(files, { mtime: new Date(2026, 11, 26) }));
}
