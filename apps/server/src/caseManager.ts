import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { isDeepStrictEqual } from 'node:util';
import chokidar, { type FSWatcher } from 'chokidar';
import {
  DEFAULT_COURT_FOLDER,
  getAllValidFolderPaths,
  INBOX_FOLDER_PATH,
  LITIGATION_TEMPLATES,
  prependCaseFolderTag,
  type CaseBusinessCategory,
  type CaseDocument,
  type CaseProfile,
  type CaseProfileWriteCondition,
  type LitigationTemplateKey,
  type PartyInfo,
  type PartyPosition
} from '@litigation/shared';
import { ensureStorageRoot, runtimeConfig } from './config.js';
import { readConfirmedAttorney } from './caseAttorney.js';
import { persistCheckedProfile } from './caseProfileWrite.js';
import { recordManualProfileEditsIfChanged } from './profileManualEdits.js';
import { directoryIdentity, verifyCaseDirectory } from './caseDirectoryGuard.js';
import { isClosedCaseName, syncCaseProfileToSummary } from './caseSummary.js';
import { applyBusinessCategoryRules } from './businessCategoryRules.js';
import { applyInheritedFolderStatus } from './caseFolderMarkers.js';
import {
  ensureCaseIdentityBinding,
  findCaseByPortableId,
  getPortableId
} from './caseIdentity.js';
import {
  ensureCaseIdentityMarker,
  findCaseIdentityConflictCopies,
  readCaseIdentityMarker
} from './caseIdentityMarker.js';
import {
  clearPortableExclusion,
  isPortableCaseId,
  isPortableExcluded,
  legacyProfilePath,
  mergePortableProfile,
  portableIdFromProfile,
  portableMetadataFileState,
  portableMetadataPath,
  readPortableCaseMetadata,
  writeLegacyCaseProfileFile,
  writePortableCaseMetadata
} from './casePortableMetadata.js';
import { isCaseUnderExcludedSyncRoot } from './excludedSyncRoots.js';
import { canonicalPathForGuard, isIgnoredSyncNoiseFile, listKnownNutstoreRootsForProtection } from './nutstoreGuard.js';
import {
  deleteCaseDismissal,
  deleteCaseRow,
  deleteDocumentRow,
  getCaseRow,
  getDb,
  getDocument,
  listCaseDismissals,
  listCases,
  listDocuments,
  saveCaseRow,
  saveDocumentPages,
  updateCaseRootPath,
  upsertDocument
} from './db.js';
import { prepareTeamLogsForCaseRemoval } from './modules/teamCollab/teamLogLifecycle.js';
import { extractNormalizedCaseNumbers, readCaseFolderNumbers } from './caseNumberIndex.js';

export const caseEvents = new EventEmitter();

/** 统一的可关闭句柄：fsevents 原生流或 chokidar 都适配此接口 */
interface CaseWatcherHandle {
  close: () => Promise<void> | void;
}

// macOS 原生递归目录事件流（每个案件根一条流，几乎不占 fd）。
// chokidar 在 fsevents 不可用时会对每个子目录各建一个 fs.watch，
// 几百个案件树会耗尽文件描述符并拖垮事件循环——这是 2026-11-28 EMFILE 事故的根因。
const nodeRequire = createRequire(import.meta.url);
type FseventsApi = {
  watch: (targetPath: string, handler: (filePath: string, flags: number, id: string) => void) => () => Promise<void>;
};
let fseventsApi: FseventsApi | null | undefined;
function loadFsevents(): FseventsApi | null {
  if (fseventsApi !== undefined) return fseventsApi;
  try {
    fseventsApi = nodeRequire('fsevents') as FseventsApi;
  } catch {
    fseventsApi = null;
  }
  return fseventsApi;
}

// kFSEventStreamEventFlag 变更类位：创建/删除/改名/内容修改/属主与扩展属性变化
const FSE_CHANGE_FLAGS = 0x100 | 0x200 | 0x400 | 0x800 | 0x1000 | 0x4000 | 0x8000;
const watchers = new Map<string, CaseWatcherHandle>();
let watcherFactoryForTests: ((caseId: string, rootPath: string) => CaseWatcherHandle) | null = null;

/** Test-only adapter used to exercise watcher failure compensation without real FS watchers. */
export function __setCaseWatcherFactoryForTests(factory?: (caseId: string, rootPath: string) => CaseWatcherHandle): void {
  watcherFactoryForTests = factory || null;
}

export function sanitizeSegment(input: string, fallback = '未命名'): string {
  const cleaned = input
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .trim()
    .slice(0, 110);
  if (!cleaned || cleaned === '.' || cleaned === '..') return fallback;
  return cleaned;
}

