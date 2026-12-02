import fs from 'node:fs';
import path from 'node:path';
import type {
  BulkDismissResult,
  CaseDismissal,
  CaseProfile,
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
import { closeCaseWatcher, registerExistingCaseFolder } from './caseManager.js';
import { syncLedgerFiles } from './ledgerService.js';
import { closeCaseRuntime } from './dshBridge.js';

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
}

/**
 * 人工确认「这不是案件」：把该目录从平台移出。
 * - 仅删除平台登记（案件行、材料索引、待办/会话随外键清理；办案日志独立保留并标记历史）
 * - 写入排除清单，后续扫描不会再把同一目录收回平台
 * - 物理文件夹与其中文件绝不删除、不移动、不写入任何标记文件
 */
export async function dismissCase(caseId: string, source: 'manual' | 'bulk' = 'manual'): Promise<DismissCaseResult> {
  const row = getCaseRow(caseId);
  if (!row) throw new Error('案件不存在');
  const rootPath = path.resolve(row.rootPath);
  const docs = listDocuments(caseId);
  const db = getDb();
  // Stop active work before taking the write lock. A runtime teardown failure
  // aborts before any case/index deletion; never hold the DB lock while waiting.
  await closeCaseRuntime(caseId);

  db.exec('BEGIN IMMEDIATE');
  try {
    upsertCaseDismissal({
      rootPath,
      caseName: row.profile.caseName,
      profileSnapshot: row.profile,
      documentCount: docs.length,
      source
    });
    deleteCaseRow(caseId);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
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
    rootPath,
    documentCount: docs.length,
    caseLogsRetained: true,
    physicalFilesUntouched: true
  };
}

export interface RestoreDismissalResult {
  ok: boolean;
  caseId: string;
  caseName: string;
  rootPath: string;
  existed: boolean;
}

/** 从排除清单恢复：按磁盘目录重新以无侵入方式登记，并回填移出前的案件资料快照 */
export function restoreDismissal(dismissalId: string): RestoreDismissalResult {
  const record = listCaseDismissals().find((d) => d.id === dismissalId);
  if (!record) throw new Error('排除记录不存在');
  if (!fs.existsSync(record.rootPath) || !fs.statSync(record.rootPath).isDirectory()) {
    throw new Error(`原文件夹已不存在或不可访问：${record.rootPath}`);
  }
  const snapshot = record.profileSnapshot;
  const registered = registerExistingCaseFolder({
    rootPath: record.rootPath,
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
 * 批量移出平台：与单案一致（只删登记与索引、物理文件夹零改动），
 * 事务内统一写入排除清单并删除登记，最后只同步一次台账。
 */
export async function bulkDismissCases(caseIds: string[]): Promise<BulkDismissResult> {
  const uniqueIds = Array.from(new Set((caseIds || []).filter((id) => typeof id === 'string' && id.trim())));
  if (!uniqueIds.length) throw new Error('没有要移出的案件');
  if (uniqueIds.length > 1000) throw new Error('单次最多移出 1000 个案件');

  const dismissed: BulkDismissResult['dismissed'] = [];
  const skipped: BulkDismissResult['skipped'] = [];
  const rows: Array<{ caseId: string; rootPath: string; profile: CaseProfile; documentCount: number }> = [];

  for (const caseId of uniqueIds) {
    const row = getCaseRow(caseId);
    if (!row) {
      skipped.push({ caseId, reason: '案件不存在（可能已移出）' });
      continue;
    }
    const documentCount = listDocuments(caseId).length;
    rows.push({ caseId, rootPath: path.resolve(row.rootPath), profile: row.profile, documentCount });
  }
  if (!rows.length) {
    return { ok: true, dismissed, skipped, physicalFilesUntouched: true };
  }

  const db = getDb();
  for (const row of rows) await closeCaseRuntime(row.caseId);
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const row of rows) {
      upsertCaseDismissal({
        rootPath: row.rootPath,
        caseName: row.profile.caseName,
        profileSnapshot: row.profile,
        documentCount: row.documentCount,
        source: 'bulk'
      });
      deleteCaseRow(row.caseId);
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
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
      rootPath: row.rootPath,
      documentCount: row.documentCount
    });
  }
  syncLedgerFiles();
  return { ok: true, dismissed, skipped, physicalFilesUntouched: true };
}
