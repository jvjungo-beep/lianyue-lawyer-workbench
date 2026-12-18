/**
 * 模块 6 OCR 质量路由（纯函数，无网络/无数据库）。
 *
 * 目标：对 PDF 旧文字层做保守判定。只有指标齐全且没有任何可疑信号时才允许
 * `native_usable`；规则无法确定时一律 `ocr_recommended` 或 `ocr_required`，
 * 事实提炼入口据此（并默认显式 forceMineru=true）走工作台 PRO 4000。
 *
 * 本模块不调用 OCR、不读写任何文件；真正的强制入口在 documentAccess.ts。
 */

export type TextLayerQualityVerdict = 'native_usable' | 'ocr_recommended' | 'ocr_required';

export interface TextLayerPageInput {
  pageNumber?: number;
  text?: string | null;
}

export interface TextLayerQualityMetrics {
  pageCount: number;
  nonWhitespaceChars: number;
  avgCharsPerPage: number;
  cjkChars: number;
  latinOrDigitChars: number;
  replacementChars: number;
  controlChars: number;
  unusualSymbolChars: number;
  brokenDateSignals: number;
  unpairedBracketSignals: number;
  asciiPunctuationChars: number;
  fullwidthPunctuationChars: number;
}

export interface TextLayerQualityAssessment {
  verdict: TextLayerQualityVerdict;
  /** 是否应强制转 PRO 4000 OCR；仅 native_usable 为 false。 */
  forceOcr: boolean;
  reasons: string[];
  metrics: TextLayerQualityMetrics;
}

const ALLOWED_ASCII_PUNCTUATION = new Set(
  ",.;:!?()[]{}<>'\"%-/+*=_#@&|~$`\\^".split('')
);
const ALLOWED_SYMBOLS = new Set('¥￥°℃×÷±§№'.split(''));

function isCjk(codePoint: number): boolean {
  return (
    (codePoint >= 0x3400 && codePoint <= 0x4dbf) ||
    (codePoint >= 0x4e00 && codePoint <= 0x9fff) ||
    (codePoint >= 0xf900 && codePoint <= 0xfaff)
  );
}

/**
 * 检测“日期格式碎裂”信号。旧 OCR 文字层常见 `202以年【月7E` 这类
 * 数字与年/月/日标记之间插入乱码的形态。正常的 `2024年5月21日`、`2024年度` 不命中。
 */
