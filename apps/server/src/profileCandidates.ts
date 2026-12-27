import crypto from 'node:crypto';
import path from 'node:path';
import {
  PROFILE_EXTRACTION_FIELDS,
  PROFILE_FIELD_LABELS,
  normalizeCaseNumber,
  type CaseProfile,
  type PartyInfo,
  type ProfileCandidate,
  type ProfileCandidateStatus,
  type ProfileExtractionField
} from '@litigation/shared';
import { getCaseRow, getDb, getDocument, withDocumentTransaction } from './db.js';
import { normalizeQuoteText } from './extraction/quoteVerify.js';
import { candidateBasis, MAX_PROFILE_DISK_BYTES, ocrRecoveryHint, profileGeneratedFiles, profileSourceVersion, type CandidateBasis, type ProfileSourceSnapshot } from './modules/caseAnalysis/profileSource.js';
import { updateCaseProfile } from './caseManager.js';
import { OCR_OUTPUT_DIR } from './caseOcrService.js';
import { sourceLabel } from './modules/caseAnalysis/sourceLabel.js';
import {
  readProfileFieldManualEdits,
  recordManualProfileEditsIfChanged,
  writeProfileFieldManualEdits,
  type ProfileFieldManualEdit,
  type ProfileFieldManualEdits
} from './profileManualEdits.js';

export type { ProfileFieldManualEdit, ProfileFieldManualEdits };
export { readProfileFieldManualEdits, recordManualProfileEditsIfChanged, writeProfileFieldManualEdits };

/** 落库状态：共享层的 confirmed 与 accepted 同义（查询参数两种写法都接受）。 */
export type StoredCandidateStatus = 'pending' | 'accepted' | 'rejected';

export interface ProfileCandidateInput {
  basis?: CandidateBasis;
  field: ProfileExtractionField | string;
  value: string;
  docId?: string;
  page?: number;
  locatorType?: string;
  startLine?: number;
  endLine?: number;
  quote?: string;
  sourceKind?: string;
  confidence?: number;
  note?: string;
  reason?: string;
  source?: string;
}

export interface StoredProfileCandidate {
  basis?: CandidateBasis;
  id: string;
  caseId: string;
  field: ProfileExtractionField;
  value: string;
  docId: string;
  pageNumber: number;
  locatorType: string;
  startLine?: number;
  endLine?: number;
  quote: string;
  sourceKind: string;
  confidence: number;
  status: StoredCandidateStatus;
  note?: string;
  dedupeKey: string;
  source: string;
  createdAt: string;
  decidedAt?: string;
  decidedBy?: string;
}

export type StoredProfileCandidateView = ProfileCandidate & {
  docId: string;
  dedupeKey: string;
  sourceKind: string;
  locatorType: string;
  startLine?: number;
  endLine?: number;
  createdAt: string;
  decidedAt?: string;
  decidedBy?: string;
  storedStatus: StoredCandidateStatus;
};

export type AcceptProfileCandidateResult =
  | {
      ok: true;
      candidate: StoredProfileCandidate;
      profile: CaseProfile | null;
      manualOverride: boolean;
    }
  | {
      ok: false;
      reason: 'not_found' | 'manual_conflict' | 'decision_conflict' | 'source_changed';
      message: string;
      field?: ProfileExtractionField;
      candidate?: StoredProfileCandidate;
    };

const PARTY_FIELDS = new Set<ProfileExtractionField>(['ourParties', 'opponentParties', 'thirdParties']);
const MAX_VALUE_CHARS = 240;
const MAX_PARTY_VALUE_CHARS = 80;
const MANUAL_CONFLICT_MESSAGE = '该字段已被手动修改，确认覆盖后才能采纳候选';

export function isProfileExtractionField(value: unknown): value is ProfileExtractionField {
  return typeof value === 'string' && (PROFILE_EXTRACTION_FIELDS as readonly string[]).includes(value);
}

/** 候选取值归一：NFKC + 去空白 + 小写，只用于去重/冲突/驳回比对，不回写展示值。 */
export function normalizeCandidateValue(value: unknown): string {
  if (value === null || value === undefined) return '';
  return String(value)
    .normalize('NFKC')
    .replace(/[\s\u3000]+/g, '')
    .toLowerCase();
}

