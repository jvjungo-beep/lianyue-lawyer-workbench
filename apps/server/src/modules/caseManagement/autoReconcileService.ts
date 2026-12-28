import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  AutoReconcileChange,
  AutoReconcilePendingItem,
  AutoReconcileStatus,
  CaseBusinessCategory,
  CaseProfile,
  CaseWorkStatus
} from '@litigation/shared';
import { isUnarchivedFolderPath, isUnmountedMacVolume, runtimeConfig } from '../../config.js';
import { getCaseRow, getDb, saveCaseRow, syncCaseDirectoryRegistrationFromPath } from '../../db.js';
import { applyBusinessCategoryRules } from '../../businessCategoryRules.js';
import { getPortableId } from '../../caseIdentity.js';
import {
  hasExplicitActiveCaseMarker,
  hasExplicitClosedCaseMarker,
  hasExplicitUnacceptedCaseMarker,
  isFormallyArchivedProfile,
  STAGE_BY_CATEGORY
} from '../../caseFolderMarkers.js';
import { caseEvents, persistCaseProfile, resetCaseWatcher } from '../../caseManager.js';
import { readCaseIdentityMarker } from '../../caseIdentityMarker.js';
import {
  legacyProfilePath,
  portableIdFromProfile,
  portableMetadataPath,
  readPortableCaseMetadata
} from '../../casePortableMetadata.js';
import { isCaseUnderExcludedSyncRoot, isScanRootExcluded } from '../../excludedSyncRoots.js';
import { discoverNutstoreSyncRoots } from '../../nutstoreRoots.js';
import { getIncrementalScanStatus, markIncrementalCandidatesRegistered } from '../../incrementalCaseScanner.js';
import { isIgnoredSyncNoiseFile } from '../../nutstoreGuard.js';
import { triggerLedgerRefresh } from '../../workflowService.js';

// 默认每 60 分钟自动梳理一次；用户可在设置页或首页「更多工具」随时手动扫描。
const DEFAULT_INTERVAL_MS = 60 * 60 * 1000;
const MIN_INTERVAL_MS = 3_000;
const MAX_SCAN_DEPTH = 6;
const MAX_FILE_SCAN_BUDGET = 120;

const SKIP_DIR_NAMES = new Set([
  'node_modules',
  '__pycache__',
  '.git',
  '.svn',
  '.hg',
  '.DS_Store',
  '.litigation_index',
  '.dsh-runtime',
  '.intake_staging',
  'dist',
  'build',
  '$RECYCLE.BIN',
  'System Volume Information'
]);

const TAG_CHARS = '民事|行政|刑事|常法|法顾|非诉|专项|破产';
const OWN_CATEGORY_TAG_RE = new RegExp(`【(${TAG_CHARS})】`, 'gu');
const ANY_TAG_RE = /【[^】]+】/gu;
const CATEGORY_BY_TAG: Record<string, CaseBusinessCategory> = {
  '【民事】': 'civil',
  '【行政】': 'civil',
  '【刑事】': 'criminal',
  '【常法】': 'retainer',
  '【法顾】': 'retainer',
  '【非诉】': 'non_litigation',
  '【专项】': 'non_litigation',
  '【破产】': 'bankruptcy'
};

interface CaseRow {
  id: string;
  name: string;
  business_category: CaseBusinessCategory | null;
  stage: string;
  root_path: string;
  profile_json: string | null;
  mapping_version?: number | null;
}

interface DirRecord {
  abs: string;
  root: string;
  entries: string[];
}

interface DirectoryIndex {
  records: DirRecord[];
  canonical: Map<string, string[]>;
  baseExact: Map<string, string[]>;
  baseNorm: Map<string, string[]>;
  identity: Map<string, string[]>;
  pathIdentities: Map<string, string[]>;
  identityConflicts: Map<string, string>;
  incompleteReasons: string[];
}

interface AutoReconcileRunResult {
  scanned: number;
  relocated: number;
  reclassified: number;
  pending: number;
  changes: AutoReconcileChange[];
  pendingReview: AutoReconcilePendingItem[];
}

const status: AutoReconcileStatus = {
  enabled: true,
  running: false,
  intervalMs: DEFAULT_INTERVAL_MS,
  lastRunAt: null,
  lastChangedAt: null,
  lastRunChangeCount: 0,
  lastError: null,
  recentChanges: [],
  pendingReview: []
};

let timer: NodeJS.Timeout | null = null;
let stopped = false;
let activeRun: Promise<AutoReconcileRunResult> | null = null;