export function computeSha256(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export function ensureCaseFolders(rootPath: string, templateKey: LitigationTemplateKey): void {
  const tpl = LITIGATION_TEMPLATES[templateKey] || LITIGATION_TEMPLATES.civil_first;
  fs.mkdirSync(rootPath, { recursive: true });
  fs.mkdirSync(path.join(rootPath, '.litigation_index'), { recursive: true });
  for (const l1 of tpl.folders) {
    fs.mkdirSync(path.join(rootPath, l1.id), { recursive: true });
    for (const l2 of l1.children) {
      fs.mkdirSync(path.join(rootPath, l2.id), { recursive: true });
    }
  }
}

function assertExistingCaseRoot(rootPath: string): void {
  if (!fs.existsSync(rootPath) || !fs.statSync(rootPath).isDirectory()) {
    throw new Error(`案卷目录不存在或不可访问，拒绝写入案件资料：${rootPath}`);
  }
}

/** 新建案件时同时写旧 01_.../case_profile.json 与可跨机同步的 _案件元数据.json。 */
export function writeCaseProfileFile(rootPath: string, profile: CaseProfile): void {
  assertExistingCaseRoot(rootPath);
  writeLegacyCaseProfileFile(rootPath, profile);
  writePortableCaseMetadata(rootPath, profile);
}

/**
 * 更新案件资料时只写根目录可移植元数据；旧 case_profile.json 仅在原本存在时同步写，
 * 避免为扫描登记的案卷凭空创建 01_基础信息与代理手续 目录。
 */
export function persistCaseProfile(rootPath: string, profile: CaseProfile): void {
  assertExistingCaseRoot(rootPath);
  // 先写旧文件：旧文件不可写时（例如被替换成目录）不得先改新元数据，
  // 否则一次失败操作会在可移植文件里留下“已结案”的假状态。
  if (fs.existsSync(legacyProfilePath(rootPath))) {
    writeLegacyCaseProfileFile(rootPath, profile);
  }
  writePortableCaseMetadata(rootPath, profile);
}

export function casePathAliases(inputPath: string): string[] {
  const resolved = path.resolve(inputPath);
  const aliases = new Set<string>([resolved]);
  try { aliases.add(fs.realpathSync(resolved)); } catch { /* 不存在或不可读时仍保留 resolve 形式 */ }
  return [...aliases];
}

export function canonicalCasePath(inputPath: string): string {
  const aliases = casePathAliases(inputPath);
  return aliases[1] || aliases[0];
}

function pathsReferToSamePlace(left: string, right: string): boolean {
  const rightAliases = new Set(casePathAliases(right));
  return casePathAliases(left).some(alias => rightAliases.has(alias));
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, entry]) => entry !== undefined)
      .sort(([left], [right]) => left.localeCompare(right));
    return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${stableJson(entry)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

function createOperationConflict(message: string): never {
  throw Object.assign(new Error(message), { statusCode: 409 });
}

// 只在首次登记或明确指认时保存本机目录身份。重扫、预检和出件都不能刷新旧依据。
function recordDirectoryRegistration(caseId: string, directoryId: string): void {
  getDb().prepare(`INSERT INTO case_directory_registration(case_id, directory_id) VALUES (?, ?)
    ON CONFLICT(case_id) DO UPDATE SET directory_id=excluded.directory_id`).run(caseId, directoryId);
}

export function createNewCase(input: {
  caseName: string;
  caseNumber?: string;
  court?: string;
  causeOfAction?: string;
  stage?: string;
  attorney?: string;
  ourPosition?: PartyPosition;
  businessCategory?: CaseBusinessCategory;
  /** 案件文件夹的父目录（跟不同律师合作可放到不同坚果云同步文件夹）；缺省用 caseStorageRoot */
  parentDir?: string;
  ourParties?: PartyInfo[];
  opponentParties?: PartyInfo[];
  thirdParties?: PartyInfo[];
  templateKey?: LitigationTemplateKey;
  autoArchiveThreshold?: number;
  notes?: string;
  /** 客户端空白建案请求的稳定幂等键；绑定请求内容并持久化。 */
  operationId?: string;
}): { rootPath: string; profile: CaseProfile } {
  ensureStorageRoot();
  const operationId = input.operationId?.trim() || '';
  const { operationId: _ignoredOperation, ...requestContent } = input;
  const requestHash = computeSha256(Buffer.from(stableJson(requestContent), 'utf-8'));
  const db = getDb();
  db.exec(`CREATE TABLE IF NOT EXISTS case_create_operations (
    operation_id TEXT PRIMARY KEY,
    request_hash TEXT NOT NULL,
    case_id TEXT NOT NULL,
    root_path TEXT NOT NULL,
    created_at TEXT NOT NULL
  );`);

  if (operationId) {
    const existing = db.prepare('SELECT * FROM case_create_operations WHERE operation_id=?').get(operationId) as
      { request_hash: string; case_id: string; root_path: string } | undefined;
    if (existing) {
      if (existing.request_hash !== requestHash) createOperationConflict('该建案操作标识已用于不同请求，请重新核对');
      const row = getCaseRow(existing.case_id);
      if (!row) createOperationConflict('该建案请求对应的原案件已移出，不能静默另建案件');
      return { rootPath: row.rootPath, profile: row.profile };
    }
  }

  const caseId = `case_${crypto.randomUUID().slice(0, 8)}`;
  const templateKey = input.templateKey || 'civil_first';
  const resolvedCategory = applyBusinessCategoryRules(input.businessCategory || 'civil', [input.caseName, input.causeOfAction || '']);
  const taggedBase = prependCaseFolderTag(`${new Date().getFullYear()}_${input.caseName}`, resolvedCategory);
  const dirName = sanitizeSegment(taggedBase.name, caseId);
  let parentResolved = runtimeConfig.caseStorageRoot;
  if (input.parentDir?.trim()) {
    const resolved = path.resolve(input.parentDir.trim());
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
      throw new Error(`案件文件夹位置不存在或不可访问：${resolved}`);
    }
    parentResolved = resolved;
  }

  const profile: CaseProfile = {
    caseId,
    caseName: input.caseName.trim(),
    caseNumber: (input.caseNumber || '').trim(),
    court: (input.court || '').trim(),
    causeOfAction: (input.causeOfAction || '').trim(),
    stage: (input.stage || '一审').trim(),
    attorney: (input.attorney || '').trim(),
    workStatus: 'active',
    ourPosition: input.ourPosition || 'plaintiff',
    ourParties: input.ourParties?.length ? input.ourParties : [],
    opponentParties: input.opponentParties?.length ? input.opponentParties : [],
    thirdParties: input.thirdParties || [],
    templateKey,
    autoArchiveThreshold: input.autoArchiveThreshold ?? 0.85,
    notes: input.notes || '',
    businessCategory: resolvedCategory,
    updatedAt: new Date().toISOString()
  };

  let rootPath = '';
  let createdDirectory = false;
  let began = false;
  try {
    db.exec('BEGIN IMMEDIATE');
    began = true;
    // mkdir without recursive is an atomic reservation. existsSync + recursive mkdir
    // allowed two concurrent requests to select and populate the same directory.
    for (let attempt = 0; ; attempt += 1) {
      const suffix = attempt === 0 ? '' : `_${caseId.slice(-4)}${attempt > 1 ? `_${attempt}` : ''}`;
      rootPath = path.join(parentResolved, `${dirName}${suffix}`);
      try {
        fs.mkdirSync(rootPath);
        createdDirectory = true;
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
    }

    if (input.stage === '已结案' || isClosedCaseName(rootPath)) {
      profile.workStatus = 'pending_archive';
    }
    applyInheritedFolderStatus(profile, rootPath);
    ensureCaseFolders(rootPath, templateKey);
    writeCaseProfileFile(rootPath, profile);
    ensureCaseIdentityMarker(rootPath, { portableCaseId: caseId, initialCategory: resolvedCategory });
    syncCaseProfileToSummary(rootPath, profile);
    saveCaseRow(profile, rootPath, true);
    ensureCaseIdentityBinding(caseId, caseId);
    recordDirectoryRegistration(caseId, directoryIdentity(rootPath));
    if (operationId) {
      db.prepare(`INSERT INTO case_create_operations(operation_id,request_hash,case_id,root_path,created_at)
        VALUES (?,?,?,?,?)`).run(operationId, requestHash, caseId, rootPath, new Date().toISOString());
    }
    db.exec('COMMIT');
    began = false;
  } catch (error) {
    if (began) db.exec('ROLLBACK');
    if (createdDirectory && rootPath) fs.rmSync(rootPath, { recursive: true, force: true });
    throw error;
  }
  watchCaseDirectory(caseId, rootPath);
  return { rootPath, profile };
}

const profileLabels = {
  caseId: '案件身份', caseName: '案件名称', caseNumber: '案号', court: '办案机关', causeOfAction: '案由或罪名',
  stage: '阶段', ourPosition: '我方身份', businessCategory: '业务类别', attorney: '承办律师', closedDate: '结案日期',
  ourParties: '委托方', opponentParties: '对方当事人', thirdParties: '第三人', templateKey: '模板',
  autoArchiveThreshold: '归档阈值', notes: '备注',
  workStatus: '工作状态', workStatusManuallySet: '工作状态人工标记', archiveNo: '归档编号', archivedAt: '归档时间'
} satisfies Partial<Record<keyof CaseProfile, string>>;

function invalidCondition(): never {
  throw Object.assign(new Error('请重新核对案件资料和保存位置，写入条件不完整'), {
    statusCode: 400, code: 'INVALID_PROFILE_CONDITION'
  });
}

/** 逐字段比较，保留当事人顺序、别名和身份。另一个窗口已经完整写成同一值时允许重试。 */
export function assertCaseProfileExpected(
  current: CaseProfile, expected: Partial<CaseProfile>, patch: Partial<CaseProfile> = {}
): void {
  checkProfileValues(current, expected, patch);
}

function checkProfileValues(
  current: CaseProfile, expected: Partial<CaseProfile>, patch: Partial<CaseProfile>, secondary?: CaseProfile
) {
  if (!expected || typeof expected !== 'object' || Array.isArray(expected) ||
      Object.keys(patch).some(key => !Object.hasOwn(expected, key))) invalidCondition();
  const keys = Object.keys(expected) as (keyof typeof profileLabels)[];
  if (!keys.length || keys.some(key => !Object.hasOwn(profileLabels, key))) invalidCondition();
  const differs = (profile: CaseProfile, key: keyof typeof profileLabels) => {
    const actual = key === 'attorney' ? profile.attorney ?? '' : profile[key];
    return !isDeepStrictEqual(actual, expected[key]) &&
      !(Object.hasOwn(patch, key) && isDeepStrictEqual(actual, patch[key]));
  };
  const fields = keys.filter(key => differs(current, key) || (secondary && differs(secondary, key)));
  if (fields.length) {
    const help = secondary ? '请核对根目录元数据与旧档案，保留需要的修改并重新加载后再保存' : '请重新核对后再保存';
    throw Object.assign(new Error(`案件资料已变更（${fields.map(key => profileLabels[key]).join('、')}），${help}`), {
      statusCode: 409, code: 'CASE_PROFILE_CONFLICT', fields
    });
  }
}

// 只有双档均经身份核对时才有副本。旧档的独立变化也可能与本次依赖冲突，不能被根档遮住。
function legacyChanges(legacy: Partial<CaseProfile> | undefined, base: Partial<CaseProfile> | undefined) {
  if (!legacy) return;
  const changes = Object.entries(legacy).filter(([key, value]) =>
    (Object.hasOwn(profileLabels, key) || ['excluded', 'excludedAt'].includes(key))
    && key !== 'caseId' && !isDeepStrictEqual(value, base?.[key as keyof CaseProfile])
  );
  if (changes.length) return Object.fromEntries(changes) as Partial<CaseProfile>;
}

// getCaseRow 已混入根档，不能用它判断是哪份文件单独变了。这里只用本机镜像比对，绝不据此选主。
function localProfileSnapshot(caseId: string) {
  const row = getDb().prepare('SELECT profile_json FROM cases WHERE id=?').get(caseId);
  try {
    return JSON.parse(String(row?.profile_json)) as Partial<CaseProfile>;
  } catch {
    return undefined; // 无法证明旧档未变，保留其各字段。
  }
}

function checkPendingProfile(
  checked: ReturnType<typeof verifyCaseDirectory>, expected: Partial<CaseProfile>, patch: Partial<CaseProfile>
) {
  const { profile, secondary } = checked;
  const pending = secondary && legacyChanges(secondary, localProfileSnapshot(profile.caseId));
  checkProfileValues(profile, expected, patch, pending && mergePortableProfile(profile, pending));
  return pending;
}

/** 每次出件前传入刚核验的目录快照。只读比较主档与旧档独改，不假定会再写入草稿。 */
export function assertCheckedProfileExpected(
  checked: ReturnType<typeof verifyCaseDirectory>, expected: Partial<CaseProfile>
): void {
  checkPendingProfile(checked, expected, {});
}

/** 受控写入：先核目录身份，再以目录令牌与原字段值走 B 侧条件保存，避免绕过并发与换主保护。 */
export function updateCaseProfileGuarded(
  caseId: string, patch: Partial<CaseProfile>, expectedSnapshot?: Partial<CaseProfile>
): CaseProfile | null {
  const checked = verifyCaseDirectory(caseId);
  const expectedProfile = Object.fromEntries(
    Object.keys(patch).map((key) => [
      key,
      expectedSnapshot && Object.hasOwn(expectedSnapshot, key)
        ? expectedSnapshot[key as keyof CaseProfile]
        : checked.profile[key as keyof CaseProfile]
    ])
  ) as Partial<CaseProfile>;
  // 业务规则或母文件夹标记可能把请求值规范成有效值（例如已结案容器下重开回到待归档）；
  // 条件保存以实际将写入的有效值为准，仍严格绑定写入前的旧值与目录令牌。
  const planned = patchedProfile(checked.profile, patch, checked.rootPath);
  const effectivePatch = Object.fromEntries(
    Object.keys(patch).map((key) => [key, planned[key as keyof CaseProfile]])
  ) as Partial<CaseProfile>;
  return updateCaseProfile(caseId, effectivePatch, {
    expectedDirectory: checked.directoryToken,
    expectedProfile
  });
}

export function updateCaseProfile(
  caseId: string, patch: Partial<CaseProfile>, condition?: CaseProfileWriteCondition
): CaseProfile | null {
  if (condition === undefined) return writeCaseProfilePatch(caseId, patch);
  if (!condition || !condition.expectedDirectory ||
      ((condition.targetDir !== undefined || condition.expectedTarget !== undefined) &&
        (!condition.targetDir || !condition.expectedTarget))) invalidCondition();
  const db = getDb();
  const own = !db.isTransaction;
  db.exec(own ? 'BEGIN IMMEDIATE' : 'SAVEPOINT conditional_profile');
  let committed = false;
  const commit = () => {
    db.exec(own ? 'COMMIT' : 'RELEASE conditional_profile');
    committed = true;
  };
  try {
    const checked = verifyCaseDirectory(caseId, condition);
    const merged = checked.profile;
    const pending = checkPendingProfile(checked, condition.expectedProfile, patch);
    const verify = () => {
      const next = verifyCaseDirectory(caseId, condition);
      const changed = legacyChanges(next.secondary, checked.secondary);
      checkProfileValues(next.profile, condition.expectedProfile, patch,
        changed && mergePortableProfile(next.profile, changed));
      return next;
    };
    if (Object.keys(patch).every(key => isDeepStrictEqual(merged[key as keyof CaseProfile], patch[key as keyof CaseProfile]))) {
      commit();
      return merged;
    }
    const portableId = ensureCaseIdentityBinding(caseId);
    const updated = patchedProfile(merged, patch, checked.rootPath);
    // 仅将旧档独有且不在本次写入范围的值留在旧档。主档、摘要、手填记录和 SQLite 仍以合并值为准。
    const legacyOnly = Object.fromEntries(Object.entries(pending ?? {}).filter(([key]) => !Object.hasOwn(patch, key)));
    persistCheckedProfile(checked, { ...updated, caseId: portableId }, legacyOnly, verify, () => {
      saveCaseRow(updated, checked.rootPath, false);
      recordManualProfileEditsIfChanged(caseId, merged, updated);
    }, commit);
    return updated;
  } catch (error) {
    if (!committed && db.isTransaction) db.exec(own ? 'ROLLBACK' : 'ROLLBACK TO conditional_profile; RELEASE conditional_profile');
    throw error;
  }
}

function patchedProfile(merged: CaseProfile, patch: Partial<CaseProfile>, rootPath: string) {
  const updated: CaseProfile = {
    ...merged,
    ...patch,
    caseId: merged.caseId,
    updatedAt: new Date().toISOString()
  };
  updated.businessCategory = applyBusinessCategoryRules(
    updated.businessCategory || 'civil',
    [updated.caseName, path.basename(rootPath)]
  );
  applyInheritedFolderStatus(updated, rootPath);
  return updated;
}

function writeCaseProfilePatch(caseId: string, patch: Partial<CaseProfile>) {
  const existing = getCaseRow(caseId);
  if (!existing) return null;
  const disk = readPortableCaseMetadata(existing.rootPath);
  const merged = mergePortableProfile(existing.profile, disk?.profile);
  const portableId = ensureCaseIdentityBinding(caseId, portableIdFromProfile(disk?.profile));
  const updated = patchedProfile(merged, patch, existing.rootPath);
  persistCaseProfile(existing.rootPath, { ...updated, caseId: portableId });
  syncCaseProfileToSummary(existing.rootPath, updated);
  saveCaseRow(updated, existing.rootPath, false);
  return updated;
}

export function registerExistingCaseFolder(input: {
  rootPath: string;
  caseName: string;
  businessCategory: CaseBusinessCategory;
  caseNumber?: string;
  court?: string;
  parentProject?: string;
  notes?: string;
  stage?: string;
  /** 恢复排除清单时可复用旧 caseId；无磁盘元数据时才生效。 */
  preferredCaseId?: string;
  /** 手动勾选登记：优先级高于历史排除标记，清除标记后照常登记。 */
  manualOverride?: boolean;
}, options: { watch?: boolean; ensureIdentityMarker?: boolean } = {}): {
  existed: boolean;
  rootPath: string;
  profile: CaseProfile;
  overrodeExclusion?: boolean;
} {
  const normalizedRoot = path.resolve(input.rootPath);
  const rootStat = fs.statSync(normalizedRoot);
  if (!rootStat.isDirectory()) throw new Error(`目录不存在或不可访问：${input.rootPath}`);
  const directoryId = directoryIdentity(normalizedRoot);

  let overrodeExclusion = false;
  const pendingDismissal = input.manualOverride
    ? listCaseDismissals().find((item) => pathsReferToSamePlace(item.rootPath, normalizedRoot))
    : undefined;
  if (input.manualOverride) {
    if (isPortableExcluded(normalizedRoot)) {
      clearPortableExclusion(normalizedRoot);
      overrodeExclusion = true;
    }
    if (pendingDismissal) overrodeExclusion = true;
  } else if (isPortableExcluded(normalizedRoot)) {
    throw new Error('该文件夹已在案卷内标记为“并非案件项目”，已跳过登记；如要恢复，请用「添加案件 → 勾选文件夹直接登记」手动覆盖，或先移除该标记');
  }

  const disk = readPortableCaseMetadata(normalizedRoot);
  const diskPortableId = portableIdFromProfile(disk?.profile);
  const markerResult = readCaseIdentityMarker(normalizedRoot);
  const markerPortableId = markerResult.state === 'ok' ? markerResult.marker.portableCaseId : null;
  if (markerPortableId && diskPortableId && markerPortableId !== diskPortableId) {
    throw Object.assign(
      new Error(`_案件标识.md（${markerPortableId}）与 _案件元数据.json（${diskPortableId}）的案件身份不一致，已阻止登记，请先人工核对`),
      { statusCode: 409, code: 'IDENTITY_MISMATCH' }
    );
  }
  const effectivePortableId = markerPortableId || diskPortableId;

  // 1) 先按可移植身份找：换挂载路径或改分类重命名后仍能认回同一案卷。
  if (effectivePortableId) {
    const bound = findCaseByPortableId(effectivePortableId);
    if (bound) {
      let rootPath = bound.rootPath;
      if (!pathsReferToSamePlace(rootPath, normalizedRoot)) {
        updateCaseRootPath(bound.caseId, normalizedRoot);
        rootPath = normalizedRoot;
        resetCaseWatcher(bound.caseId, normalizedRoot);
      } else if (options.watch !== false) {
        watchCaseDirectory(bound.caseId, rootPath);
      }
      const profile = mergePortableProfile(bound.profile, disk?.profile);
      profile.caseId = bound.caseId;
      profile.businessCategory = applyBusinessCategoryRules(
        profile.businessCategory || input.businessCategory,
        [profile.caseName, path.basename(normalizedRoot)]
      );
      const inheritedStatus = applyInheritedFolderStatus(profile, rootPath);
      if (overrodeExclusion) {
        profile.excluded = false;
        profile.excludedAt = undefined;
      }
      if (pendingDismissal) deleteCaseDismissal(pendingDismissal.id);
      if (disk?.profile || overrodeExclusion || inheritedStatus.changed) saveCaseRow(profile, rootPath, false);
      if (input.manualOverride) recordDirectoryRegistration(bound.caseId, directoryId);
      return { existed: true, rootPath, profile, overrodeExclusion };
    }
  }

  // 2) 再按同机路径/软链别名查重（兼容没有元数据的存量案卷）。
  const existingSummary = listCases().find((c) => pathsReferToSamePlace(c.rootPath, normalizedRoot));
  if (existingSummary) {
    const existingRow = getCaseRow(existingSummary.id);
    if (existingRow) {
      const db = getDb();
      db.exec('SAVEPOINT reg_case_existing');
      let profile: CaseProfile;
      try {
        ensureCaseIdentityBinding(existingSummary.id, effectivePortableId);
        profile = mergePortableProfile(existingRow.profile, disk?.profile);
        profile.caseId = existingSummary.id;
        profile.businessCategory = applyBusinessCategoryRules(
          profile.businessCategory || input.businessCategory,
          [profile.caseName, path.basename(normalizedRoot)]
        );
        const inheritedStatus = applyInheritedFolderStatus(profile, existingRow.rootPath);
        if (overrodeExclusion) {
          profile.excluded = false;
          profile.excludedAt = undefined;
        }
        if (pendingDismissal) deleteCaseDismissal(pendingDismissal.id);
        if (disk?.profile || overrodeExclusion || inheritedStatus.changed) saveCaseRow(profile, existingRow.rootPath, false);
        if (input.manualOverride) recordDirectoryRegistration(existingSummary.id, directoryId);
        db.exec('RELEASE SAVEPOINT reg_case_existing');
      } catch (err) {
        db.exec('ROLLBACK TO SAVEPOINT reg_case_existing');
        db.exec('RELEASE SAVEPOINT reg_case_existing');
        throw err;
      }
      if (options.watch !== false) watchCaseDirectory(existingSummary.id, existingRow.rootPath);
      return { existed: true, rootPath: existingRow.rootPath, profile, overrodeExclusion };
    }
  }

  // 3) 新登记：优先采用磁盘身份；恢复排除时可复用 preferredCaseId。
  const preferred = effectivePortableId
    || (isPortableCaseId(input.preferredCaseId) && !getCaseRow(input.preferredCaseId) ? input.preferredCaseId : null);
  const caseId = preferred || `case_${crypto.randomUUID().slice(0, 8)}`;
  const stageByCategory: Record<CaseBusinessCategory, string> = {
    civil: '诉讼/仲裁',
    criminal: '刑事程序',
    retainer: '常年法律顾问',
    non_litigation: '专项非诉服务',
    bankruptcy: '破产管理/清算'
  };
  const noteParts = [
    input.parentProject ? `所属上级目录：${input.parentProject}` : '',
    input.notes?.trim() || ''
  ].filter(Boolean);

  const defaults: CaseProfile = {
    caseId,
    caseName: input.caseName.trim() || path.basename(normalizedRoot),
    caseNumber: (input.caseNumber || '').trim(),
    court: (input.court || '').trim(),
    causeOfAction: '',
    stage: input.stage?.trim() || stageByCategory[input.businessCategory],
    ourPosition: 'plaintiff',
    businessCategory: input.businessCategory,
    attorney: readConfirmedAttorney(normalizedRoot),
    workStatus: input.stage === '已结案' ? 'pending_archive' : 'active',
    ourParties: [],
    opponentParties: [],
    thirdParties: [],
    templateKey: 'civil_first',
    autoArchiveThreshold: 0.85,
    notes: noteParts.join(' | '),
    updatedAt: new Date().toISOString()
  };
  const profile = mergePortableProfile(defaults, disk?.profile);
  profile.caseId = caseId;
  profile.businessCategory = applyBusinessCategoryRules(
    profile.businessCategory || input.businessCategory,
    [profile.caseName, path.basename(normalizedRoot)]
  );
  const inheritedStatus = applyInheritedFolderStatus(profile, normalizedRoot);
  if (overrodeExclusion) {
    profile.excluded = false;
    profile.excludedAt = undefined;
  }

  const db = getDb();
  db.exec('SAVEPOINT reg_case_new');
  try {
    if (pendingDismissal) deleteCaseDismissal(pendingDismissal.id);
    saveCaseRow(profile, normalizedRoot, true);
    ensureCaseIdentityBinding(caseId, effectivePortableId || caseId);
    recordDirectoryRegistration(caseId, directoryId);
    db.exec('RELEASE SAVEPOINT reg_case_new');
  } catch (err) {
    db.exec('ROLLBACK TO SAVEPOINT reg_case_new');
    db.exec('RELEASE SAVEPOINT reg_case_new');
    throw err;
  }
  // 新案卷没有元数据时写一份，另一台电脑扫描时才能复用同一身份；
  // 已有但损坏的文件不在这里覆盖，交给导出/重建报告处理。
  const metadataExists = fs.existsSync(portableMetadataPath(normalizedRoot));
  if (!metadataExists || (disk && (!diskPortableId || inheritedStatus.changed))) {
    try { writePortableCaseMetadata(normalizedRoot, { ...profile, caseId: getPortableId(caseId) || caseId }); }
    catch (error) {
      console.warn(`[case] 案卷元数据写入失败（登记已成功）：${normalizedRoot} ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (options.ensureIdentityMarker) {
    ensureCaseIdentityMarker(normalizedRoot, {
      portableCaseId: getPortableId(caseId) || caseId,
      initialCategory: profile.businessCategory
    });
  }
  if (options.watch !== false) watchCaseDirectory(caseId, normalizedRoot);
  return { existed: false, rootPath: normalizedRoot, profile, overrodeExclusion };
}

export function resolveSafeCasePath(rootPath: string, relPath: string): string {
  const resolved = path.resolve(rootPath, relPath);
  const normalizedRoot = path.resolve(rootPath);
  if (!resolved.startsWith(normalizedRoot + path.sep) && resolved !== normalizedRoot) {
    throw new Error('Illegal path traversal detected');
  }
  let segmentPath = normalizedRoot;
  const segments = path.relative(normalizedRoot, resolved).split(path.sep).filter(Boolean);
  for (const segment of ['', ...segments]) {
    segmentPath = path.join(segmentPath, segment);
    const stat = fs.lstatSync(segmentPath, { throwIfNoEntry: false });
    if (!stat) break;
    if (stat.isSymbolicLink()) throw new Error(`案件路径包含符号链接：${relPath}`);
  }
  return resolved;
}

export function assertValidTargetFolder(caseId: string, targetFolderPath: string): void {
  const caseRow = getCaseRow(caseId);
  if (!caseRow) throw new Error(`Case ${caseId} not found`);
  const valid = new Set(getAllValidFolderPaths(caseRow.profile.templateKey).map((f) => f.path));
  if (!targetFolderPath || path.isAbsolute(targetFolderPath) || targetFolderPath.split(/[\\/]/).includes('..')) {
    throw new Error(`目标目录不是本案内的安全目录：${targetFolderPath}`);
  }
  const targetAbs = resolveSafeCasePath(caseRow.rootPath, targetFolderPath);
  const stat = fs.lstatSync(targetAbs, { throwIfNoEntry: false });
  // 模板目录与默认「法院文件」允许在确认归档时创建；其余目录必须真实存在。
  if (!stat && (valid.has(targetFolderPath) || targetFolderPath === DEFAULT_COURT_FOLDER)) return;
  if (!stat?.isDirectory() || stat.isSymbolicLink()) {
    throw new Error(`目标目录不是本案内已存在的普通文件夹：${targetFolderPath}`);
  }
}

export function getUniqueFilePath(
  dirAbsPath: string,
  desiredFileName: string,
  reservedNames?: ReadonlySet<string>
): { absPath: string; fileName: string } {
  const rawExt = path.extname(desiredFileName);
  const ext = rawExt.replace(/[<>:"/\\|?*\x00-\x1F\s]/g, '');
  const base = sanitizeSegment(path.basename(desiredFileName, rawExt), '材料');
  let candidate = `${base}${ext}`;
  let abs = path.join(dirAbsPath, candidate);
  let counter = 2;
  while (reservedNames?.has(candidate) || fs.lstatSync(abs, { throwIfNoEntry: false })) {
    candidate = `${base}_${counter}${ext}`;
    abs = path.join(dirAbsPath, candidate);
    counter += 1;
  }
  return { absPath: abs, fileName: candidate };
}

export function moveOrRenameDocument(
  docId: string,
  targetFolderPath: string,
  newFileName?: string,
  metaPatch?: Partial<CaseDocument>
): CaseDocument {
  const doc = getDocument(docId);
  if (!doc) throw new Error(`Document ${docId} not found`);
  const caseRow = getCaseRow(doc.caseId);
  if (!caseRow) throw new Error(`Case ${doc.caseId} not found`);
  assertValidTargetFolder(doc.caseId, targetFolderPath);

  const targetDirAbs = resolveSafeCasePath(caseRow.rootPath, targetFolderPath);
  fs.mkdirSync(targetDirAbs, { recursive: true });
  const oldAbs = resolveSafeCasePath(caseRow.rootPath, doc.relPath);
  if (!fs.existsSync(oldAbs) || !fs.statSync(oldAbs).isFile()) {
    throw Object.assign(new Error(`源文件不存在或不可读取，未改动登记：${doc.relPath}`), { statusCode: 409 });
  }
  let desiredName = newFileName ? sanitizeSegment(newFileName, doc.fileName) : doc.fileName;
  if (doc.ext && !desiredName.toLowerCase().endsWith(doc.ext.toLowerCase())) {
    desiredName = `${desiredName}${doc.ext}`;
  }

  let finalAbs = path.join(targetDirAbs, desiredName);
  let finalName = desiredName;
  if (path.resolve(finalAbs) !== path.resolve(oldAbs)) {
    const unique = getUniqueFilePath(targetDirAbs, desiredName);
    finalAbs = unique.absPath;
    finalName = unique.fileName;
    if (fs.existsSync(oldAbs)) fs.renameSync(oldAbs, finalAbs);
  }

  const newRelPath = path.posix.join(targetFolderPath.replace(/\\/g, '/'), finalName);
  const updated: CaseDocument = {
    ...doc,
    ...metaPatch,
    folderPath: targetFolderPath,
    fileName: finalName,
    relPath: newRelPath,
    isArchived: targetFolderPath !== INBOX_FOLDER_PATH,
    needsReview: metaPatch?.needsReview ?? (targetFolderPath === INBOX_FOLDER_PATH),
    updatedAt: new Date().toISOString()
  };
  upsertDocument(updated);
  caseEvents.emit('case_update', { caseId: doc.caseId, type: 'doc_moved', docId: doc.id });
  return updated;
}

export function deleteDocument(docId: string): void {
  const doc = getDocument(docId);
  if (!doc) return;
  const caseRow = getCaseRow(doc.caseId);
  if (!caseRow) throw new Error(`Case ${doc.caseId} not found`);
  const abs = resolveSafeCasePath(caseRow.rootPath, doc.relPath);
  if (fs.existsSync(abs)) {
    const trashDir = resolveSafeCasePath(caseRow.rootPath, '.litigation_index/trash');
    fs.mkdirSync(trashDir, { recursive: true });
    const unique = getUniqueFilePath(trashDir, `${doc.id}_${doc.fileName}`);
    fs.renameSync(abs, unique.absPath);
  }
  deleteDocumentRow(docId);
  caseEvents.emit('case_update', { caseId: doc.caseId, type: 'doc_deleted', docId });
}

function handleCaseFileChange(caseId: string, rootPath: string, changedAbsPath: string): void {
  const rel = path.relative(rootPath, changedAbsPath).split(path.sep).join('/');
  const docs = listDocuments(caseId);
  const matched = docs.find((d) => d.relPath === rel);
  if (matched) {
    caseEvents.emit('case_update', {
      caseId,
      type: 'file_modified_externally',
      docId: matched.id,
      fileName: matched.fileName
    });
  }
}

export const MAX_ACTIVE_CASE_WATCHERS = 24;

export function getActiveWatcherCount(): number {
  return watchers.size;
}

export function watchCaseDirectory(caseId: string, rootPath: string): void {
  const existing = watchers.get(caseId);
  if (existing) {
    // 刷新 LRU 活跃顺序
    watchers.delete(caseId);
    watchers.set(caseId, existing);
    return;
  }
  if (!fs.existsSync(rootPath)) return;

  // 超出活跃上限时回收最久未用的目录监听，避免大量案件打开过多 FD 触发 macOS spawn EBADF / EMFILE
  while (watchers.size >= MAX_ACTIVE_CASE_WATCHERS) {
    const oldestKey = watchers.keys().next().value;
    if (!oldestKey) break;
    const oldest = watchers.get(oldestKey);
    watchers.delete(oldestKey);
    if (oldest) {
      Promise.resolve(oldest.close()).catch(() => {});
    }
  }

  if (watcherFactoryForTests) {
    watchers.set(caseId, watcherFactoryForTests(caseId, rootPath));
    return;
  }

  // 优先走 macOS 原生 fsevents：一条流递归覆盖整个案件目录，几乎不占 fd
  const fse = process.platform === 'darwin' ? loadFsevents() : null;
  if (fse) {
    let stopped = false;
    let stopStream: (() => Promise<void>) | null = null;
    try {
      stopStream = fse.watch(rootPath, (changedAbsPath, flags) => {
        if (stopped || !(flags & FSE_CHANGE_FLAGS)) return;
        handleCaseFileChange(caseId, rootPath, changedAbsPath);
      });
    } catch (err) {
      console.warn(`[watch] 案件 ${caseId} fsevents 监听失败（不影响其他功能）：${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    watchers.set(caseId, {
      close: async () => {
        stopped = true;
        await stopStream?.();
      }
    });
    return;
  }

  // 非 darwin 或 fsevents 不可用的降级路径：chokidar 逐目录 fs.watch，
  // 案件量大时会占用大量 fd，错误已被捕获，不会拖垮服务
  const watcher = chokidar.watch(rootPath, {
    ignored: /(^|[\/\\])(\.|node_modules)/,
    ignoreInitial: true,
    awaitWriteFinish: { stabilityThreshold: 600, pollInterval: 150 }
  });

  watcher.on('error', (err) => {
    watchers.delete(caseId);
    console.warn(`[watch] 案件 ${caseId} 目录监听失败（不影响其他功能）：${err instanceof Error ? err.message : String(err)}`);
  });

  watcher.on('change', (changedAbsPath) => {
    handleCaseFileChange(caseId, rootPath, changedAbsPath);
  });

  watchers.set(caseId, watcher);
}

/** 路径重定位后重建监听：关闭捕获旧路径的 watcher，再按新路径挂载。 */
export function resetCaseWatcher(caseId: string, rootPath: string): void {
  const active = watchers.get(caseId);
  if (active) {
    watchers.delete(caseId);
    Promise.resolve(active.close()).catch(() => {});
  }
  watchCaseDirectory(caseId, rootPath);
}

export async function refreshCaseWatcher(caseId: string, rootPath: string): Promise<void> {
  await closeCaseWatcher(caseId);
  watchCaseDirectory(caseId, rootPath);
}

export async function closeCaseWatcher(caseId: string): Promise<void> {
  const watcher = watchers.get(caseId);
  if (!watcher) return;
  watchers.delete(caseId);
  await watcher.close();
}

export async function closeAllCaseWatchers(): Promise<void> {
  const active = Array.from(watchers.values());
  watchers.clear();
  await Promise.all(active.map((watcher) => watcher.close()));
}

function execLocalCommand(bin: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout: 10000 }, (err, _stdout, stderr) => {
      if (err) {
        const detail = String(stderr || err.message || '执行失败').trim();
        reject(new Error(detail));
        return;
      }
      resolve();
    });
  });
}

