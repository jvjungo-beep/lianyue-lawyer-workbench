/**
 * 微信法院文书案件多维召回与候选评分器。
 *
 * 设计目标：
 * 1. 保留「非案号精确命中不自动直写」的安全红线，但绝不在案号未命中时放弃检索；
 * 2. 合并同一短信批次内所有 PDF 的案号、当事人（含企业字号简称）、案由与法院，
 *    先尝试台账案号与卷内案号（本地只读 preview 策略，零 OCR/视觉）精确核验，
 *    未精确命中时按多维加权打分输出 Top 5 候选案件与可读命中依据，供律师编号确认。
 */
import path from 'node:path';
import type { CaseProfile } from '@litigation/shared';
import { verifyCaseNumbersOnDisk } from '../caseNumberIndex.js';
import { getCaseRow, listCases } from '../db.js';
import { normalizeCaseNumber } from '../intakeEngine.js';

export interface CourtCaseCandidate {
  caseId: string;
  caseName: string;
  caseNumber?: string;
  reasons: string[];
  score: number;
}

export interface MatchableCase {
  id: string;
  name: string;
  caseNumber?: string;
  excluded?: boolean;
  rootPath?: string;
  parties?: string[];
  causeOfAction?: string;
  court?: string;
  profile?: CaseProfile;
}

export interface CourtBatchSignals {
  caseNumbers?: string[];
  parties?: string[];
  causeOfAction?: string[];
  courts?: string[];
  summaries?: string[];
  /** 合并后的文书原文（仅用于本地只读卷内案号核验，不调 OCR/模型）。 */
  fullText?: string;
}

export interface BatchCaseRecallResult {
  /** 仅在案号精确命中（台账案号或卷内本地文字层案号唯一核验）时设置。 */
  exactCase?: { id: string; name: string; caseNumber?: string; evidenceFile?: string };
  /** 多个不同案件精确命中案号时标记歧义。 */
  ambiguousExact?: boolean;
  /** 按综合相关度降序排列的候选案件（最多 5 个）。 */
  candidates: CourtCaseCandidate[];
}

const REGION_PREFIXES = [
  '中华人民共和国',
  '中国',
  '广东省', '北京市', '上海市', '天津市', '重庆市', '浙江省', '江苏省', '福建省',
  '四川省', '湖北省', '湖南省', '山东省', '河南省', '河北省', '陕西省', '安徽省',
  '江西省', '辽宁省', '吉林省', '黑龙江省', '云南省', '贵州省', '山西省', '甘肃省',
  '海南省', '青海省', '广西壮族自治区', '内蒙古自治区', '新疆维吾尔自治区',
  '深圳市', '广州市', '东莞市', '惠州市', '珠海市', '佛山市', '中山市', '江门市',
  '肇庆市', '汕头市', '杭州市', '南京市', '苏州市', '成都市', '武汉市', '长沙市',
  '厦门市', '青岛市', '宁波市', '无锡市', '合肥市', '福州市', '西安市', '郑州市',
  '深圳', '广州', '东莞', '惠州', '珠海', '佛山', '北京', '上海', '香港', '澳门'
];

const COMPANY_SUFFIXES = [
  '房地产开发有限责任公司',
  '房地产开发有限公司',
  '地产开发有限公司',
  '投资控股有限责任公司',
  '投资控股有限公司',
  '投资发展有限公司',
  '投资管理有限公司',
  '科技发展有限公司',
  '信息技术有限公司',
  '网络科技有限公司',
  '股权投资合伙企业',
  '商业保理有限公司',
  '资产管理有限公司',
  '物业管理有限公司',
  '物业服务有限公司',
  '建设工程有限公司',
  '建筑工程有限公司',
  '工程管理有限公司',
  '实业发展有限公司',
  '供应链管理有限公司',
  '电子商务有限公司',
  '文化传媒有限公司',
  '股份有限公司',
  '有限责任公司',
  '集团有限公司',
  '控股有限公司',
  '投资有限公司',
  '科技有限公司',
  '房地产有限公司',
  '地产有限公司',
  '开发有限公司',
  '发展有限公司',
  '实业有限公司',
  '贸易有限公司',
  '商贸有限公司',
  '管理有限公司',
  '咨询有限公司',
  '服务有限公司',
  '工程有限公司',
  '有限公司',
  '合伙企业',
  '律师事务所',
  '事务所',
  '集团',
  '公司'
];