function configuredIntervalMs(): number {
  const raw = Number(process.env.CASE_AUTO_RECONCILE_INTERVAL_MS);
  if (!Number.isFinite(raw) || raw <= 0) return DEFAULT_INTERVAL_MS;
  return Math.max(MIN_INTERVAL_MS, Math.floor(raw));
}

function stripTags(value: string): string {
  return value.normalize('NFC').replace(ANY_TAG_RE, '').trim();
}

function canonicalSegments(absPath: string, root: string): string {
  const rel = path.relative(root, absPath);
  if (!rel || rel === '.' || rel.startsWith('..') || path.isAbsolute(rel)) return '';
  const segments: string[] = [];
  for (const segment of rel.split(path.sep)) {
    const normalized = segment.normalize('NFC');
    const stripped = stripTags(normalized);
    if (!stripped) {
      // 仅将明确的「已结案 / 未收案」归类容器从路径匹配中折叠，避免把普通子目录误配。
      if (normalized === '【已结案】' || normalized === '【未收案】') continue;
      segments.push(`##${normalized}`);
      continue;
    }
    segments.push(stripped);
  }
  return segments.join('/');
}

export function parseAutoCategoryTag(folderName: string): {
  category?: CaseBusinessCategory;
  tags: string[];
  conflict: boolean;
} {
  const normalized = folderName.normalize('NFC');
  const tags = Array.from(new Set(Array.from(normalized.matchAll(OWN_CATEGORY_TAG_RE)).map((match) => match[0])));
  const categories = Array.from(new Set(tags.map((tag) => CATEGORY_BY_TAG[tag]).filter(Boolean)));
  if (categories.length > 1) return { tags, conflict: true };
  return {
    tags,
    conflict: false,
    ...(categories.length === 1 ? { category: categories[0] } : {})
  };
}

export function deriveFolderNamingClassification(
  profile: Pick<CaseProfile, 'caseName' | 'businessCategory' | 'stage' | 'workStatus' | 'workStatusManuallySet' | 'archiveNo' | 'archivedAt'>,
  rootPath: string
): {
  category?: CaseBusinessCategory;
  stage?: string;
  workStatus?: CaseWorkStatus;
  warnings: string[];
} {
  const warnings: string[] = [];
  const own = parseAutoCategoryTag(path.basename(rootPath));
  let category: CaseBusinessCategory | undefined;
  if (own.conflict) {
    warnings.push(`文件夹名同时包含多个分类标记（${own.tags.join('、')}），未自动改分类`);
  } else if (own.category) {
    category = applyBusinessCategoryRules(own.category, [profile.caseName, path.basename(rootPath)]);
  }
  const closed = hasExplicitClosedCaseMarker(rootPath);
  const hasUnaccepted = hasExplicitUnacceptedCaseMarker(rootPath);
  const hasActive = hasExplicitActiveCaseMarker(rootPath);
  const formallyArchived = isFormallyArchivedProfile(profile);
  let stage: string | undefined;
  let workStatus: CaseWorkStatus | undefined;
  if (closed) {
    // 母文件夹标记优先于人工状态：已结案容器下的所有子文件夹都是结案待归档。
    stage = '已结案';
    workStatus = formallyArchived ? undefined : 'pending_archive';
  } else if (hasUnaccepted) {
    // 未收案母文件夹下的所有子文件夹都应准备立案，不能被人工状态或旧元数据留作在办。
    if (profile.stage === '已结案') {
      stage = STAGE_BY_CATEGORY[category || profile.businessCategory || 'civil'] || '诉讼/仲裁';
    }
    workStatus = formallyArchived ? undefined : 'preparing';
  } else if (profile.stage === '已结案') {
    stage = STAGE_BY_CATEGORY[category || profile.businessCategory || 'civil'] || '诉讼/仲裁';
    workStatus = profile.workStatusManuallySet || formallyArchived ? undefined : 'active';
  } else if (!profile.workStatusManuallySet && !formallyArchived) {
    if (hasActive) workStatus = 'active';
    else if (profile.workStatus === 'pending_archive' || profile.workStatus === 'preparing') workStatus = 'active';
  }
  return {
    ...(category ? { category } : {}),
    ...(stage ? { stage } : {}),
    ...(workStatus ? { workStatus } : {}),
    warnings
  };
}

