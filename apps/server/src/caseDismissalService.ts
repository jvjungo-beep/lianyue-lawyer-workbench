import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  BulkDismissResult,
  CaseDismissal,
  CaseProfile,
  FolderRenameResult,
  SuspectCaseAudit,
  SuspectCaseGroup,
  SuspectCaseItem
} from '@litigation/shared';
import {
  deleteCaseDismissal,
  deleteCaseRow,
  getCaseDismissalPaths,
  getCaseRow,
  getDb,
  listCaseDismissals,
  listCases,
  listDocuments,
  upsertCaseDismissal
} from './db.js';
import { closeCaseWatcher, persistCaseProfile, registerExistingCaseFolder } from './caseManager.js';
import { getPortableId } from './caseIdentity.js';
import {
  clearPortableExclusion,
  isPortableExcluded,
  mergePortableProfile,
  notACaseMarkerPath,
  portableMetadataPath,
  readPortableCaseMetadata,
  removeNotACaseMarker,
  writeNotACaseMarker
} from './casePortableMetadata.js';
import { syncLedgerFiles } from './ledgerService.js';
import { closeCaseRuntime } from './dshBridge.js';
import { prepareTeamLogsForCaseRemoval } from './modules/teamCollab/teamLogLifecycle.js';
import {
  previewFolderRenameForCase,
  renameCaseFolderSafely,
  rollbackFolderRename,
  writeRenameJournal
} from './modules/caseManagement/folderTagService.js';

export interface CaseDismissalImpact {
  caseId: string;
  caseName: string;
  caseNumber: string;
  rootPath: string;
  counts: { documents: number; deadlines: number; logs: number; chatMessages: number; tasks: number };
  /** 是否会顺带去掉文件夹类型标记（物理改名）。 */
  willRename: boolean;
  newFolderName?: string;
  newPath?: string;
  effects: string[];
  /** 清单摘要：执行时必须回传，状态变化即失效。 */
  digest: string;
  generatedAt: string;
}

/**
 * 移出前的影响清单：案名、案号、目录、关联数量、是否会更名与实际影响。
 * 只读；执行移出时必须回传同一份 digest，状态变化后需重新确认。
 */
export function previewCaseDismissalImpact(
  caseId: string,
  options: { stripFolderTag?: boolean } = {}
): CaseDismissalImpact {
  const row = getCaseRow(caseId);
  if (!row) throw Object.assign(new Error('案件不存在'), { statusCode: 404 });
  const db = getDb();
  const count = (sql: string): number => Number((db.prepare(sql).get(caseId) as { n: number } | undefined)?.n || 0);
  const counts = {
    documents: count('SELECT COUNT(*) AS n FROM documents WHERE case_id = ?'),
    deadlines: count('SELECT COUNT(*) AS n FROM deadlines WHERE case_id = ?'),
    logs: count('SELECT COUNT(*) AS n FROM case_logs WHERE case_id = ?'),
    chatMessages: count('SELECT COUNT(*) AS n FROM chat_messages WHERE case_id = ?'),
    tasks: count('SELECT COUNT(*) AS n FROM task_runs WHERE case_id = ?')
  };
  const stripFolderTag = options.stripFolderTag !== false;
  let willRename = false;
  let newFolderName: string | undefined;
  let newPath: string | undefined;
  if (stripFolderTag) {
    try {
      const preview = previewFolderRenameForCase(caseId, 'dismiss_strip');
      willRename = preview.canRename && preview.newPath !== preview.rootPath;
      if (willRename) {
        newFolderName = preview.newBasename;
        newPath = preview.newPath;
      }
    } catch {
      willRename = false;
    }
  }
  const effects = [
    '平台登记（案件行、材料索引、待办、会话、任务）会被移除',
    '办案日志独立保留，并标记为原案件已移出',
    '物理文件夹与其中的材料原件不会被删除或移动',
    '会在案卷根目录写入「并非案件项目」标记，其他电脑据此跳过',
    willRename ? `文件夹会改名为「${newFolderName}」` : '文件夹不会改名'
  ];
  const digest = crypto
    .createHash('sha256')
    .update(JSON.stringify({ caseId, rootPath: row.rootPath, counts, willRename, newPath: newPath || null }))
    .digest('hex');
  return {
    caseId,
    caseName: row.profile.caseName,
    caseNumber: row.profile.caseNumber || '',
    rootPath: row.rootPath,
    counts,
    willRename,
    newFolderName,
    newPath,
    effects,
    digest,
    generatedAt: new Date().toISOString()
  };
}

