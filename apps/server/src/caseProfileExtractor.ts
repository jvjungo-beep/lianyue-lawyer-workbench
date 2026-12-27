import fs from 'node:fs';
import path from 'node:path';
import type {
  CaseDocument,
  CaseProfile,
  DocKind,
  DocumentPage,
  PartyInfo,
  PartyPosition,
  ProfileCandidate,
  ProfileConflict,
  ProfileExtractionField,
  ProfileExtractionReport,
  RejectedProfileCandidate
} from '@litigation/shared';
import {
  PROFILE_EXTRACTION_FIELDS,
  classifyDocumentKind,
  isPartyAliasBlacklisted,
  normalizeCaseNumber,
  parseCaseNumber,
  validateCaseNumberWithCourt
} from '@litigation/shared';
import { getCaseRow, getDb, getDocument, getDocumentPages, listDocuments } from './db.js';
import { readSafeCaseFile } from './caseFiles.js';
import { OCR_LOG_REL, OCR_OUTPUT_DIR } from './caseOcrService.js';
import { CRIMINAL_REVIEW_ROOT } from './criminalReviewExporter.js';
import { candidateBasis, fileStamp, MAX_PROFILE_DISK_BYTES, partyGrouping, profileSourceVersion, type ProfileSourceVersion } from './modules/caseAnalysis/profileSource.js';
import { isIgnoredSyncNoiseFile } from './nutstoreGuard.js';
import { updateCaseProfile } from './caseManager.js';
import { parseDocumentForUse } from './documentAccess.js';
import { createModelClient, getModelRequestDefaults, resolveChatModel } from './modelProvider.js';
import { selectKeyPages, type ExtractionPage } from './extraction/keyPages.js';
import { planFieldWindows, type FieldWindow } from './extraction/fieldWindows.js';
import { verifyQuotes, type RejectedQuote, type VerifiedQuote } from './extraction/quoteVerify.js';
import { clusterByCaseNumber, detectConflicts, type CaseNumberClustering, type ClusterMaterial } from './extraction/conflicts.js';
import {
  isProfileExtractionField,
  listRejectedCandidateValues,
  normalizeCandidateValue,
  toProfileCandidateView,
  upsertProfileCandidates,
  type StoredProfileCandidate,
  type StoredProfileCandidateView
} from './profileCandidates.js';
import { readProfileFieldManualEdits, type ProfileFieldManualEdits } from './profileManualEdits.js';

const MAX_MATERIALS = 8;
const MAX_MODEL_MATERIALS = 4;
const MIN_CONFIDENCE = 0.55;
const SUPPORTED_EXTENSIONS = new Set(['.txt', '.md', '.csv', '.json', '.docx', '.doc', '.wps', '.rtf', '.pdf', '.png', '.jpg', '.jpeg', '.webp']);
const SKIP_FILE_NAMES = new Set(['case_profile.json', '_案件摘要.md', '_案件元数据.json', '_案件标识.md', '_并非案件项目.md']);
const INFORMATIVE_FILE_PATTERN = /起诉状|答辩状|上诉状|合同|协议|传票|受理通知|应诉通知|判决书|裁定书|委托书|尽职调查|法律意见|章程|结算|催款|担保|借款|运输|租赁|买卖/i;
const PARTY_FIELD_SET = new Set<ProfileExtractionField>(['ourParties', 'opponentParties', 'thirdParties']);
const SCALAR_FIELD_SET = new Set<ProfileExtractionField>(['caseNumber', 'court', 'causeOfAction']);
const BUSINESS_CATEGORY_CASE_NUMBER_BLOCK = new Set<string>(['retainer', 'non_litigation', 'bankruptcy']);
const VALID_POSITIONS = new Set<string>(['plaintiff', 'defendant', 'third_party', 'appellant', 'appellee']);

export type PartyRoleInput =
  | Record<string, string>
  | Array<{ name?: string; role?: string }>;

export interface CaseProfileExtraction {
  caseNumber?: string;
  court?: string;
  causeOfAction?: string;
  ourParties?: Array<string | { name?: string }>;
  opponentParties?: Array<string | { name?: string }>;
  thirdParties?: Array<string | { name?: string }>;
  confidence?: number;
  evidence?: Array<{ field?: string; source?: string; quote?: string; value?: string }>;
  /** 模型对当事人角色词的标注（可缺省；旧接口仍按字段数组归类）。 */
  partyRoles?: PartyRoleInput;
}

export type ProfileFieldKey = ProfileExtractionField;

export type CaseProfileClassifier = (params: {
  profile: CaseProfile;
  materials: string;
}) => Promise<CaseProfileExtraction>;

type ProfilePage = DocumentPage & { originalText?: string };

interface ExtractionMaterial {
  key: string;
  docId: string;
  source: string;
  fileName: string;
  docType?: string;
  kind: DocKind;
  pages: ProfilePage[];
  fromDisk: boolean;
  version?: ProfileSourceVersion;
  sourceKind: 'document_text' | 'disk_preview';
}

interface CandidateSeed {
  tempId: string;
  field: ProfileExtractionField;
  value: string;
  confidence: number;
  source: string;
  docId: string;
  page: number;
  quote: string;
  sourceKind: string;
  locatorType: string;
  startLine?: number;
  endLine?: number;
  supportIssue?: string;
  note?: string;
}

function cleanText(value: unknown, maxLength = 180): string {
  return typeof value === 'string'
    ? value.replace(/[\x00-\x1F]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, maxLength)
    : '';
}

function cleanConfidence(value: unknown): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0.8;
  return Math.min(1, Math.max(0, num));
}

function cleanParties(value: unknown): PartyInfo[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const parties: PartyInfo[] = [];
  for (const item of value) {
    const name = cleanText(typeof item === 'string' ? item : (item as { name?: unknown })?.name, 80);
    if (!name || seen.has(name)) continue;
    seen.add(name);
    parties.push({ name, aliases: [] });
    if (parties.length >= 12) break;
  }
  return parties;
}

/** 兼容旧导出：本地补读 + 低置信度不写（既有测试与外部调用保持原语义）。 */
export function mergeExtractedProfile(
  profile: CaseProfile,
  extraction: CaseProfileExtraction
): { patch: Partial<CaseProfile>; updatedFields: ProfileFieldKey[] } {
  const patch: Partial<CaseProfile> = {};
  const updatedFields: ProfileFieldKey[] = [];
  if ((extraction.confidence ?? 0.8) < MIN_CONFIDENCE) return { patch, updatedFields };

  const textRules: Array<{ key: 'caseNumber' | 'court' | 'causeOfAction'; current: string }> = [
    { key: 'caseNumber', current: profile.caseNumber },
    { key: 'court', current: profile.court },
    { key: 'causeOfAction', current: profile.causeOfAction }
  ];
  for (const { key, current } of textRules) {
    const value = cleanText(extraction[key]);
    if (!current.trim() && value) {
      patch[key] = value;
      updatedFields.push(key);
    }
  }

  const partyRules: Array<{ key: 'ourParties' | 'opponentParties' | 'thirdParties'; current: PartyInfo[] }> = [
    { key: 'ourParties', current: profile.ourParties },
    { key: 'opponentParties', current: profile.opponentParties },
    { key: 'thirdParties', current: profile.thirdParties }
  ];
  for (const { key, current } of partyRules) {
    const value = cleanParties(extraction[key]);
    if (current.length === 0 && value.length > 0) {
      patch[key] = value;
      updatedFields.push(key);
    }
  }
  return { patch, updatedFields };
}

