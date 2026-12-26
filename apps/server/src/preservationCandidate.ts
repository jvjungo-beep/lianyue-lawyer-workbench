import type { DocumentPage, PreservationExpiryDraft } from '@litigation/shared';
import { sourceLabel } from './modules/caseAnalysis/sourceLabel.js';

// Preservation-expiry extraction for intake documents. Hard rule: only dates
// explicitly printed on the document are used — never derive an expiry from
// "查封期限一年" style durations or statutory maximum terms.

const DATE = String.raw`(\d{4})\s*(?:年|[-/.])\s*(\d{1,2})\s*(?:月|[-/.])\s*(\d{1,2})\s*日?`;
const TERM = String.raw`(?:壹年|贰年|叁年|一年|二年|两年|三年|半年|[一二三四五六七八九十]+个?月|[一二三四五六七八九十]+年)`;
// Table row on 查封/扣押/冻结财产通知书: 实施保全措施时间 + 保全期限 + 保全到期日.
const TABLE_ROW_RE = new RegExp(String.raw`${DATE}\s*${TERM}\s*${DATE}`, 'g');
// Prose form: "冻结期限至 2027 年 5 月 27 日" / "查封期限自…至…".
const EXPLICIT_RANGE_RE = new RegExp(String.raw`(?:期限|期间)\s*自\s*${DATE}\s*起?\s*至\s*${DATE}`, 'g');
const PROSE_RE = new RegExp(String.raw`(?:查封|冻结|扣押|保全)[^\n。；;]{0,40}?(?:\r?\n[ \t]*(?:期限|期间)?)?至\s*${DATE}`, 'g');
const PROCEDURAL_DEADLINE_RE = /补交|补正|补充提交|补缴|提交.{0,8}(?:材料|申请书)|(?:申请|材料).{0,8}(?:递交|提交)期限/;
const PRESERVATION_RELEASED_RE = /解除|解封|撤销|已到期|期满失效/;

function toIsoDate(year: string, month: string, day: string): string | null {
  const y = Number(year);
  const m = Number(month);
  const d = Number(day);
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
  return `${year}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function classifyProperty(text: string): string {
  if (/银行|账户|存款|余额/.test(text)) return '银行存款';
  if (/股权|股份/.test(text)) return '股权';
  if (/不动产|房产|房屋|土地/.test(text)) return '不动产';
  if (/车辆|机动车/.test(text)) return '车辆';
  return '';
}

function courtFromText(text: string): string {
  const m = text.match(/^\s*([一-龥]{2,30}人民法院)/m);
  return m ? m[1] : '';
}

export function extractPreservationExpiries(pages: DocumentPage[]): PreservationExpiryDraft[] {
  const results: PreservationExpiryDraft[] = [];
  const seen = new Set<string>();
  for (const page of pages) {
    const text = page.text || '';
    if (!/查封|冻结|扣押|保全/.test(text)) continue;
    const pageCourt = courtFromText(text) || undefined;

    const extractSegments = (segments: string[]) => {
      for (let index = 0; index < segments.length; index += 1) {
        const segment = segments[index].trim();
        if (!segment || PRESERVATION_RELEASED_RE.test(segment)) continue;
        TABLE_ROW_RE.lastIndex = 0;
        const hasTableRow = TABLE_ROW_RE.test(segment);
        TABLE_ROW_RE.lastIndex = 0;
        if (!hasTableRow && !/查封|冻结|扣押|保全/.test(segment)) continue;
        const nearby = segments.slice(Math.max(0, index - 3), index).join(' ');
        const propertySummary = classifyProperty(segment) || classifyProperty(nearby) || undefined;
        const preservationCourt = courtFromText(segment) || pageCourt;
        const pushCandidate = (expiry: string, quote: string) => {
          // 候选身份关联页、对象、引句与日期：同日不同对象分别保留，绝不按日期合并。
          const key = `${page.pageNumber}|${expiry}|${propertySummary || ''}|${quote.replace(/\s+/g, ' ')}`;
          if (seen.has(key)) return;
          seen.add(key);
          results.push({
            eventDate: expiry,
            quote,
            sourcePage: page.pageNumber,
            sourceLabel: sourceLabel(page),
            propertySummary,
            preservationCourt
          });
        };

        TABLE_ROW_RE.lastIndex = 0;
        let match: RegExpExecArray | null;
        while ((match = TABLE_ROW_RE.exec(segment)) !== null) {
          const expiry = toIsoDate(match[4], match[5], match[6]);
          const implemented = toIsoDate(match[1], match[2], match[3]);
          if (!expiry || !implemented || expiry <= implemented) continue;
          // 表格行的对象描述常在日期行之前：把邻近对象标识并入引句与去重键，
          // 确保同日同类不同账户/不动产各自成为独立候选。
          pushCandidate(expiry, hasTableRow && nearby ? `${nearby} ${segment}` : segment);
        }

        PROSE_RE.lastIndex = 0;
        while ((match = PROSE_RE.exec(segment)) !== null) {
          // “补交保全申请材料”中的动作在“保全”前，核对本条至日期为止的文字。
          if (PROCEDURAL_DEADLINE_RE.test(segment.slice(0, PROSE_RE.lastIndex))) continue;
          const expiry = toIsoDate(match[1], match[2], match[3]);
          if (!expiry) continue;
          pushCandidate(expiry, segment);
        }
      }
    };

    // 只接回明示的日期、期限内的换行，保留相邻财产行的边界。
    const unwrap = (value: string) => value.replace(/\s*\n\s*/g, ' ');
    extractSegments(splitPreservationClauses(text.replace(TABLE_ROW_RE, unwrap).replace(EXPLICIT_RANGE_RE, unwrap).replace(PROSE_RE, unwrap)));
  }
  return results;
}

/**
 * 保全条款切分：只按换行/句号/分号切；逗号仅在后段以新的保全动词开头时才拆分，
 * 避免把“查封…，期限至…”或千分位金额 “1,000,000” 截断造成漏提。
 */
function splitPreservationClauses(text: string): string[] {
  const result: string[] = [];
  for (const sentence of text.split(/[\n。；;]/)) {
    const tokens = sentence.split(/([，,])/);
    let current = tokens[0] || '';
    for (let index = 1; index < tokens.length; index += 2) {
      const separator = tokens[index];
      const next = tokens[index + 1] || '';
      // 只在后段出现新的保全动作时拆逗号；排除「查封期限/期间/到期/止」这类同一动作的补充说明。
      if (/^\s*(?:本院|依法|现)?\s*(?:并|同时|另|继续)?\s*(?:续封|轮候查封|查封|冻结|扣押|保全)(?!期限|期间|到期|止)/.test(next)) {
        if (current.trim()) result.push(current.trim());
        current = next;
      } else {
        current += separator + next;
      }
    }
    if (current.trim()) result.push(current.trim());
  }
  return result.filter(Boolean);
}
