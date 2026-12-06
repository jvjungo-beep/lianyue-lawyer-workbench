import type { DocumentPage, PreservationExpiryDraft } from '@litigation/shared';

// Preservation-expiry extraction for intake documents. Hard rule: only dates
// explicitly printed on the document are used — never derive an expiry from
// "查封期限一年" style durations or statutory maximum terms.

const DATE = String.raw`(\d{4})\s*(?:年|[-/.])\s*(\d{1,2})\s*(?:月|[-/.])\s*(\d{1,2})\s*日?`;
const TERM = String.raw`(?:壹年|贰年|叁年|一年|二年|两年|三年|半年|[一二三四五六七八九十]+个?月|[一二三四五六七八九十]+年)`;
// Table row on 查封/扣押/冻结财产通知书: 实施保全措施时间 + 保全期限 + 保全到期日.
const TABLE_ROW_RE = new RegExp(String.raw`${DATE}\s*${TERM}\s*${DATE}`, 'g');
// Prose form: "冻结期限至 2027 年 5 月 27 日" / "查封期限自…至…".
const PROSE_RE = new RegExp(String.raw`(?:查封|冻结|扣押|保全)[^\n。；]{0,40}?至\s*${DATE}`, 'g');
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
    const propertySummary = classifyProperty(text) || undefined;
    const preservationCourt = courtFromText(text) || undefined;

    const extractLines = (lines: string[]) => {
      for (const line of lines) {
        if (PRESERVATION_RELEASED_RE.test(line)) continue;
        TABLE_ROW_RE.lastIndex = 0;
        let match: RegExpExecArray | null;
        while ((match = TABLE_ROW_RE.exec(line)) !== null) {
          const expiry = toIsoDate(match[4], match[5], match[6]);
          const implemented = toIsoDate(match[1], match[2], match[3]);
          // The third column must be a real date later than the implementation
          // date; this also guards against mis-paired columns.
          if (!expiry || !implemented || expiry <= implemented) continue;
          const quote = line.trim();
          const key = `${page.pageNumber}|${expiry}`;
          if (seen.has(key)) continue;
          seen.add(key);
          results.push({
            eventDate: expiry,
            quote,
            sourcePage: page.pageNumber,
            sourceLabel: `第${page.pageNumber}页`,
            propertySummary,
            preservationCourt
          });
        }

        PROSE_RE.lastIndex = 0;
        while ((match = PROSE_RE.exec(line)) !== null) {
          const expiry = toIsoDate(match[1], match[2], match[3]);
          if (!expiry) continue;
          const quote = line.trim();
          const key = `${page.pageNumber}|${expiry}`;
          if (seen.has(key)) continue;
          seen.add(key);
          results.push({
            eventDate: expiry,
            quote,
            sourcePage: page.pageNumber,
            sourceLabel: `第${page.pageNumber}页`,
            propertySummary,
            preservationCourt
          });
        }
      }
    };

    extractLines(text.split(/\n/));
    // Fallback for PDF-wrapped rows split across lines (only explicit printed dates).
    if (results.every((item) => item.sourcePage !== page.pageNumber)) {
      extractLines(text.replace(/\s*\n\s*/g, ' ').split(/[。；]/));
    }
  }
  return results;
}