export async function openFileInLocalApp(absPath: string, revealInFolder = false): Promise<void> {
  const target = path.resolve(absPath);
  if (!fs.existsSync(target)) {
    throw new Error(`文件夹或文件不存在（若在外置硬盘请先确认已挂载）：${target}`);
  }
  const isDir = fs.statSync(target).isDirectory();
  const platform = process.platform;

  if (platform === 'darwin') {
    const attempts: Array<[string, string[]]> = revealInFolder
      ? [
          ['/usr/bin/open', ['-R', target]],
          [
            '/usr/bin/osascript',
            [
              '-e',
              'on run argv',
              '-e',
              'tell application "Finder"',
              '-e',
              'reveal (POSIX file (item 1 of argv))',
              '-e',
              'activate',
              '-e',
              'end tell',
              '-e',
              'end run',
              '--',
              target
            ]
          ]
        ]
      : isDir
        ? [
            ['/usr/bin/open', ['-a', 'Finder', target]],
            ['/usr/bin/open', [target]],
            [
              '/usr/bin/osascript',
              [
                '-e',
                'on run argv',
                '-e',
                'tell application "Finder"',
                '-e',
                'open (POSIX file (item 1 of argv))',
                '-e',
                'activate',
                '-e',
                'end tell',
                '-e',
                'end run',
                '--',
                target
              ]
            ]
          ]
        : [['/usr/bin/open', [target]]];

    let lastError = '未知错误';
    for (const [bin, args] of attempts) {
      try {
        await execLocalCommand(bin, args);
        return;
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
      }
    }
    throw new Error(`无法在访达中打开目录（${lastError}），路径：${target}`);
  }

  if (platform === 'win32') {
    const args = revealInFolder ? ['/select,', target] : ['', target];
    await execLocalCommand(revealInFolder ? 'explorer' : 'cmd', revealInFolder ? args : ['/c', 'start', ...args]);
    return;
  }

  await execLocalCommand('xdg-open', [revealInFolder ? path.dirname(target) : target]);
}