export interface DismissCaseResult {
  ok: boolean;
  /** 平台内被清理的登记信息 */
  caseId: string;
  caseName: string;
  rootPath: string;
  /** 一并清理的材料索引条数 */
  documentCount: number;
  /** 办案日志不级联删除，查询时标记为原案件已移出的保留历史。 */
  caseLogsRetained: true;
  /** 明确告知：物理文件夹与其中文件未被任何改动 */
  physicalFilesUntouched: true;
  /** 若执行了消除类型标记的物理文件夹重命名，返回结果详情。 */
  folderRename?: FolderRenameResult;
}

/**
 * 人工确认「这不是案件」：把该目录从平台移出。
 * - 仅删除平台登记（案件行、材料索引、待办/会话随外键清理；办案日志独立保留并标记历史）
 * - 写入排除清单，后续扫描不会再把同一目录收回平台
 * - 在案卷根目录写入可跨机同步的「并非案件项目」标记（_案件元数据.json excluded + _并非案件项目.md），
 *   另一台电脑扫描时据此跳过；绝不删除、移动或改写案卷材料原件
 */
function capturePortableRollbackState(rootPath: string): { metadataContent: Buffer | null; markerContent: Buffer | null } {
  const metaPath = portableMetadataPath(rootPath);
  const markerPath = notACaseMarkerPath(rootPath);
  return {
    metadataContent: fs.existsSync(metaPath) ? fs.readFileSync(metaPath) : null,
    markerContent: fs.existsSync(markerPath) ? fs.readFileSync(markerPath) : null
  };
}

function restorePortableRollbackState(rootPath: string, state: { metadataContent: Buffer | null; markerContent: Buffer | null }): void {
  const metaPath = portableMetadataPath(rootPath);
  const markerPath = notACaseMarkerPath(rootPath);
  try {
    if (state.metadataContent) fs.writeFileSync(metaPath, state.metadataContent);
    else fs.rmSync(metaPath, { force: true });
  } catch { /* best-effort rollback */ }
  try {
    if (state.markerContent) fs.writeFileSync(markerPath, state.markerContent);
    else fs.rmSync(markerPath, { force: true });
  } catch { /* best-effort rollback */ }
}

