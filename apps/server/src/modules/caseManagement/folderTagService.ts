import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  CATEGORY_TO_FOLDER_TAG,
  parseCaseFolderTags,
  replaceCaseFolderTag,
  stripCaseFolderTags,
  type CaseBusinessCategory,
  type CaseFolderSyncState,
  type FolderRenamePreview,
  type FolderRenameResult,
  type LocalScanCounts,
  type TagScanItem,
  type TagScanResult
} from '@litigation/shared';
import { isContractReviewMatter } from '../../businessCategoryRules.js';
import { ensureCaseIdentityBinding, findCaseByPortableId, getPortableId } from '../../caseIdentity.js';
import {
  ensureCaseIdentityMarker,
  findCaseIdentityConflictCopies,
  isCaseIdentityConflictCopy,
  readCaseIdentityMarker,
  reissueCaseIdentityMarker,
  CASE_IDENTITY_MARKER_FILE
} from '../../caseIdentityMarker.js';
import {
  canonicalCasePath,
  casePathAliases,
  closeCaseWatcher,
  persistCaseProfile,
  resetCaseWatcher
} from '../../caseManager.js';
import {
  isPortableExcluded,
  mergePortableProfile,
  portableIdFromProfile,
  PORTABLE_METADATA_FILE,
  readPortableCaseMetadata
} from '../../casePortableMetadata.js';
import { isUnarchivedFolderPath, runtimeConfig } from '../../config.js';
import { getCaseRow, getDb, listCases, saveCaseRow, updateCaseRootPath } from '../../db.js';
import { isCaseUnderExcludedSyncRoot, isScanRootExcluded } from '../../excludedSyncRoots.js';
import { isInsideNutstoreSyncRoot, isIgnoredSyncNoiseFile, normalizeSyncPathNFC } from '../../nutstoreGuard.js';
import { discoverNutstoreSyncRoots } from '../../nutstoreRoots.js';

export type FolderRenameAction = 'dismiss_strip' | 'clear_tag' | 'change_category' | 'restore_add_tag';

const MAX_TAG_SCAN_DIRS = 5000;
const SKIP_DIR_NAMES = new Set(['node_modules', '__pycache__', '.litigation_index', '.intake_staging']);