function applyClassification(profile: CaseProfile, rootPath: string): { changed: boolean; warnings: string[] } {
  const next = deriveFolderNamingClassification(profile, rootPath);
  const formallyArchived = isFormallyArchivedProfile(profile);
  let changed = false;
  if (next.category && profile.businessCategory !== next.category) {
    profile.businessCategory = next.category;
    changed = true;
  }
  if (next.stage && profile.stage !== next.stage) {
    profile.stage = next.stage;
    changed = true;
  }
  if (next.workStatus && !formallyArchived && profile.workStatus !== next.workStatus) {
    profile.workStatus = next.workStatus;
    changed = true;
  }
  // 已结案/未收案母文件夹决定的状态不是人工状态；清掉旧人工标记，
  // 以便案卷移出母文件夹后能按新目录自动恢复在办。正式归档不受目录标记降级。
  if ((hasExplicitClosedCaseMarker(rootPath) || hasExplicitUnacceptedCaseMarker(rootPath)) && profile.workStatusManuallySet && !formallyArchived) {
    profile.workStatusManuallySet = false;
    changed = true;
  }
  return { changed, warnings: next.warnings };
}

function rawCaseRows(): CaseRow[] {
  return getDb()
    .prepare('SELECT id, name, business_category, stage, root_path, profile_json, COALESCE(mapping_version, 1) AS mapping_version FROM cases ORDER BY id')
    .all() as unknown as CaseRow[];
}

function isRowExcluded(row: CaseRow): boolean {
  if (!row.profile_json) return false;
  try {
    const parsed = JSON.parse(row.profile_json) as { excluded?: unknown };
    return parsed.excluded === true;
  } catch {
    return false;
  }
}

function deriveKnownRoot(targetPath: string): string | null {
  const normalized = path.resolve(targetPath);
  for (const pattern of [/^(\/Volumes\/[^/]+\/Nuts\/[^/]+)/, /^(\/Volumes\/[^/]+\/Nutstore Files\/[^/]+)/]) {
    const match = normalized.match(pattern);
    if (match) return match[1];
  }
  const homeNutstore = path.join(os.homedir(), 'Nutstore Files');
  if (normalized.startsWith(homeNutstore + path.sep)) {
    const first = path.relative(homeNutstore, normalized).split(path.sep)[0];
    if (first) return path.join(homeNutstore, first);
  }
  return null;
}

function resolveSearchRoots(oldPaths: string[], explicitRoots?: string[]): { roots: string[]; incompleteReasons: string[] } {
  const roots = new Set<string>();
  const incompleteReasons: string[] = [];
  const add = (raw: string | undefined, label: string) => {
    if (!raw) return;
    const resolved = path.resolve(raw);
    if (isScanRootExcluded(resolved)) return;
    try {
      const stat = fs.statSync(resolved);
      if (!stat.isDirectory()) {
        incompleteReasons.push(`${label}不是目录：${resolved}`);
        return;
      }
      roots.add(resolved);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code || '';
      incompleteReasons.push(code === 'EACCES' || code === 'EPERM'
        ? `${label}无权限读取：${resolved}`
        : `${label}不可用（${code || (error instanceof Error ? error.message : String(error))}）：${resolved}`);
    }
  };
  if (explicitRoots?.length) {
    for (const root of explicitRoots) add(root, '指定扫描目录');
  } else {
    try {
      for (const root of getIncrementalScanStatus().config.roots) add(root, '扫描配置目录');
    } catch {
      incompleteReasons.push('扫描配置目录不可读');
    }
    try {
      for (const entry of discoverNutstoreSyncRoots({ storageRoot: runtimeConfig.caseStorageRoot }).roots) {
        if (entry.available) add(entry.path, '同步目录');
      }
    } catch {
      incompleteReasons.push('同步目录探测不可用');
    }
    add(runtimeConfig.caseStorageRoot, '案卷根目录');
  }
  for (const oldPath of oldPaths) {
    const known = deriveKnownRoot(oldPath);
    if (known) add(known, '原案卷所在同步根');
  }
  return { roots: Array.from(roots), incompleteReasons: Array.from(new Set(incompleteReasons)) };
}

