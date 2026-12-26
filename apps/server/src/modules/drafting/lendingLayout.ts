import { strFromU8, strToU8 } from 'fflate';
import { decodeXmlEntities, encodeXmlText } from './xmlText.js';

type Parts = Record<string, Uint8Array>;
const fonts = '<w:rFonts w:ascii="宋体" w:hAnsi="宋体" w:eastAsia="宋体" w:cs="宋体"/>';
const documentPart = 'word/document.xml';

/** 附表插入后可重复执行。显式覆盖四种文字，避免数字和勾选沿用旧主题。 */
export function normalizeLendingFonts(files: Parts): void {
  for (const [path, bytes] of Object.entries(files)) {
    if (!path.startsWith('word/') || !path.endsWith('.xml')) continue;
    let xml = strFromU8(bytes);
    if (path === 'word/fontTable.xml') {
      xml = xml.replace(/<w:font\b.*<\/w:font>/s, '<w:font w:name="宋体"><w:family w:val="roman"/></w:font>');
    } else if (path.startsWith('word/theme/')) {
      xml = xml.replace(/\btypeface="[^"]*"/g, 'typeface="宋体"');
    } else {
      xml = xml
        .replace(/<w:rFonts\b[^>]*\/>/g, '')
        .replace(/<w:rPr\s*\/>/g, '<w:rPr></w:rPr>')
        .replace(/(<w:r\b[^>]*?(?<!\/)>)(?!\s*<w:rPr\b)/g, '$1<w:rPr></w:rPr>')
        .replace(/<w:rPr>/g, '<w:rPr>' + fonts);
    }
    files[path] = strToU8(xml);
  }
}

function text(xml: string) {
  return Array.from(xml.matchAll(/<w:t\b[^>]*>(.*?)<\/w:t>/gs), m => decodeXmlEntities(m[1])).join('');
}

type Format = {
  size?: number;
  center?: boolean;
  keep?: boolean;
  warning?: boolean;
  indent?: string;
  before?: number;
  source?: string;
};

function paragraph(value: string, { size = 22, center, keep, warning, indent = '', before = 0, source }: Format) {
  const bold = size > 22 || warning;
  // 45 字的事实总述提示略宽于通栏。仅收紧两条原提示的字距，保留正文大小。
  const tracking = value.startsWith('（可完整表述') ? '<w:spacing w:val="-5"/>' : '';
  function run(content: string, underline = false) {
    return '<w:r><w:rPr>' + (bold ? '<w:b/>' : '') + (warning ? '<w:color w:val="C00000"/>' : '') +
      tracking + `<w:sz w:val="${size}"/><w:szCs w:val="${size}"/>` + (underline ? '<w:u w:val="single"/>' : '') +
      `</w:rPr><w:t xml:space="preserve">${encodeXmlText(content)}</w:t></w:r>`;
  }
  // 原件中“其他”后的手填线是带下划线的空格，不能当作占位空段清除。
  const runs = source?.includes('<w:u ')
    ? Array.from(source.matchAll(/<w:r\b.*?<\/w:r>/gs), ([r]) => run(text(r), r.includes('<w:u '))).join('')
    : run(value);
  return '<w:p><w:pPr>' + (keep ? '<w:keepNext/>' : '') + '<w:keepLines/><w:widowControl w:val="0"/>' +
    // 模板 Normal 关闭了中文标点避头尾，WPS 会把右括号、句号孤立在下一行。
    '<w:kinsoku/><w:autoSpaceDN w:val="0"/>' +
    `<w:spacing w:before="${before}" w:after="0" w:line="${bold ? 240 : 206}" w:lineRule="auto"/>` +
    indent + `<w:jc w:val="${center ? 'center' : 'left'}"/></w:pPr>` +
    runs + '</w:p>';
}

const headings = new Set(['当事人信息', '诉讼请求', '约定管辖和诉前保全', '事实与理由', '对纠纷解决方式的意愿']);
const borders = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV']
  .map(edge => `<w:${edge} w:val="single" w:sz="5" w:color="333333"/>`).join('');
const tableStart = '<w:tbl><w:tblPr><w:tblW w:w="9940" w:type="dxa"/><w:jc w:val="center"/>' +
  `<w:tblBorders>${borders}</w:tblBorders><w:tblLayout w:type="fixed"/>` +
  '<w:tblCellMar><w:top w:w="28" w:type="dxa"/><w:left w:w="95" w:type="dxa"/>' +
  '<w:bottom w:w="28" w:type="dxa"/><w:right w:w="95" w:type="dxa"/></w:tblCellMar></w:tblPr>' +
  '<w:tblGrid><w:gridCol w:w="2420"/><w:gridCol w:w="7520"/></w:tblGrid>';