export function createDemoConstructionCase(): { rootPath: string; profile: CaseProfile } {
  const created = createNewCase({
    caseName: '华兴建工诉铭远置业施工合同纠纷（示例）',
    caseNumber: '（2026）沪0104民初1284号',
    court: '上海市徐汇区人民法院',
    causeOfAction: '建设工程施工合同纠纷',
    stage: '一审',
    ourPosition: 'plaintiff',
    templateKey: 'construction',
    ourParties: [{ name: '上海华兴建设工程有限公司', aliases: ['华兴建工', '华兴公司', '张经理'], roleLabel: '原告' }],
    opponentParties: [{ name: '铭远置业发展有限公司', aliases: ['铭远置业', '铭远项目部', '李总'], roleLabel: '被告' }],
    notes: '诉请拖欠工程款 485 万元及逾期付款违约金'
  });

  const sampleDocs: Array<{
    folder: string;
    fileName: string;
    docType: string;
    partyRole: CaseDocument['partyRole'];
    docDate: string;
    summary: string;
    visualNotes: string;
    needsReview?: boolean;
    pages: Array<{ pageNumber: number; text: string }>;
  }> = [
    {
      folder: '02_我方提交材料/01_诉状与核心文书',
      fileName: '20260115_民事起诉状_华兴建工.txt',
      docType: '民事起诉状',
      partyRole: 'ours',
      docDate: '20260115',
      summary: '诉请被告支付拖欠幕墙工程款 485 万元及逾期违约金',
      visualNotes: '原生电子文书',
      pages: [
        {
          pageNumber: 1,
          text: '民事起诉状\n原告：上海华兴建设工程有限公司\n被告：铭远置业发展有限公司\n诉讼请求：\n1. 判令被告立即向原告支付拖欠工程款人民币 4,850,000 元；\n2. 判令被告支付逾期付款违约金（按同期 LPR 1.5 倍计算至实际清偿之日止）。'
        },
        {
          pageNumber: 2,
          text: '事实与理由：\n2024年3月18日，原、被告签订《铭远商业广场幕墙施工合同》，暂定总价 1,800 万元。2025年8月20日案涉工程通过五方竣工验收。2025年10月12日双方签署《工程结算确认单》，审定结算总价 1,865 万元，已付 1,380 万元，尚欠 485 万元至今未付。'
        }
      ]
    },
    {
      folder: '02_我方提交材料/02_我方证据材料',
      fileName: '20240318_证据1_幕墙施工合同_双方盖章.txt',
      docType: '建设工程施工合同',
      partyRole: 'ours',
      docDate: '20240318',
      summary: '约定工程总价 1800 万、28天默示结算及逾期日万分之五违约金',
      visualNotes: '双方公章+骑缝章完整',
      pages: [
        {
          pageNumber: 1,
          text: '建设工程施工合同\n发包人（甲方）：铭远置业发展有限公司\n承包人（乙方）：上海华兴建设工程有限公司\n工程名称：铭远商业广场外立面幕墙工程\n合同暂定总价：人民币 18,000,000 元。'
        },
        {
          pageNumber: 2,
          text: '第十二条 竣工结算与违约责任\n12.2 发包人应在收到承包人提交的完整竣工结算文件后 28 天内完成审核；逾期未提出书面异议的，视为认可结算文件。\n12.4 发包人逾期支付工程款的，每逾期一日应按应付未付款项的万分之五向承包人支付违约金，且承包人享有建设工程价款优先受偿权。'
        }
      ]
    },
    {
      folder: '03_对方提交材料/01_对方诉状与答辩意见',
      fileName: '20260205_民事答辩状_铭远置业.txt',
      docType: '民事答辩状',
      partyRole: 'opponent',
      docDate: '20260205',
      summary: '被告否认65万增项称工程部技术章无授权，并主张抵扣工期及渗水违约金',
      visualNotes: '被告公章',
      pages: [
        {
          pageNumber: 1,
          text: '民事答辩状\n答辩人：铭远置业发展有限公司\n一、答辩人对《工程结算确认单》中 65 万元签证增项不予认可，该确认单仅加盖工程部技术专用章，未经公司授权。\n二、原告工期延误 42 天且裙楼幕墙渗水，应抵扣违约金 120 万元及质保金 55.95 万元。'
        }
      ]
    },
    {
      folder: '04_法院程序文件/01_立案与传票通知',
      fileName: '20260122_开庭传票与举证通知书_徐汇法院.txt',
      docType: '开庭传票与举证通知书',
      partyRole: 'court',
      docDate: '20260122',
      summary: '定于2026年3月10日第三法庭开庭，举证期限15日',
      visualNotes: '法院电子签章',
      pages: [
        {
          pageNumber: 1,
          text: '上海市徐汇区人民法院 传票\n案号：（2026）沪0104民初1284号\n开庭时间：2026年3月10日 09:30，第三法庭。\n举证通知书：举证期限自收到本通知之日起 15 日内届满。'
        }
      ]
    },
    {
      folder: INBOX_FOLDER_PATH,
      fileName: '20251011_微信聊天记录_备注李总确认1865万.txt',
      docType: '微信聊天记录',
      partyRole: 'unknown',
      docDate: '20251011',
      summary: '备注“铭远-李总”确认1865万结算总价并让工程部先盖项目章',
      visualNotes: '需核实微信号实名主体（待复核归档）',
      needsReview: true,
      pages: [
        {
          pageNumber: 1,
          text: '[2025-10-11 16:22] 备注“铭远-李总”：结算单我看了，总价1865万没问题，明天让工程部先盖项目章签回，公章走完集团OA补盖。\n[2025-10-11 16:25] 我方张经理：好的李总，那我们明天安排人送去签收。'
        }
      ]
    }
  ];

  const now = new Date().toISOString();
  for (const s of sampleDocs) {
    const absDir = resolveSafeCasePath(created.rootPath, s.folder);
    fs.mkdirSync(absDir, { recursive: true });
    const fullText = s.pages.map((p) => `--- 第 ${p.pageNumber} 页 ---\n${p.text}`).join('\n\n');
    const buf = Buffer.from(fullText, 'utf-8');
    const absFile = path.join(absDir, s.fileName);
    fs.writeFileSync(absFile, buf);
    const docId = `doc_${crypto.randomUUID().slice(0, 8)}`;
    const doc: CaseDocument = {
      id: docId,
      caseId: created.profile.caseId,
      folderPath: s.folder,
      fileName: s.fileName,
      originalFileName: s.fileName,
      relPath: path.posix.join(s.folder, s.fileName),
      ext: '.txt',
      mimeType: 'text/plain',
      sizeBytes: buf.length,
      sha256: computeSha256(buf),
      pageCount: s.pages.length,
      parseStatus: 'ready',
      parseMethod: 'plain_text',
      docType: s.docType,
      partyRole: s.partyRole,
      docDate: s.docDate,
      summary: s.summary,
      visualNotes: s.visualNotes,
      confidence: s.needsReview ? 0.68 : 0.96,
      archiveReason: s.needsReview ? '微信备注未体现公司实名认证页，暂存待确认收件箱' : '示例案卷已按标准目录预置归档',
      isArchived: !s.needsReview,
      needsReview: Boolean(s.needsReview),
      createdAt: now,
      updatedAt: now
    };
    upsertDocument(doc);
    saveDocumentPages(created.profile.caseId, docId, s.pages);
  }

  return created;
}