function collectDirectoryIndex(roots: string[]): DirectoryIndex {
  const records: DirRecord[] = [];
  const incompleteReasons: string[] = [];
  const visited = new Set<string>();
  const queue = roots.map((root) => ({ dir: root, depth: 0, root }));
  while (queue.length > 0) {
    const current = queue.shift()!;
    if (current.depth > MAX_SCAN_DEPTH) continue;
    let real: string;
    try {
      real = fs.realpathSync(current.dir);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code || '';
      incompleteReasons.push(code === 'EACCES' || code === 'EPERM'
        ? `无权限读取目录：${current.dir}`
        : `目录不可读取（${code || (error instanceof Error ? error.message : String(error))}）：${current.dir}`);
      continue;
    }
    if (visited.has(real)) continue;
    visited.add(real);
    if (isUnarchivedFolderPath(real) || isCaseUnderExcludedSyncRoot(real)) continue;
    const displayDir = path.resolve(current.dir);
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(real, { withFileTypes: true });
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code || '';
      incompleteReasons.push(code === 'EACCES' || code === 'EPERM'
        ? `无权限读取目录：${displayDir}`
        : `目录不可读取（${code || (error instanceof Error ? error.message : String(error))}）：${displayDir}`);
      continue;
    }
    if (current.depth > 0) {
      records.push({ abs: displayDir, root: current.root, entries: entries.map((entry) => entry.name.normalize('NFC')) });
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      if (entry.name.startsWith('.') || SKIP_DIR_NAMES.has(entry.name) || entry.name.endsWith('.app') || isIgnoredSyncNoiseFile(entry.name)) continue;
      queue.push({ dir: path.join(displayDir, entry.name), depth: current.depth + 1, root: current.root });
    }
  }

  const canonical = new Map<string, string[]>();
  const baseExact = new Map<string, string[]>();
  const baseNorm = new Map<string, string[]>();
  const identity = new Map<string, string[]>();
  const pathIdentities = new Map<string, string[]>();
  const identityConflicts = new Map<string, string>();
  const push = (map: Map<string, string[]>, key: string, abs: string) => {
    if (!key) return;
    const list = map.get(key);
    if (list) list.push(abs);
    else map.set(key, [abs]);
  };
  for (const record of records) {
    const canonicalKey = canonicalSegments(record.abs, record.root);
    push(canonical, canonicalKey, record.abs);
    const base = path.basename(record.abs).normalize('NFC');
    push(baseExact, base, record.abs);
    push(baseNorm, stripTags(base), record.abs);
    const ids = new Set<string>();
    const problems: string[] = [];
    if (record.entries.includes('_案件标识.md')) {
      const marker = readCaseIdentityMarker(record.abs);
      if (marker.state === 'ok') ids.add(marker.marker.portableCaseId);
      else if (marker.state === 'invalid') problems.push(`案件标识异常：${marker.error}`);
    }
    if (record.entries.includes('_案件元数据.json')) {
      const meta = readPortableCaseMetadata(record.abs);
      if (meta === null) {
        problems.push('案件元数据损坏或不可读');
      } else {
        const pid = portableIdFromProfile(meta.profile);
        if (pid) ids.add(pid);
      }
    }
    const idList = Array.from(ids);
    if (problems.length > 0) {
      identityConflicts.set(record.abs, problems.join('；'));
    } else if (idList.length > 1) {
      identityConflicts.set(record.abs, `目录内案件标识与元数据身份不一致（${idList.join(' / ')}）`);
    } else if (idList.length === 1) {
      pathIdentities.set(record.abs, idList);
      push(identity, idList[0], record.abs);
    } else {
      pathIdentities.set(record.abs, []);
    }
  }
  return {
    records, canonical, baseExact, baseNorm, identity,
    pathIdentities, identityConflicts,
    incompleteReasons: Array.from(new Set(incompleteReasons))
  };
}

function countFilesBounded(rootDir: string, budget = MAX_FILE_SCAN_BUDGET): number {
  let count = 0;
  const queue = [{ dir: rootDir, depth: 0 }];
  while (queue.length > 0 && count < budget) {
    const current = queue.shift()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || isIgnoredSyncNoiseFile(entry.name)) continue;
      if (entry.isFile()) count += 1;
      else if (entry.isDirectory() && !entry.isSymbolicLink() && current.depth < 2) {
        queue.push({ dir: path.join(current.dir, entry.name), depth: current.depth + 1 });
      }
      if (count >= budget) return count;
    }
  }
  return count;
}

function directoryScore(dir: string): { weight: number; hasMeta: number; files: number } {
  const entries = (() => {
    try { return fs.readdirSync(dir); } catch { return [] as string[]; }
  })();
  const hasMeta = entries.includes('_案件元数据.json') ? 1 : 0;
  const hasSummary = entries.includes('_案件摘要.json') ? 1 : 0;
  return { weight: hasMeta + hasSummary, hasMeta, files: countFilesBounded(dir) };
}

function usableTarget(dir: string, registeredPaths: Set<string>, oldPath: string): boolean {
  const resolved = path.resolve(dir);
  if (resolved === path.resolve(oldPath) || registeredPaths.has(resolved)) return false;
  if (isUnarchivedFolderPath(resolved) || isCaseUnderExcludedSyncRoot(resolved) || isScanRootExcluded(resolved)) return false;
  try {
    const stat = fs.lstatSync(resolved);
    return stat.isDirectory() && !stat.isSymbolicLink();
  } catch {
    return false;
  }
}

