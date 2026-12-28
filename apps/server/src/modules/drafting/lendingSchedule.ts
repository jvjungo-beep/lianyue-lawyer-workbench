import { encodeXmlText } from './xmlText.js';

interface Segment {
  start: string;
  end: string;
  baseFen: number;
  /** 年化基点，1 基点为 0.01%。 */
  rateBps: number;
  /** 各期可以并行，同一期内的各段不可重叠。 */
  trancheId?: string;
}

interface ScheduleInput {
  title: string;
  dayBasis: 365 | 360;
  segments: readonly Segment[];
}

function dayNumber(date: string) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || date.startsWith('0000')) {
    throw new RangeError('日期必须为 YYYY-MM-DD');
  }
  const time = Date.parse(date + 'T00:00:00Z');
  if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== date) {
    throw new RangeError('日期不存在');
  }
  return time / 86400000;
}

/** 离线虚拟试填。只计算明确给出的区间，不补齐空档、推定利率或计算未来金额。 */
export function calculateSchedule({ title, dayBasis, segments }: ScheduleInput) {
  if (!title.trim() || !segments.length) throw new RangeError('须指定表名及计算区间');
  if (dayBasis !== 360 && dayBasis !== 365) throw new RangeError('须明确年折算天数为 360 或 365');
  const denominator = BigInt(dayBasis) * 10000n;
  const byTranche = new Map<string, Segment[]>();
  const hasTranches = segments.some(segment => segment.trancheId !== undefined);
  let total = 0n;
  const calculated = segments.map(segment => {
    const { baseFen, rateBps, start, end, trancheId } = segment;
    if (hasTranches && (!trancheId?.trim() || trancheId !== trancheId.trim())) {
      throw new RangeError('分期计算须逐段指定无首尾空白的期次');
    }
    if (!Number.isSafeInteger(baseFen) || baseFen < 0 || !Number.isSafeInteger(rateBps) || rateBps < 0) {
      throw new RangeError('基数（分）与年化费率（基点）须为非负安全整数');
    }
    const days = dayNumber(end) - dayNumber(start) + 1;
    if (days < 1) throw new RangeError('截止日不得早于起始日');
    const key = trancheId?.normalize('NFC') ?? '';
    const group = byTranche.get(key) ?? [];
    group.push(segment);
    byTranche.set(key, group);

    const numerator = BigInt(baseFen) * BigInt(rateBps) * BigInt(days);
    const amount = (numerator + denominator / 2n) / denominator;
    total += amount;
    if (total > Number.MAX_SAFE_INTEGER) throw new RangeError('计算金额超出安全整数范围');
    return { ...segment, days, amountFen: Number(amount) };
  });
  for (const group of byTranche.values()) {
    group.sort((a, b) => a.start.localeCompare(b.start));
    for (let i = 1; i < group.length; i++) {
      if (group[i].start <= group[i - 1].end) throw new RangeError('同一期计算区间重叠');
    }
  }
  return { title, dayBasis, segments: calculated, totalFen: Number(total) };
}

export type LendingSchedule = ReturnType<typeof calculateSchedule>;

// 整数分、基点直接移位，避免大额数值转换成浮点元时丢分。
function decimal(value: number) {
  const digits = String(value).padStart(3, '0');
  return digits.slice(0, -2) + '.' + digits.slice(-2);
}

function paragraph(text: string, size: number, alignment: 'center' | 'right', bold: boolean, keep: boolean, page = false) {
  const fonts = '<w:rFonts w:ascii="宋体" w:hAnsi="宋体" w:eastAsia="宋体" w:cs="宋体"/>';
  const style = fonts + (bold ? '<w:b/>' : '') + `<w:sz w:val="${size}"/><w:szCs w:val="${size}"/>`;
  const spacing = `<w:spacing w:before="${size > 22 ? 180 : 40}" w:after="40" w:line="260" w:lineRule="auto"/>`;
  return '<w:p><w:pPr>' + (keep ? '<w:keepNext/>' : '') + '<w:keepLines/>' +
    (page ? '<w:pageBreakBefore/>' : '') + '<w:snapToGrid w:val="0"/>' + spacing +
    `<w:ind w:left="0" w:right="0" w:firstLine="0"/><w:jc w:val="${alignment}"/><w:rPr>${style}</w:rPr></w:pPr>` +
    `<w:r><w:rPr>${style}</w:rPr><w:t>${encodeXmlText(text)}</w:t></w:r></w:p>`;
}