export async function dismissCase(
  caseId: string,
  source: 'manual' | 'bulk' = 'manual',
  options: { stripFolderTag?: boolean; syncRoots?: string[] } = {}
): Promise<DismissCaseResult> {
  const row = getCaseRow(caseId);
  if (!row) throw new Error('案件不存在');
  const rootPath = path.resolve(row.rootPath);
  const docs = listDocuments(caseId);
  const db = getDb();
  const stripFolderTag = options.stripFolderTag !== false;
  const operationId = `dismiss:${caseId}:${Date.now()}`;
  // Stop active work before taking the write lock. A runtime teardown failure
  // aborts before any case/index deletion; never hold the DB lock while waiting.
  await closeCaseRuntime(caseId);
  try { await closeCaseWatcher(caseId); }
  catch (error) {
    console.warn(`[watch] 案件 ${caseId} 移出前关闭监听失败（继续尝试安全改名与移出）：${error instanceof Error ? error.message : String(error)}`);
  }

  const rollbackDisk = capturePortableRollbackState(rootPath);
  const disk = readPortableCaseMetadata(rootPath);
  const portableId = getPortableId(caseId) || disk?.profile.caseId || row.profile.caseId;
  const markedAt = new Date().toISOString();
  const portableProfile: CaseProfile = {
    ...mergePortableProfile(row.profile, disk?.profile),
    caseId: portableId,
    excluded: true,
    excludedAt: markedAt,
    updatedAt: markedAt
  };
  try {
    // Fail closed: if the portable marker cannot be written, do not remove the
    // local registration, otherwise the other machine would happily re-add it.
    persistCaseProfile(rootPath, portableProfile);
    writeNotACaseMarker(rootPath, portableProfile, markedAt);
  } catch (error) {
    restorePortableRollbackState(rootPath, rollbackDisk);
    throw new Error(`无法写入跨机排除标记，已取消移出：${error instanceof Error ? error.message : String(error)}`);
  }

  let folderRename: FolderRenameResult | undefined;
  let finalRootPath = rootPath;
  if (stripFolderTag) {
    try {
      folderRename = renameCaseFolderSafely({
        operationId,
        caseId,
        portableCaseId: portableId,
        rootPath,
        action: 'dismiss_strip',
        syncRoots: options.syncRoots,
        allowSyncRootDowngrade: true,
        backupMetadataJson: rollbackDisk.metadataContent ? rollbackDisk.metadataContent.toString('utf-8') : null,
        backupMarkerText: rollbackDisk.markerContent ? rollbackDisk.markerContent.toString('utf-8') : null
      });
      finalRootPath = folderRename.newPath;
    } catch (error) {
      restorePortableRollbackState(rootPath, rollbackDisk);
      throw error;
    }
  }

  db.exec('BEGIN IMMEDIATE');
  try {
    upsertCaseDismissal({
      rootPath: finalRootPath,
      caseName: row.profile.caseName,
      profileSnapshot: row.profile,
      documentCount: docs.length,
      source
    });
    prepareTeamLogsForCaseRemoval(db, caseId);
    deleteCaseRow(caseId);
    if (folderRename?.renamed) {
      writeRenameJournal({
        operationId,
        caseId,
        portableCaseId: portableId,
        action: 'dismiss_strip',
        oldPath: folderRename.oldPath,
        newPath: folderRename.newPath,
        state: 'committed'
      });
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    if (folderRename?.renamed) {
      rollbackFolderRename({
        operationId,
        caseId,
        portableCaseId: portableId,
        action: 'dismiss_strip',
        oldPath: folderRename.oldPath,
        newPath: folderRename.newPath,
        errorMessage: error instanceof Error ? error.message : String(error)
      });
    }
    restorePortableRollbackState(rootPath, rollbackDisk);
    throw error;
  }

  try { await closeCaseWatcher(caseId); }
  catch (error) {
    console.warn(`[watch] 案件 ${caseId} 已移出平台，但监听关闭失败（不掩盖已提交结果）：${error instanceof Error ? error.message : String(error)}`);
  }
  syncLedgerFiles();

  return {
    ok: true,
    caseId,
    caseName: row.profile.caseName,
    rootPath: finalRootPath,
    documentCount: docs.length,
    caseLogsRetained: true,
    physicalFilesUntouched: true,
    ...(folderRename ? { folderRename } : {})
  };
}

export interface RestoreDismissalResult {
  ok: boolean;
  caseId: string;
  caseName: string;
  rootPath: string;
  existed: boolean;
}

export interface PortableMarkerBackfillResult {
  ok: true;
  dryRun: boolean;
  total: number;
  wouldWrite: number;
  written: number;
  skipped: Array<{ caseName: string; rootPath: string; reason: string }>;
  errors: Array<{ caseName: string; rootPath: string; error: string }>;
}

/**
 * 把本机已有排除清单补写成案卷内可跨机同步的标记。
 * 仅写 _案件元数据.json 的 excluded 与 _并非案件项目.md；不删除、不移动材料。
 */
export function backfillPortableDismissalMarkers(
  options: { dryRun?: boolean } = {}
): PortableMarkerBackfillResult {
  const dryRun = options.dryRun === true;
  const records = listCaseDismissals();
  const result: PortableMarkerBackfillResult = {
    ok: true,
    dryRun,
    total: records.length,
    wouldWrite: 0,
    written: 0,
    skipped: [],
    errors: []
  };
  for (const record of records) {
    const rootPath = path.resolve(record.rootPath);
    if (!fs.existsSync(rootPath) || !fs.statSync(rootPath).isDirectory()) {
      result.skipped.push({ caseName: record.caseName, rootPath, reason: '目录不存在或不可访问' });
      continue;
    }
    if (isPortableExcluded(rootPath)) {
      result.skipped.push({ caseName: record.caseName, rootPath, reason: '案卷内已有排除标记' });
      continue;
    }
    const snapshot = record.profileSnapshot;
    if (!snapshot) {
      result.skipped.push({ caseName: record.caseName, rootPath, reason: '缺少案件资料快照，无法生成标记' });
      continue;
    }
    const disk = readPortableCaseMetadata(rootPath);
    const portableId = disk?.profile.caseId || snapshot.caseId;
    const markedAt = record.dismissedAt || new Date().toISOString();
    const profile: CaseProfile = {
      ...mergePortableProfile(snapshot, disk?.profile),
      caseId: portableId,
      excluded: true,
      excludedAt: markedAt,
      updatedAt: new Date().toISOString()
    };
    result.wouldWrite += 1;
    if (dryRun) continue;
    try {
      persistCaseProfile(rootPath, profile);
      writeNotACaseMarker(rootPath, profile, markedAt);
      result.written += 1;
    } catch (error) {
      result.errors.push({
        caseName: record.caseName,
        rootPath,
        error: error instanceof Error ? error.message : String(error)
      });
    }
  }
  return result;
}

/** 从排除清单恢复：按磁盘目录重新以无侵入方式登记，并回填移出前的案件资料快照；可选补回文件夹类型标记。 */
export function restoreDismissal(
  dismissalId: string,
  options: { addFolderTag?: boolean; syncRoots?: string[] } = {}
): RestoreDismissalResult {
  const record = listCaseDismissals().find((d) => d.id === dismissalId);
  if (!record) throw new Error('排除记录不存在');
  if (!fs.existsSync(record.rootPath) || !fs.statSync(record.rootPath).isDirectory()) {
    throw new Error(`原文件夹已不存在或不可访问：${record.rootPath}`);
  }
  const snapshot = record.profileSnapshot;
  // 先清掉跨机排除标记，否则登记逻辑会认为该目录仍被排除。
  const disk = readPortableCaseMetadata(record.rootPath);
  if (snapshot) {
    const portableId = disk?.profile.caseId || snapshot.caseId;
    persistCaseProfile(record.rootPath, {
      ...mergePortableProfile(snapshot, disk?.profile),
      caseId: portableId,
      excluded: false,
      excludedAt: undefined,
      updatedAt: new Date().toISOString()
    });
  } else {
    clearPortableExclusion(record.rootPath);
  }
  removeNotACaseMarker(record.rootPath);

  let finalRootPath = path.resolve(record.rootPath);
  if (options.addFolderTag) {
    const rename = renameCaseFolderSafely({
      operationId: `restore-tag:${dismissalId}:${Date.now()}`,
      portableCaseId: disk?.profile.caseId || snapshot?.caseId,
      rootPath: finalRootPath,
      action: 'restore_add_tag',
      targetCategory: snapshot?.businessCategory || 'civil',
      syncRoots: options.syncRoots,
      allowSyncRootDowngrade: true
    });
    finalRootPath = rename.newPath;
  }

  const registered = registerExistingCaseFolder({
    rootPath: finalRootPath,
    caseName: snapshot?.caseName?.trim() || record.caseName,
    businessCategory: snapshot?.businessCategory || 'civil',
    caseNumber: snapshot?.caseNumber || '',
    court: snapshot?.court || '',
    notes: snapshot?.notes,
    stage: snapshot?.stage,
    preferredCaseId: snapshot?.caseId
  });
  deleteCaseDismissal(dismissalId);
  syncLedgerFiles();
  return {
    ok: true,
    caseId: registered.profile.caseId,
    caseName: registered.profile.caseName,
    rootPath: registered.rootPath,
    existed: registered.existed
  };
}

/** 仅解除排除，不重新登记（下次扫描可以重新发现该目录） */
export function removeDismissal(dismissalId: string): CaseDismissal {
  const removed = deleteCaseDismissal(dismissalId);
  if (!removed) throw new Error('排除记录不存在');
  if (fs.existsSync(removed.rootPath)) {
    try { clearPortableExclusion(removed.rootPath); } catch { /* best-effort marker cleanup */ }
  }
  return removed;
}

export { listCaseDismissals, getCaseDismissalPaths };

const NOT_IN_BOARD_KEYWORD = '不纳入看板';
const CLOSED_KEYWORD = '已结案';

/**
 * 疑似误扫审计：把可能不是独立案件的登记分组列出（只读，不修改任何数据）。
 * - nested：目录嵌套在另一个已登记案件目录内（最典型的「案件里的参考文件夹」）
 * - not_in_board：路径含「不纳入看板」
 * - closed：路径含「已结案」
 */
export function auditSuspectCases(): SuspectCaseAudit {
  const cases = listCases();
  const normalized = cases.map((c) => ({ ...c, normalizedPath: path.resolve(c.rootPath) }));
  const byPath = new Map(normalized.map((c) => [c.normalizedPath, c]));
  const items: SuspectCaseItem[] = [];
  const groupCounts: Record<SuspectCaseGroup, number> = { nested: 0, not_in_board: 0, closed: 0 };

  for (const current of normalized) {
    const groups: SuspectCaseGroup[] = [];
    let nestedParentName: string | undefined;
    let nestedParentPath: string | undefined;

    // 嵌套判定：存在另一个已登记案件，其路径是当前路径的严格前缀
    let probe = path.dirname(current.normalizedPath);
    while (probe && probe !== path.dirname(probe)) {
      const parent = byPath.get(probe);
      if (parent && parent.id !== current.id) {
        nestedParentName = parent.name;
        nestedParentPath = parent.rootPath;
        break;
      }
      probe = path.dirname(probe);
    }
    if (nestedParentName) groups.push('nested');
    if (current.rootPath.includes(NOT_IN_BOARD_KEYWORD)) groups.push('not_in_board');
    if (current.rootPath.includes(CLOSED_KEYWORD)) groups.push('closed');

    if (groups.length === 0) continue;
    for (const group of groups) groupCounts[group] += 1;
    items.push({
      caseId: current.id,
      name: current.name,
      rootPath: current.rootPath,
      fileCount: current.fileCount,
      workStatus: current.workStatus,
      businessCategory: current.businessCategory,
      groups,
      nestedParentName,
      nestedParentPath
    });
  }

  items.sort((a, b) => a.rootPath.localeCompare(b.rootPath, 'zh-Hans-CN'));
  return { total: items.length, groups: groupCounts, items };
}

/**
 * 批量移出平台：与单案一致（只删登记与索引、材料原件零改动），
 * 先写跨机排除标记，再可选消除文件夹类型标记，事务内统一写入排除清单并删除登记，最后只同步一次台账。
 */
export async function bulkDismissCases(
  caseIds: string[],
  options: { stripFolderTag?: boolean; syncRoots?: string[] } = {}
): Promise<BulkDismissResult> {
  const uniqueIds = Array.from(new Set((caseIds || []).filter((id) => typeof id === 'string' && id.trim())));
  if (!uniqueIds.length) throw new Error('没有要移出的案件');
  if (uniqueIds.length > 1000) throw new Error('单次最多移出 1000 个案件');
  const stripFolderTag = options.stripFolderTag !== false;

  const dismissed: BulkDismissResult['dismissed'] = [];
  const skipped: BulkDismissResult['skipped'] = [];
  const rows: Array<{
    caseId: string;
    rootPath: string;
    finalRootPath: string;
    profile: CaseProfile;
    portableId: string;
    documentCount: number;
    operationId: string;
    folderRename?: FolderRenameResult;
  }> = [];

  for (const caseId of uniqueIds) {
    const row = getCaseRow(caseId);
    if (!row) {
      skipped.push({ caseId, reason: '案件不存在（可能已移出）' });
      continue;
    }
    const documentCount = listDocuments(caseId).length;
    const resolvedRoot = path.resolve(row.rootPath);
    const disk = readPortableCaseMetadata(resolvedRoot);
    const portableId = getPortableId(caseId) || disk?.profile.caseId || row.profile.caseId;
    rows.push({
      caseId,
      rootPath: resolvedRoot,
      finalRootPath: resolvedRoot,
      profile: row.profile,
      portableId,
      documentCount,
      operationId: `bulk-dismiss:${caseId}:${Date.now()}`
    });
  }
  if (!rows.length) {
    return { ok: true, dismissed, skipped, physicalFilesUntouched: true };
  }

  const db = getDb();
  for (const row of rows) {
    await closeCaseRuntime(row.caseId);
    try { await closeCaseWatcher(row.caseId); }
    catch (error) {
      console.warn(`[watch] 案件 ${row.caseId} 批量移出前关闭监听失败（继续尝试安全改名与移出）：${error instanceof Error ? error.message : String(error)}`);
    }
  }
  // 先为每个目录写跨机排除标记；任一失败则回滚已写的磁盘标记并整批取消。
  const rollbackStates: Array<{ rootPath: string; state: { metadataContent: Buffer | null; markerContent: Buffer | null } }> = [];
  for (const row of rows) {
    const rollbackState = capturePortableRollbackState(row.rootPath);
    const disk = readPortableCaseMetadata(row.rootPath);
    const markedAt = new Date().toISOString();
    const portableProfile: CaseProfile = {
      ...mergePortableProfile(row.profile, disk?.profile),
      caseId: row.portableId,
      excluded: true,
      excludedAt: markedAt,
      updatedAt: markedAt
    };
    try {
      persistCaseProfile(row.rootPath, portableProfile);
      writeNotACaseMarker(row.rootPath, portableProfile, markedAt);
      rollbackStates.push({ rootPath: row.rootPath, state: rollbackState });
    } catch (error) {
      restorePortableRollbackState(row.rootPath, rollbackState);
      for (const prev of rollbackStates) restorePortableRollbackState(prev.rootPath, prev.state);
      throw new Error(`无法为「${row.profile.caseName}」写入跨机排除标记，整批已取消：${error instanceof Error ? error.message : String(error)}`);
    }
  }

  if (stripFolderTag) {
    for (const row of rows) {
      try {
        const renamed = renameCaseFolderSafely({
          operationId: row.operationId,
          caseId: row.caseId,
          portableCaseId: row.portableId,
          rootPath: row.rootPath,
          action: 'dismiss_strip',
          syncRoots: options.syncRoots,
          allowSyncRootDowngrade: true
        });
        row.folderRename = renamed;
        row.finalRootPath = renamed.newPath;
      } catch (error) {
        for (const done of rows) {
          if (done.folderRename?.renamed) {
            rollbackFolderRename({
              operationId: done.operationId,
              caseId: done.caseId,
              portableCaseId: done.portableId,
              action: 'dismiss_strip',
              oldPath: done.folderRename.oldPath,
              newPath: done.folderRename.newPath,
              errorMessage: error instanceof Error ? error.message : String(error)
            });
          }
        }
        for (const prev of rollbackStates) restorePortableRollbackState(prev.rootPath, prev.state);
        throw error;
      }
    }
  }

  db.exec('BEGIN IMMEDIATE');
  try {
    for (const row of rows) {
      upsertCaseDismissal({
        rootPath: row.finalRootPath,
        caseName: row.profile.caseName,
        profileSnapshot: row.profile,
        documentCount: row.documentCount,
        source: 'bulk'
      });
      prepareTeamLogsForCaseRemoval(db, row.caseId);
      deleteCaseRow(row.caseId);
      if (row.folderRename?.renamed) {
        writeRenameJournal({
          operationId: row.operationId,
          caseId: row.caseId,
          portableCaseId: row.portableId,
          action: 'dismiss_strip',
          oldPath: row.folderRename.oldPath,
          newPath: row.folderRename.newPath,
          state: 'committed'
        });
      }
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    for (const row of rows) {
      if (row.folderRename?.renamed) {
        rollbackFolderRename({
          operationId: row.operationId,
          caseId: row.caseId,
          portableCaseId: row.portableId,
          action: 'dismiss_strip',
          oldPath: row.folderRename.oldPath,
          newPath: row.folderRename.newPath,
          errorMessage: error instanceof Error ? error.message : String(error)
        });
      }
    }
    for (const prev of rollbackStates) restorePortableRollbackState(prev.rootPath, prev.state);
    throw error;
  }

  for (const row of rows) {
    try { await closeCaseWatcher(row.caseId); }
    catch (error) {
      console.warn(`[watch] 案件 ${row.caseId} 已批量移出，监听关闭失败（不掩盖删除结果）：${error instanceof Error ? error.message : String(error)}`);
    }
    dismissed.push({
      caseId: row.caseId,
      caseName: row.profile.caseName,
      rootPath: row.finalRootPath,
      documentCount: row.documentCount
    });
  }
  syncLedgerFiles();
  return { ok: true, dismissed, skipped, physicalFilesUntouched: true };
}