function pickUniqueTarget(
  candidates: string[],
  registeredPaths: Set<string>,
  oldPath: string
): { path?: string; reason?: string; candidates?: string[] } {
  const valid = Array.from(new Set(candidates.map((candidate) => path.resolve(candidate))))
    .filter((candidate) => usableTarget(candidate, registeredPaths, oldPath));
  if (valid.length === 0) return {};
  if (valid.length === 1) return { path: valid[0] };
  // 材料数量只作人工提示，绝不按文件数在多个候选之间择优自动改根。
  return {
    reason: `存在 ${valid.length} 个候选目录（重复标识或同名歧义），无法自动确定新位置，已进入待核对`,
    candidates: valid.slice(0, 5)
  };
}

function locateMovedCase(
  row: CaseRow,
  roots: string[],
  index: DirectoryIndex,
  registeredPaths: Set<string>
): { path?: string; reason?: string; candidates?: string[] } {
  const oldPath = path.resolve(row.root_path);
  const identityKeys = Array.from(new Set([row.id, getPortableId(row.id)].filter((value): value is string => Boolean(value))));
  if (identityKeys.length === 0) {
    return { reason: '登记缺少可核实的案件身份标识，需人工比对案号与原件后指认' };
  }
  for (const key of identityKeys) {
    const result = pickUniqueTarget(index.identity.get(key) || [], registeredPaths, oldPath);
    if (result.path) return { path: result.path };
    if (result.reason) return result;
  }
  // 旧无标识/同名目录仅列候选提示，必须人工比对案号与原件后指认，不自动改根。
  const suggestionSet = new Set<string>();
  const oldRoot = roots.find((root) => oldPath === root || oldPath.startsWith(root + path.sep));
  if (oldRoot) {
    const key = canonicalSegments(oldPath, oldRoot);
    if (key) for (const candidate of index.canonical.get(key) || []) suggestionSet.add(candidate);
  }
  const oldBase = path.basename(oldPath).normalize('NFC');
  for (const key of [oldBase, stripTags(oldBase)]) {
    if (!key) continue;
    const map = key === oldBase ? index.baseExact : index.baseNorm;
    for (const candidate of map.get(key) || []) suggestionSet.add(candidate);
  }
  const suggestions = Array.from(suggestionSet).map((candidate) => path.resolve(candidate)).filter((candidate) => {
    if (!usableTarget(candidate, registeredPaths, oldPath)) return false;
    if (index.identityConflicts.has(candidate)) return false;
    const ids = index.pathIdentities.get(candidate) || [];
    // 若候选带有身份标识，必须与当前案件身份一致；不能把另一案的目录当成候选。
    if (ids.length > 0 && !ids.some((id) => identityKeys.includes(id))) return false;
    return true;
  });
  if (suggestions.length > 0) {
    return {
      reason: '未找到唯一可核实的案件身份标识，需人工比对案号与原件后指认（不会自动改根）',
      candidates: suggestions.slice(0, 5)
    };
  }
  return { reason: '未找到唯一可核实的案件身份标识，已进入待人工核对' };
}

function checkExistingRootIdentity(row: CaseRow): { ok: boolean; reason?: string } {
  const expected = Array.from(new Set([row.id, getPortableId(row.id)].filter((value): value is string => Boolean(value))));
  const marker = readCaseIdentityMarker(row.root_path);
  if (marker.state === 'ok') {
    if (!expected.includes(marker.marker.portableCaseId)) {
      return {
        ok: false,
        reason: `当前目录案件标识属于另一案件（${marker.marker.portableCaseId}），与登记不一致，保留登记并等待人工核对`
      };
    }
    // 标识已核回本机绑定，但元数据写着另一个有效可移植身份：属于异案旧档污染，不自动覆盖，待人工核对。
    const diskId = portableIdFromProfile(readPortableCaseMetadata(row.root_path)?.profile);
    if (diskId && !expected.includes(diskId)) {
      return {
        ok: false,
        reason: `当前目录案件元数据身份属于另一案件（${diskId}），与登记不一致，保留登记并等待人工核对`
      };
    }
    return { ok: true };
  }
  if (marker.state === 'invalid') {
    return { ok: false, reason: `当前目录案件标识损坏（${marker.error}），保留登记并等待人工核对` };
  }
  const meta = readPortableCaseMetadata(row.root_path);
  const metaId = portableIdFromProfile(meta?.profile);
  if (metaId && !expected.includes(metaId)) {
    return {
      ok: false,
      reason: `当前目录案件元数据身份属于另一案件（${metaId}），与登记不一致，保留登记并等待人工核对`
    };
  }
  return { ok: true };
}