function cleanText(value: unknown, maxLength: number): string {
  return typeof value === 'string'
    ? value.replace(/[\x00-\x1F]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, maxLength)
    : '';
}

function cleanConfidence(value: unknown): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  return Math.min(1, Math.max(0, num));
}

function cleanPage(value: unknown): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  return Math.max(0, Math.trunc(num));
}

function sourcePath(value?: string): string {
  return value ? path.posix.normalize(value.replace(/\\/g, '/')).normalize('NFC') : '';
}

export function computeProfileCandidateDedupeKey(input: {
  field: ProfileExtractionField;
  value: string;
  docId?: string;
  source?: string;
  page?: number;
  sourceKind?: string;
}): string {
  const payload = [
    input.field,
    normalizeCandidateValue(input.value),
    input.docId || (input.source ? `path:${sourcePath(input.source)}` : ''),
    String(cleanPage(input.page)),
    input.sourceKind ?? ''
  ].join('|');
  return crypto.createHash('sha1').update(payload, 'utf8').digest('hex');
}

interface CandidateRow {
  id: string;
  case_id: string;
  field: string;
  value: string;
  doc_id: string;
  page_number: number;
  locator_type: string;
  quote: string;
  source_kind: string;
  confidence: number;
  status: string;
  note: string | null;
  dedupe_key: string;
  created_at: string;
  decided_at: string | null;
  decided_by: string | null;
  source: string;
}

// 沿用既有可逆定位格式。抽取依据摘要只用于回查，既不进入去重键，也不改变对外定位类型。
function storedLocator(input: ProfileCandidateInput): string {
  const type = cleanText(input.locatorType, 40) || 'physical_page';
  const { startLine, endLine } = input;
  const locator = type === 'line_range' && startLine && endLine && Number.isSafeInteger(startLine) &&
    Number.isSafeInteger(endLine) && startLine > 0 && endLine >= startLine
    ? `line_range:${startLine}-${endLine}` : type;
  const basis = input.basis;
  return basis ? `${locator}|basis:${basis.sha}:${basis.stamp}:${basis.context}` : locator;
}

function mapCandidateRow(row: CandidateRow): StoredProfileCandidate {
  const status: StoredCandidateStatus = row.status === 'accepted' || row.status === 'rejected' ? row.status : 'pending';
  const bound = /^(.*)\|basis:([a-f0-9]{64}):([a-f0-9]{64}):([a-f0-9]{64})$/.exec(row.locator_type);
  const locator = bound?.[1] ?? row.locator_type;
  const range = /^line_range:(\d+)-(\d+)$/.exec(locator);
  const candidate: StoredProfileCandidate = {
    id: String(row.id),
    caseId: String(row.case_id),
    field: row.field as ProfileExtractionField,
    value: String(row.value ?? ''),
    docId: String(row.doc_id ?? ''),
    pageNumber: Number(row.page_number) || 0,
    locatorType: range ? 'line_range' : String(locator ?? ''),
    ...(bound && { basis: { sha: bound[2], stamp: bound[3], context: bound[4] } }),
    ...(range && { startLine: Number(range[1]), endLine: Number(range[2]) }),
    quote: String(row.quote ?? ''),
    sourceKind: String(row.source_kind ?? ''),
    confidence: Number(row.confidence) || 0,
    status,
    dedupeKey: String(row.dedupe_key),
    source: String(row.source ?? ''),
    createdAt: String(row.created_at)
  };
  if (row.note) candidate.note = String(row.note);
  if (row.decided_at) candidate.decidedAt = String(row.decided_at);
  if (row.decided_by) candidate.decidedBy = String(row.decided_by);
  return candidate;
}

function resolveDocId(caseId: string, docId: string, source: string): string {
  if (docId) return docId;
  if (!source) return '';
  const row = getDb().prepare(
    `SELECT id FROM documents
      WHERE case_id = ? AND (rel_path = ? OR file_name = ? OR original_file_name = ?)
      ORDER BY updated_at DESC, id LIMIT 1`
  ).get(caseId, source, source, source) as { id?: string } | undefined;
  return row?.id ? String(row.id) : '';
}

