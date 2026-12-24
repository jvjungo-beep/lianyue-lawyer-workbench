import type { CaseBusinessCategory } from './types.js';

export const CANONICAL_FOLDER_TAGS = ['【民事】', '【刑事】', '【法顾】', '【专项】', '【破产】'] as const;
export type CanonicalFolderTag = (typeof CANONICAL_FOLDER_TAGS)[number];

export const FOLDER_TAG_TO_CATEGORY: Record<CanonicalFolderTag, CaseBusinessCategory> = {
  '【民事】': 'civil',
  '【刑事】': 'criminal',
  '【法顾】': 'retainer',
  '【专项】': 'non_litigation',
  '【破产】': 'bankruptcy'
};

export const CATEGORY_TO_FOLDER_TAG: Record<CaseBusinessCategory, CanonicalFolderTag> = {
  civil: '【民事】',
  criminal: '【刑事】',
  retainer: '【法顾】',
  non_litigation: '【专项】',
  bankruptcy: '【破产】'
};

const FOLDER_TAG_RE = /(【(?:民事|刑事|法顾|专项|破产)】)/gu;
const INVALID_FOLDER_CHARS_RE = /[<>:"/\\|?*\x00-\x1F]/;
const SEPARATOR_CHARS_RE = /[\s\u3000\-–—_·]+/;
const LEADING_SEP_RE = /^[\s\u3000\-–—_·]+/;
const TRAILING_SEP_RE = /[\s\u3000\-–—_·]+$/;

export interface FolderTagMatch {
  tag: CanonicalFolderTag;
  category: CaseBusinessCategory;
  index: number;
}

export type FolderTagParseStatus = 'none' | 'matched' | 'conflict';

export interface FolderTagParseResult {
  normalized: string;
  matches: FolderTagMatch[];
  tags: CanonicalFolderTag[];
  categories: CaseBusinessCategory[];
  status: FolderTagParseStatus;
  primaryTag?: CanonicalFolderTag;
  primaryCategory?: CaseBusinessCategory;
}

export type FolderNameValidationReason =
  | 'EMPTY'
  | 'DOT_SEGMENT'
  | 'INVALID_CHAR'
  | 'TRAILING_DOT_OR_SPACE'
  | 'TOO_LONG';

export interface FolderNameValidationResult {
  ok: boolean;
  reason?: FolderNameValidationReason;
  message?: string;
}

export interface FolderTagTransformResult {
  ok: boolean;
  nextName?: string;
  removedTags: CanonicalFolderTag[];
  changed: boolean;
  reason?: FolderNameValidationReason | 'EMPTY_AFTER_STRIP';
  message?: string;
}

function utf8ByteLength(value: string): number {
  let bytes = 0;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.codePointAt(i)!;
    if (code > 0xffff) i += 1;
    if (code <= 0x7f) bytes += 1;
    else if (code <= 0x7ff) bytes += 2;
    else if (code <= 0xffff) bytes += 3;
    else bytes += 4;
  }
  return bytes;
}

/** 校验物理文件夹名称的跨平台安全性（Windows/macOS/Linux）。 */
export function validateSafeFolderName(name: string): FolderNameValidationResult {
  const normalized = name.normalize('NFC');
  if (!normalized || !normalized.trim()) {
    return { ok: false, reason: 'EMPTY', message: '文件夹名称不能为空' };
  }
  if (normalized === '.' || normalized === '..') {
    return { ok: false, reason: 'DOT_SEGMENT', message: '文件夹名称不能为 . 或 ..' };
  }
  if (INVALID_FOLDER_CHARS_RE.test(normalized)) {
    return { ok: false, reason: 'INVALID_CHAR', message: '文件夹名称包含非法字符（<>:"/\\|?* 或控制字符）' };
  }
  if (normalized.endsWith(' ') || normalized.endsWith('.')) {
    return { ok: false, reason: 'TRAILING_DOT_OR_SPACE', message: '文件夹名称不能以空格或句点结尾' };
  }
  if (normalized.length > 200 || utf8ByteLength(normalized) > 240) {
    return { ok: false, reason: 'TOO_LONG', message: '文件夹名称过长（最多 200 字符且 UTF-8 不超过 240 字节）' };
  }
  return { ok: true };
}

/**
 * 解析文件夹 basename 中的五类规范标记（仅识别全角方头括号 `【民事|刑事|法顾|专项|破产】`）。
 * 调用方应仅传入 basename，避免父目录名误判。
 */
export function parseCaseFolderTags(dirName: string): FolderTagParseResult {
  const normalized = dirName.normalize('NFC');
  const matches: FolderTagMatch[] = [];
  FOLDER_TAG_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = FOLDER_TAG_RE.exec(normalized)) !== null) {
    const tag = match[1] as CanonicalFolderTag;
    const category = FOLDER_TAG_TO_CATEGORY[tag];
    matches.push({ tag, category, index: match.index });
  }
  const tags = Array.from(new Set(matches.map((m) => m.tag)));
  const categories = Array.from(new Set(matches.map((m) => m.category)));
  if (categories.length === 0) {
    return { normalized, matches, tags, categories, status: 'none' };
  }
  if (categories.length === 1) {
    return {
      normalized,
      matches,
      tags,
      categories,
      status: 'matched',
      primaryTag: tags[0],
      primaryCategory: categories[0]
    };
  }
  return { normalized, matches, tags, categories, status: 'conflict' };
}