function prioritizeDocuments(documents: CaseDocument[]): CaseDocument[] {
  return [...documents].sort((a, b) => {
    const readyDiff = Number(b.parseStatus === 'ready') - Number(a.parseStatus === 'ready');
    if (readyDiff) return readyDiff;
    const aScore = INFORMATIVE_FILE_PATTERN.test(a.originalFileName || a.fileName) ? 1 : 0;
    const bScore = INFORMATIVE_FILE_PATTERN.test(b.originalFileName || b.fileName) ? 1 : 0;
    return bScore - aScore || a.relPath.localeCompare(b.relPath, 'zh-CN');
  });
}

function materialPathKey(relPath: string): string {
  return relPath.replace(/\\/g, '/').normalize('NFC');
}

function convertedReviewOutputs(caseId: string): Set<string> {
  const paths = new Set<string>();
  const rows = getDb().prepare(
    "SELECT converted_artifacts_json FROM temp_projects WHERE converted_case_id = ? AND status = 'converted'"
  ).all(caseId);
  for (const row of rows) {
    let artifacts: unknown;
    try { artifacts = JSON.parse(String(row.converted_artifacts_json)); } catch { continue; }
    if (!Array.isArray(artifacts)) continue;
    for (const item of artifacts) {
      if (typeof item?.caseRelPath === 'string' && ['redline', 'clean', 'report'].includes(item.kind)) {
        paths.add(materialPathKey(item.caseRelPath));
      }
    }
  }
  return paths;
}

/** 按候选所在批次读取，覆盖已结束的旧批次，不能仅凭文件名或所在目录判断。 */
function reviewOutputs(caseId: string, rootPath: string, dir: string): Set<string> {
  const paths = new Set<string>();
  const state = `${dir}/_run.json`;
  try {
    const run = JSON.parse(readSafeCaseFile(rootPath, state).buffer.toString('utf8'));
    if (run?.caseId !== caseId || run.schemaVersion !== 1 || typeof run.outputDir !== 'string' ||
        materialPathKey(run.outputDir) !== dir || !run.runId) return paths;
    paths.add(state);
    paths.add(`${dir}/scope.json`);
    paths.add(`${dir}/source-sha.json`);
    for (const rel of [...Object.values(run.generatedFilePaths ?? {}), ...Object.keys(run.generatedSha256 ?? {})]) {
      if (typeof rel === 'string' && path.posix.dirname(materialPathKey(rel)) === dir) paths.add(materialPathKey(rel));
    }
  } catch { /* 无有效批次索引时仍按实际登记标记处理。 */ }
  return paths;
}

/** 取材只读本案已有出件记录，不调用会回填旧留痕的列表接口。 */
function profileOutputFilter(caseId: string, rootPath: string, documents: CaseDocument[]) {
  const excluded = convertedReviewOutputs(caseId);
  const batches = new Map<string, Set<string>>();
  for (const doc of documents) {
    if (doc.docType === '刑事阅卷工作底稿' && doc.archiveReason === '刑事阅卷受控 direct 服务生成') {
      excluded.add(materialPathKey(doc.relPath));
    }
  }
  const outputs = new Map<string, Set<string>>();
  const rows = getDb().prepare('SELECT output_files_json FROM template_generation_records WHERE case_id = ?').all(caseId);
  for (const row of rows) {
    let files: unknown;
    try { files = JSON.parse(String(row.output_files_json)); } catch { continue; }
    if (!Array.isArray(files)) continue;
    for (const file of files) {
      if (!file?.relPath || typeof file.relPath !== 'string' ||
          typeof file.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(file.sha256)) continue;
      const key = materialPathKey(file.relPath);
      const digests = outputs.get(key) ?? new Set<string>();
      digests.add(file.sha256.toLowerCase());
      outputs.set(key, digests);
    }
  }
  return (source: string, registeredSha?: string): boolean => {
    const key = materialPathKey(source);
    if (excluded.has(key)) return true;
    if (key === OCR_LOG_REL) {
      try {
        const log = readSafeCaseFile(rootPath, source).buffer.toString('utf8');
        if (/^# .+ · PDF OCR 识别日志\r?\n/.test(log) && log.includes('## 识别批次记录')) {
          excluded.add(key);
          return true;
        }
      } catch { /* 由原件校验处理不可用的登记件。 */ }
    }
    if (key.startsWith(`${CRIMINAL_REVIEW_ROOT}/`)) {
      const dir = path.posix.dirname(key);
      if (!batches.has(dir)) batches.set(dir, reviewOutputs(caseId, rootPath, dir));
      if (batches.get(dir)?.has(key)) return true;
    }
    const digests = outputs.get(key);
    if (!digests) return false;
    // 登记页对应登记时的版本。补读同一路径时按当前文件判断，允许独立新稿。
    const sha = registeredSha ?? profileSourceVersion(caseId, rootPath, source)?.sha;
    return !!sha && digests.has(sha.toLowerCase());
  };
}

function collectDiskCandidates(rootPath: string, isOutput: (source: string) => boolean): Array<{ name: string; absPath: string }> {
  const candidates: Array<{ name: string; absPath: string; informative: boolean }> = [];
  const walk = (directory: string, depth: number) => {
    if (depth > 5 || candidates.length >= 80) return;
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(directory, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (entry.isSymbolicLink() || isIgnoredSyncNoiseFile(entry.name)) continue;
      if (candidates.length >= 80) break;
      const absPath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        walk(absPath, depth + 1);
      } else if (entry.isFile() && !SKIP_FILE_NAMES.has(entry.name) && SUPPORTED_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
        const name = path.relative(rootPath, absPath).split(path.sep).join('/');
        try {
          const stat = fs.statSync(absPath);
          if (stat.size > 0 && stat.size <= MAX_PROFILE_DISK_BYTES && !isOutput(name)) {
            candidates.push({ name, absPath, informative: INFORMATIVE_FILE_PATTERN.test(name) });
          }
        } catch { /* Skip unreadable files. */ }
      }
    }
  };
  walk(rootPath, 0);
  return candidates
    .sort((a, b) => Number(b.informative) - Number(a.informative) || a.name.localeCompare(b.name, 'zh-CN'))
    .slice(0, 40)
    .map(({ name, absPath }) => ({ name, absPath }));
}

