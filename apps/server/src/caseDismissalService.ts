import fs from 'node:fs';
import path from 'node:path';
import type { CaseDismissal } from '@litigation/shared';
import {
  deleteCaseDismissal,
  deleteCaseRow,
  getCaseDismissalPaths,
  getCaseRow,
  getDb,
  listCaseDismissals,
  listDocuments,
  upsertCaseDismissal
} from './db.js';
import { closeCaseWatcher, registerExistingCaseFolder } from './caseManager.js';
import { syncLedgerFiles } from './ledgerService.js';

export interface DismissCaseResult {
  ok: boolean;
  /** 平台内被清理的登记信息 */
  caseId: string;
  caseName: string;
  rootPath: string;
  /** 一并清理的材料索引条数 */
  documentCount: number;
  /** 明确告知：物理文件夹与其中文件未被任何改动 */
  physicalFilesUntouched: true;
}

/**
 * 人工确认「这不是案件」：把该目录从平台移出。
 * - 仅删除平台登记（案件行、材料索引、待办/日志/会话均随外键级联清理）
 * - 写入排除清单，后续扫描不会再把同一目录收回平台
 * - 物理文件夹与其中文件绝不删除、不移动、不写入任何标记文件
 */
export async function dismissCase(caseId: string): Promise<DismissCaseResult> {
  const row = getCaseRow(caseId);
  if (!row) throw new Error('案件不存在');
  const rootPath = path.resolve(row.rootPath);
  const docs = listDocuments(caseId);
  const db = getDb();

  db.exec('BEGIN IMMEDIATE');
  try {
    upsertCaseDismissal({
      rootPath,
      caseName: row.profile.caseName,
      profileSnapshot: row.profile,
      documentCount: docs.length,
      source: 'manual'
    });
    deleteCaseRow(caseId);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }

  await closeCaseWatcher(caseId);
  syncLedgerFiles();

  return {
    ok: true,
    caseId,
    caseName: row.profile.caseName,
    rootPath,
    documentCount: docs.length,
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
    stage: snapshot?.stage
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