function table(schedule: LendingSchedule) {
  const periods = schedule.segments[0].trancheId !== undefined;
  const widths = periods ? [920, 1510, 1510, 710, 1750, 1130, 1570] : [720, 1550, 1550, 730, 1800, 1150, 1600];
  const tableWidth = widths.reduce((sum, width) => sum + width, 0);
  const grid = widths.map(w => `<w:gridCol w:w="${w}"/>`).join('');
  const borders = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV']
    .map(side => `<w:${side} w:val="single" w:sz="4" w:color="000000"/>`).join('');
  function row(values: string[], kind: 'header' | 'detail' | 'last' | 'total') {
    const header = kind === 'header';
    const total = kind === 'total';
    const cells = values.map((text, index) => {
      const span = total && index === 0 ? widths.length - 1 : 1;
      const width = total ? (index === 0 ? tableWidth - widths[widths.length - 1] : widths[widths.length - 1]) : widths[index];
      const align = !header && (total ? index === 1 : index >= 4) ? 'right' : 'center';
      return `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/>` +
        (span > 1 ? `<w:gridSpan w:val="${span}"/>` : '') + '<w:vAlign w:val="center"/></w:tcPr>' +
        paragraph(text, 20, align, header || total, header || kind === 'last') + '</w:tc>';
    }).join('');
    return '<w:tr><w:trPr><w:cantSplit/>' + (header ? '<w:tblHeader/>' : '') + '</w:trPr>' + cells + '</w:tr>';
  }
  const details = schedule.segments.map((s, index) => row([
    s.trancheId ?? String(index + 1), s.start, s.end, String(s.days), decimal(s.baseFen),
    decimal(s.rateBps) + '%', decimal(s.amountFen),
  ], index === schedule.segments.length - 1 ? 'last' : 'detail')).join('');
  return `<w:tbl><w:tblPr><w:tblW w:w="${tableWidth}" w:type="dxa"/><w:jc w:val="center"/>` +
    `<w:tblBorders>${borders}</w:tblBorders><w:tblLayout w:type="fixed"/>` +
    '<w:tblCellMar><w:top w:w="45" w:type="dxa"/><w:left w:w="90" w:type="dxa"/>' +
    '<w:bottom w:w="45" w:type="dxa"/><w:right w:w="90" w:type="dxa"/></w:tblCellMar>' +
    `</w:tblPr><w:tblGrid>${grid}</w:tblGrid>` +
    row([periods ? '期次' : '序号', '起始日', '截止日', '天数', '基数（元）', '年化率', '金额（元）'], 'header') +
    details + row(['合计（元）', decimal(schedule.totalFen)], 'total') + '</w:tbl>';
}

/** 插入文书末尾、最终 w:sectPr 之前。整组另起一页，表间按剩余空间自然分页。 */
export function renderScheduleAppendix(schedules: readonly LendingSchedule[]): string {
  const digits = '〇一二三四五六七八九';
  return schedules.map((schedule, index) => {
    const n = index + 1;
    const number = n < 10 ? digits[n] : n >= 100 ? String(n)
      : (n < 20 ? '' : digits[Math.floor(n / 10)]) + '十' + (n % 10 ? digits[n % 10] : '');
    const title = `附表${number}　${schedule.title}`;
    const note = `虚拟测试，禁止提交。各段金额＝基数×年化率×天数÷${schedule.dayBasis}，含首尾日，逐段四舍五入至分。`;
    return paragraph(title, 28, 'center', true, true, index === 0) +
      paragraph(note, 18, 'center', false, true) + table(schedule);
  }).join('');
}