function profileBody(source: string, page: DocumentPage): ProfilePage {
  if (page.pageNumber !== 1 || !source.startsWith(`${OCR_OUTPUT_DIR}/`) || !/\.md$/i.test(source)) return page;
  const header = /^<!-- OCR_SOURCE: .+\.pdf \| SHA256: [a-f0-9]{64} \| PAGES: \d+ \| OCR_AT: [^\r\n]+ -->(?:(?:\r?\n)+|$)/i.exec(page.text);
  if (!header) return page;
  const offset = header[0].split('\n').length - 1;
  return { ...page, originalText: page.text, text: page.text.slice(header[0].length),
    startLine: page.startLine && page.startLine + offset };
}

function toExtractionPages(source: string, pages: ReadonlyArray<DocumentPage> | undefined | null): ProfilePage[] {
  return (pages || [])
    .map((page) => profileBody(source, {
      ...page,
      pageNumber: Math.max(1, Math.trunc(Number(page?.pageNumber)) || 1),
      text: String(page?.text ?? '')
    }))
    .filter((page) => page.text.trim().length > 0)
    .sort((left, right) => left.pageNumber - right.pageNumber);
}

function candidateLocator(material: ExtractionMaterial | undefined, pageNumber: number) {
  const page = material?.pages.find(item => item.pageNumber === pageNumber);
  const locatorType = page?.locatorType || (/\.pdf$/i.test(material?.source || '') ? 'physical_page' : 'unknown');
  return { locatorType, startLine: page?.startLine, endLine: page?.endLine };
}

function kindPriority(kind: DocKind): number {
  if (kind === 'complaint' || kind === 'judgment') return 0;
  if (kind === 'notice' || kind === 'summons') return 1;
  if (kind === 'contract') return 2;
  return 3;
}

async function gatherMaterials(
  caseId: string,
  rootPath: string,
  warnings: string[]
): Promise<{ materials: ExtractionMaterial[]; truncated: boolean }> {
  const documents = listDocuments(caseId);
  const isOutput = profileOutputFilter(caseId, rootPath, documents);
  const docs = prioritizeDocuments(documents.filter((doc) =>
    !doc.relPath.split(/[\\/]/).some(isIgnoredSyncNoiseFile) && !isOutput(doc.relPath, doc.sha256)
  ));
  const docByRel = new Map<string, CaseDocument>();
  for (const doc of docs) docByRel.set(doc.relPath.replace(/\\/g, '/'), doc);
  const materials: ExtractionMaterial[] = [];
  const seenSources = new Set<string>();
  let truncated = false;

  for (const doc of docs) {
    if (materials.length >= MAX_MATERIALS) {
      truncated = true;
      break;
    }
    const source = doc.relPath.replace(/\\/g, '/');
    if (seenSources.has(source)) continue;
    const pages = toExtractionPages(source, getDocumentPages(doc.id));
    if (!pages.length) {
      if (doc.parseStatus === 'ready') warnings.push(`材料「${source}」未读到可用文本页，已跳过`);
      continue;
    }
    const kind = classifyDocumentKind({
      docType: doc.docType,
      fileName: doc.originalFileName || doc.fileName,
      firstPageText: pages[0]?.text
    });
    materials.push({
      key: doc.id,
      docId: doc.id,
      version: doc.parseStatus === 'ready' ? profileSourceVersion(caseId, rootPath, source, doc) : undefined,
      source,
      fileName: doc.originalFileName || doc.fileName,
      docType: doc.docType,
      kind,
      pages,
      fromDisk: false,
      sourceKind: 'document_text'
    });
    seenSources.add(source);
  }

  if (materials.length < MAX_MATERIALS) {
    for (const candidate of collectDiskCandidates(rootPath, isOutput)) {
      if (materials.length >= MAX_MATERIALS) { truncated = true; break; }
      const source = candidate.name.replace(/\\/g, '/');
      if (seenSources.has(source)) continue;
      try {
        const matchedDoc = docByRel.get(source);
        const before = fileStamp(fs.statSync(candidate.absPath));
        const parsed = await parseDocumentForUse('preview', {
          absPath: candidate.absPath,
          fileName: path.basename(candidate.absPath),
          ext: path.extname(candidate.absPath).toLowerCase(),
          mimeType: '',
          cacheDir: path.join(rootPath, '.litigation_index', 'profile-extract')
        });
        if (parsed.parseStatus === 'failed') {
          warnings.push(`材料「${source}」本地读取失败，已跳过（未调用 OCR/视觉）`);
          continue;
        }
        const pages = toExtractionPages(source, parsed.pages);
        if (!pages.length) {
          warnings.push(`材料「${source}」未读到本地文本层，已跳过（未调用 OCR/视觉）`);
          continue;
        }
        const version = profileSourceVersion(caseId, rootPath, source, matchedDoc);
        if (version && isOutput(source, version.sha)) continue;
        const kind = classifyDocumentKind({
          docType: matchedDoc?.docType,
          fileName: path.basename(candidate.absPath),
          firstPageText: pages[0]?.text
        });
        materials.push({
          key: matchedDoc?.id ?? source,
          docId: matchedDoc?.id ?? '',
          version: version?.stamp === before ? version : undefined,
          source,
          fileName: path.basename(candidate.absPath),
          docType: matchedDoc?.docType,
          kind,
          pages,
          fromDisk: true,
          sourceKind: 'disk_preview'
        });
        seenSources.add(source);
      } catch {
        warnings.push(`材料「${source}」读取失败，已跳过`);
      }
    }
  }

  if (truncated) warnings.push(`材料较多，仅读取前 ${MAX_MATERIALS} 份`);
  return { materials, truncated };
}

function sourceStillCurrent(caseId: string, rootPath: string, material: ExtractionMaterial): boolean {
  if (!material.version) return false;
  const doc = material.docId ? getDocument(material.docId) : undefined;
  if (material.docId && doc?.caseId !== caseId) return false;
  const version = profileSourceVersion(caseId, rootPath, material.source, doc ?? undefined, material.version);
  if (version?.sha !== material.version.sha) return false;
  material.version = version;
  if (material.fromDisk) return true;
  if (doc?.parseStatus !== 'ready') return false;
  // 登记页允许人工校对，原件摘要不变时页文本也可能变化。
  const pages = toExtractionPages(material.source, getDocumentPages(material.docId));
  return pages.length === material.pages.length && pages.every((page, index) => {
    const original = material.pages[index];
    return page.pageNumber === original.pageNumber && page.text === original.text && page.originalText === original.originalText &&
      page.locatorType === original.locatorType && page.startLine === original.startLine && page.endLine === original.endLine;
  });
}

function prioritizeModelMaterials(materials: ExtractionMaterial[]): ExtractionMaterial[] {
  return [...materials].sort((a, b) => {
    const kindDiff = kindPriority(a.kind) - kindPriority(b.kind);
    if (kindDiff) return kindDiff;
    const scoreDiff = Number(INFORMATIVE_FILE_PATTERN.test(b.source)) - Number(INFORMATIVE_FILE_PATTERN.test(a.source));
    if (scoreDiff) return scoreDiff;
    return a.source.localeCompare(b.source, 'zh-CN');
  });
}