/** 核对结果分类：只报告，不删除、不改名、不重建空案。 */
export type CaseReconcileStatus =
  | 'ok'
  | 'moved'
  | 'parent_unavailable'
  | 'no_permission'
  | 'multiple_candidates'
  | 'needs_manual_locate';

export interface CaseReconcileCandidate {
  path: string;
  portableId?: string;
  reason: string;
}

export interface CaseReconcileItem {
  caseId: string;
  name: string;
  rootPath: string;
  portableId?: string;
  mappingVersion: number;
  status: CaseReconcileStatus;
  reason: string;
  candidates: CaseReconcileCandidate[];
  /** 失联时保留的最后可用登记数据，供界面只读展示。 */
  lastKnown: { fileCount: number; updatedAt: string };
}

export interface CaseReconcileResult {
  checkedCount: number;
  /** 兼容旧字段：核对不再删除任何登记，恒为空。 */
  removed: Array<{ id: string; name: string; rootPath: string }>;
  /** 兼容旧字段：位置不可用但保留登记的案件。 */
  preservedWithoutPath: Array<{ id: string; name: string; rootPath: string; portableId: string }>;
  unmountedSkipped: number;
  items: CaseReconcileItem[];
  checkedAt: string;
}

const RECONCILE_SCAN_MAX_DEPTH = 2;
const RECONCILE_SCAN_MAX_DIRS = 200;