const section = '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/>' +
  '<w:pgMar w:top="800" w:right="980" w:bottom="800" w:left="980" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>';

function formatRow(row: string, keepWithNext: boolean) {
  const cells = row.match(/<w:tc\b.*?<\/w:tc>/gs) ?? [];
  if (cells.length !== 1 && cells.length !== 2) throw new Error('候选模板行结构不符');
  const full = cells.length === 1;
  const label = text(cells[0]);
  const heading = full && headings.has(label);
  const party = !full && /^(原告|被告|第三人|委托诉讼代理人)/.test(label);
  const contents = cells.map((cell, column) => {
    const lines = Array.from(cell.matchAll(/<w:p\b.*?<\/w:p>/gs), ([source]) => ({ source, line: text(source) })).filter(p => p.line);
    if (!lines.length) lines.push({ source: '', line: '' }); // 空白栏也必须有可编辑段落。
    const body = lines.map(({ line, source }, index) => {
      let indent = '';
      if (full && index && label.startsWith('（可完整表述诉讼请求') && /^\d+[、.．]/.test(line)) {
        indent = '<w:ind w:left="440" w:hanging="440"/>';
      } else if (full && index && label.startsWith('（可完整表述纠纷')) {
        indent = '<w:ind w:firstLine="440"/>';
      }
      return paragraph(line, { size: heading ? 28 : 22, center: heading || (party && !column), keep: heading || keepWithNext, indent, source });
    }).join('');
    const width = full ? 9940 : column ? 7520 : 2420;
    return `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/>` +
      (full ? '<w:gridSpan w:val="2"/>' : '') + '<w:vAlign w:val="center"/></w:tcPr>' + body + '</w:tc>';
  }).join('');
  return `<w:tr><w:trPr><w:cantSplit/><w:trHeight w:val="${heading ? 510 : 420}" w:hRule="atLeast"/></w:trPr>${contents}</w:tr>`;
}

/** 仅处理已校验指纹、完成试填的六表原件，附表须在本步骤之后添加。
 * 原件用第三列和空段模拟分页，重排时按实际单元格重建统一的两列网格。
 */
export function applyLendingLayout(files: Parts): void {
  const xml = strFromU8(files[documentPart]);
  const tables = xml.match(/<w:tbl\b.*?<\/w:tbl>/gs) ?? [];
  const outer = text(xml.replace(/<w:tbl\b.*?<\/w:tbl>/gs, ''));
  const title = '民事起诉状';
  const subject = '（民间借贷纠纷）';
  const warning = '虚拟测试，禁止提交';
  const signature = '具状人（签字、盖章）：';
  const date = '日期：';
  if (tables.length !== 6 || outer.replace(/\s/g, '') !== title + subject + warning + signature + date) {
    throw new Error('候选模板版式或虚拟标记不符');
  }
  const rows = tables.flatMap(table => table.match(/<w:tr\b.*?<\/w:tr>/gs) ?? []);
  // 本样例的总述和八项明细可容纳于同一页。让它们自然成组流动，不硬编码页码。
  const claimStart = rows.findIndex(row => text(row) === '诉讼请求');
  const claimEnd = rows.findIndex(row => text(row).startsWith('8. 标的总额'));
  if (claimStart < 0 || claimEnd !== claimStart + 9) throw new Error('候选模板诉请区域不完整');
  // 让意愿标题、三行调解选项及落款一起流动，避免只剩一行选择题和签名占一页。
  const mediationStart = rows.findIndex(row => text(row) === '对纠纷解决方式的意愿');
  if (mediationStart !== rows.length - 4) throw new Error('候选模板调解区域不完整');
  const signIndent = '<w:ind w:left="5680"/>';
  const body = paragraph(title, { size: 40, center: true, keep: true }) +
    paragraph(subject, { size: 28, center: true, keep: true }) +
    paragraph(warning, { warning: true, center: true, keep: true }) +
    tableStart + rows.map((row, i) => formatRow(row, (i >= claimStart && i < claimEnd) || i >= mediationStart)).join('') + '</w:tbl>' +
    paragraph(signature, { indent: signIndent, keep: true, before: 180 }) +
    paragraph(date, { indent: signIndent }) + section;
  files[documentPart] = strToU8(xml.replace(/<w:body>.*?<\/w:body>/s, () => `<w:body>${body}</w:body>`));
  normalizeLendingFonts(files);
}