function buildPartyRoleEntries(input: PartyRoleInput | undefined): Array<{ name: string; role: string }> {
  const entries: Array<{ name: string; role: string }> = [];
  if (!input) return entries;
  if (Array.isArray(input)) {
    for (const item of input) {
      const name = cleanText(item?.name, 80);
      const role = cleanText(item?.role, 40);
      if (name) entries.push({ name, role });
    }
    return entries;
  }
  if (typeof input === 'object') {
    for (const [rawName, rawValue] of Object.entries(input as Record<string, unknown>)) {
      const rawRole: unknown = rawValue;
      const name = cleanText(rawName, 80);
      if (!name) continue;
      let role = '';
      if (typeof rawRole === 'string') role = cleanText(rawRole, 40);
      else if (Array.isArray(rawRole)) role = cleanText(rawRole.find((item) => typeof item === 'string'), 40);
      else if (rawRole && typeof rawRole === 'object') role = cleanText((rawRole as { role?: unknown }).role, 40);
      entries.push({ name, role });
    }
  }
  return entries;
}

interface RoleTerm { term: string; field: 'ourParties' | 'opponentParties' }
const ROLE_TERMS: Record<string, RoleTerm[]> = {
  plaintiff: [
    { term: '申请执行人', field: 'ourParties' },
    { term: '再审申请人', field: 'ourParties' },
    { term: '原告', field: 'ourParties' },
    { term: '申请人', field: 'ourParties' },
    { term: '起诉人', field: 'ourParties' },
    { term: '自诉人', field: 'ourParties' },
    { term: '上诉人', field: 'ourParties' },
    { term: '被申请人', field: 'opponentParties' },
    { term: '被执行人', field: 'opponentParties' },
    { term: '被上诉人', field: 'opponentParties' },
    { term: '被起诉人', field: 'opponentParties' },
    { term: '被告人', field: 'opponentParties' },
    { term: '被告', field: 'opponentParties' }
  ],
  defendant: [
    { term: '申请执行人', field: 'opponentParties' },
    { term: '再审申请人', field: 'opponentParties' },
    { term: '被申请人', field: 'ourParties' },
    { term: '被执行人', field: 'ourParties' },
    { term: '被上诉人', field: 'ourParties' },
    { term: '被起诉人', field: 'ourParties' },
    { term: '被告人', field: 'ourParties' },
    { term: '被告', field: 'ourParties' },
    { term: '原告', field: 'opponentParties' },
    { term: '申请人', field: 'opponentParties' },
    { term: '起诉人', field: 'opponentParties' },
    { term: '自诉人', field: 'opponentParties' },
    { term: '上诉人', field: 'opponentParties' }
  ],
  appellant: [
    { term: '再审申请人', field: 'ourParties' },
    { term: '申请执行人', field: 'ourParties' },
    { term: '被上诉人', field: 'opponentParties' },
    { term: '被申请人', field: 'opponentParties' },
    { term: '被执行人', field: 'opponentParties' },
    { term: '上诉人', field: 'ourParties' },
    { term: '申请人', field: 'ourParties' },
    { term: '原告', field: 'ourParties' },
    { term: '被告', field: 'opponentParties' }
  ],
  appellee: [
    { term: '被上诉人', field: 'ourParties' },
    { term: '被申请人', field: 'ourParties' },
    { term: '被执行人', field: 'ourParties' },
    { term: '上诉人', field: 'opponentParties' },
    { term: '再审申请人', field: 'opponentParties' },
    { term: '申请执行人', field: 'opponentParties' },
    { term: '申请人', field: 'opponentParties' },
    { term: '原告', field: 'opponentParties' },
    { term: '被告', field: 'ourParties' }
  ],
  third_party: [
    { term: '第三人', field: 'ourParties' },
    { term: '被上诉人', field: 'opponentParties' },
    { term: '上诉人', field: 'opponentParties' },
    { term: '被申请人', field: 'opponentParties' },
    { term: '申请执行人', field: 'opponentParties' },
    { term: '申请人', field: 'opponentParties' },
    { term: '原告', field: 'opponentParties' },
    { term: '被告', field: 'opponentParties' }
  ]
};

function classifyPartyRole(roleText: string, position: PartyPosition): ProfileExtractionField | 'unknown' {
  const role = String(roleText || '').normalize('NFKC').replace(/\s+/g, '');
  if (!role) return 'unknown';
  if (/第三人/.test(role)) return position === 'third_party' ? 'ourParties' : 'thirdParties';
  const terms = ROLE_TERMS[position] || [];
  for (const entry of [...terms].sort((a, b) => b.term.length - a.term.length)) {
    if (role.includes(entry.term)) return entry.field;
  }
  return 'unknown';
}

function validOurPosition(value: unknown): PartyPosition | undefined {
  return typeof value === 'string' && VALID_POSITIONS.has(value) ? value as PartyPosition : undefined;
}

function sameScalarValue(left: string, right: string): boolean {
  if (normalizeCandidateValue(left) === normalizeCandidateValue(right)) return true;
  return normalizeCaseNumber(left) === normalizeCaseNumber(right);
}

interface ExtractedValue {
  field: ProfileExtractionField;
  sourceField?: ProfileExtractionField;
  value: string;
}

/** 只用当前材料窗口的原文，不把提示标题、材料名或同字段的另一取值当作依据。 */
function valueSupport(
  { field, sourceField = field, value }: ExtractedValue, values: ExtractedValue[], windows: readonly FieldWindow[],
  quotes: VerifiedQuote[], rejected: RejectedQuote[]
) {
  const normalize = field === 'caseNumber' ? normalizeCaseNumber : normalizeCandidateValue;
  const target = normalize(value);
  const window = windows.find(item => normalize(item.text).includes(target));
  const supports = (quote: VerifiedQuote, candidate: string) =>
    (!quote.value?.trim() || normalize(quote.value) === candidate) && normalize(quote.quote).includes(candidate);
  // 角色改分只改变写入位置。按原数组核对引文，仍兼容只在目标字段给引文的提取结果。
  const evidenceField = quotes.some(quote => quote.field === sourceField) ? sourceField : field;
  const fieldQuotes = quotes.filter(quote => quote.field === evidenceField);
  const verified = fieldQuotes.find(quote => supports(quote, target));
  const rejectedAtSource = sourceField !== field && rejected.some(quote =>
    quote.field === sourceField && (!quote.value?.trim() || normalize(quote.value) === target));
  // 同组其他当事人的引文只归属于对应成员。未单列引文时，仍允许原窗明确支持的值。
  const mismatch = !verified && fieldQuotes.some(quote => {
    const declared = normalize(quote.value ?? '');
    return !values.some(other => {
      const sameGroup = other.sourceField === evidenceField || (evidenceField === field && other.field === field);
      if (!sameGroup || normalize(other.value) === target) return false;
      return declared ? declared === normalize(other.value) : supports(quote, normalize(other.value));
    });
  });
  const supportIssue = !window ? '原文窗口未包含该候选值，需人工确认'
    : rejectedAtSource ? '引文未逐字命中原文，需人工确认'
    : mismatch ? '已给引文与该候选值不对应，需人工确认' : undefined;
  return {
    supportIssue,
    page: verified?.pageNumber ?? window?.pageNumber ?? 0,
    quote: verified && !supportIssue ? cleanText(verified.quote, 400) : ''
  };
}