function mountRootFor(resolved: string): string {
  const volumeMatch = resolved.match(/^\/Volumes\/([^/]+)(?:\/|$)/);
  if (volumeMatch) return `/Volumes/${volumeMatch[1]}`;
  const driveMatch = resolved.match(/^([A-Za-z]):[\\/]/);
  return driveMatch ? `${driveMatch[1]}:\\` : '';
}

/** 在上级目录内有界查找带指定可移植标识的案卷根；只读，不写任何文件。 */
function findPortableCandidates(parentDir: string, portableId: string): CaseReconcileCandidate[] {
  const found: CaseReconcileCandidate[] = [];
  const visited = new Set<string>();
  const queue: Array<{ dir: string; depth: number }> = [{ dir: parentDir, depth: 0 }];
  let scanned = 0;
  while (queue.length && scanned < RECONCILE_SCAN_MAX_DIRS) {
    const current = queue.shift()!;
    let real: string;
    try {
      real = fs.realpathSync(current.dir);
    } catch {
      continue;
    }
    if (visited.has(real)) continue;
    visited.add(real);
    scanned += 1;

    const marker = readCaseIdentityMarker(real);
    const markerId = marker.state === 'ok' ? marker.marker.portableCaseId : null;
    let diskId: string | null = null;
    try {
      diskId = portableIdFromProfile(readPortableCaseMetadata(real)?.profile);
    } catch {
      diskId = null;
    }
    if (markerId === portableId || diskId === portableId) {
      found.push({ path: real, portableId, reason: '目录内的案件标识与本机绑定一致' });
      continue;
    }
    if (current.depth >= RECONCILE_SCAN_MAX_DEPTH) continue;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(real, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.') || entry.name === 'node_modules') continue;
      queue.push({ dir: path.join(real, entry.name), depth: current.depth + 1 });
    }
  }
  return found;
}

function rootsOverlap(first: string, second: string): boolean {
  const norm = (value: string) => canonicalPathForGuard(value);
  const a = norm(first);
  const b = norm(second);
  const fold = (value: string) => process.platform === 'darwin' || process.platform === 'win32' ? value.toLowerCase() : value;
  const left = fold(a);
  const right = fold(b);
  return left === right || left.startsWith(`${right}${path.sep}`) || right.startsWith(`${left}${path.sep}`);
}