const GENERIC_ORG_WORDS = new Set([
  '房地产', '地产', '开发', '投资', '科技', '控股', '物业', '贸易', '信息', '咨询',
  '实业', '建设', '工程', '集团', '公司', '企业', '中心', '管理', '服务', '商贸',
  '文化', '网络', '电子', '医疗', '教育', '金融', '资产', '资本', '发展', '建筑',
  '供应链', '传媒', '技术', '有限', '责任', '股份', '合伙', '银行', '支行', '分行'
]);

const ROLE_PREFIX_RE = /^(?:原告|被告|第三人|上诉人|被上诉人|申请人|被申请人|被传唤人|当事人|法定代表人|委托诉讼代理人)[一二三四五六七八九十\d：:\s]*/;

/** 规范化案号展示：去除内部多余空白（例如「（2026）粤民终 83 号」→「（2026）粤民终83号」）。 */
export function cleanCaseNumberDisplay(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined;
  const compact = String(raw).replace(/\s+/g, '').trim();
  return compact || undefined;
}

/** 从当事人全称提取企业核心字号简称（如「深圳市恒丰润房地产开发有限公司」→「恒丰润」）。 */
export function extractCompanyShortName(rawParty: string): string | null {
  const cleaned = rawParty.replace(ROLE_PREFIX_RE, '').replace(/[（(][^）)]*[）)]/g, '').trim();
  if (cleaned.length < 4) return null;
  let core = cleaned;
  let strippedSuffix = false;
  for (const suffix of COMPANY_SUFFIXES) {
    if (core.endsWith(suffix) && core.length > suffix.length) {
      core = core.slice(0, -suffix.length);
      strippedSuffix = true;
      break;
    }
  }
  if (!strippedSuffix) return null;
  for (const prefix of REGION_PREFIXES) {
    if (core.startsWith(prefix) && core.length - prefix.length >= 2) {
      core = core.slice(prefix.length);
      break;
    }
  }
  // 再剥离尾部残留泛行业词（如「恒丰润地产」→「恒丰润」）
  for (const tail of ['房地产', '地产', '投资', '控股', '科技', '实业', '发展', '建设', '工程', '集团', '物业', '贸易', '管理']) {
    if (core.endsWith(tail) && core.length - tail.length >= 2) {
      core = core.slice(0, -tail.length);
    }
  }
  core = core.trim();
  if (core.length < 2 || core.length > 12) return null;
  if (GENERIC_ORG_WORDS.has(core) || REGION_PREFIXES.includes(core)) return null;
  return core;
}

export interface PartyTokenGroup {
  full: string;
  short?: string;
}

/** 将当事人列表清洗为「全称 + 可选企业简称」组，按有效度去重。 */
export function extractPartyTokenGroups(parties: string[]): PartyTokenGroup[] {
  const seen = new Set<string>();
  const groups: PartyTokenGroup[] = [];
  for (const raw of parties || []) {
    const full = String(raw || '').replace(ROLE_PREFIX_RE, '').trim();
    if (full.length < 2) continue;
    const key = full.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const short = extractCompanyShortName(full) || undefined;
    groups.push({ full, short: short && short !== full ? short : undefined });
  }
  return groups;
}

/** 从文书摘要/关联分析中提取案由短语（如「股权转让纠纷」「民间借贷纠纷」）。 */
export function extractCausesOfAction(...texts: Array<string | null | undefined>): string[] {
  const found = new Set<string>();
  const re = /[\u4e00-\u9fa5]{2,16}(?:纠纷|争议|罪)/g;
  for (const text of texts) {
    if (!text) continue;
    const matches = String(text).match(re) || [];
    for (const raw of matches) {
      let cleaned = raw
        .replace(/^(?:案由为|案由系|案由|涉及|涉|系|因|关于|本案为|本案系|二审|一审|再审|执行|民事|商事|刑事|行政)+/, '')
        .trim();
      if (cleaned.length < 4 || cleaned.length > 16) continue;
      if (/^(?:该案|本案|相关|其他|上述|此类)/.test(cleaned)) continue;
      found.add(cleaned);
    }
  }
  return Array.from(found);
}