function caseExists(caseId: string): boolean {
  return Boolean(getDb().prepare('SELECT 1 AS ok FROM cases WHERE id = ?').get(caseId));
}

export function upsertProfileCandidates(
  caseId: string,
  items: ReadonlyArray<ProfileCandidateInput>
): StoredProfileCandidate[] {
  const list = Array.isArray(items) ? items : [];
  if (list.length === 0) return [];
  if (!caseExists(caseId)) throw new Error('案件不存在');
  const stored: StoredProfileCandidate[] = [];
  return withDocumentTransaction(() => {
    const db = getDb();
    const insert = db.prepare(
      `INSERT INTO case_profile_candidates
        (id, case_id, field, value, doc_id, page_number, locator_type, quote, source_kind, confidence, status, note, dedupe_key, created_at, decided_at, decided_by, source)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, NULL, NULL, ?)
       ON CONFLICT(case_id, dedupe_key) DO UPDATE SET
         value = excluded.value,
         quote = excluded.quote,
         confidence = excluded.confidence,
         doc_id = excluded.doc_id,
         page_number = excluded.page_number,
         locator_type = excluded.locator_type,
         source_kind = excluded.source_kind,
         source = COALESCE(NULLIF(excluded.source, ''), case_profile_candidates.source),
         note = COALESCE(excluded.note, case_profile_candidates.note)`
    );
    const select = db.prepare('SELECT * FROM case_profile_candidates WHERE case_id = ? AND dedupe_key = ?');
    for (const raw of list) {
      if (!raw || !isProfileExtractionField(raw.field)) continue;
      const field = raw.field;
      const value = cleanText(raw.value, PARTY_FIELDS.has(field) ? MAX_PARTY_VALUE_CHARS : MAX_VALUE_CHARS);
      if (!value) continue;
      // 磁盘补读及其案号聚类均已按材料路径查过登记，不能再按同名文件猜测另一目录的 docId。
      const rawSource = typeof raw.source === 'string' ? raw.source.replace(/\\/g, '/') : '';
      const source = rawSource.replace(/[\x00-\x1F]+/g, ' ').slice(0, 400);
      const sourceKind = cleanText(raw.sourceKind, 60);
      const resolved = sourceKind === 'disk_preview' || sourceKind === 'case_number_cluster';
      const docId = resolveDocId(caseId, cleanText(raw.docId, 200), resolved ? '' : source);
      const page = cleanPage(raw.page);
      const locatorType = storedLocator(raw);
      const confidence = cleanConfidence(raw.confidence);
      // 不变量：引文未逐字命中就没有可信引文，落库为 confidence=0 且 quote 空串。
      const quote = confidence > 0 ? cleanText(raw.quote, 400) : '';
      const noteText = cleanText(raw.note ?? raw.reason ?? '', 300);
      const note = noteText || null;
      const identity = { field, value, docId, page, sourceKind };
      let dedupeKey = computeProfileCandidateDedupeKey({ ...identity, source: rawSource });
      if (!docId && rawSource) {
        // 旧键没有路径。只在原记录与本次来源一致时沿用原 id 和人工决定，不批量重写旧数据。
        const legacyKey = computeProfileCandidateDedupeKey(identity);
        const legacy = select.get(caseId, legacyKey) as CandidateRow | undefined;
        if (legacy && sourcePath(legacy.source) === sourcePath(rawSource)) dedupeKey = legacyKey;
      }
      const now = new Date().toISOString();
      insert.run(
        `cand_${crypto.randomUUID().replaceAll('-', '').slice(0, 20)}`,
        caseId,
        field,
        value,
        docId,
        page,
        locatorType,
        quote,
        sourceKind,
        confidence,
        note,
        dedupeKey,
        now,
        source
      );
      const row = select.get(caseId, dedupeKey) as CandidateRow | undefined;
      if (row) stored.push(mapCandidateRow(row));
    }
    return stored;
  });
}