/** 检查现有目录的身份证据：标识文件非法/冲突、或目录标识与登记不一致时不得判为正常。 */
function describeDirectoryIdentityIssue(
  caseId: string,
  rootPath: string,
  caseNumber: string,
  expectedPortableId?: string
): string | null {
  const marker = readCaseIdentityMarker(rootPath);
  if (marker.state === 'invalid') return `目录内案件标识文件无法读取（${marker.error}），请人工核对`;
  const metaState = portableMetadataFileState(rootPath);
  if (metaState === 'invalid') return '目录内案件元数据 _案件元数据.json 无法读取，请人工核对';
  if (findCaseIdentityConflictCopies(rootPath).length > 0) {
    return '目录内存在案件标识冲突副本，请人工核对后再继续';
  }
  const markerId = marker.state === 'ok' ? marker.marker.portableCaseId : null;
  let diskId: string | null = null;
  try {
    diskId = portableIdFromProfile(readPortableCaseMetadata(rootPath)?.profile);
  } catch {
    diskId = null;
  }
  if (markerId && diskId && markerId !== diskId) {
    return '目录内案件标识文件与案件元数据身份冲突，请人工核对';
  }
  const locatedId = markerId || diskId;
  if (expectedPortableId && locatedId && locatedId !== expectedPortableId) {
    return `目录内案件身份（${locatedId}）与本案登记（${expectedPortableId}）不一致，可能已被其他案件占用`;
  }
  if (expectedPortableId && !locatedId) {
    try {
      const names = fs.readdirSync(rootPath).filter((name) => !isIgnoredSyncNoiseFile(name));
      if (names.length === 0) {
        return '已绑定案件的原登记目录当前为空，且找不到本案标识；可能已被替换，请人工定位原目录';
      }
    } catch {
      return '登记目录不可读，请人工核对';
    }
  }
  return null;
}

/**
 * 检查案卷目录：只读核对，逐案给出状态、原因与候选。
 * 任何情况下都不删除登记、不改名、不重建空案；未绑定可移植标识的旧案同样保留。
 */
export async function reconcileCaseFolders(): Promise<CaseReconcileResult> {
  const all = listCases();
  const items: CaseReconcileItem[] = [];
  const preservedWithoutPath: Array<{ id: string; name: string; rootPath: string; portableId: string }> = [];
  let unmountedSkipped = 0;

  for (const item of all) {
    const resolved = path.resolve(item.rootPath);
    const lastKnown = { fileCount: item.fileCount, updatedAt: item.updatedAt };
    const portableId = getPortableId(item.id) || undefined;
    const mappingRow = getDb()
      .prepare('SELECT COALESCE(mapping_version, 1) AS mapping_version FROM cases WHERE id = ?')
      .get(item.id) as { mapping_version: number } | undefined;
    const mappingVersion = mappingRow ? Number(mappingRow.mapping_version) : 1;
    const base = { caseId: item.id, name: item.name, rootPath: item.rootPath, portableId, mappingVersion, lastKnown };

    const mountRoot = mountRootFor(resolved);
    if (mountRoot) {
      try {
        if (!fs.statSync(mountRoot).isDirectory()) {
          unmountedSkipped += 1;
          items.push({ ...base, status: 'parent_unavailable', reason: '外置卷未挂载，保留最后可用数据', candidates: [] });
          continue;
        }
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === 'ENOENT') {
          unmountedSkipped += 1;
          items.push({ ...base, status: 'parent_unavailable', reason: '外置卷未挂载，保留最后可用数据', candidates: [] });
          continue;
        }
        items.push({
          ...base,
          status: 'no_permission',
          reason: `外置卷不可访问（${code || '未知错误'}），保留最后可用数据`,
          candidates: []
        });
        continue;
      }
    }

    let rootStat: fs.Stats | null = null;
    try {
      // 先用 statSync 读取目标（保留既有 IO/权限降级语义），再单独识别目录本身是否软链。
      rootStat = fs.statSync(resolved);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT') {
        items.push({
          ...base,
          status: 'no_permission',
          reason: `目录权限或 IO 异常（${code || '未知错误'}），保留最后可用数据`,
          candidates: []
        });
        continue;
      }
    }
    if (rootStat) {
      const overlapping = all.filter((other) => other.id !== item.id && rootsOverlap(resolved, other.rootPath));
      let isSymlink = false;
      try { isSymlink = fs.lstatSync(resolved).isSymbolicLink(); } catch { isSymlink = false; }
      if (isSymlink) {
        items.push({ ...base, status: 'needs_manual_locate', reason: '登记路径是符号链接，需人工核对真实目录后再继续', candidates: [] });
      } else if (!rootStat.isDirectory()) {
        items.push({ ...base, status: 'needs_manual_locate', reason: '登记路径不是目录，请人工定位', candidates: [] });
      } else if (overlapping.length > 0) {
        items.push({
          ...base,
          status: 'needs_manual_locate',
          reason: `本机登记中存在一址多案或目录嵌套（与「${overlapping.map((other) => other.name).join('」「')}」重叠），请人工核对`,
          candidates: []
        });
      } else {
        // 目录存在也必须校验身份：可能原案目录已移走，而被别的案件/其他目录占用。
        const identityIssue = describeDirectoryIdentityIssue(item.id, resolved, item.caseNumber || '', portableId);
        if (identityIssue) {
          items.push({ ...base, status: 'needs_manual_locate', reason: identityIssue, candidates: [] });
        } else {
          items.push({ ...base, status: 'ok', reason: '目录正常', candidates: [] });
        }
      }
      continue;
    }

    // 案件目录本身 ENOENT：先看上级目录是否还在，区分「整根失联」与「单个目录找不到」。
    const parent = path.dirname(resolved);
    let parentOk = false;
    try {
      parentOk = fs.statSync(parent).isDirectory();
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      items.push({
        ...base,
        status: code === 'EACCES' || code === 'EPERM' ? 'no_permission' : 'parent_unavailable',
        reason:
          code === 'EACCES' || code === 'EPERM'
            ? '上级目录无权限，保留最后可用数据'
            : '案件父目录或整体同步根不可用，保留最后可用数据',
        candidates: []
      });
      continue;
    }
    if (!parentOk) {
      items.push({ ...base, status: 'parent_unavailable', reason: '案件父目录或整体同步根不可用，保留最后可用数据', candidates: [] });
      continue;
    }

    if (portableId) preservedWithoutPath.push({ id: item.id, name: item.name, rootPath: item.rootPath, portableId });
    const candidates = portableId ? findPortableCandidates(parent, portableId) : [];
    if (candidates.length === 1) {
      items.push({ ...base, status: 'moved', reason: '在上级目录找到同一案件标识的新位置，可重新定位', candidates });
    } else if (candidates.length > 1) {
      items.push({ ...base, status: 'multiple_candidates', reason: '找到多个同标识候选，需人工选择', candidates });
    } else {
      items.push({
        ...base,
        status: 'needs_manual_locate',
        reason: portableId
          ? '上级目录内找不到该案件标识，请人工定位新目录'
          : '未绑定可移植标识的旧案，需本人指认新目录',
        candidates: []
      });
    }
  }

  return {
    checkedCount: all.length,
    removed: [],
    preservedWithoutPath,
    unmountedSkipped,
    items,
    checkedAt: new Date().toISOString()
  };
}

export interface RelocateCaseFolderInput {
  newPath: string;
  /** 期望的映射版本；与本机不一致即停止。 */
  expectedKeyVersion?: number;
  /** 预览时所见原路径；提交时若已变化即停止，防止旧窗口覆盖新位置。 */
  expectedRootPath?: string;
  /** 无标识或标识无法核对时，必须由本人明确指认。 */
  acknowledgeManual?: boolean;
  reason?: string;
}

export interface RelocateCaseFolderResult {
  ok: true;
  caseId: string;
  previousRootPath: string;
  rootPath: string;
  portableId?: string;
  caseNumberMatched: boolean;
  materialMatched?: boolean;
  /** 重定位后原样保留的关联数量，用于证明本机 ID 与引用未变。 */
  preserved: { documents: number; deadlines: number; logs: number; chatMessages: number; tasks: number };
  watcherReset: boolean;
}

/**
 * 重新定位案卷目录：先核对可移植标识（无标识时比对案号并要求本人指认），
 * 再更新本机路径。保留原本机 caseId、日志、待办、对话与文档引用，成功后才切换监听。
 * 标识冲突、一址多案、候选多义、映射版本变化一律停止。
 */