function enrichCasesFromDb(rawCases?: MatchableCase[]): MatchableCase[] {
  const base = rawCases
    ? rawCases.filter((item) => !item.excluded)
    : listCases()
        .filter((item) => !item.excluded)
        .map((item) => ({
          id: item.id,
          name: item.name,
          caseNumber: item.caseNumber,
          excluded: item.excluded
        }));
  if (rawCases) return base;
  return base.map((item) => {
    try {
      const row = getCaseRow(item.id);
      if (!row) return item;
      const profileParties = [
        ...(row.profile.ourParties || []).map((p) => p?.name || ''),
        ...(row.profile.opponentParties || []).map((p) => p?.name || ''),
        ...(row.profile.thirdParties || []).map((p) => p?.name || '')
      ].filter(Boolean);
      return {
        ...item,
        rootPath: row.rootPath,
        parties: profileParties,
        causeOfAction: row.profile.causeOfAction,
        court: row.profile.court,
        profile: row.profile
      };
    } catch {
      return item;
    }
  });
}

function causeCoreStem(cause: string): string | null {
  const stem = cause.replace(/(?:合同)?(?:纠纷|争议)$/, '').trim();
  return stem.length >= 4 ? stem : null;
}

/**
 * 整批法院文书的案件召回与评分：
 * 1. 台账精确案号匹配；
 * 2. 若台账未填案号但存在候选卷宗，只读核验卷宗内已有文书的案号（preview 策略，零 OCR）；
 * 3. 多维加权打分，返回 Top 5 候选案件与可读命中依据。
 */