export function upsertCaseIdentityCache(
  caseId: string,
  input: { portableCaseId: string; keyVersion?: number; syncState: CaseFolderSyncState; detail?: Record<string, unknown> }
): void {
  const db = getDb();
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO case_folder_identity_cache (local_case_id, portable_case_id, key_version, sync_state, detail_json, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(local_case_id) DO UPDATE SET
      portable_case_id = excluded.portable_case_id,
      key_version = excluded.key_version,
      sync_state = excluded.sync_state,
      detail_json = excluded.detail_json,
      updated_at = excluded.updated_at
  `).run(
    caseId,
    input.portableCaseId,
    input.keyVersion ?? 1,
    input.syncState,
    input.detail ? JSON.stringify(input.detail) : null,
    now
  );
}

export function getCaseIdentityCache(caseId: string): {
  portableCaseId: string;
  keyVersion: number;
  syncState: CaseFolderSyncState;
  detail: Record<string, unknown> | null;
  updatedAt: string;
} | null {
  const row = getDb().prepare('SELECT * FROM case_folder_identity_cache WHERE local_case_id = ?').get(caseId) as
    | { portable_case_id: string; key_version: number; sync_state: CaseFolderSyncState; detail_json: string | null; updated_at: string }
    | undefined;
  if (!row) return null;
  let detail: Record<string, unknown> | null = null;
  if (row.detail_json) {
    try { detail = JSON.parse(row.detail_json) as Record<string, unknown>; } catch { detail = null; }
  }
  return {
    portableCaseId: row.portable_case_id,
    keyVersion: Number(row.key_version),
    syncState: row.sync_state,
    detail,
    updatedAt: row.updated_at
  };
}

/** 判定某个目录本身是否为坚果云顶层同步根或工作台存储根（严禁重命名顶层同步根）。 */
export function isProtectedTopLevelSyncRoot(targetPath: string, explicitRoots?: string[]): boolean {
  const targetCanonical = normalizeSyncPathNFC(canonicalCasePath(targetPath));
  const checkNutstore = isInsideNutstoreSyncRoot(targetPath, explicitRoots ? { roots: explicitRoots } : undefined);
  if (checkNutstore.inside && checkNutstore.matchedRoot) {
    if (normalizeSyncPathNFC(canonicalCasePath(checkNutstore.matchedRoot)) === targetCanonical) return true;
  }
  const roots = new Set<string>([normalizeSyncPathNFC(canonicalCasePath(runtimeConfig.caseStorageRoot))]);
  if (explicitRoots) {
    for (const root of explicitRoots) roots.add(normalizeSyncPathNFC(canonicalCasePath(root)));
  } else {
    try {
      for (const item of discoverNutstoreSyncRoots({ storageRoot: runtimeConfig.caseStorageRoot }).roots) {
        if (item.kind === 'nutstore') roots.add(normalizeSyncPathNFC(canonicalCasePath(item.path)));
      }
    } catch { /* ignore discovery failure */ }
  }
  return roots.has(targetCanonical);
}

/** 在父目录内按真实目录项做大小写不敏感查重（覆盖 macOS/Windows 文件系统语义）。 */
function hasSiblingNameConflict(oldPath: string, newBasename: string): boolean {
  const parentDir = path.dirname(oldPath);
  const oldBase = path.basename(oldPath).normalize('NFC');
  const targetBase = newBasename.normalize('NFC');
  if (oldBase === targetBase) return false;
  try {
    const entries = fs.readdirSync(parentDir);
    const targetLower = targetBase.toLowerCase();
    for (const entry of entries) {
      const entryNfc = entry.normalize('NFC');
      if (entryNfc === oldBase) continue;
      if (entryNfc === targetBase || entryNfc.toLowerCase() === targetLower) return true;
    }
    return false;
  } catch {
    return fs.existsSync(path.join(parentDir, newBasename));
  }
}

export function computeFolderRenamePreview(input: {
  caseId: string;
  rootPath: string;
  action: FolderRenameAction;
  targetCategory?: CaseBusinessCategory;
  syncRoots?: string[];
}): FolderRenamePreview {
  const oldPath = path.resolve(input.rootPath);
  const oldBasename = path.basename(oldPath).normalize('NFC');
  const isSyncRoot = isProtectedTopLevelSyncRoot(oldPath, input.syncRoots);

  const transform = (input.action === 'dismiss_strip' || input.action === 'clear_tag')
    ? stripCaseFolderTags(oldBasename)
    : replaceCaseFolderTag(oldBasename, input.targetCategory || 'civil');

  if (!transform.ok) {
    return {
      caseId: input.caseId,
      rootPath: oldPath,
      oldBasename,
      newBasename: oldBasename,
      newPath: oldPath,
      action: input.action,
      canRename: false,
      isSyncRoot,
      conflict: false,
      reason: transform.reason,
      message: transform.message
    };
  }

  const newBasename = transform.nextName!;
  const newPath = path.join(path.dirname(oldPath), newBasename);

  if (!transform.changed) {
    return {
      caseId: input.caseId,
      rootPath: oldPath,
      oldBasename,
      newBasename,
      newPath: oldPath,
      action: input.action,
      canRename: true,
      isSyncRoot,
      conflict: false,
      reason: 'UNCHANGED',
      message: '文件夹名称无需变更'
    };
  }

  if (isSyncRoot) {
    return {
      caseId: input.caseId,
      rootPath: oldPath,
      oldBasename,
      newBasename,
      newPath: oldPath,
      action: input.action,
      canRename: false,
      isSyncRoot: true,
      conflict: false,
      reason: 'IS_SYNC_ROOT',
      message: '该目录为坚果云顶层同步根或工作台存储根，禁止修改物理文件夹名'
    };
  }

  const conflict = hasSiblingNameConflict(oldPath, newBasename);
  if (conflict) {
    return {
      caseId: input.caseId,
      rootPath: oldPath,
      oldBasename,
      newBasename,
      newPath,
      action: input.action,
      canRename: false,
      isSyncRoot: false,
      conflict: true,
      reason: 'FOLDER_NAME_CONFLICT',
      message: `同级目录下已存在同名文件夹「${newBasename}」，已阻止改名以免覆盖或合并`
    };
  }

  return {
    caseId: input.caseId,
    rootPath: oldPath,
    oldBasename,
    newBasename,
    newPath,
    action: input.action,
    canRename: true,
    isSyncRoot: false,
    conflict: false
  };
}

export function previewFolderRenameForCase(
  caseId: string,
  action: FolderRenameAction,
  options: { targetCategory?: CaseBusinessCategory; syncRoots?: string[] } = {}
): FolderRenamePreview {
  const row = getCaseRow(caseId);
  if (!row) throw Object.assign(new Error('案件不存在'), { statusCode: 404 });
  return computeFolderRenamePreview({
    caseId,
    rootPath: row.rootPath,
    action,
    targetCategory: options.targetCategory,
    syncRoots: options.syncRoots
  });
}

export function writeRenameJournal(entry: {
  operationId: string;
  caseId?: string | null;
  portableCaseId?: string | null;
  action: FolderRenameAction;
  oldPath: string;
  newPath: string;
  backupMetadataJson?: string | null;
  backupMarkerText?: string | null;
  state: 'prepared' | 'committed' | 'rolled_back' | 'needs_recovery';
  errorMessage?: string | null;
}): void {
  const now = new Date().toISOString();
  getDb().prepare(`
    INSERT INTO folder_rename_journal (
      operation_id, case_id, portable_case_id, action, old_path, new_path,
      backup_metadata_json, backup_marker_text, state, error_message, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(operation_id) DO UPDATE SET
      state = excluded.state,
      error_message = excluded.error_message,
      updated_at = excluded.updated_at
  `).run(
    entry.operationId,
    entry.caseId ?? null,
    entry.portableCaseId ?? null,
    entry.action,
    entry.oldPath,
    entry.newPath,
    entry.backupMetadataJson ?? null,
    entry.backupMarkerText ?? null,
    entry.state,
    entry.errorMessage ?? null,
    now,
    now
  );
}

/**
 * 统一的安全物理文件夹重命名入口：
 * - 禁止重命名坚果云顶层同步根；
 * - 仅修改 basename（严禁移动父目录）；
 * - 校验合法字符、非空、无大小写不敏感重名冲突；
 * - 写 folder_rename_journal 供失败回滚与恢复诊断。
 */
export function renameCaseFolderSafely(input: {
  operationId: string;
  caseId?: string | null;
  portableCaseId?: string | null;
  rootPath: string;
  action: FolderRenameAction;
  targetCategory?: CaseBusinessCategory;
  syncRoots?: string[];
  allowSyncRootDowngrade?: boolean;
  backupMetadataJson?: string | null;
  backupMarkerText?: string | null;
}): FolderRenameResult {
  const preview = computeFolderRenamePreview({
    caseId: input.caseId || '',
    rootPath: input.rootPath,
    action: input.action,
    targetCategory: input.targetCategory,
    syncRoots: input.syncRoots
  });

  if (preview.reason === 'UNCHANGED') {
    return {
      ok: true,
      renamed: false,
      oldPath: preview.rootPath,
      newPath: preview.rootPath,
      oldBasename: preview.oldBasename,
      newBasename: preview.oldBasename,
      message: preview.message
    };
  }

  if (preview.isSyncRoot && input.allowSyncRootDowngrade) {
    return {
      ok: true,
      renamed: false,
      oldPath: preview.rootPath,
      newPath: preview.rootPath,
      oldBasename: preview.oldBasename,
      newBasename: preview.oldBasename,
      downgradedToMarkerOnly: true,
      reason: 'IS_SYNC_ROOT',
      message: preview.message
    };
  }

  if (!preview.canRename) {
    const statusCode = preview.conflict ? 409 : 400;
    throw Object.assign(new Error(preview.message || '无法重命名案件文件夹'), {
      statusCode,
      code: preview.reason || 'RENAME_BLOCKED'
    });
  }

  if (path.dirname(preview.newPath) !== path.dirname(preview.rootPath)) {
    throw Object.assign(new Error('禁止跨父目录移动案件文件夹'), { statusCode: 400, code: 'PARENT_CHANGED' });
  }

  if (!fs.existsSync(preview.rootPath) || !fs.statSync(preview.rootPath).isDirectory()) {
    throw Object.assign(new Error(`案卷目录不存在或不可访问：${preview.rootPath}`), {
      statusCode: 404,
      code: 'FOLDER_MISSING'
    });
  }

  writeRenameJournal({
    operationId: input.operationId,
    caseId: input.caseId,
    portableCaseId: input.portableCaseId,
    action: input.action,
    oldPath: preview.rootPath,
    newPath: preview.newPath,
    backupMetadataJson: input.backupMetadataJson,
    backupMarkerText: input.backupMarkerText,
    state: 'prepared'
  });

  try {
    fs.renameSync(preview.rootPath, preview.newPath);
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    writeRenameJournal({
      operationId: input.operationId,
      caseId: input.caseId,
      portableCaseId: input.portableCaseId,
      action: input.action,
      oldPath: preview.rootPath,
      newPath: preview.newPath,
      state: 'rolled_back',
      errorMessage: msg
    });
    throw Object.assign(new Error(`文件夹重命名失败（可能正被坚果云或其他程序占用）：${msg}`), {
      statusCode: 409,
      code: 'RENAME_IO_ERROR'
    });
  }

  return {
    ok: true,
    renamed: true,
    oldPath: preview.rootPath,
    newPath: preview.newPath,
    oldBasename: preview.oldBasename,
    newBasename: preview.newBasename
  };
}

export function rollbackFolderRename(input: {
  operationId: string;
  caseId?: string | null;
  portableCaseId?: string | null;
  action: FolderRenameAction;
  oldPath: string;
  newPath: string;
  errorMessage: string;
}): void {
  try {
    if (fs.existsSync(input.newPath) && !fs.existsSync(input.oldPath)) {
      fs.renameSync(input.newPath, input.oldPath);
    }
    writeRenameJournal({
      operationId: input.operationId,
      caseId: input.caseId,
      portableCaseId: input.portableCaseId,
      action: input.action,
      oldPath: input.oldPath,
      newPath: input.newPath,
      state: 'rolled_back',
      errorMessage: input.errorMessage
    });
  } catch (rollbackError) {
    const detail = rollbackError instanceof Error ? rollbackError.message : String(rollbackError);
    writeRenameJournal({
      operationId: input.operationId,
      caseId: input.caseId,
      portableCaseId: input.portableCaseId,
      action: input.action,
      oldPath: input.oldPath,
      newPath: input.newPath,
      state: 'needs_recovery',
      errorMessage: `${input.errorMessage}；自动回滚失败：${detail}`
    });
  }
}

/** 仅消除文件夹名上的 5 类类型标记，不移出案件（仍保留内标识与平台登记）。 */
export async function clearCaseFolderTag(
  caseId: string,
  options: { syncRoots?: string[]; operationId?: string } = {}
): Promise<{ caseId: string; rename: FolderRenameResult }> {
  const row = getCaseRow(caseId);
  if (!row) throw Object.assign(new Error('案件不存在'), { statusCode: 404 });
  const operationId = options.operationId || `clear-tag:${caseId}:${crypto.randomUUID()}`;
  const portableId = getPortableId(caseId);
  await closeCaseWatcher(caseId);
  const rename = renameCaseFolderSafely({
    operationId,
    caseId,
    portableCaseId: portableId,
    rootPath: row.rootPath,
    action: 'clear_tag',
    syncRoots: options.syncRoots
  });
  if (rename.renamed) {
    try {
      updateCaseRootPath(caseId, rename.newPath);
      writeRenameJournal({
        operationId,
        caseId,
        portableCaseId: portableId,
        action: 'clear_tag',
        oldPath: rename.oldPath,
        newPath: rename.newPath,
        state: 'committed'
      });
    } catch (error) {
      rollbackFolderRename({
        operationId,
        caseId,
        portableCaseId: portableId,
        action: 'clear_tag',
        oldPath: rename.oldPath,
        newPath: rename.newPath,
        errorMessage: error instanceof Error ? error.message : String(error)
      });
      throw error;
    }
    resetCaseWatcher(caseId, rename.newPath);
  }
  return { caseId, rename };
}

/**
 * 修改案件业务分类，并可选（默认 true）同步替换物理文件夹名上的类型标记。
 * 若目标为 `non_litigation` 且名称命中合同审查硬规则，则 fail-closed 返回 409 等待律师确认。
 */
export async function changeCaseCategory(
  caseId: string,
  targetCategory: CaseBusinessCategory,
  options: {
    syncFolderTag?: boolean;
    overrideContractReviewRule?: boolean;
    syncRoots?: string[];
    operationId?: string;
  } = {}
): Promise<{ caseId: string; businessCategory: CaseBusinessCategory; rename: FolderRenameResult; rootPath: string }> {
  const row = getCaseRow(caseId);
  if (!row) throw Object.assign(new Error('案件不存在'), { statusCode: 404 });
  const oldBasename = path.basename(row.rootPath);
  if (
    targetCategory === 'non_litigation'
    && !options.overrideContractReviewRule
    && isContractReviewMatter([row.profile.caseName, oldBasename])
  ) {
    throw Object.assign(
      new Error('按律所分类规则，合同审查/审核/审阅/修订一律归属常年顾问（【法顾】），不得计入非诉专项（【专项】）；请改选常年顾问，或明确勾选人工例外确认'),
      { statusCode: 409, code: 'CATEGORY_RULE_CONFLICT' }
    );
  }

  const syncFolderTag = options.syncFolderTag !== false;
  const operationId = options.operationId || `change-cat:${caseId}:${crypto.randomUUID()}`;
  const disk = readPortableCaseMetadata(row.rootPath);
  const portableId = ensureCaseIdentityBinding(caseId, portableIdFromProfile(disk?.profile));
  const merged = mergePortableProfile(row.profile, disk?.profile);
  const prevMetaPath = path.join(row.rootPath, PORTABLE_METADATA_FILE);
  const prevMetaBuf = fs.existsSync(prevMetaPath) ? fs.readFileSync(prevMetaPath) : null;

  const updatedProfile = {
    ...merged,
    caseId,
    businessCategory: targetCategory,
    updatedAt: new Date().toISOString()
  };

  let rename: FolderRenameResult = {
    ok: true,
    renamed: false,
    oldPath: row.rootPath,
    newPath: row.rootPath,
    oldBasename,
    newBasename: oldBasename
  };

  await closeCaseWatcher(caseId);
  try {
    persistCaseProfile(row.rootPath, { ...updatedProfile, caseId: portableId });
    if (syncFolderTag) {
      rename = renameCaseFolderSafely({
        operationId,
        caseId,
        portableCaseId: portableId,
        rootPath: row.rootPath,
        action: 'change_category',
        targetCategory,
        syncRoots: options.syncRoots,
        allowSyncRootDowngrade: true,
        backupMetadataJson: prevMetaBuf ? prevMetaBuf.toString('utf-8') : null
      });
    }
    const db = getDb();
    db.exec('BEGIN IMMEDIATE');
    try {
      saveCaseRow(updatedProfile, rename.newPath, false);
      if (rename.renamed) {
        writeRenameJournal({
          operationId,
          caseId,
          portableCaseId: portableId,
          action: 'change_category',
          oldPath: rename.oldPath,
          newPath: rename.newPath,
          state: 'committed'
        });
      }
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      if (rename.renamed) {
        rollbackFolderRename({
          operationId,
          caseId,
          portableCaseId: portableId,
          action: 'change_category',
          oldPath: rename.oldPath,
          newPath: rename.newPath,
          errorMessage: error instanceof Error ? error.message : String(error)
        });
      }
      if (prevMetaBuf && fs.existsSync(row.rootPath)) {
        try { fs.writeFileSync(prevMetaPath, prevMetaBuf); } catch { /* best-effort */ }
      }
      throw error;
    }
    resetCaseWatcher(caseId, rename.newPath);
  } catch (error) {
    if (fs.existsSync(row.rootPath)) {
      resetCaseWatcher(caseId, row.rootPath);
    }
    throw error;
  }
  return { caseId, businessCategory: targetCategory, rename, rootPath: rename.newPath };
}

/** 确定性快速扫描：按五类规范文件夹标记 + `_案件标识.md` / `_案件元数据.json` 识别案件（零 AI 调用）。 */
export function scanCasesByFolderTag(options: {
  roots: string[];
  maxDepth?: number;
  maxDirs?: number;
}): TagScanResult {
  const maxDepth = Math.max(1, Math.min(10, Math.floor(options.maxDepth ?? 5)));
  const maxDirs = Math.max(10, Math.min(MAX_TAG_SCAN_DIRS, Math.floor(options.maxDirs ?? MAX_TAG_SCAN_DIRS)));
  const normalizedRoots: string[] = [];
  for (const raw of options.roots || []) {
    const trimmed = String(raw || '').trim();
    if (!trimmed) continue;
    const resolved = path.resolve(trimmed);
    if (isScanRootExcluded(resolved)) continue;
    try {
      if (fs.statSync(resolved).isDirectory() && !normalizedRoots.includes(resolved)) {
        normalizedRoots.push(resolved);
      }
    } catch { /* skip unavailable root */ }
  }

  const registeredCases = listCases();
  const registeredByPath = new Map<string, string>();
  const registeredByPortable = new Map<string, { caseId: string; rootPath: string }>();
  for (const item of registeredCases) {
    for (const alias of casePathAliases(item.rootPath)) registeredByPath.set(alias, item.id);
    const pid = getPortableId(item.id);
    if (pid) registeredByPortable.set(pid, { caseId: item.id, rootPath: path.resolve(item.rootPath) });
  }

  interface CandidateNode {
    absPath: string;
    sourceRoot: string;
    folderName: string;
    parentCaseName?: string;
    parentCasePath?: string;
    tagResult: ReturnType<typeof parseCaseFolderTags>;
    marker: ReturnType<typeof readCaseIdentityMarker>;
    metadata: ReturnType<typeof readPortableCaseMetadata>;
    conflictCopies: string[];
    excluded: boolean;
  }

  const nodes: CandidateNode[] = [];
  const visited = new Set<string>();
  const queue: Array<{ dir: string; depth: number; sourceRoot: string; parentCaseName?: string; parentCasePath?: string }> =
    normalizedRoots.map((root) => ({ dir: root, depth: 0, sourceRoot: root }));
  let inspectedDirCount = 0;
  let truncated = false;

  while (queue.length > 0) {
    if (inspectedDirCount >= maxDirs) { truncated = true; break; }
    const current = queue.shift()!;
    if (isUnarchivedFolderPath(current.dir) || isCaseUnderExcludedSyncRoot(current.dir)) continue;
    let real: string;
    try { real = fs.realpathSync(current.dir); } catch { continue; }
    if (visited.has(real)) continue;
    visited.add(real);
    inspectedDirCount += 1;

    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(real, { withFileTypes: true }); } catch { continue; }

    const folderName = path.basename(real).normalize('NFC');
    const tagResult = parseCaseFolderTags(folderName);
    const hasMarkerFile = entries.some((e) => e.isFile() && e.name.normalize('NFC') === CASE_IDENTITY_MARKER_FILE);
    const hasMetaFile = entries.some((e) => e.isFile() && e.name.normalize('NFC') === PORTABLE_METADATA_FILE);
    const conflictCopies = entries
      .filter((e) => e.isFile() && isCaseIdentityConflictCopy(e.name))
      .map((e) => e.name.normalize('NFC'))
      .sort();
    const marker = hasMarkerFile ? readCaseIdentityMarker(real) : { state: 'missing' as const, filePath: path.join(real, CASE_IDENTITY_MARKER_FILE) };
    const metadata = hasMetaFile ? readPortableCaseMetadata(real) : null;
    const excluded = isPortableExcluded(real);

    const isCandidate = tagResult.status !== 'none' || hasMarkerFile || hasMetaFile || conflictCopies.length > 0;
    let nextParentName = current.parentCaseName;
    let nextParentPath = current.parentCasePath;

    if (isCandidate) {
      nodes.push({
        absPath: real,
        sourceRoot: current.sourceRoot,
        folderName,
        parentCaseName: current.parentCaseName,
        parentCasePath: current.parentCasePath,
        tagResult,
        marker,
        metadata,
        conflictCopies,
        excluded
      });
      if (!excluded && !nextParentPath) {
        nextParentName = folderName;
        nextParentPath = real;
      }
    }

    if (current.depth >= maxDepth) continue;
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      if (isIgnoredSyncNoiseFile(entry.name) || SKIP_DIR_NAMES.has(entry.name) || entry.name.endsWith('.app')) continue;
      queue.push({
        dir: path.join(real, entry.name),
        depth: current.depth + 1,
        sourceRoot: current.sourceRoot,
        parentCaseName: nextParentName,
        parentCasePath: nextParentPath
      });
    }
  }

  // 全局查重 portableCaseId 与 caseShareKey，识别复制老案卷撞号。
  const pathsByPortableId = new Map<string, Set<string>>();
  const pathsByShareKey = new Map<string, Set<string>>();
  const addIndex = (map: Map<string, Set<string>>, key: string | undefined, value: string) => {
    if (!key) return;
    let set = map.get(key);
    if (!set) { set = new Set(); map.set(key, set); }
    set.add(value);
  };
  for (const node of nodes) {
    if (node.excluded) continue;
    const markerId = node.marker.state === 'ok' ? node.marker.marker.portableCaseId : undefined;
    const metaId = portableIdFromProfile(node.metadata?.profile) || undefined;
    addIndex(pathsByPortableId, markerId || metaId, node.absPath);
    if (node.marker.state === 'ok') {
      addIndex(pathsByShareKey, node.marker.marker.caseShareKey, node.absPath);
    }
  }

  const items: TagScanItem[] = [];
  const counts: LocalScanCounts = {
    total: 0,
    civil: 0,
    criminal: 0,
    retainer: 0,
    non_litigation: 0,
    bankruptcy: 0
  };

  for (const node of nodes) {
    const markerId = node.marker.state === 'ok' ? node.marker.marker.portableCaseId : undefined;
    const metaId = portableIdFromProfile(node.metadata?.profile) || undefined;
    const portableCaseId = markerId || metaId;
    const alreadyByPath = casePathAliases(node.absPath).map((alias) => registeredByPath.get(alias)).find(Boolean) || null;
    const registeredById = portableCaseId ? registeredByPortable.get(portableCaseId) : undefined;
    const alreadyRegisteredCaseId = alreadyByPath || (registeredById && casePathAliases(registeredById.rootPath).some((a) => casePathAliases(node.absPath).includes(a)) ? registeredById.caseId : null);

    // 显式排除但文件夹名仍带标记 → 提示不一致。
    if (node.excluded) {
      if (node.tagResult.status !== 'none') {
        items.push({
          absPath: node.absPath,
          folderName: node.folderName,
          sourceRootPath: node.sourceRoot,
          group: 'tag_exclusion_mismatch',
          tags: node.tagResult.tags,
          portableCaseId,
          hasIdentityMarker: node.marker.state !== 'missing',
          hasPortableMetadata: Boolean(node.metadata),
          alreadyRegisteredCaseId,
          message: '目录内已标记为“并非案件项目”，但文件夹名仍残留类型标记'
        });
      }
      continue;
    }

    if (node.conflictCopies.length > 0) {
      items.push({
        absPath: node.absPath,
        folderName: node.folderName,
        sourceRootPath: node.sourceRoot,
        group: 'identity_conflict_copy',
        category: node.tagResult.primaryCategory || node.metadata?.profile.businessCategory,
        tags: node.tagResult.tags,
        portableCaseId,
        hasIdentityMarker: node.marker.state !== 'missing',
        hasPortableMetadata: Boolean(node.metadata),
        alreadyRegisteredCaseId,
        conflictCopies: node.conflictCopies,
        message: `检测到 _案件标识.md 冲突副本（${node.conflictCopies.join('、')}），已暂停云端同步`
      });
      continue;
    }

    const dupPaths = new Set<string>();
    if (portableCaseId) {
      const seen = pathsByPortableId.get(portableCaseId);
      if (seen && seen.size > 1) for (const p of seen) dupPaths.add(p);
      if (registeredById && !casePathAliases(registeredById.rootPath).some((a) => casePathAliases(node.absPath).includes(a)) && fs.existsSync(registeredById.rootPath)) {
        dupPaths.add(registeredById.rootPath);
        dupPaths.add(node.absPath);
      }
    }
    if (node.marker.state === 'ok') {
      const seenKeys = pathsByShareKey.get(node.marker.marker.caseShareKey);
      if (seenKeys && seenKeys.size > 1) for (const p of seenKeys) dupPaths.add(p);
    }
    if (dupPaths.size > 1) {
      items.push({
        absPath: node.absPath,
        folderName: node.folderName,
        sourceRootPath: node.sourceRoot,
        group: 'duplicate_identity',
        category: node.tagResult.primaryCategory || node.metadata?.profile.businessCategory,
        tags: node.tagResult.tags,
        portableCaseId,
        hasIdentityMarker: node.marker.state !== 'missing',
        hasPortableMetadata: Boolean(node.metadata),
        alreadyRegisteredCaseId,
        duplicatePaths: Array.from(dupPaths).sort(),
        message: '检测到多个文件夹共享同一案件 ID 或协作码（可能是复制老案卷所致），已暂停云端同步'
      });
      continue;
    }

    if (node.tagResult.status === 'conflict') {
      items.push({
        absPath: node.absPath,
        folderName: node.folderName,
        sourceRootPath: node.sourceRoot,
        group: 'tag_conflict',
        tags: node.tagResult.tags,
        portableCaseId,
        hasIdentityMarker: node.marker.state !== 'missing',
        hasPortableMetadata: Boolean(node.metadata),
        alreadyRegisteredCaseId,
        message: `文件夹名同时包含多个类型标记（${node.tagResult.tags.join('、')}），请人工选定唯一分类`
      });
      continue;
    }

    const category = node.tagResult.primaryCategory || node.metadata?.profile.businessCategory || 'civil';
    if (node.tagResult.primaryCategory === 'non_litigation' && isContractReviewMatter([node.folderName])) {
      items.push({
        absPath: node.absPath,
        folderName: node.folderName,
        sourceRootPath: node.sourceRoot,
        group: 'category_rule_conflict',
        category: 'retainer',
        tags: node.tagResult.tags,
        portableCaseId,
        hasIdentityMarker: node.marker.state !== 'missing',
        hasPortableMetadata: Boolean(node.metadata),
        alreadyRegisteredCaseId,
        message: '文件夹标为【专项】但含合同审查/审核/审阅/修订字样，按律所规则应归入常年顾问（【法顾】）'
      });
      continue;
    }

    if (node.parentCasePath && node.tagResult.status === 'matched') {
      items.push({
        absPath: node.absPath,
        folderName: node.folderName,
        sourceRootPath: node.sourceRoot,
        group: 'nested_tagged_case',
        category,
        tags: node.tagResult.tags,
        portableCaseId,
        hasIdentityMarker: node.marker.state !== 'missing',
        hasPortableMetadata: Boolean(node.metadata),
        alreadyRegisteredCaseId,
        parentCaseName: node.parentCaseName,
        parentCasePath: node.parentCasePath,
        message: `位于母案「${node.parentCaseName}」内的带标记子文件夹，请确认是否作为独立案件登记`
      });
      continue;
    }

    counts.total += 1;
    counts[category] += 1;
    items.push({
      absPath: node.absPath,
      folderName: node.folderName,
      sourceRootPath: node.sourceRoot,
      group: 'matched',
      category,
      tags: node.tagResult.tags,
      portableCaseId,
      hasIdentityMarker: node.marker.state !== 'missing',
      hasPortableMetadata: Boolean(node.metadata),
      alreadyRegisteredCaseId
    });
  }

  return {
    scannedAt: new Date().toISOString(),
    roots: normalizedRoots,
    inspectedDirCount,
    truncated,
    counts,
    items
  };
}

/** 解决复制文件夹导致的重复 ID / 协作码冲突。 */
export function resolveDuplicateCaseIdentity(input: {
  caseId?: string;
  targetPath: string;
  resolution: 'reissue_new' | 'relocate_existing';
  confirmed?: boolean;
}): { ok: true; resolution: string; portableCaseId: string; rootPath: string } {
  if (!input.confirmed) {
    throw Object.assign(new Error('解决重复案件 ID 必须先经过二次确认'), { statusCode: 400 });
  }
  const targetPath = path.resolve(input.targetPath);
  if (!fs.existsSync(targetPath) || !fs.statSync(targetPath).isDirectory()) {
    throw Object.assign(new Error(`目标文件夹不存在：${targetPath}`), { statusCode: 404 });
  }

  if (input.resolution === 'reissue_new') {
    const newId = `case_${crypto.randomUUID().slice(0, 8)}`;
    const tagParsed = parseCaseFolderTags(path.basename(targetPath));
    const disk = readPortableCaseMetadata(targetPath);
    const initialCategory = tagParsed.primaryCategory || disk?.profile.businessCategory || 'civil';
    reissueCaseIdentityMarker(targetPath, { newPortableCaseId: newId, initialCategory });
    if (disk) {
      persistCaseProfile(targetPath, {
        ...mergePortableProfile({
          caseId: newId,
          caseName: path.basename(targetPath),
          caseNumber: '',
          court: '',
          causeOfAction: '',
          stage: '一审',
          ourPosition: 'plaintiff',
          ourParties: [],
          opponentParties: [],
          thirdParties: [],
          templateKey: 'civil_first',
          autoArchiveThreshold: 0.85,
          updatedAt: new Date().toISOString()
        }, disk.profile),
        caseId: newId,
        businessCategory: initialCategory,
        updatedAt: new Date().toISOString()
      });
    }
    return { ok: true, resolution: 'reissue_new', portableCaseId: newId, rootPath: targetPath };
  }

  if (!input.caseId) {
    throw Object.assign(new Error('重绑现有案件时必须提供 caseId'), { statusCode: 400 });
  }
  const row = getCaseRow(input.caseId);
  if (!row) throw Object.assign(new Error('原案件不存在'), { statusCode: 404 });
  if (fs.existsSync(row.rootPath) && !casePathAliases(row.rootPath).some((a) => casePathAliases(targetPath).includes(a))) {
    throw Object.assign(
      new Error('原路径仍存在于磁盘，禁止在两份活目录并存时直接改绑；请先为副本重新生成独立 ID'),
      { statusCode: 409, code: 'OLD_PATH_STILL_EXISTS' }
    );
  }
  const marker = readCaseIdentityMarker(targetPath);
  const boundPortableId = getPortableId(input.caseId);
  const markerPortableId = marker.state === 'ok' ? marker.marker.portableCaseId : null;
  const diskPortableId = portableIdFromProfile(readPortableCaseMetadata(targetPath)?.profile);
  if (marker.state === 'invalid') {
    throw Object.assign(
      new Error(`目标文件夹的 _案件标识.md 无法读取（${marker.error}），已拒绝重绑，请先人工核对`),
      { statusCode: 409, code: 'IDENTITY_MARKER_INVALID' }
    );
  }
  if (markerPortableId && diskPortableId && markerPortableId !== diskPortableId) {
    throw Object.assign(
      new Error(`目标文件夹的 _案件标识.md（${markerPortableId}）与 _案件元数据.json（${diskPortableId}）身份不一致，已拒绝重绑，请先人工核对`),
      { statusCode: 409, code: 'IDENTITY_MISMATCH' }
    );
  }
  const originalPortableId = boundPortableId
    || getCaseIdentityCache(input.caseId)?.portableCaseId
    || portableIdFromProfile(row.profile);
  const effectivePortableId = markerPortableId || diskPortableId;
  if (effectivePortableId) {
    const owner = findCaseByPortableId(effectivePortableId);
    if (owner && owner.caseId !== input.caseId) {
      throw Object.assign(
        new Error(`目标文件夹的案件身份（${effectivePortableId}）属于另一案件（${owner.caseId}），已拒绝重绑，请先人工核对`),
        { statusCode: 409, code: 'IDENTITY_MISMATCH' }
      );
    }
    if (originalPortableId && effectivePortableId !== originalPortableId) {
      throw Object.assign(
        new Error(`目标文件夹的案件身份（${effectivePortableId}）与原案件（${originalPortableId}）不一致，已拒绝重绑，请先人工核对`),
        { statusCode: 409, code: 'IDENTITY_MISMATCH' }
      );
    }
  }
  const portableId = markerPortableId || boundPortableId;
  if (!portableId) throw Object.assign(new Error('目标文件夹缺少有效身份标识'), { statusCode: 400 });
  updateCaseRootPath(input.caseId, targetPath);
  resetCaseWatcher(input.caseId, targetPath);
  upsertCaseIdentityCache(input.caseId, {
    portableCaseId: portableId,
    keyVersion: marker.state === 'ok' ? marker.marker.keyVersion : 1,
    syncState: 'ok'
  });
  return { ok: true, resolution: 'relocate_existing', portableCaseId: portableId, rootPath: targetPath };
}

/** 解决 `_案件标识 (冲突副本).md`：保留选中版本，另一份安全归档为 `.bak`（绝不静默删除）。 */
export function resolveIdentityConflictCopy(
  caseId: string,
  input: { keepFileName: string; confirmed?: boolean }
): { ok: true; archivedCopies: string[]; portableCaseId: string } {
  if (!input.confirmed) {
    throw Object.assign(new Error('处理标识冲突副本必须先经过二次确认'), { statusCode: 400 });
  }
  const row = getCaseRow(caseId);
  if (!row) throw Object.assign(new Error('案件不存在'), { statusCode: 404 });
  const copies = findCaseIdentityConflictCopies(row.rootPath);
  const keepNfc = input.keepFileName.normalize('NFC');
  const candidates = [CASE_IDENTITY_MARKER_FILE, ...copies];
  if (!candidates.includes(keepNfc)) {
    throw Object.assign(new Error(`指定保留的文件不在冲突列表中：${input.keepFileName}`), { statusCode: 400 });
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const archivedCopies: string[] = [];
  const mainPath = path.join(row.rootPath, CASE_IDENTITY_MARKER_FILE);
  if (keepNfc !== CASE_IDENTITY_MARKER_FILE) {
    const keepPath = path.join(row.rootPath, keepNfc);
    if (fs.existsSync(mainPath)) {
      const backupName = `_冲突备份_案件标识_${stamp}_orig.bak`;
      fs.renameSync(mainPath, path.join(row.rootPath, backupName));
      archivedCopies.push(backupName);
    }
    fs.renameSync(keepPath, mainPath);
  }
  for (const copyName of copies) {
    if (copyName === keepNfc) continue;
    const copyPath = path.join(row.rootPath, copyName);
    if (!fs.existsSync(copyPath)) continue;
    const backupName = `_冲突备份_案件标识_${stamp}_${archivedCopies.length + 1}.bak`;
    fs.renameSync(copyPath, path.join(row.rootPath, backupName));
    archivedCopies.push(backupName);
  }

  const marker = readCaseIdentityMarker(row.rootPath);
  if (marker.state !== 'ok') {
    throw Object.assign(new Error(`保留后的 _案件标识.md 校验失败：${marker.state === 'invalid' ? marker.error : '缺失'}`), { statusCode: 409 });
  }
  ensureCaseIdentityBinding(caseId, marker.marker.portableCaseId);
  upsertCaseIdentityCache(caseId, {
    portableCaseId: marker.marker.portableCaseId,
    keyVersion: marker.marker.keyVersion,
    syncState: 'ok'
  });
  return { ok: true, archivedCopies, portableCaseId: marker.marker.portableCaseId };
}

/** 供本机快速读取单案 `_案件标识.md`；缺失时按选项自动复用 `portableCaseId` 补建。 */
export function getOrEnsureCaseIdentityMarker(
  caseId: string,
  options: { createIfMissing?: boolean } = {}
) {
  const row = getCaseRow(caseId);
  if (!row) throw Object.assign(new Error('案件不存在'), { statusCode: 404 });
  const disk = readPortableCaseMetadata(row.rootPath);
  const portableId = ensureCaseIdentityBinding(caseId, portableIdFromProfile(disk?.profile));
  if (options.createIfMissing) {
    return ensureCaseIdentityMarker(row.rootPath, {
      portableCaseId: portableId,
      initialCategory: row.profile.businessCategory
    });
  }
  return { ...readCaseIdentityMarker(row.rootPath), portableCaseId: portableId };
}

export { CATEGORY_TO_FOLDER_TAG };