function normalizeStatusFilter(status?: string | null): StoredCandidateStatus | null {
  const value = String(status ?? '').trim();
  if (value === 'pending') return 'pending';
  if (value === 'accepted' || value === 'confirmed') return 'accepted';
  if (value === 'rejected') return 'rejected';
  return null;
}

export function listProfileCandidates(caseId: string, status?: string | null): StoredProfileCandidate[] {
  const db = getDb();
  const filter = normalizeStatusFilter(status);
  const rows = (filter
    ? db.prepare('SELECT * FROM case_profile_candidates WHERE case_id = ? AND status = ? ORDER BY created_at ASC, rowid ASC').all(caseId, filter)
    : db.prepare('SELECT * FROM case_profile_candidates WHERE case_id = ? ORDER BY created_at ASC, rowid ASC').all(caseId)) as unknown as CandidateRow[];
  const fieldOrder = new Map<ProfileExtractionField, number>(
    PROFILE_EXTRACTION_FIELDS.map((field, index) => [field, index])
  );
  return rows
    .map((row, index) => ({ candidate: mapCandidateRow(row), index }))
    .sort((left, right) =>
      (fieldOrder.get(left.candidate.field) ?? 99) - (fieldOrder.get(right.candidate.field) ?? 99) ||
      right.candidate.confidence - left.candidate.confidence ||
      left.candidate.createdAt.localeCompare(right.candidate.createdAt) ||
      left.index - right.index
    )
    .map((item) => item.candidate);
}

export function getProfileCandidate(caseId: string, candidateIdValue: string): StoredProfileCandidate | null {
  const row = getDb().prepare('SELECT * FROM case_profile_candidates WHERE case_id = ? AND id = ?').get(caseId, candidateIdValue) as CandidateRow | undefined;
  return row ? mapCandidateRow(row) : null;
}

function needsLegacyDiskText(candidate: StoredProfileCandidate): boolean {
  if (candidate.status === 'pending' && !candidate.basis && !candidate.docId &&
      candidate.source.startsWith(`${OCR_OUTPUT_DIR}/`) && /\.md$/i.test(candidate.source)) return true;
  return candidate.status === 'pending' && !candidate.basis && candidate.pageNumber > 0 &&
    (candidate.sourceKind === 'disk_preview' || (!candidate.docId && candidate.sourceKind === 'case_number_cluster')) &&
    /\.(txt|md|csv|json)$/i.test(candidate.source);
}

type DiskCheck = 'text' | 'digest';
interface SourceCache {
  files: Map<string, ProfileSourceSnapshot | undefined>;
  diskPaths?: Map<string, DiskCheck>;
  generated?: ReturnType<typeof profileGeneratedFiles>;
}

export function listProfileCandidateViews(caseId: string, status?: string | null): StoredProfileCandidateView[] {
  const candidates = listProfileCandidates(caseId, status);
  // 同路径的补读件可能后来才登记。仅旧文本需要拆页，新版补读只需实件摘要。
  const diskPaths = new Map<string, DiskCheck>();
  for (const item of candidates) {
    if (item.status !== 'pending') continue;
    const key = item.source.normalize('NFC');
    if (needsLegacyDiskText(item)) diskPaths.set(key, 'text');
    else if (!item.docId && item.basis && !diskPaths.has(key)) diskPaths.set(key, 'digest');
  }
  const cache: SourceCache = { files: new Map(), diskPaths };
  return candidates.map(candidate => toProfileCandidateView(candidate, cache));
}