function cleanAdjacentSeparators(before: string, after: string): string {
  // 仅清理紧邻被删除标记处的多余分隔符，保留其余名称结构。
  let left = before;
  let right = after;
  const hadLeadingSep = left === '';
  const hadTrailingSep = right === '';
  if (hadLeadingSep) {
    right = right.replace(LEADING_SEP_RE, '');
  } else if (hadTrailingSep) {
    left = left.replace(TRAILING_SEP_RE, '');
  } else {
    const leftMatch = left.match(TRAILING_SEP_RE);
    const rightMatch = right.match(LEADING_SEP_RE);
    if (leftMatch && rightMatch) {
      left = left.slice(0, left.length - leftMatch[0].length);
      right = right.slice(rightMatch[0].length);
      const separator = SEPARATOR_CHARS_RE.test(leftMatch[0]) ? ' ' : '';
      return `${left}${separator}${right}`;
    }
    if (leftMatch && /^\s+$/.test(leftMatch[0])) {
      left = `${left.slice(0, left.length - leftMatch[0].length)} `;
    }
    if (rightMatch && /^\s+$/.test(rightMatch[0])) {
      right = ` ${right.slice(rightMatch[0].length)}`;
    }
  }
  return `${left}${right}`;
}

/** 消除 basename 中全部 5 类规范标记并清理残留分隔符；若结果为空或非法则返回错误。 */
export function stripCaseFolderTags(dirName: string): FolderTagTransformResult {
  const parsed = parseCaseFolderTags(dirName);
  if (parsed.matches.length === 0) {
    const check = validateSafeFolderName(parsed.normalized);
    if (!check.ok) return { ok: false, removedTags: [], changed: false, reason: check.reason, message: check.message };
    return { ok: true, nextName: parsed.normalized, removedTags: [], changed: false };
  }

  let current = parsed.normalized;
  // 从右往左剔除，保证先前记录的 index 依然有效。
  const sorted = [...parsed.matches].sort((a, b) => b.index - a.index);
  for (const item of sorted) {
    const before = current.slice(0, item.index);
    const after = current.slice(item.index + item.tag.length);
    current = cleanAdjacentSeparators(before, after);
  }
  current = current.replace(/[ \u3000]{2,}/g, ' ').trim().replace(/[. ]+$/, '').trim().normalize('NFC');
  if (!current || current === '.' || current === '..') {
    return {
      ok: false,
      removedTags: parsed.tags,
      changed: false,
      reason: 'EMPTY_AFTER_STRIP',
      message: '消除类型标记后文件夹名称为空，请先指定新的文件夹名称'
    };
  }
  const check = validateSafeFolderName(current);
  if (!check.ok) {
    return { ok: false, removedTags: parsed.tags, changed: false, reason: check.reason, message: check.message };
  }
  return {
    ok: true,
    nextName: current,
    removedTags: parsed.tags,
    changed: current !== parsed.normalized
  };
}

/**
 * 将文件夹 basename 中的类型标记替换为目标分类的规范标记：
 * - 原名有标记：在首个标记位置写入新标记，其余旧标记清除；
 * - 原名无标记：在开头插入新规范标记。
 */
export function replaceCaseFolderTag(
  dirName: string,
  targetCategory: CaseBusinessCategory
): FolderTagTransformResult {
  const targetTag = CATEGORY_TO_FOLDER_TAG[targetCategory];
  const parsed = parseCaseFolderTags(dirName);
  if (parsed.matches.length === 0) {
    const nextName = `${targetTag}${parsed.normalized}`.normalize('NFC');
    const check = validateSafeFolderName(nextName);
    if (!check.ok) return { ok: false, removedTags: [], changed: false, reason: check.reason, message: check.message };
    return { ok: true, nextName, removedTags: [], changed: nextName !== parsed.normalized };
  }

  // 从右往左保留首个匹配位作为新标记占位，其余匹配直接消除并清理邻接分隔符。
  const firstIndex = parsed.matches[0].index;
  const firstLength = parsed.matches[0].tag.length;
  let current = parsed.normalized;
  for (let i = parsed.matches.length - 1; i >= 1; i -= 1) {
    const item = parsed.matches[i];
    const before = current.slice(0, item.index);
    const after = current.slice(item.index + item.tag.length);
    current = cleanAdjacentSeparators(before, after);
  }
  current = `${current.slice(0, firstIndex)}${targetTag}${current.slice(firstIndex + firstLength)}`;
  current = current.replace(/[ \u3000]{2,}/g, ' ').trim().replace(/[. ]+$/, '').trim().normalize('NFC');
  const check = validateSafeFolderName(current);
  if (!check.ok) {
    return {
      ok: false,
      removedTags: parsed.tags.filter((tag) => tag !== targetTag),
      changed: false,
      reason: check.reason,
      message: check.message
    };
  }
  return {
    ok: true,
    nextName: current,
    removedTags: parsed.tags.filter((tag) => tag !== targetTag),
    changed: current !== parsed.normalized
  };
}

/**
 * 新建案件默认命名：前置对应规范标记；若已含同一标记则不重复添加；
 * 若已含其他分类标记则保留冲突提示交由调用方确认。
 */
export function prependCaseFolderTag(
  rawName: string,
  category: CaseBusinessCategory
): { name: string; tagConflict?: CanonicalFolderTag[] } {
  const normalized = rawName.trim().normalize('NFC');
  const targetTag = CATEGORY_TO_FOLDER_TAG[category];
  const parsed = parseCaseFolderTags(normalized);
  if (parsed.status === 'none') {
    return { name: `${targetTag}${normalized}` };
  }
  if (parsed.categories.length === 1 && parsed.categories[0] === category) {
    return { name: normalized };
  }
  return { name: normalized, tagConflict: parsed.tags };
}