function caseHasNamingMarkers(rootPath: string): boolean {
  const name = path.basename(rootPath).normalize('NFC');
  return parseAutoCategoryTag(name).tags.length > 0
    || hasExplicitClosedCaseMarker(rootPath)
    || hasExplicitUnacceptedCaseMarker(rootPath)
    || hasExplicitActiveCaseMarker(rootPath);
}

function updateProfileFromFolderNaming(
  caseId: string,
  targetPath: string,
  options: { runWarnings: string[]; expectedMappingVersion?: number }
): { change: AutoReconcileChange | null; pendingReason?: string } {
  const before = getCaseRow(caseId);
  if (!before) return { change: null, pendingReason: '案件登记已不存在，未自动重定位' };
  const oldPath = before.rootPath;
  const oldCategory = before.profile.businessCategory;
  const oldStage = before.profile.stage;
  const oldWorkStatus = before.profile.workStatus;
  const relocated = path.resolve(oldPath) !== path.resolve(targetPath);
  if (relocated) {
    // 先锁定原路径与映射版本再更新根目录，避免另一窗口刚重定位后被覆盖。
    const expectedMappingVersion = options.expectedMappingVersion ?? 1;
    const updated = getDb().prepare(
      `UPDATE cases SET root_path = ?, mapping_version = COALESCE(mapping_version, 1) + 1, updated_at = ?
       WHERE id = ? AND root_path = ? AND COALESCE(mapping_version, 1) = ?`
    ).run(targetPath, new Date().toISOString(), caseId, oldPath, expectedMappingVersion);
    if (Number(updated.changes) !== 1) {
      return { change: null, pendingReason: '案件位置或映射版本已被其他窗口修改，未自动重定位' };
    }
    // 同卷改名实体不变；跨卷/复制搬迁到新实体后同步本机目录登记，B 目录守卫继续按新实体核对。
    syncCaseDirectoryRegistrationFromPath(caseId, targetPath);
  }
  const current = getCaseRow(caseId);
  if (!current) return { change: null, pendingReason: '案件登记已不存在，未自动重定位' };
  const profile: CaseProfile = { ...current.profile };
  const classification = applyClassification(profile, targetPath);
  // 母文件夹标记已由读取层生效时旧磁盘元数据可能仍写着在办/待归档；
  // 只要磁盘与已解析结果不一致，就借自动梳理把 DB 与磁盘元数据一并校正。
  const markerForced = hasExplicitClosedCaseMarker(targetPath) || hasExplicitUnacceptedCaseMarker(targetPath);
  const diskProfile = markerForced ? readPortableCaseMetadata(targetPath)?.profile : undefined;
  const diskNeedsSync = Boolean(diskProfile && (
    diskProfile.stage !== profile.stage
    || diskProfile.workStatus !== profile.workStatus
    || Boolean(diskProfile.workStatusManuallySet) !== Boolean(profile.workStatusManuallySet)
  ));
  // 没有磁盘元数据的旧案卷也要把母文件夹标记写入 DB 镜像，避免原始行仍保留在办/旧阶段。
  const rawRow = markerForced
    ? getDb().prepare('SELECT stage, profile_json FROM cases WHERE id = ?').get(caseId) as { stage?: string; profile_json?: string } | undefined
    : undefined;
  let rawProfile: Record<string, unknown> = {};
  if (rawRow?.profile_json) {
    try { rawProfile = JSON.parse(rawRow.profile_json) as Record<string, unknown>; } catch { rawProfile = {}; }
  }
  const rawWorkStatus = typeof rawProfile.workStatus === 'string' ? rawProfile.workStatus : undefined;
  const dbNeedsSync = Boolean(rawRow && markerForced && (
    rawRow.stage !== profile.stage
    || (rawWorkStatus !== undefined && rawWorkStatus !== profile.workStatus)
    || (rawProfile.workStatusManuallySet === true && !profile.workStatusManuallySet)
  ));
  if (!relocated && !classification.changed && !diskNeedsSync && !dbNeedsSync) return { change: null };
  if (classification.warnings.length) options.runWarnings.push(...classification.warnings.map((warning) => `${profile.caseName}：${warning}`));
  if (relocated || classification.changed || diskNeedsSync || dbNeedsSync) {
    saveCaseRow(profile, targetPath, false);
    if (fs.existsSync(portableMetadataPath(targetPath)) || fs.existsSync(legacyProfilePath(targetPath))) {
      try {
        persistCaseProfile(targetPath, profile);
      } catch (error) {
        options.runWarnings.push(`${profile.caseName}：磁盘元数据同步失败（${error instanceof Error ? error.message : String(error)}）`);
      }
    }
  }
  if (relocated) resetCaseWatcher(caseId, targetPath);
  const after = getCaseRow(caseId);
  const change: AutoReconcileChange = {
    caseId,
    caseName: after?.profile.caseName || profile.caseName,
    at: new Date().toISOString(),
    ...(relocated ? { oldPath, newPath: targetPath } : {}),
    ...(oldCategory !== after?.profile.businessCategory ? { oldCategory, newCategory: after?.profile.businessCategory } : {}),
    ...(oldStage !== after?.profile.stage ? { oldStage, newStage: after?.profile.stage } : {}),
    ...(oldWorkStatus !== after?.profile.workStatus ? { oldWorkStatus, newWorkStatus: after?.profile.workStatus } : {})
  };
  caseEvents.emit('case_update', { ...change, caseId, type: 'case_auto_reconciled' });
  return { change };
}