function candidateSourceIssue(candidate: StoredProfileCandidate, cache?: SourceCache): string | undefined {
  if (candidate.status !== 'pending') return;
  const { caseId, docId, pageNumber, source, basis, field, quote, sourceKind } = candidate;
  const doc = docId ? getDocument(docId) ?? undefined : undefined;
  const changed = '候选依据已变更或不可用，请核对材料和登记页后重新提取' + ocrRecoveryHint(source || doc?.relPath || '');
  const row = getCaseRow(caseId);
  if (!row || (doc && doc.caseId !== caseId)) return changed;
  if (sourceKind === 'document_text' && doc?.parseStatus !== 'ready') return changed;
  const relPath = source || doc?.relPath || '';
  const key = sourcePath(relPath);
  const generated = cache?.generated ?? profileGeneratedFiles(caseId, row.rootPath);
  if (cache) cache.generated = generated;
  const digests = generated.get(key);
  const generatedIssue = '候选来源为本案已生成文书或无法核对版本，请核对独立材料后重新提取';
  if (basis && digests?.has(basis.sha.toLowerCase())) return generatedIssue;
  // 现件不同于留痕原件，只能说明现件可取材，不能追认旧候选。必须在同页复核引文和取值。
  const proveCurrentPage = !!digests && !basis;
  if (proveCurrentPage && (pageNumber <= 0 || (docId && !doc))) return changed;
  const legacyDisk = needsLegacyDiskText(candidate) || (proveCurrentPage && (!docId || sourceKind === 'disk_preview'));
  // 无来源类型的旧候选可能只带历史标识，仍先排除命中留痕的原件。
  if (!basis && !doc && !sourceKind && !legacyDisk) return;
  if (docId && !doc) return changed;
  if (!basis && !docId && sourceKind !== 'document_text' && !legacyDisk) return;
  // 超出补读上限的登记件只能按登记大小核实，不与同路径补读共享结果。
  const cacheKey = legacyDisk && cache?.diskPaths?.get(key) !== 'text' ? `text\0${key}`
    : !legacyDisk && doc && doc.sizeBytes > MAX_PROFILE_DISK_BYTES ? `${doc.id}\0${key}` : key;
  const disk = legacyDisk ? 'text' : cache?.diskPaths?.get(cacheKey);
  const version = cache?.files.has(cacheKey) ? cache.files.get(cacheKey)
    : profileSourceVersion(caseId, row.rootPath, relPath, disk ? undefined : doc, cache ? basis : undefined, disk === 'text');
  cache?.files.set(cacheKey, version);
  if (!version || (doc && (sourcePath(doc.relPath) !== key || doc.sha256 !== version.sha))) return changed;
  if (digests?.has(version.sha.toLowerCase())) return generatedIssue;
  const registeredPage = doc && pageNumber > 0 && sourceKind !== 'disk_preview'
    ? getDb().prepare('SELECT text FROM document_pages WHERE case_id = ? AND doc_id = ? AND page_number = ?')
      .get(caseId, docId, pageNumber)?.text : undefined;
  const text = legacyDisk ? version.pages?.[pageNumber - 1]?.text
    : typeof registeredPage === 'string' ? registeredPage : undefined;
  // 旧候选上下文只含登记页和诉讼地位，仍先通过上面的源 PDF 校验。
  const matchesContext = (snapshot: ProfileSourceSnapshot) =>
    candidateBasis(snapshot, text, field, row.profile.ourPosition).context === basis?.context;
  const contextChanged = basis && !matchesContext(version) && !(version.ocr && matchesContext({ ...version, ocr: undefined }));
  if (basis && (version.sha !== basis.sha || contextChanged)) {
    return PARTY_FIELDS.has(field) ? '材料或我方诉讼地位已变更，请核对后重新提取当事人' : changed;
  }
  if (legacyDisk || (doc && sourceKind !== 'disk_preview' && pageNumber > 0)) {
    if (!text && (!basis || sourceKind === 'document_text')) return changed;
    if (text && quote && !normalizeQuoteText(text).includes(normalizeQuoteText(quote))) return changed;
    const needsValue = proveCurrentPage || (!basis && !quote &&
      (legacyDisk || sourceKind === 'document_text' || sourceKind === 'case_number_cluster'));
    if (text && needsValue) {
      const normalize = field === 'caseNumber' ? normalizeCaseNumber : normalizeCandidateValue;
      const value = normalize(candidate.value);
      if (!value || !normalize(text).includes(value)) return changed;
    }
  }
}

