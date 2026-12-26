import { draftingWholePartyRole } from '@litigation/shared';
export type Finding = { index: number; quote: string; reason: string };
export function paragraphs(lines: string[], values: string[], parties: Record<string, string[]>) {
  let i = 0;
  return lines.map((line, row) => {
    const filled = line.replace(/【[^【】\n]*】/g, (m) => {
      const v = values[i++];
      return v?.trim() ? v : m;
    });
    const role = parties[row] && draftingWholePartyRole(line);
    return role
      ? parties[row].map((x) => role + '：' + (x.trim() || '【身份待补】')).join('\n')
      : filled;
  });
}
export function scan(lines: string[]) {
  const out: Finding[] = [];
  lines.forEach((line, index) => {
    function add(quote: string, reason: string) {
      out.push({ index, quote, reason });
    }
    if (!line.trim()) return;
    for (const m of line.matchAll(/【[^】\n]*】|待核实|待补充|待填写/g)) add(m[0], '核对占位或待补内容');
    for (const m of line.matchAll(/([，。；：、])\1+|的的|了了|人人民法院|帐号帐号/g)) add(m[0], '可能重复');
    for (const m of line.matchAll(/(\d{4})年(\d{1,2})月(\d{1,2})日/g)) {
      const y = +m[1],
        month = +m[2],
        d = +m[3];
      if (!month || month > 12 || !d || d > new Date(Date.UTC(y, month, 0)).getUTCDate())
        add(m[0], '日期无效');
    }
    for (const [a, b] of [
      ['（', '）'],
      ['《', '》'],
      ['“', '”'],
    ]) {
      if (line.split(a).length !== line.split(b).length) add(a + b, '本段符号未配对');
    }
  });
  return out;
}
export function matched(raw: string, lines: string[]): Finding[] {
  const data = JSON.parse(
    raw
      .trim()
      .replace(/^```(?:json)?/i, '')
      .replace(/```$/, ''),
  );
  if (!Array.isArray(data)) throw Error('无法解析审校建议');
  const results = data
    .filter(
      (r) =>
        r &&
        Number.isInteger(r.index) &&
        typeof r.quote === 'string' &&
        r.quote.trim() &&
        lines[r.index]?.includes(r.quote) &&
        typeof r.reason === 'string' &&
        r.reason.trim(),
    )
    .slice(0, 50);
  if (data.length && !results.length) throw Error('建议无法对应原文，请重新审校。');
  return results;
}
export function archiveName(name: string, index: number) {
  return (
    String(index + 1).padStart(3, '0') +
    '-' +
    Array.from(
      name
        .normalize('NFC')
        .replace(/\.docx$/i, '')
        .replace(/[\\/:*?"<>|\x00-\x1f]/g, '_'),
    )
      .slice(0, 68)
      .join('') +
    '.docx'
  );
}