async function performAutoReconcile(options: { roots?: string[]; dryRun?: boolean } = {}): Promise<AutoReconcileRunResult> {
  const rows = rawCaseRows();
  const registeredPaths = new Set<string>(rows.map((row) => path.resolve(row.root_path)));
  const rowStates = new Map<string, { kind: 'exists' | 'missing' | 'problem'; reason?: string }>();
  const missingRows: CaseRow[] = [];
  for (const row of rows) {
    if (isRowExcluded(row)) continue;
    if (isCaseUnderExcludedSyncRoot(row.root_path)) continue;
    try {
      const stat = fs.statSync(row.root_path);
      if (!stat.isDirectory()) {
        rowStates.set(row.id, { kind: 'problem', reason: '登记路径是占位文件或非目录，保留登记并等待人工核对' });
        continue;
      }
      rowStates.set(row.id, { kind: 'exists' });
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code || '';
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        rowStates.set(row.id, { kind: 'missing' });
        missingRows.push(row);
      } else {
        rowStates.set(row.id, {
          kind: 'problem',
          reason: code === 'EACCES' || code === 'EPERM'
            ? '登记目录无权限读取，保留登记并等待人工核对'
            : `登记目录读取异常（${code || (error instanceof Error ? error.message : String(error))}），保留登记并等待人工核对`
        });
      }
    }
  }

  const resolvedRoots = resolveSearchRoots(missingRows.map((row) => row.root_path), options.roots);
  const roots = resolvedRoots.roots;
  const index = missingRows.length > 0 ? collectDirectoryIndex(roots) : null;
  const incompleteReasons = Array.from(new Set([
    ...resolvedRoots.incompleteReasons,
    ...(index?.incompleteReasons || [])
  ]));
  const changes: AutoReconcileChange[] = [];
  const pendingReview: AutoReconcilePendingItem[] = [];
  const runWarnings: string[] = [];
  const relocatedTargets: string[] = [];

  for (const row of rows) {
    if (isRowExcluded(row)) continue;
    if (isCaseUnderExcludedSyncRoot(row.root_path)) continue;
    const state = rowStates.get(row.id);
    if (!state) continue;
    if (state.kind === 'exists') {
      const identityCheck = checkExistingRootIdentity(row);
      if (!identityCheck.ok) {
        pendingReview.push({
          caseId: row.id,
          caseName: row.name,
          rootPath: row.root_path,
          reason: identityCheck.reason || '当前目录身份与登记不一致，保留登记并等待人工核对'
        });
        continue;
      }
      if (!caseHasNamingMarkers(row.root_path)) continue;
      if (options.dryRun) continue;
      const outcome = updateProfileFromFolderNaming(row.id, row.root_path, { runWarnings });
      if (outcome.change) changes.push(outcome.change);
      else if (outcome.pendingReason) {
        pendingReview.push({ caseId: row.id, caseName: row.name, rootPath: row.root_path, reason: outcome.pendingReason });
      }
      continue;
    }
    if (isUnmountedMacVolume(row.root_path)) {
      pendingReview.push({ caseId: row.id, caseName: row.name, rootPath: row.root_path, reason: '外置卷未挂载（失联），保留登记并等待恢复' });
      continue;
    }
    if (state.kind === 'problem') {
      pendingReview.push({ caseId: row.id, caseName: row.name, rootPath: row.root_path, reason: state.reason || '登记目录读取异常，待人工核对' });
      continue;
    }
    if (!index) {
      pendingReview.push({ caseId: row.id, caseName: row.name, rootPath: row.root_path, reason: '没有可用且完整的扫描目录，扫描未完成' });
      continue;
    }
    if (incompleteReasons.length > 0) {
      pendingReview.push({
        caseId: row.id,
        caseName: row.name,
        rootPath: row.root_path,
        reason: `扫描未完成（${incompleteReasons[0]}），保留登记并等待完整扫描后再核对`
      });
      continue;
    }
    const located = locateMovedCase(row, roots, index, registeredPaths);
    if (!located.path) {
      pendingReview.push({
        caseId: row.id,
        caseName: row.name,
        rootPath: row.root_path,
        reason: located.reason || '未找到新目录位置',
        ...(located.candidates?.length ? { candidates: located.candidates } : {})
      });
      continue;
    }
    if (options.dryRun) {
      changes.push({
        caseId: row.id,
        caseName: row.name,
        at: new Date().toISOString(),
        oldPath: row.root_path,
        newPath: located.path
      });
      continue;
    }
    const outcome = updateProfileFromFolderNaming(row.id, located.path, {
      runWarnings,
      expectedMappingVersion: Number(row.mapping_version || 1)
    });
    if (outcome.change) {
      changes.push(outcome.change);
      relocatedTargets.push(located.path);
      registeredPaths.delete(path.resolve(row.root_path));
      registeredPaths.add(path.resolve(located.path));
    } else {
      pendingReview.push({
        caseId: row.id,
        caseName: row.name,
        rootPath: row.root_path,
        reason: outcome.pendingReason || '自动重定位未完成，保留登记并等待人工核对',
        candidates: [located.path]
      });
    }
  }

  if (changes.length > 0 && !options.dryRun) {
    if (relocatedTargets.length > 0) {
      try { await markIncrementalCandidatesRegistered(relocatedTargets); } catch { /* non-fatal */ }
    }
    triggerLedgerRefresh();
    appendAutoReconcileLog(changes);
  }
  return {
    scanned: rows.length,
    relocated: changes.filter((change) => change.newPath).length,
    reclassified: changes.filter((change) => !change.newPath).length,
    pending: pendingReview.length,
    changes,
    pendingReview
  };
}