function countBrokenDateSignals(text: string): number {
  const patterns = [
    /\d{2,4}[^\d\s年月日，。；：、,.;:()（）]{1,3}年/g,
    /\d{1,2}[^\d\s月日，。；：、,.;:()（）]{1,2}月/g,
    /\d{1,2}[^\d\s日号，。；：、,.;:()（）]{1,2}日/g,
    /年\s*[【\[（(]\s*月/g,
    /月\s*[【\[（(]\s*\d{1,2}/g
  ];
  let count = 0;
  for (const pattern of patterns) {
    const matches = text.match(pattern);
    if (matches) count += matches.length;
  }
  return count;
}

function countUnpairedBrackets(text: string): number {
  const pairs: Array<[string, string]> = [
    ['【', '】'],
    ['《', '》'],
    ['（', '）'],
    ['(', ')'],
    ['[', ']']
  ];
  let count = 0;
  for (const [open, close] of pairs) {
    const left = text.split(open).length - 1;
    const right = text.split(close).length - 1;
    count += Math.abs(left - right);
  }
  return count;
}

/**
 * 对逐页文字层做保守质量判定：
 * - 无文字 / 平均每页 <45 非空白字符 / 替换符或控制符 → ocr_required；
 * - 日期格式碎裂、括号不配对、异常符号偏多、文本形态比例不足 → 至少 ocr_recommended；
 * - 只有所有信号均为零且文本量充足时才 native_usable。
 */
export function assessTextLayerQuality(pages: ReadonlyArray<TextLayerPageInput>): TextLayerQualityAssessment {
  const pageTexts = (pages || []).map((page) => String(page?.text ?? ''));
  const pageCount = pageTexts.length;
  const text = pageTexts.join('\n');
  const nonWhitespace = text.replace(/\s+/g, '');
  const nonWhitespaceChars = nonWhitespace.length;
  const avgCharsPerPage = pageCount > 0 ? nonWhitespaceChars / pageCount : 0;

  let cjkChars = 0;
  let latinOrDigitChars = 0;
  let replacementChars = 0;
  let controlChars = 0;
  let unusualSymbolChars = 0;
  let asciiPunctuationChars = 0;
  let fullwidthPunctuationChars = 0;

  for (const ch of text) {
    if (/\s/.test(ch)) continue;
    const cp = ch.codePointAt(0)!;
    if (ch === '\ufffd') {
      replacementChars += 1;
    } else if (cp < 0x20 || (cp >= 0x7f && cp <= 0x9f)) {
      controlChars += 1;
    } else if (isCjk(cp)) {
      cjkChars += 1;
    } else if (/[A-Za-z0-9]/.test(ch)) {
      latinOrDigitChars += 1;
    } else if (/[，。、；：？！“”‘’（）《》〈〉【】「」『』—…·～]/.test(ch)) {
      fullwidthPunctuationChars += 1;
    } else if (ALLOWED_ASCII_PUNCTUATION.has(ch)) {
      asciiPunctuationChars += 1;
    } else if (ALLOWED_SYMBOLS.has(ch)) {
      // 常见金额/单位符号按正常字符处理。
    } else {
      unusualSymbolChars += 1;
    }
  }

  const brokenDateSignals = countBrokenDateSignals(text);
  const unpairedBracketSignals = countUnpairedBrackets(text);

  const reasons: string[] = [];
  let required = false;
  if (nonWhitespaceChars === 0) {
    required = true;
    reasons.push('PDF 没有可用文字层（无文字或全部为空白）');
  } else if (avgCharsPerPage < 45) {
    required = true;
    reasons.push(`平均每页仅 ${avgCharsPerPage.toFixed(1)} 个非空白字符（<45），按扫描件处理`);
  }
  if (replacementChars > 0 || controlChars > Math.max(2, nonWhitespaceChars * 0.002)) {
    required = true;
    reasons.push(`存在不可解码/控制字符（替换符 ${replacementChars}，控制符 ${controlChars}）`);
  }
  if (brokenDateSignals >= Math.max(2, Math.ceil(pageCount * 0.1))) {
    required = true;
    reasons.push(`检测到 ${brokenDateSignals} 处日期格式碎裂（如数字与年/月/日标记间插入乱码）`);
  }
  if (nonWhitespaceChars > 0) {
    const unusualRatio = unusualSymbolChars / Math.max(1, nonWhitespaceChars);
    if (unusualRatio > 0.03) {
      required = true;
      reasons.push(`异常符号占比 ${(unusualRatio * 100).toFixed(1)}%（>3%）`);
    }
    const textLikeChars = cjkChars + latinOrDigitChars;
    const textLikeRatio = textLikeChars / Math.max(1, nonWhitespaceChars);
    if (textLikeRatio < 0.55) {
      reasons.push(`可读文本字符占比仅 ${(textLikeRatio * 100).toFixed(1)}%（<55%）`);
    }
  }

  if (avgCharsPerPage < 80 && !required) {
    reasons.push(`平均每页 ${avgCharsPerPage.toFixed(1)} 个非空白字符，文本量偏少，无法确认语义完整`);
  }
  if (unpairedBracketSignals > 0) {
    reasons.push(`括号/引号配对异常 ${unpairedBracketSignals} 处`);
  }
  if (brokenDateSignals > 0 && !required) {
    reasons.push(`检测到 ${brokenDateSignals} 处可疑日期碎片`);
  }
  if (reasons.length === 0) {
    reasons.push('文字层字符量、文本形态与日期结构均通过保守判定');
  }

  const verdict: TextLayerQualityVerdict = required
    ? 'ocr_required'
    : reasons.length === 1 && reasons[0].startsWith('文字层字符量')
      ? 'native_usable'
      : 'ocr_recommended';

  return {
    verdict,
    forceOcr: verdict !== 'native_usable',
    reasons,
    metrics: {
      pageCount,
      nonWhitespaceChars,
      avgCharsPerPage,
      cjkChars,
      latinOrDigitChars,
      replacementChars,
      controlChars,
      unusualSymbolChars,
      brokenDateSignals,
      unpairedBracketSignals,
      asciiPunctuationChars,
      fullwidthPunctuationChars
    }
  };
}

/**
 * 规则无法确定时默认走 PRO 4000：只有明确 native_usable（或调用方显式确认）才允许复用文字层。
 */
export function shouldForceOcrForFactExtraction(assessment: TextLayerQualityAssessment): boolean {
  return assessment.verdict !== 'native_usable' || assessment.forceOcr;
}

/** 将逐页 OCR Markdown 拼成带 skill 可识别物理页锚点的有效文本（保持输入页序）。 */
export function buildAnchoredOcrText(pages: ReadonlyArray<TextLayerPageInput>): string {
  return (pages || [])
    .map((page) => {
      const pageNumber = Math.max(1, Math.trunc(Number(page?.pageNumber)) || 1);
      return `<!-- ===== PDF页序 P${pageNumber} ===== -->\n${String(page?.text ?? '').trim()}`;
    })
    .join('\n\n');
}