function pickBestSeed(list: readonly CandidateSeed[]): CandidateSeed | undefined {
  return [...list].sort((a, b) =>
    b.confidence - a.confidence ||
    Number(Boolean(b.quote.trim())) - Number(Boolean(a.quote.trim())) ||
    a.page - b.page ||
    a.value.localeCompare(b.value, 'zh-Hans-CN')
  )[0];
}

function dedupeSeedsByValue(list: readonly CandidateSeed[]): CandidateSeed[] {
  const byValue = new Map<string, CandidateSeed>();
  for (const seed of list) {
    const key = normalizeCandidateValue(seed.value);
    if (!key) continue;
    const existing = byValue.get(key);
    if (!existing || seed.confidence > existing.confidence) byValue.set(key, seed);
  }
  return [...byValue.values()];
}

function seedToCandidate(seed: CandidateSeed): ProfileCandidate {
  return {
    id: seed.tempId,
    field: seed.field,
    value: seed.value,
    status: 'pending',
    confidence: seed.confidence,
    quote: seed.quote,
    quoteVerified: seed.confidence > 0 && seed.quote.trim() !== '',
    page: seed.page,
    source: seed.source,
    reason: seed.note,
    updatedAt: undefined
  };
}

async function classifyCaseProfile(profile: CaseProfile, materials: string): Promise<CaseProfileExtraction> {
  const chatModel = resolveChatModel();
  const client = createModelClient(chatModel);
  const completion = await client.chat.completions.create({
    ...getModelRequestDefaults(chatModel),
    messages: [
      {
        role: 'system',
        content: '你是律师工作台的案卷事实提取器。只能根据用户提供的案卷原文提取，不得检索、推测或用常识补全。没有明确依据的字段一律留空字符串或空数组。现有案件资料仅用于判断我方立场，不视为事实证明。非诉或常法项目没有案号、法院时必须留空。当事人身份无法确认时不得猜测。只输出合法 JSON，不要输出分析过程。'
      },
      {
        role: 'user',
        content: `【现有案件定位】\n案件名：${profile.caseName}\n业务类别：${profile.businessCategory || '未分类'}\n我方立场：${profile.ourPosition}\n审理阶段：${profile.stage}\n\n【案卷材料节选】\n${materials}\n\n请输出：{"caseNumber":"","court":"","causeOfAction":"","ourParties":[""],"opponentParties":[""],"thirdParties":[""],"partyRoles":{"当事人名称":"原告/被告/第三人/上诉人/被上诉人/申请人/被申请人"},"confidence":0.0,"evidence":[{"field":"caseNumber","source":"对应材料相对路径","quote":"支持该字段的原文短句"}]}。案由只填写材料明确记载的合同类型、纠纷类型或专项服务类型，不要创造案号；引文必须逐字来自上方节选原文。`
      }
    ],
    response_format: { type: 'json_object' },
    temperature: 0.1
  });
  const raw = completion.choices[0]?.message?.content || '{}';
  try {
    return JSON.parse(raw) as CaseProfileExtraction;
  } catch {
    const start = raw.indexOf('{');
    const end = raw.lastIndexOf('}');
    if (start >= 0 && end > start) return JSON.parse(raw.slice(start, end + 1)) as CaseProfileExtraction;
    throw new Error('模型未返回可解析的案件概况 JSON');
  }
}

const activeExtractions = new Map<string, Promise<unknown>>();

