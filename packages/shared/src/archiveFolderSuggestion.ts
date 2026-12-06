import { getAllValidFolderPaths, INBOX_FOLDER_PATH } from './litigationSchema.js';

/** 法院文书在本案缺少专用目录时，默认建议新建的顶层目录。 */
export const DEFAULT_COURT_FOLDER = '法院文件';

export type ArchiveFolderSuggestionKind = 'existing' | 'template' | 'new';

export interface ArchiveFolderSuggestion {
  folderPath: string;
  kind: ArchiveFolderSuggestionKind;
  reason: string;
  score: number;
}

export interface ArchiveFolderSuggestionInput {
  /** 模型给出的标准目录（通常是模板路径，如 04_法院程序文件/01_立案与传票通知）。 */
  targetFolderPath: string;
  /** 文书类型，如「开庭传票」「民事调解书」。 */
  docType?: string;
  /** 原文件名，用于补充识别文书类型。 */
  fileName?: string;
  /** 目标案件在磁盘上真实存在的目录（含嵌套路径）。 */
  realDirs: string[];
}

type ArchiveIntent = 'court' | 'ours' | 'opponent' | 'basic' | 'work' | 'inbox' | 'unknown';

const PREFIX_INTENTS: Array<[RegExp, ArchiveIntent]> = [
  [/^01[_\-\s]*基础信息/, 'basic'],
  [/^02[_\-\s]*我方/, 'ours'],
  [/^03[_\-\s]*对方/, 'opponent'],
  [/^04[_\-\s]*法院/, 'court'],
  [/^05[_\-\s]*办案/, 'work'],
  [/^06[_\-\s]*待确认/, 'inbox']
];

const COURT_DOC_PATTERN =
  /(传票|人民法院|法院|受理案件通知|应诉通知|举证通知|开庭通知|合议庭|告知书|裁定书|判决书|调解书|送达回证|送达通知|诉讼费|缴费通知|退费|庭审笔录|谈话笔录|立案通知|执行通知|限制消费|失信|保全裁定|管辖权异议|裁判文书)/;

const TARGET_FRAGMENT_TOKENS: Array<[string, string[]]> = [
  ['诉状与核心文书', ['诉状', '起诉', '答辩', '反诉', '上诉']],
  ['我方证据材料', ['证据']],
  ['代理词与质证意见', ['代理词', '质证']],
  ['程序性申请', ['申请', '保全', '调查令', '鉴定', '延期']],
  ['对方诉状与答辩意见', ['对方', '诉状', '起诉', '答辩']],
  ['对方证据材料', ['对方', '证据']],
  ['对方代理词与质证意见', ['对方', '代理词', '质证']],
  ['立案与传票通知', ['立案', '传票', '通知']],
  ['庭审笔录', ['笔录']],
  ['裁定书与判决书', ['裁定', '判决', '调解', '裁判']],
  ['送达回证', ['送达', '回证', '票据', '缴费', '退费']],
  ['委托合同与授权委托书', ['委托', '授权']],
  ['当事人主体资格', ['身份', '主体', '执照']],
  ['证据目录与清单', ['证据目录', '清单']],
  ['案情时间线', ['时间线', '事实']],
  ['争议焦点', ['争议焦点', '庭审准备']]
];

const EXISTING_MATCH_THRESHOLD = 70;