export function toProfileCandidateView(candidate: StoredProfileCandidate, cache: SourceCache = { files: new Map() }): StoredProfileCandidateView {
  const status: ProfileCandidateStatus = candidate.status === 'accepted'
    ? 'confirmed'
    : candidate.status === 'rejected'
      ? 'rejected'
      : 'pending';
  const issue = candidateSourceIssue(candidate, cache);
  const quoteVerified = !issue && candidate.confidence > 0 && candidate.quote.trim() !== '';
  // 历史抽取曾给纯文本分段统一标 physical_page，无法推回起止行。
  const locatorType = candidate.locatorType === 'physical_page' && /\.(txt|md|csv|json)$/i.test(candidate.source)
    ? 'line_range' : candidate.locatorType;
  const locatorLabel = locatorType === 'line_range' || locatorType === 'document_structure'
    ? sourceLabel({ ...candidate, locatorType })
    : locatorType === 'image' ? '图片' : locatorType === 'unknown' ? '定位待核' : undefined;
  return {
    id: candidate.id,
    field: candidate.field,
    value: candidate.value,
    status,
    confidence: candidate.confidence,
    quote: candidate.quote,
    quoteVerified,
    ...(issue ? { sourceChanged: true } : {}),
    page: candidate.pageNumber,
    source: candidate.source,
    reason: issue ? [issue, candidate.note].filter(Boolean).join('；') : candidate.note,
    updatedAt: candidate.decidedAt || candidate.createdAt,
    docId: candidate.docId,
    dedupeKey: candidate.dedupeKey,
    sourceKind: candidate.sourceKind,
    locatorType,
    locatorLabel,
    startLine: candidate.startLine,
    endLine: candidate.endLine,
    createdAt: candidate.createdAt,
    decidedAt: candidate.decidedAt,
    decidedBy: candidate.decidedBy,
    storedStatus: candidate.status
  };
}

export function recordManualProfileEdits(
  caseId: string,
  patch: Partial<CaseProfile>,
  options?: { decidedBy?: string }
): ProfileFieldManualEdits {
  const row = getCaseRow(caseId);
  if (!row) return {};
  const after: CaseProfile = { ...row.profile, ...patch, caseId };
  recordManualProfileEditsIfChanged(caseId, row.profile, after, options);
  return readProfileFieldManualEdits(caseId);
}

function buildAcceptProfilePatch(
  profile: CaseProfile,
  candidate: StoredProfileCandidate
): Partial<CaseProfile> {
  if (PARTY_FIELDS.has(candidate.field)) {
    const field = candidate.field as 'ourParties' | 'opponentParties' | 'thirdParties';
    const existing: PartyInfo[] = Array.isArray(profile[field]) ? profile[field] : [];
    // 候选一人一条。已有名单和手填账本的 values 才是多值，不能从姓名中的标点推断人数。
    const name = cleanText(candidate.value, MAX_PARTY_VALUE_CHARS);
    const key = normalizeCandidateValue(name);
    const next = !key || existing.some(party => normalizeCandidateValue(party?.name) === key)
      ? existing : [...existing, { name, aliases: [] }];
    return { [field]: next } as Partial<CaseProfile>;
  }
  return { [candidate.field]: candidate.value } as Partial<CaseProfile>;
}