export async function extractCaseProfileFromMaterials(
  caseId: string,
  classifierOverride?: CaseProfileClassifier
): Promise<ProfileExtractionReport> {
  const existingTask = activeExtractions.get(caseId);
  if (existingTask) return existingTask as Promise<ProfileExtractionReport>;
  const task = (async (): Promise<ProfileExtractionReport> => {
    const row = getCaseRow(caseId);
    if (!row) throw new Error('案件不存在');
    const warnings: string[] = [];
    const rejected: RejectedProfileCandidate[] = [];
    let truncated = false;
    const { materials: gathered, truncated: materialsTruncated } = await gatherMaterials(caseId, row.rootPath, warnings);
    const invalidSources = new Set<string>();
    const skipSource = (material: ExtractionMaterial) => {
      invalidSources.add(material.source);
      warnings.push(`材料「${material.source}」原件或登记页已变更或不可用，已跳过，请核对登记后重新提取`);
      return false;
    };
    const checkSource = (material: ExtractionMaterial) => !invalidSources.has(material.source) &&
      (sourceStillCurrent(caseId, row.rootPath, material) || skipSource(material));
    const materials = gathered.filter(material => material.version || skipSource(material));
    truncated = truncated || materialsTruncated;
    if (!materials.length) {
      return {
        profile: getCaseRow(caseId)?.profile ?? row.profile,
        updatedFields: [],
        sourceDocumentCount: 0,
        diskReadCount: 0,
        sources: [],
        message: invalidSources.size ? '材料已变更或不可用，请核对登记后重新提取' : '暂未找到可读取的案卷正文，请先上传材料或检查原文件',
        conflicts: [],
        candidates: [],
        rejected,
        warnings,
        truncated
      };
    }

    const modelMaterials = prioritizeModelMaterials(materials).slice(0, MAX_MODEL_MATERIALS);
    if (modelMaterials.length < materials.length) {
      truncated = true;
      warnings.push(`材料较多，仅前 ${MAX_MODEL_MATERIALS} 份参与模型抽取`);
    }

    const keyPagesBySource = new Map<string, ExtractionPage[]>();
    for (const material of modelMaterials) {
      const selection = selectKeyPages(material.pages, material.kind);
      if (selection.truncated) {
        truncated = true;
        warnings.push(`材料「${material.source}」关键页超过上限，已截断`);
      }
      if (!selection.pages.length) {
        warnings.push(`材料「${material.source}」未定位到关键页，已跳过`);
        continue;
      }
      keyPagesBySource.set(material.source, selection.pages);
    }

    const windowInputs = modelMaterials
      .filter((material) => keyPagesBySource.has(material.source))
      .map((material) => ({
        source: material.source,
        kind: material.kind,
        pages: keyPagesBySource.get(material.source) || []
      }));
    const plan = planFieldWindows(windowInputs);
    if (plan.truncated) {
      truncated = true;
      warnings.push(`字段窗口超过字数上限，已丢弃 ${plan.droppedWindows.length} 个窗口`);
    }
    const planBySource = new Map(plan.plans.map((item) => [item.source, item]));

    const extractionContexts: Array<{
      material: ExtractionMaterial; extraction: CaseProfileExtraction; windows: FieldWindow[];
      verified: VerifiedQuote[]; rejectedQuotes: RejectedQuote[]
    }> = [];
    const unverifiedFields = new Set<ProfileExtractionField>();
    let seedCounter = 0;
    const seeds: CandidateSeed[] = [];
    const nextTempId = (): string => `tmp_${seedCounter += 1}`;

    for (const material of modelMaterials) {
      const materialPlan = planBySource.get(material.source);
      if (!materialPlan || !materialPlan.windows.length) {
        if (!keyPagesBySource.has(material.source)) continue;
        warnings.push(`材料「${material.source}」未定位到字段窗口，已跳过`);
        continue;
      }
      if (!checkSource(material)) continue;
      const contextText = `【材料：${material.source}】\n${materialPlan.text}`;
      let extraction: CaseProfileExtraction;
      try {
        extraction = classifierOverride
          ? await classifierOverride({ profile: row.profile, materials: contextText })
          : await classifyCaseProfile(row.profile, contextText);
      } catch (error) {
        warnings.push(`材料「${material.source}」模型抽取失败，已跳过：${error instanceof Error ? error.message : String(error)}`);
        continue;
      }
      extraction = extraction || {};

      const evidenceInputs = (Array.isArray(extraction.evidence) ? extraction.evidence : [])
        .filter((item) => item && typeof item === 'object')
        .map((item) => ({
          field: cleanText(item.field, 40),
          source: material.source,
          quote: typeof item.quote === 'string' ? item.quote : '',
          value: typeof item.value === 'string' ? item.value : undefined
        }));
      const verification = verifyQuotes(evidenceInputs, materialPlan.windows);
      const verified = verification.verified.sort((a, b) => Number(b.inFieldWindow) - Number(a.inFieldWindow));
      for (const rejectedQuote of verification.rejected) {
        if (!isProfileExtractionField(rejectedQuote.field)) {
          if (rejectedQuote.field) warnings.push(`模型给出了未知字段的引文（${rejectedQuote.field}），已忽略`);
          continue;
        }
        const field = rejectedQuote.field;
        const scalarValue = SCALAR_FIELD_SET.has(field)
          ? cleanText((extraction as Record<string, unknown>)[field], 240)
          : cleanParties((extraction as Record<string, unknown>)[field]).map((party) => party.name).join('、');
        rejected.push({
          field,
          value: cleanText(rejectedQuote.value ?? scalarValue, 240),
          source: material.source,
          reason: rejectedQuote.reason
        });
      }
      extractionContexts.push({ material, extraction, windows: materialPlan.windows, verified, rejectedQuotes: verification.rejected });
    }

    // 所有异步分类结束后重新读取，后续分组、直写和入库之间不再等待模型。
    const latest = getCaseRow(caseId);
    if (!latest || latest.rootPath !== row.rootPath) throw new Error('案件目录已变化，请重新打开案件后提取');
    const currentMaterials = materials.filter(checkSource);
    const positionChanged = latest.profile.ourPosition !== row.profile.ourPosition;
    if (positionChanged) warnings.push('我方诉讼地位已变更，已跳过受影响的当事人分组，请重新提取');
    const businessCategory = latest.profile.businessCategory || '';
    const blockCaseNumber = BUSINESS_CATEGORY_CASE_NUMBER_BLOCK.has(businessCategory);
    const position = validOurPosition(latest.profile.ourPosition);

    for (const { material, extraction, windows, verified, rejectedQuotes } of extractionContexts) {
      if (invalidSources.has(material.source)) continue;
      for (const quote of rejectedQuotes) {
        if (isProfileExtractionField(quote.field)) unverifiedFields.add(quote.field);
      }
      const values: ExtractedValue[] = [];
      for (const field of ['caseNumber', 'court', 'causeOfAction'] as const) {
        if (field === 'caseNumber' && blockCaseNumber) continue;
        const value = cleanText(extraction[field], 240);
        if (value) values.push({ field, value });
      }
      const pushPartySeed = (field: ProfileExtractionField, rawName: string, sourceField = field) => {
        const name = cleanText(rawName, 80);
        if (!name) return;
        if (isPartyAliasBlacklisted(name)) {
          rejected.push({ field, value: name, source: material.source, reason: '当事人名称为代称（如“上述被告/第三人”），不能作为候选' });
          return;
        }
        values.push({ field, sourceField, value: name });
      };

      const roleEntries = buildPartyRoleEntries(extraction.partyRoles);
      const roleByName = new Map<string, string>();
      for (const roleEntry of roleEntries) {
        const key = normalizeCandidateValue(roleEntry.name);
        if (key && !roleByName.has(key)) roleByName.set(key, roleEntry.role);
      }
      const seenNames = new Set<string>();
      const arrayFields: Array<{ field: 'ourParties' | 'opponentParties' | 'thirdParties'; raw: unknown }> = [
        { field: 'ourParties', raw: extraction.ourParties },
        { field: 'opponentParties', raw: extraction.opponentParties },
        { field: 'thirdParties', raw: extraction.thirdParties }
      ];
      for (const { field, raw } of arrayFields) {
        const names = Array.isArray(raw)
          ? raw.map((item) => cleanText(typeof item === 'string' ? item : (item as { name?: unknown })?.name, 80))
          : [];
        for (const name of names) {
          if (!name) continue;
          const key = normalizeCandidateValue(name);
          if (!key || seenNames.has(key)) continue;
          seenNames.add(key);
          const role = roleByName.get(key);
          if (role !== undefined) {
            if (!position) {
              rejected.push({ field, value: name, source: material.source, reason: '我方诉讼地位不明确，无法判定该当事人角色' });
              continue;
            }
            const mapped = classifyPartyRole(role, position);
            if (mapped === 'unknown') {
              rejected.push({ field, value: name, source: material.source, reason: `无法识别当事人角色「${role}」` });
              continue;
            }
            pushPartySeed(mapped, name, field);
          } else {
            pushPartySeed(field, name);
          }
        }
      }
      for (const { name, role } of roleEntries) {
        const key = normalizeCandidateValue(name);
        if (!key || seenNames.has(key)) continue;
        seenNames.add(key);
        const arrayField = ['ourParties', 'opponentParties', 'thirdParties'].find((field) => {
          const raw = (extraction as Record<string, unknown>)[field];
          return Array.isArray(raw) && raw.some((item) => normalizeCandidateValue(typeof item === 'string' ? item : (item as { name?: unknown })?.name) === key);
        }) as ProfileExtractionField | undefined;
        if (!position) {
          if (arrayField) pushPartySeed(arrayField, name);
          else rejected.push({ field: 'ourParties', value: name, source: material.source, reason: '我方诉讼地位不明确，无法判定该当事人角色' });
          continue;
        }
        const mapped = classifyPartyRole(role, position);
        if (mapped === 'unknown') {
          rejected.push({ field: arrayField || 'ourParties', value: name, source: material.source, reason: `无法识别当事人角色「${role}」` });
          continue;
        }
        pushPartySeed(mapped, name, arrayField);
      }
      for (const candidate of values) {
        if (partyGrouping(candidate.field, row.profile.ourPosition) !== partyGrouping(candidate.field, latest.profile.ourPosition)) continue;
        const support = valueSupport(candidate, values, windows, verified, rejectedQuotes);
        seeds.push({
          tempId: nextTempId(),
          field: candidate.field,
          value: candidate.value,
          confidence: cleanConfidence(extraction.confidence),
          source: material.source,
          docId: material.docId,
          sourceKind: material.sourceKind,
          ...support,
          ...candidateLocator(material, support.page)
        });
      }
    }

    // 第六段：案号聚类（全部已读取材料，引用区不投票，一材料一票）。
    const clusterMaterials: ClusterMaterial[] = currentMaterials.map((material) => ({
      id: material.key,
      source: material.source,
      pages: material.pages,
      docKind: material.kind
    }));
    let clustering: CaseNumberClustering = { mainCaseNumber: '', clusters: [], hasMultipleCases: false, warnings: [] };
    try {
      clustering = clusterByCaseNumber(clusterMaterials);
      warnings.push(...clustering.warnings);
    } catch (error) {
      warnings.push(`案号聚类失败，已跳过：${error instanceof Error ? error.message : String(error)}`);
    }

    if (!blockCaseNumber) {
      const existingCaseNumbers = new Set(seeds.filter((seed) => seed.field === 'caseNumber').map((seed) => normalizeCandidateValue(seed.value)));
      for (const cluster of clustering.clusters) {
        if (cluster.citationOnly || cluster.votes <= 0) continue;
        const normalized = normalizeCandidateValue(cluster.caseNumber);
        if (!normalized || existingCaseNumbers.has(normalized)) continue;
        existingCaseNumbers.add(normalized);
        const hit = cluster.hits.find((item) => !item.citation) || cluster.hits[0];
        if (!hit) continue;
        const material = currentMaterials.find((item) => item.source === hit.source);
        const materialPlan = planBySource.get(hit.source);
        let quote = '';
        let page = hit.pageNumber;
        if (materialPlan && materialPlan.windows.length) {
          const verification = verifyQuotes([{ field: 'caseNumber', source: hit.source, quote: hit.quote }], materialPlan.windows);
          const verified = verification.verified.find((item) => item.field === 'caseNumber');
          if (verified) {
            quote = cleanText(verified.quote, 400);
            page = verified.pageNumber;
          }
        }
        seeds.push({
          tempId: nextTempId(),
          field: 'caseNumber',
          value: cluster.caseNumber,
          confidence: cluster.caseNumber === clustering.mainCaseNumber ? 0.8 : 0.5,
          source: hit.source,
          docId: material?.docId ?? '',
          page,
          quote,
          sourceKind: 'case_number_cluster',
          ...candidateLocator(material, page)
        });
      }
    }

    // 驳回沉淀：按 (field, 归一值) 抑制重新抽取。
    const rejectedValues = new Map<string, Set<string>>();
    for (const item of listRejectedCandidateValues(caseId)) {
      const bucket = rejectedValues.get(item.field) ?? new Set<string>();
      bucket.add(normalizeCandidateValue(item.value));
      rejectedValues.set(item.field, bucket);
    }
    const afterSuppression = seeds.filter((seed) => !rejectedValues.get(seed.field)?.has(normalizeCandidateValue(seed.value)));

    // 已定即锁：已有概况值或手填账本的字段不再直写；差异压成候选。
    const manualEdits: ProfileFieldManualEdits = readProfileFieldManualEdits(caseId);
    const grouped = new Map<ProfileExtractionField, CandidateSeed[]>();
    for (const seed of afterSuppression) {
      const bucket = grouped.get(seed.field) ?? [];
      bucket.push(seed);
      grouped.set(seed.field, bucket);
    }
    const lockedFields = new Set<ProfileExtractionField>();
    for (const field of PROFILE_EXTRACTION_FIELDS) {
      const list = grouped.get(field);
      if (!list || !list.length) continue;
      const isManual = Boolean(manualEdits[field]);
      const scalarCurrent = SCALAR_FIELD_SET.has(field)
        ? cleanText((latest.profile as unknown as Record<string, unknown>)[field], 240)
        : '';
      const currentPartyNames = PARTY_FIELD_SET.has(field)
        ? cleanParties((latest.profile as unknown as Record<string, unknown>)[field]).map((party) => normalizeCandidateValue(party.name))
        : [];
      const hasCurrent = SCALAR_FIELD_SET.has(field) ? Boolean(scalarCurrent) : currentPartyNames.length > 0;
      if (!isManual && !hasCurrent) continue;
      lockedFields.add(field);
      let filtered = list.filter((seed) => {
        if (SCALAR_FIELD_SET.has(field)) return !sameScalarValue(seed.value, scalarCurrent);
        return !currentPartyNames.includes(normalizeCandidateValue(seed.value));
      });
      if (SCALAR_FIELD_SET.has(field) && filtered.length > 1) {
        const best = pickBestSeed(filtered);
        filtered = best ? [best] : [];
      } else if (PARTY_FIELD_SET.has(field)) {
        filtered = dedupeSeedsByValue(filtered);
      }
      const note = isManual
        ? '该字段已被手动修改，候选与现值不同，需人工确认'
        : '概况已有值，候选与现值不同，需人工确认';
      for (const seed of filtered) seed.note = note;
      if (filtered.length) grouped.set(field, filtered);
      else grouped.delete(field);
    }
    const remainingSeeds = [...grouped.values()].flat();

    const seedByTempId = new Map(remainingSeeds.map((seed) => [seed.tempId, seed]));
    const conflicts = detectConflicts(remainingSeeds.map(seedToCandidate));
    const conflictFields = new Set(conflicts.map((conflict) => conflict.field));

    const topCourtSeed = pickBestSeed((grouped.get('court') ?? []).filter(seed => !seed.supportIssue));
    const effectiveCourt = latest.profile.court.trim() || topCourtSeed?.value || '';
    const businessCategoryBlock = blockCaseNumber;
    const directFields = new Set<ProfileExtractionField>();
    const patch: Partial<CaseProfile> = {};
    for (const field of PROFILE_EXTRACTION_FIELDS) {
      const list = grouped.get(field) ?? [];
      if (!list.length) continue;
      const supported = list.filter(seed => !seed.supportIssue);
      const reasons: string[] = [];
      if (lockedFields.has(field)) {
        if (list[0]?.note) reasons.push(list[0].note);
      }
      if (conflictFields.has(field)) reasons.push('不同材料/来源取值不一致，需人工确认');
      const maxConfidence = Math.max(...(supported.length ? supported : list).map((seed) => seed.confidence));
      if (maxConfidence < MIN_CONFIDENCE) reasons.push(`置信度不足（最高 ${maxConfidence.toFixed(2)}），需人工确认`);
      if (unverifiedFields.has(field)) reasons.push('引文未逐字命中原文，需人工确认');
      if (field === 'caseNumber') {
        if (businessCategoryBlock) {
          reasons.push('非诉/常年顾问项目不抽取案号，需人工确认');
        } else {
          const top = pickBestSeed(supported.length ? supported : list);
          const parsed = parseCaseNumber(top?.value ?? '');
          const validation = validateCaseNumberWithCourt(parsed, effectiveCourt);
          const structurallyValid = Boolean(parsed.year && parsed.courtCode && parsed.caseType && parsed.serial);
          if (!structurallyValid) reasons.push('案号结构不完整，需人工确认');
          else if (!validation.ok) reasons.push(`案号与法院校验未通过（${validation.reason || '不匹配'}），需人工确认`);
          if (clustering.hasMultipleCases) reasons.push('材料中出现多个案号，主案号未确定，需人工确认');
        }
      }
      if (PARTY_FIELD_SET.has(field) && !position) reasons.push('我方诉讼地位不明确，当事人候选需人工确认');
      for (const seed of list) {
        if (reasons.length || seed.supportIssue) {
          seed.note = [seed.supportIssue, ...reasons].filter(Boolean).join('；').slice(0, 300);
        }
      }
      if (reasons.length || !supported.length) continue;
      directFields.add(field);
      if (PARTY_FIELD_SET.has(field)) {
        const names: string[] = [];
        const seen = new Set<string>();
        for (const seed of supported) {
          const key = normalizeCandidateValue(seed.value);
          if (seen.has(key)) continue;
          seen.add(key);
          names.push(seed.value);
        }
        (patch as Record<string, unknown>)[field] = names.map((name) => ({ name, aliases: [] }));
      } else {
        const best = pickBestSeed(supported);
        if (best) (patch as Record<string, unknown>)[field] = best.value;
      }
    }

    const updatedProfile = Object.keys(patch).length ? (updateCaseProfile(caseId, patch) || latest.profile) : latest.profile;
    const updatedFields = PROFILE_EXTRACTION_FIELDS.filter((field) => directFields.has(field));
    const deferredSeeds = remainingSeeds.filter((seed) => seed.supportIssue || !directFields.has(seed.field));

    let stored: StoredProfileCandidate[] = [];
    if (deferredSeeds.length) {
      const bySource = new Map(currentMaterials.map(material => [material.source, material]));
      const basisFor = (seed: CandidateSeed) => {
        const material = bySource.get(seed.source)!;
        const page = material.fromDisk ? undefined : material.pages.find(page => page.pageNumber === seed.page);
        return candidateBasis(material.version!, page?.originalText ?? page?.text, seed.field, latest.profile.ourPosition);
      };
      stored = upsertProfileCandidates(
        caseId,
        deferredSeeds.map((seed) => ({
          basis: basisFor(seed),
          field: seed.field,
          value: seed.value,
          docId: seed.docId,
          page: seed.page,
          locatorType: seed.locatorType,
          startLine: seed.startLine,
          endLine: seed.endLine,
          quote: seed.quote,
          sourceKind: seed.sourceKind,
          confidence: seed.confidence,
          note: seed.note,
          source: seed.source
        }))
      );
    }
    const viewByTempId = new Map<string, StoredProfileCandidateView>();
    const storedById = new Map<string, StoredProfileCandidateView>();
    for (const candidate of stored) {
      const view = toProfileCandidateView(candidate);
      storedById.set(view.id, view);
    }
    for (let index = 0; index < deferredSeeds.length; index += 1) {
      const storedRow = stored[index];
      if (!storedRow) continue;
      const view = storedById.get(storedRow.id) || toProfileCandidateView(storedRow);
      viewByTempId.set(deferredSeeds[index].tempId, view);
    }
    const storedViewsByFieldValue = new Map<string, StoredProfileCandidateView[]>();
    for (const view of storedById.values()) {
      const key = `${view.field}|${normalizeCandidateValue(view.value)}`;
      const bucket = storedViewsByFieldValue.get(key) ?? [];
      bucket.push(view);
      storedViewsByFieldValue.set(key, bucket);
    }
    const mappedConflicts: ProfileConflict[] = conflicts.map((conflict) => {
      const mapped: ProfileCandidate[] = [];
      const seenIds = new Set<string>();
      for (const candidate of conflict.candidates) {
        const seed = seedByTempId.get(candidate.id);
        const view = seed ? viewByTempId.get(seed.tempId) : undefined;
        const fallback = !view
          ? (storedViewsByFieldValue.get(`${conflict.field}|${normalizeCandidateValue(candidate.value)}`) || [])
          : [];
        for (const item of view ? [view] : fallback) {
          if (seenIds.has(item.id)) continue;
          seenIds.add(item.id);
          mapped.push(item);
        }
      }
      return { ...conflict, candidates: mapped.length ? mapped : conflict.candidates };
    });

    const supportingSources: Array<{ field: string; source: string; quote: string }> = [];
    const sourceSeen = new Set<string>();
    for (const field of updatedFields) {
      for (const seed of grouped.get(field) ?? []) {
        if (seed.supportIssue || !seed.quote.trim()) continue;
        const key = `${field}|${seed.source}|${seed.quote}`;
        if (sourceSeen.has(key)) continue;
        sourceSeen.add(key);
        supportingSources.push({ field, source: seed.source, quote: seed.quote });
        if (supportingSources.length >= 12) break;
      }
      if (supportingSources.length >= 12) break;
    }

    const directCount = updatedFields.length;
    const pendingCount = [...storedById.values()].filter(view => view.status === 'pending').length;
    const message = directCount > 0 && pendingCount > 0
      ? `已根据 ${modelMaterials.length} 份材料补充 ${directCount} 项概况，另有 ${pendingCount} 条候选待确认`
      : directCount > 0
        ? `已根据 ${modelMaterials.length} 份材料补充 ${directCount} 项概况`
        : pendingCount > 0
          ? `已读取案卷，找到 ${pendingCount} 条候选待确认`
          : '已读取案卷，但没有找到足以确认的新增概况字段';

    return {
      profile: updatedProfile,
      updatedFields,
      sourceDocumentCount: modelMaterials.length,
      diskReadCount: modelMaterials.filter((material) => material.fromDisk).length,
      sources: supportingSources,
      message: [message, positionChanged && '我方诉讼地位已变更，请重新提取当事人',
        invalidSources.size && '部分材料已变更或不可用，请核对登记后重新提取'].filter(Boolean).join('。'),
      conflicts: mappedConflicts,
      candidates: [...storedById.values()],
      rejected,
      warnings,
      truncated
    };
  })();
  activeExtractions.set(caseId, task);
  try {
    return await task;
  } finally {
    activeExtractions.delete(caseId);
  }
}