function normalizeSegment(raw: string): string {
  return String(raw || '')
    .replace(/^\s*\d+\s*[_\-.、\s]+/, '')
    .replace(/[_\-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function segmentsOf(relPath: string): string[] {
  return String(relPath || '')
    .replace(/\\/g, '/')
    .split('/')
    .map(normalizeSegment)
    .filter(Boolean);
}

function normalizedPath(relPath: string): string {
  return segmentsOf(relPath).join('/');
}

function inferIntent(targetFolderPath: string, docType = '', fileName = ''): ArchiveIntent {
  const target = String(targetFolderPath || '');
  let matchedPrefix: ArchiveIntent | null = null;
  for (const [pattern, intent] of PREFIX_INTENTS) {
    if (pattern.test(target)) {
      matchedPrefix = intent;
      break;
    }
  }
  if (matchedPrefix && matchedPrefix !== 'inbox') return matchedPrefix;

  const text = `${docType} ${fileName}`;
  if (COURT_DOC_PATTERN.test(text)) return 'court';
  if (/(对方|被告提交|对方证据)/.test(text)) return 'opponent';
  if (/(我方|答辩|起诉状|反诉|上诉状|代理词|质证|保全申请)/.test(text)) return 'ours';
  if (/(委托|授权|身份证明|营业执照|主体资格)/.test(text)) return 'basic';
  if (/(底稿|草稿|时间线|证据目录|争议焦点|庭审准备)/.test(text)) return 'work';
  return matchedPrefix || 'unknown';
}

function targetTokens(targetFolderPath: string): string[] {
  const normalized = normalizedPath(targetFolderPath);
  const tokens = new Set<string>();
  for (const [fragment, list] of TARGET_FRAGMENT_TOKENS) {
    if (normalized.includes(normalizeSegment(fragment))) {
      for (const token of list) tokens.add(token);
    }
  }
  return Array.from(tokens);
}

function matchesAnyToken(segment: string, tokens: string[]): boolean {
  return tokens.some((token) => segment.includes(token));
}

function scoreCourtSegment(segment: string, tokens: string[]): number {
  if (/非法院|不是法院/.test(segment)) return 0;
  let score = 0;
  if (segment === '法院文件') score = 100;
  else if (segment.includes('法院文件')) score = 98;
  else if (/法院(程序|文书|送达|材料|通知|卷宗|诉讼)/.test(segment)) score = 94;
  else if (/\bcourt\b/.test(segment)) score = 88;
  else if (/(程序文件|程序文书|程序材料)/.test(segment)) score = 82;
  else if (/(诉讼文书|诉讼材料|诉讼文件|裁判文书)/.test(segment)) score = 80;
  else if (/(立案|传票|应诉|举证|开庭|合议庭|受理)/.test(segment)) score = 84;
  else if (/(笔录|谈话)/.test(segment)) score = 84;
  else if (/(裁定|判决|调解书|裁判)/.test(segment)) score = 84;
  else if (/(送达|回证|缴费|诉讼费|票据|退费)/.test(segment)) score = 82;

  // 「答辩意见」「对方起诉材料」「提交法院材料」等是当事人材料目录，绝不能被当成法院文书目录。
  if (/(对方|我方|提交|寄送|递交|答辩|起诉|反诉|上诉状|代理词|质证|证据|委托|授权|身份|营业执照|工作底稿|底稿|草稿|时间线|聊天记录|沟通|往来|合同|发票|银行回单|结算)/.test(segment)) {
    score = Math.min(score, 20);
  }
  if (score > 0 && matchesAnyToken(segment, tokens)) score += 6;
  return score;
}

function scoreOursSegment(segment: string, tokens: string[]): number {
  let score = 0;
  if (/(答辩意见|答辩状|答辩)/.test(segment)) score = 92;
  else if (/(起诉状|诉状|反诉|上诉状)/.test(segment)) score = 88;
  else if (/(代理词|质证)/.test(segment)) score = 88;
  else if (/保全/.test(segment)) score = 84;
  else if (/证据/.test(segment)) score = 82;
  else if (/(申请|调查令|鉴定)/.test(segment)) score = 78;
  else if (/(核心文书|诉讼文书)/.test(segment)) score = 80;
  else if (/我方/.test(segment)) score = 60;
  else if (/提交/.test(segment)) score = 58;

  if (/(对方|法院文件|法院程序|委托|授权|身份|营业执照|工作底稿|底稿|草稿|时间线)/.test(segment)) {
    score = Math.min(score, 20);
  }
  if (score > 0 && matchesAnyToken(segment, tokens)) score += 6;
  // 模型指向「证据材料」时，不能因为泛化的「我方/答辩」关键词把文书放进答辩意见。
  if (tokens.length > 0 && !matchesAnyToken(segment, tokens)) {
    score = Math.min(score, 65);
  }
  return score;
}

function scoreOpponentSegment(segment: string, tokens: string[]): number {
  let score = 0;
  if (/对方.*证据|证据.*对方/.test(segment)) score = 90;
  else if (segment.includes('对方')) score = 90;
  else if (/(起诉材料|起诉状|诉状)/.test(segment)) score = 78;
  else if (/(反诉|上诉状)/.test(segment)) score = 76;

  if (/(我方|委托|授权|身份|营业执照|工作底稿|底稿|法院文件|法院程序)/.test(segment)) {
    score = Math.min(score, 20);
  }
  if (score > 0 && matchesAnyToken(segment, tokens)) score += 6;
  if (tokens.length > 0 && !matchesAnyToken(segment, tokens)) {
    score = Math.min(score, 60);
  }
  return score;
}

function scoreBasicSegment(segment: string, tokens: string[]): number {
  let score = 0;
  if (/(委托|授权)/.test(segment)) score = 95;
  else if (/(手续)/.test(segment)) score = 90;
  else if (/(身份|主体资格|营业执照|执照)/.test(segment)) score = 92;
  else if (/基础信息/.test(segment)) score = 88;

  if (/(法院文件|法院程序|对方|我方|答辩|起诉|证据|底稿)/.test(segment)) {
    score = Math.min(score, 20);
  }
  if (score > 0 && matchesAnyToken(segment, tokens)) score += 6;
  if (tokens.length > 0 && !matchesAnyToken(segment, tokens)) {
    score = Math.min(score, 60);
  }
  return score;
}

function scoreWorkSegment(segment: string, tokens: string[]): number {
  let score = 0;
  if (/(工作底稿|底稿)/.test(segment)) score = 92;
  else if (/(时间线|事实表)/.test(segment)) score = 88;
  else if (/(证据目录|清单)/.test(segment)) score = 86;
  else if (/(争议焦点|庭审准备|分析)/.test(segment)) score = 84;
  else if (/草稿/.test(segment)) score = 82;

  if (/(法院文件|法院程序|对方|委托|授权|身份|营业执照)/.test(segment)) {
    score = Math.min(score, 20);
  }
  if (score > 0 && matchesAnyToken(segment, tokens)) score += 6;
  if (tokens.length > 0 && !matchesAnyToken(segment, tokens) && score < 90) {
    score = Math.min(score, 60);
  }
  return score;
}

function scoreSegment(segment: string, intent: ArchiveIntent, tokens: string[]): number {
  switch (intent) {
    case 'court':
      return scoreCourtSegment(segment, tokens);
    case 'ours':
      return scoreOursSegment(segment, tokens);
    case 'opponent':
      return scoreOpponentSegment(segment, tokens);
    case 'basic':
      return scoreBasicSegment(segment, tokens);
    case 'work':
      return scoreWorkSegment(segment, tokens);
    default:
      return 0;
  }
}

function isPathDisqualifiedForIntent(segments: string[], intent: ArchiveIntent): boolean {
  for (const segment of segments) {
    if (intent === 'court' && /(非法院|不是法院|工作底稿|底稿|草稿|对方|我方|提交|寄送|递交|沟通|聊天记录|时间线)/.test(segment)) {
      return true;
    }
    if (intent === 'ours' && /(对方|法院文件|法院程序|非我方)/.test(segment)) return true;
    if (intent === 'opponent' && /(我方|法院文件|法院程序)/.test(segment)) return true;
    if (intent === 'basic' && /(法院文件|法院程序|对方|我方)/.test(segment)) return true;
    if (intent === 'work' && /(法院文件|法院程序|对方)/.test(segment)) return true;
  }
  return false;
}

function scoreRealDirectory(realDir: string, intent: ArchiveIntent, tokens: string[]): number {
  const segments = segmentsOf(realDir);
  if (isPathDisqualifiedForIntent(segments, intent)) return 0;
  return segments.reduce(
    (best, segment) => Math.max(best, scoreSegment(segment, intent, tokens)),
    0
  );
}

/**
 * 把模型建议的标准目录落到本案真实目录：
 * 1. 同名/同末级目录直接采用；
 * 2. 否则按文书类型寻找最相似的真实目录（法院文书优先「法院文件」「法院程序文件」「court-docs」等）；
 * 3. 法院文书找不到相似目录时，建议新建「法院文件」；其他类型退回标准目录（确认时自动创建）。
 */
export function recommendArchiveFolder(input: ArchiveFolderSuggestionInput): ArchiveFolderSuggestion {
  const targetFolderPath = String(input.targetFolderPath || '').trim();
  const realDirs = Array.from(new Set((input.realDirs || []).filter((dir) => typeof dir === 'string' && dir.trim())));
  const targetNorm = normalizedPath(targetFolderPath);
  const targetSegments = segmentsOf(targetFolderPath);
  const targetLeaf = targetSegments[targetSegments.length - 1] || '';

  // 1) 模型给的目录在本案真实存在（或仅差编号前缀）时，直接采用。
  for (const dir of realDirs) {
    const dirNorm = normalizedPath(dir);
    if (!dirNorm) continue;
    if (dirNorm === targetNorm) {
      return {
        folderPath: dir,
        kind: 'existing',
        reason: '模型建议目录在本案中已存在',
        score: 100
      };
    }
  }
  if (targetLeaf.length >= 3) {
    for (const dir of realDirs) {
      const segments = segmentsOf(dir);
      const leaf = segments[segments.length - 1] || '';
      if (leaf === targetLeaf) {
        return {
          folderPath: dir,
          kind: 'existing',
          reason: `本案已有同名末级目录「${leaf}」`,
          score: 96
        };
      }
    }
  }

  const intent = inferIntent(targetFolderPath, input.docType, input.fileName);
  const tokens = targetTokens(targetFolderPath);

  // 2) 按文书类型寻找最相似的真实目录。
  let bestDir = '';
  let bestScore = 0;
  for (const dir of realDirs) {
    const score = scoreRealDirectory(dir, intent, tokens);
    if (score > bestScore) {
      bestDir = dir;
      bestScore = score;
    } else if (score === bestScore && score > 0 && bestDir) {
      // 同分时优先更浅的目录，避免落到「法院文件/2026」这类子层。
      if (segmentsOf(dir).length < segmentsOf(bestDir).length) bestDir = dir;
    }
  }
  if (bestDir && bestScore >= EXISTING_MATCH_THRESHOLD) {
    return {
      folderPath: bestDir,
      kind: 'existing',
      reason: `本案已有与「${input.docType || targetLeaf || '该文书'}」匹配的目录「${bestDir}」`,
      score: bestScore
    };
  }

  // 3) 法院文书：本案没有专用目录时，默认新建「法院文件」。
  if (intent === 'court' && (realDirs.length > 0 || targetFolderPath === INBOX_FOLDER_PATH)) {
    return {
      folderPath: DEFAULT_COURT_FOLDER,
      kind: 'new',
      reason: '本案没有法院文书专用目录，建议新建「法院文件」',
      score: 0
    };
  }

  const validTemplatePaths = new Set(getAllValidFolderPaths().map((folder) => folder.path));
  const templateFallback = validTemplatePaths.has(targetFolderPath) ? targetFolderPath : INBOX_FOLDER_PATH;
  return {
    folderPath: templateFallback,
    kind: 'template',
    reason: '本案没有匹配目录，保留标准目录（确认归档时自动创建）',
    score: 0
  };
}