export async function recallCasesForCourtBatch(
  signals: CourtBatchSignals,
  options: {
    cases?: MatchableCase[];
    verifyOnDisk?: boolean;
  } = {}
): Promise<BatchCaseRecallResult> {
  const cases = enrichCasesFromDb(options.cases);
  const caseNumbers = Array.from(
    new Set(
      (signals.caseNumbers || [])
        .map((value) => normalizeCaseNumber(value))
        .filter((value) => value.length >= 6)
    )
  );

  // L1a：台账案号精确匹配
  if (caseNumbers.length > 0) {
    const exactHits = cases.filter(
      (item) => item.caseNumber && caseNumbers.includes(normalizeCaseNumber(item.caseNumber))
    );
    if (exactHits.length === 1) {
      return {
        exactCase: {
          id: exactHits[0].id,
          name: exactHits[0].name,
          caseNumber: exactHits[0].caseNumber
        },
        candidates: [
          {
            caseId: exactHits[0].id,
            caseName: exactHits[0].name,
            caseNumber: exactHits[0].caseNumber,
            reasons: ['案号精确匹配'],
            score: 1000
          }
        ]
      };
    }
    if (exactHits.length > 1) {
      return {
        ambiguousExact: true,
        candidates: exactHits.slice(0, 5).map((item) => ({
          caseId: item.id,
          caseName: item.name,
          caseNumber: item.caseNumber,
          reasons: ['案号命中（存在多个同案号台账）'],
          score: 500
        }))
      };
    }
  }

  // 提取多维检索特征
  const partyGroups = extractPartyTokenGroups(signals.parties || []);
  const causes = Array.from(
    new Set([
      ...(signals.causeOfAction || []).filter((value) => value.trim().length >= 3),
      ...extractCausesOfAction(...(signals.summaries || []))
    ])
  );
  const courts = Array.from(
    new Set((signals.courts || []).map((value) => value.trim()).filter((value) => value.length >= 4))
  );

  // L2：对所有未排除案件进行多维打分
  const scored: Array<CourtCaseCandidate & { caseRef: MatchableCase }> = [];
  for (const item of cases) {
    let score = 0;
    const reasons: string[] = [];
    const nameLower = item.name.toLowerCase();
    const partiesText = (item.parties || []).join(' ').toLowerCase();
    const causeLower = (item.causeOfAction || '').toLowerCase();
    const courtLower = (item.court || '').toLowerCase();
    // 仅取父目录与自身目录两级路径段，避免用户主目录名造成误命中
    const pathTail = item.rootPath
      ? [path.basename(path.dirname(item.rootPath)), path.basename(item.rootPath)].join('/').toLowerCase()
      : '';

    let matchedPartyCount = 0;
    const matchedPartyLabels: string[] = [];
    for (const group of partyGroups) {
      const fullLower = group.full.toLowerCase();
      const shortLower = group.short?.toLowerCase();
      if (nameLower.includes(fullLower) || partiesText.includes(fullLower)) {
        score += 32;
        matchedPartyCount += 1;
        matchedPartyLabels.push(group.full);
        continue;
      }
      if (shortLower && (nameLower.includes(shortLower) || partiesText.includes(shortLower))) {
        score += 20;
        matchedPartyCount += 1;
        matchedPartyLabels.push(group.short!);
        continue;
      }
      if (
        pathTail &&
        (pathTail.includes(fullLower) || (shortLower && pathTail.includes(shortLower)))
      ) {
        score += 10;
        matchedPartyCount += 1;
        matchedPartyLabels.push(`${group.short || group.full}(目录)`);
      }
    }
    if (matchedPartyCount >= 2) {
      score += 22;
    }
    if (matchedPartyLabels.length > 0) {
      reasons.push(`当事人:${matchedPartyLabels.slice(0, 3).join('、')}`);
    }

    let causeMatched = false;
    for (const cause of causes) {
      const cLower = cause.toLowerCase();
      if (nameLower.includes(cLower) || causeLower.includes(cLower)) {
        score += 30;
        reasons.push(`案由:${cause}`);
        causeMatched = true;
        break;
      }
      const stem = causeCoreStem(cause);
      if (stem && (nameLower.includes(stem.toLowerCase()) || causeLower.includes(stem.toLowerCase()))) {
        score += 16;
        reasons.push(`案由相近:${cause}`);
        causeMatched = true;
        break;
      }
    }

    if (courts.length > 0 && courtLower) {
      const hitCourt = courts.find((c) => courtLower.includes(c.toLowerCase()) || c.toLowerCase().includes(courtLower));
      if (hitCourt && (matchedPartyCount > 0 || causeMatched)) {
        score += 8;
        reasons.push(`法院:${hitCourt}`);
      }
    }

    // 过滤过弱的噪音（比如仅因案由相近或公共父目录单一简称命中且无协同特征）
    if (score < 12) continue;
    // 如果仅有「目录命中」且没有案名/当事人/案由佐证，降低优先级但仍可在无更好候选时兜底
    scored.push({
      caseId: item.id,
      caseName: item.name,
      caseNumber: item.caseNumber,
      reasons,
      score,
      caseRef: item
    });
  }

  scored.sort((a, b) => b.score - a.score || a.caseName.localeCompare(b.caseName, 'zh-CN'));

  // L1b：台账没填案号时，对 Top 5 候选卷宗做本地只读案号核验（零 OCR/视觉）
  if (
    options.verifyOnDisk !== false &&
    caseNumbers.length > 0 &&
    scored.length > 0
  ) {
    const diskCandidates = scored
      .slice(0, 5)
      .filter((entry) => entry.caseRef.rootPath && entry.caseRef.profile)
      .map((entry) => ({
        profile: entry.caseRef.profile!,
        rootPath: entry.caseRef.rootPath!
      }));
    if (diskCandidates.length > 0) {
      try {
        const probeText = [signals.fullText || '', ...(signals.caseNumbers || [])].join('\n');
        const verified = await verifyCaseNumbersOnDisk({
          fullText: probeText,
          candidates: diskCandidates
        });
        if (verified) {
          return {
            exactCase: {
              id: verified.caseId,
              name: verified.caseName,
              caseNumber: verified.caseNumber,
              evidenceFile: verified.evidenceFile
            },
            candidates: [
              {
                caseId: verified.caseId,
                caseName: verified.caseName,
                caseNumber: verified.caseNumber,
                reasons: [`卷内文书案号精确匹配（${verified.evidenceFile}）`],
                score: 950
              },
              ...scored
                .filter((entry) => entry.caseId !== verified.caseId)
                .slice(0, 4)
                .map(({ caseRef: _ref, ...rest }) => rest)
            ]
          };
        }
      } catch {
        // 磁盘核验失败不影响多维候选推荐
      }
    }
  }

  // 如果存在高分候选（>=20），过滤掉仅靠公共父目录命中的弱兄弟案件（score===10）
  const hasStrong = scored.some((entry) => entry.score >= 20);
  const filtered = hasStrong ? scored.filter((entry) => entry.score >= 16) : scored;

  return {
    candidates: filtered.slice(0, 5).map(({ caseRef: _ref, ...rest }) => rest)
  };
}
