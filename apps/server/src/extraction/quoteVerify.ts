/**
 * v0.145 抽取管线 · 第五段：逐字引用校验。
 *
 * 规则：模型给出的 quote 必须能在「对应窗口」的原文里逐字命中；
 * 比对前双方都只做 NFKC + 去空白（不改写任何全角/半角标点、不做同义词替换），
 * 未命中的 quote 一律进 rejected 并写明原因，命中的保留原文 offset 供回溯。
 */
import type { ProfileExtractionField } from '@litigation/shared';
import type { FieldWindow } from './fieldWindows.js';

export interface QuoteInput {
  /** 引用支撑的字段（共享层字段名）。 */
  field?: string;
  /** 引用来源材料（相对路径/文件名）。 */
  source?: string;
  /** 逐字引文。 */
  quote?: string;
  /** 引文支撑的取值（进 rejected 时一并记录，便于对账）。 */
  value?: string;
}

export interface VerifiedQuote {
  field: string;
  /** 提取方指定了对应值时保留绑定，供多值字段逐项核对。 */
  value?: string;
  source: string;
  quote: string;
  /** 命中窗口所在物理页码。 */
  pageNumber: number;
  /** 命中位置在窗口原文中的起始下标。 */
  offset: number;
  /** 命中片段在原文中的字符长度。 */
  length: number;
  windowId: string;
  windowLabel: string;
  /** true 表示在「对应字段」的窗口内命中；false 表示只在其它字段窗兜底命中。 */
  inFieldWindow: boolean;
}

export interface RejectedQuote {
  field: string;
  source: string;
  quote: string;
  value?: string;
  reason: string;
}

export interface QuoteVerificationResult {
  verified: VerifiedQuote[];
  rejected: RejectedQuote[];
}

/** 去掉空白（含全角空格）。 */
const WHITESPACE = /[\s\u3000]+/;

/**
 * NFKC + 去空白，并保留「归一化下标 → 原文下标」的映射，
 * 这样命中后仍能给出原文 offset（供定位/回看）。
 */
export function normalizeWithOffsetMap(text: string): { normalized: string; map: number[] } {
  const raw = String(text ?? '');
  let normalized = '';
  const map: number[] = [];
  for (let index = 0; index < raw.length; index += 1) {
    const char = raw[index];
    if (WHITESPACE.test(char)) continue;
    const folded = char.normalize('NFKC');
    for (const piece of folded) {
      normalized += piece;
      map.push(index);
    }
  }
  return { normalized, map };
}

/** 引文比对口径：NFKC + 去空白（不做大小写与标点改写）。 */
export function normalizeQuoteText(text: string): string {
  return normalizeWithOffsetMap(text).normalized;
}

function fieldOf(window: FieldWindow, field: string): boolean {
  return window.serves.includes(field as ProfileExtractionField);
}

/**
 * 校验一批引文。
 * 先在该字段对应的窗口里找，再退回全部窗口（跨字段窗兜底），都找不到就判 rejected。
 * 空 quote 视为「没有逐字引用」，同样进 rejected（模型必须给原文，不许凭空补）。
 */
export function verifyQuotes(
  quotes: ReadonlyArray<QuoteInput> | undefined | null,
  windows: ReadonlyArray<FieldWindow>
): QuoteVerificationResult {
  const verified: VerifiedQuote[] = [];
  const rejected: RejectedQuote[] = [];
  const list = Array.isArray(quotes) ? quotes : [];

  for (const quote of list) {
    const field = String(quote?.field ?? '').trim();
    const source = String(quote?.source ?? '').trim();
    const rawQuote = String(quote?.quote ?? '');
    const value = typeof quote?.value === 'string' ? quote.value : undefined;
    const normalizedQuote = normalizeQuoteText(rawQuote);
    if (!normalizedQuote) {
      rejected.push({
        field,
        source,
        quote: rawQuote,
        value,
        reason: '缺少逐字引用：模型未给出原文片段，无法校验'
      });
      continue;
    }

    const primary = windows.filter((window) => fieldOf(window, field));
    const secondary = windows.filter((window) => !fieldOf(window, field));
    let hit: VerifiedQuote | null = null;

    for (const [pool, inFieldWindow] of [
      [primary, true],
      [secondary, false]
    ] as Array<[FieldWindow[], boolean]>) {
      for (const window of pool) {
        const { normalized, map } = normalizeWithOffsetMap(window.text);
        const index = normalized.indexOf(normalizedQuote);
        if (index < 0) continue;
        const startRaw = map[index];
        const endIndex = Math.min(index + normalizedQuote.length - 1, map.length - 1);
        const endRaw = map[endIndex];
        hit = {
          field,
          value,
          source,
          quote: String(rawQuote).trim().slice(0, 300),
          pageNumber: window.pageNumber,
          offset: startRaw,
          length: Math.max(1, endRaw - startRaw + 1),
          windowId: window.windowId,
          windowLabel: window.label,
          inFieldWindow
        };
        break;
      }
      if (hit) break;
    }

    if (hit) {
      verified.push(hit);
      continue;
    }

    rejected.push({
      field,
      source,
      quote: String(rawQuote).trim().slice(0, 300),
      value,
      reason: field
        ? `引文未在「${field}」对应窗口原文中逐字命中（仅按 NFKC + 去空白比对，未做同义改写）`
        : '引文未在任何窗口原文中逐字命中（仅按 NFKC + 去空白比对）'
    });
  }

  return { verified, rejected };
}