export async function relocateCaseFolder(
  caseId: string,
  input: RelocateCaseFolderInput
): Promise<RelocateCaseFolderResult> {
  if (typeof input.expectedKeyVersion !== 'number' || !Number.isFinite(input.expectedKeyVersion)) {
    throw Object.assign(new Error('重新定位必须携带所见映射版本'), { statusCode: 409, code: 'MAPPING_VERSION_REQUIRED' });
  }
  const row = getCaseRow(caseId);
  if (!row) throw Object.assign(new Error('案件不存在'), { statusCode: 404 });
  if (input.expectedRootPath !== undefined && path.resolve(input.expectedRootPath) !== path.resolve(row.rootPath)) {
    throw Object.assign(new Error('案件目录已在其他窗口被修改，请重新核对后再定位'), {
      statusCode: 409,
      code: 'MAPPING_VERSION_CHANGED'
    });
  }
  const target = path.resolve(input.newPath);
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(target);
  } catch {
    throw Object.assign(new Error(`新目录不存在或不可访问：${input.newPath}`), { statusCode: 400 });
  }
  if (stat.isSymbolicLink()) {
    throw Object.assign(new Error('新路径是符号链接，已停止重定位；请直接选择真实目录'), {
      statusCode: 409,
      code: 'SYMLINK_NOT_ALLOWED'
    });
  }
  if (!stat.isDirectory()) throw Object.assign(new Error('新路径不是目录'), { statusCode: 400 });
  const real = fs.realpathSync.native(target).normalize('NFC');
  const directoryId = directoryIdentity(real);
  const currentReal = (() => {
    try { return fs.realpathSync.native(row.rootPath).normalize('NFC'); } catch { return path.resolve(row.rootPath).normalize('NFC'); }
  })();
  if (real === currentReal) {
    throw Object.assign(new Error('新目录与当前登记目录相同，无需重定位'), { statusCode: 400, code: 'SAME_ROOT_PATH' });
  }
  if (isCaseUnderExcludedSyncRoot(real)) {
    throw Object.assign(new Error('新目录位于已排除或受保护的同步根内，已停止重定位'), {
      statusCode: 409,
      code: 'EXCLUDED_SYNC_ROOT'
    });
  }
  const realFold = (process.platform === 'darwin' || process.platform === 'win32') ? real.toLowerCase() : real;
  for (const protectedRoot of listKnownNutstoreRootsForProtection()) {
    const rootFold = (process.platform === 'darwin' || process.platform === 'win32') ? protectedRoot.toLowerCase() : protectedRoot;
    if (realFold === rootFold) {
      throw Object.assign(new Error('不能把案件直接定位到受保护的坚果云顶层同步根本身，请选择其中的具体案件目录'), {
        statusCode: 409,
        code: 'PROTECTED_SYNC_ROOT'
      });
    }
  }

  // 一址多案：新目录不能已经是别的案件，也不能包含别的案件根（统一按真实路径比较）。
  for (const other of listCases()) {
    if (other.id === caseId) continue;
    if (rootsOverlap(real, other.rootPath)) {
      throw Object.assign(
        new Error(`新目录与已登记案件「${other.name}」重叠（一址多案），已停止重定位`),
        { statusCode: 409, code: 'MULTIPLE_CASES_AT_PATH' }
      );
    }
  }

  const portableId = getPortableId(caseId);
  const marker = readCaseIdentityMarker(real);
  const markerId = marker.state === 'ok' ? marker.marker.portableCaseId : null;
  let diskId: string | null = null;
  try {
    diskId = portableIdFromProfile(readPortableCaseMetadata(real)?.profile);
  } catch {
    diskId = null;
  }
  if (markerId && diskId && markerId !== diskId) {
    throw Object.assign(
      new Error('新目录的案件标识文件与案件元数据身份冲突，已停止重定位'),
      { statusCode: 409, code: 'IDENTITY_MISMATCH' }
    );
  }
  const effectiveId = markerId || diskId;
  if (portableId && effectiveId && effectiveId !== portableId) {
    throw Object.assign(
      new Error(`新目录的案件标识（${effectiveId}）与本机绑定（${portableId}）不一致，已停止重定位`),
      { statusCode: 409, code: 'IDENTITY_MISMATCH' }
    );
  }
  if (marker.state === 'invalid') {
    throw Object.assign(
      new Error(`新目录的案件标识文件无法读取（${marker.error}），已停止重定位`),
      { statusCode: 409, code: 'IDENTITY_MARKER_INVALID' }
    );
  }

  // 无标识旧案：比对案号及已有材料指纹；无有效证据时必须本人明确指认。
  let caseNumberMatched = false;
  const caseNumber = row.profile.caseNumber?.trim();
  if (caseNumber) {
    try {
      const numbers = await readCaseFolderNumbers(real);
      caseNumberMatched = extractNormalizedCaseNumbers(caseNumber).some((value) => numbers.has(value));
    } catch {
      caseNumberMatched = false;
    }
  }
  let materialMatched = false;
  const existingDocs = listDocuments(caseId);
  if (!caseNumberMatched && existingDocs.length > 0) {
    const wanted = new Set(existingDocs.map((doc) => doc.sha256).filter(Boolean));
    const found = new Set<string>();
    // 全局扫描预算与单文件大小上限，避免大目录/超大文件拖死重定位。
    let remainingBudget = 600;
    const MAX_HASH_BYTES = 30 * 1024 * 1024;
    const visit = (dir: string, depth: number): void => {
      if (found.size >= 1 || depth > 4 || remainingBudget <= 0) return;
      let entries: fs.Dirent[];
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const entry of entries) {
        if (found.size >= 1 || remainingBudget <= 0) break;
        if (isIgnoredSyncNoiseFile(entry.name) || entry.isSymbolicLink()) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          visit(full, depth + 1);
        } else if (entry.isFile()) {
          remainingBudget -= 1;
          try {
            const fileStat = fs.statSync(full);
            if (!fileStat.isFile() || fileStat.size > MAX_HASH_BYTES) continue;
            const digest = computeSha256(fs.readFileSync(full));
            if (wanted.has(digest)) { found.add(digest); break; }
          } catch { /* ignore unreadable files */ }
        }
      }
    };
    visit(real, 0);
    materialMatched = found.size > 0;
  }
  const hasIdentity = Boolean(effectiveId);
  const identityMatched = Boolean(portableId && effectiveId && effectiveId === portableId);
  const needsManualAck = !hasIdentity || (!identityMatched && (
    (Boolean(caseNumber) && !caseNumberMatched && existingDocs.length > 0 && !materialMatched)
    || (!caseNumber && existingDocs.length > 0 && !materialMatched)
  ));
  if (needsManualAck && input.acknowledgeManual !== true) {
    throw Object.assign(
      new Error(
        !hasIdentity
          ? '无法用案件标识核对新目录，需本人明确指认后才能重定位'
          : '新目录内未找到与本案匹配的案号或已有材料指纹，需本人明确指认后才能重定位'
      ),
      { statusCode: 409, code: 'MANUAL_ACK_REQUIRED' }
    );
  }

  const db = getDb();
  const count = (sql: string): number => Number((db.prepare(sql).get(caseId) as { n: number } | undefined)?.n || 0);
  const preserved = {
    documents: count('SELECT COUNT(*) AS n FROM documents WHERE case_id = ?'),
    deadlines: count('SELECT COUNT(*) AS n FROM deadlines WHERE case_id = ?'),
    logs: count('SELECT COUNT(*) AS n FROM case_logs WHERE case_id = ?'),
    chatMessages: count('SELECT COUNT(*) AS n FROM chat_messages WHERE case_id = ?'),
    tasks: count('SELECT COUNT(*) AS n FROM task_runs WHERE case_id = ?')
  };

  const previousRootPath = row.rootPath;
  db.exec('BEGIN IMMEDIATE');
  try {
    // 条件更新：映射版本独立递增，且事务内复核路径未被其他窗口改动。
    const current = db.prepare('SELECT root_path, COALESCE(mapping_version, 1) AS mapping_version FROM cases WHERE id = ?')
      .get(caseId) as { root_path: string; mapping_version: number } | undefined;
    if (!current) throw Object.assign(new Error('案件不存在'), { statusCode: 404 });
    const currentMappingVersion = Number(current.mapping_version || 1);
    if (input.expectedKeyVersion !== currentMappingVersion) {
      throw Object.assign(
        new Error(`案件映射版本已变化（期望 ${input.expectedKeyVersion}，当前 ${currentMappingVersion}），请重新核对`),
        { statusCode: 409, code: 'MAPPING_VERSION_CHANGED' }
      );
    }
    const changed = db.prepare(
      'UPDATE cases SET root_path = ?, mapping_version = COALESCE(mapping_version, 1) + 1, updated_at = ? WHERE id = ? AND root_path = ? AND COALESCE(mapping_version, 1) = ?'
    ).run(real, new Date().toISOString(), caseId, previousRootPath, currentMappingVersion);
    if (!changed.changes) {
      throw Object.assign(new Error('案件路径已被其他窗口修改，请重新核对'), { statusCode: 409, code: 'MAPPING_VERSION_CHANGED' });
    }
    if (!portableId && effectiveId) ensureCaseIdentityBinding(caseId, effectiveId);
    recordDirectoryRegistration(caseId, directoryId);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  try {
    const { closeCaseRuntime } = await import('./dshBridge.js');
    await closeCaseRuntime(caseId, '案件目录已重新定位，办案引擎将按新目录重建');
  } catch {
    // 运行时关闭失败不撤销已提交的重定位；监听仍按新目录重建。
  }
  resetCaseWatcher(caseId, real);

  return {
    ok: true,
    caseId,
    previousRootPath,
    rootPath: real,
    portableId: portableId || effectiveId || undefined,
    caseNumberMatched,
    materialMatched,
    preserved,
    watcherReset: true
  };
}