export function acceptProfileCandidate(
  caseId: string,
  candidateIdValue: string,
  options?: { overwriteManual?: boolean; decidedBy?: string }
): AcceptProfileCandidateResult {
  const row = getCaseRow(caseId);
  if (!row) return { ok: false, reason: 'not_found', message: '案件不存在' };
  const candidate = getProfileCandidate(caseId, candidateIdValue);
  if (!candidate) return { ok: false, reason: 'not_found', message: '候选不存在或不属于该案件' };
  if (candidate.status === 'accepted') {
    return { ok: true, candidate, profile: row.profile, manualOverride: false };
  }
  if (candidate.status === 'rejected') {
    return { ok: false, reason: 'decision_conflict', message: '候选已被忽略，请先恢复再采纳', candidate };
  }
  const issue = candidateSourceIssue(candidate);
  if (issue) return { ok: false, reason: 'source_changed', message: issue, candidate };
  const manualEdits = readProfileFieldManualEdits(caseId);
  const hasManualEdit = Boolean(manualEdits[candidate.field]);
  if (hasManualEdit && options?.overwriteManual !== true) {
    return {
      ok: false,
      reason: 'manual_conflict',
      message: MANUAL_CONFLICT_MESSAGE,
      field: candidate.field,
      candidate
    };
  }
  const manualOverride = hasManualEdit && options?.overwriteManual === true;
  const decidedBy = options?.decidedBy?.trim() || 'workbench';
  return withDocumentTransaction(() => {
    const db = getDb();
    const decidedAt = new Date().toISOString();
    const result = db.prepare(
      `UPDATE case_profile_candidates SET status = 'accepted', decided_at = ?, decided_by = ? WHERE case_id = ? AND id = ? AND status = 'pending'`
    ).run(decidedAt, decidedBy, caseId, candidateIdValue);
    if (!result.changes) return { ok: false as const, reason: 'decision_conflict' as const, message: '候选已处理，请刷新后重试' };
    const patch = buildAcceptProfilePatch(row.profile, candidate);
    const updated = updateCaseProfile(caseId, patch);
    if (!updated) throw new Error('案件概况保存失败');
    const currentEdits = readProfileFieldManualEdits(caseId);
    const nextEdit: ProfileFieldManualEdit = PARTY_FIELDS.has(candidate.field)
      ? {
          value: updated[candidate.field as 'ourParties' | 'opponentParties' | 'thirdParties']
            .map((party) => party.name)
            .join('、'),
          values: updated[candidate.field as 'ourParties' | 'opponentParties' | 'thirdParties']
            .map((party) => party.name),
          source: 'candidate_accept',
          candidateId: candidateIdValue,
          decidedAt,
          decidedBy
        }
      : {
          value: String(updated[candidate.field as 'caseNumber' | 'court' | 'causeOfAction'] ?? ''),
          source: 'candidate_accept',
          candidateId: candidateIdValue,
          decidedAt,
          decidedBy
        };
    writeProfileFieldManualEdits(caseId, { ...currentEdits, [candidate.field]: nextEdit });
    const finalCandidate = getProfileCandidate(caseId, candidateIdValue) ?? {
      ...candidate,
      status: 'accepted' as StoredCandidateStatus,
      decidedAt,
      decidedBy
    };
    return {
      ok: true as const,
      candidate: finalCandidate,
      profile: updated,
      manualOverride
    };
  });
}

export function rejectProfileCandidate(
  caseId: string,
  candidateIdValue: string,
  options?: { decidedBy?: string }
): StoredProfileCandidate | null {
  const candidate = getProfileCandidate(caseId, candidateIdValue);
  if (!candidate) return null;
  if (candidate.status !== 'pending') return candidate;
  const decidedAt = new Date().toISOString();
  const decidedBy = options?.decidedBy?.trim() || 'workbench';
  getDb().prepare(
    `UPDATE case_profile_candidates SET status = 'rejected', decided_at = ?, decided_by = ? WHERE case_id = ? AND id = ? AND status = 'pending'`
  ).run(decidedAt, decidedBy, caseId, candidateIdValue);
  return getProfileCandidate(caseId, candidateIdValue);
}

export function reopenProfileCandidate(
  caseId: string,
  candidateIdValue: string
): StoredProfileCandidate | null {
  const candidate = getProfileCandidate(caseId, candidateIdValue);
  if (!candidate) return null;
  if (candidate.status !== 'rejected') return candidate;
  getDb().prepare(
    `UPDATE case_profile_candidates SET status = 'pending', decided_at = NULL, decided_by = NULL WHERE case_id = ? AND id = ? AND status = 'rejected'`
  ).run(caseId, candidateIdValue);
  return getProfileCandidate(caseId, candidateIdValue);
}

export function listRejectedCandidateValues(caseId: string): Array<{ field: string; value: string }> {
  const rows = getDb().prepare(
    `SELECT field, value FROM case_profile_candidates WHERE case_id = ? AND status = 'rejected' ORDER BY created_at ASC, id ASC`
  ).all(caseId) as Array<{ field: string; value: string }>;
  const seen = new Set<string>();
  const values: Array<{ field: string; value: string }> = [];
  for (const row of rows) {
    const key = `${row.field}|${normalizeCandidateValue(row.value)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    values.push({ field: String(row.field), value: String(row.value) });
  }
  return values;
}