function appendAutoReconcileLog(changes: AutoReconcileChange[]): void {
  try {
    const dir = path.join(runtimeConfig.caseStorageRoot, '_同步记录');
    fs.mkdirSync(dir, { recursive: true });
    const now = new Date();
    const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    fs.appendFileSync(
      path.join(dir, `${day}.jsonl`),
      `${JSON.stringify({ timestamp: now.toISOString(), action: 'auto_case_reconcile', changes } as const)}\n`,
      'utf-8'
    );
  } catch {
    // 记录失败不影响案件路径与分类同步。
  }
}

export async function runAutoCaseReconcileOnce(options: { roots?: string[]; dryRun?: boolean } = {}): Promise<AutoReconcileRunResult> {
  if (activeRun) return activeRun;
  status.running = true;
  status.lastError = null;
  activeRun = (async () => {
    try {
      const result = await performAutoReconcile(options);
      status.lastRunAt = new Date().toISOString();
      status.lastRunChangeCount = result.changes.length;
      if (result.changes.length > 0) {
        status.lastChangedAt = new Date().toISOString();
        status.recentChanges = [...result.changes, ...status.recentChanges].slice(0, 50);
      }
      status.pendingReview = result.pendingReview.slice(0, 50);
      for (const change of result.changes) {
        console.log(`[auto-reconcile] ${change.caseName}${change.oldPath ? `: ${change.oldPath} -> ${change.newPath}` : ''}`);
      }
      return result;
    } catch (error) {
      status.lastError = error instanceof Error ? error.message : String(error);
      status.lastRunAt = new Date().toISOString();
      throw error;
    } finally {
      status.running = false;
      activeRun = null;
    }
  })();
  return activeRun;
}

export function getAutoReconcileStatus(): AutoReconcileStatus {
  return {
    ...status,
    recentChanges: status.recentChanges.map((change) => ({ ...change })),
    pendingReview: status.pendingReview.map((item) => ({ ...item, ...(item.candidates ? { candidates: [...item.candidates] } : {}) }))
  };
}

function scheduleNext(delay = status.intervalMs): void {
  if (stopped) return;
  if (timer) clearTimeout(timer);
  timer = setTimeout(async () => {
    timer = null;
    if (stopped) return;
    try {
      await runAutoCaseReconcileOnce();
    } catch {
      // Error is recorded in status.lastError; keep the loop alive.
    }
    scheduleNext();
  }, delay);
  timer.unref();
}

export function startAutoCaseReconcile(): void {
  if (timer) return;
  stopped = false;
  status.enabled = true;
  status.intervalMs = configuredIntervalMs();
  scheduleNext(Math.min(1_500, status.intervalMs));
}

export async function stopAutoCaseReconcile(): Promise<void> {
  stopped = true;
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  await activeRun?.catch(() => undefined);
}
