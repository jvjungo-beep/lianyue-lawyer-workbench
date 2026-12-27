import path from 'node:path';
import type { CaseLogVersion } from '@litigation/shared';
import { getDb } from '../../db.js';
import { runtimeConfig } from '../../config.js';
import { getCaseLog } from '../../caseLogService.js';
import { createConsistentSqliteBackup } from '../../dbMigrations.js';
import { writeCollabLocalTransaction } from './localStore.js';
import { currentLocalLogRevision, ensureLocalLogBaselineInTx, listLocalLogVersions } from './localLogVersions.js';

/** 旧日志首次编辑的显式基线步骤；不在服务启动、读取列表或云端切换时自动运行。 */
export function establishLocalLogBaseline(caseId: string | null, logId: string): { versions: CaseLogVersion[]; backupPath?: string } {
  const db = getDb();
  const log = getCaseLog(logId);
  if (!log || log.caseId !== caseId) throw new Error('日志不存在或不属于当前案件');
  if (currentLocalLogRevision(db, logId) > 0) return { versions: listLocalLogVersions(db, caseId, logId) };
  const outboxTable = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='team_log_outbox'").get();
  const shared = outboxTable ? db.prepare('SELECT 1 FROM team_log_outbox WHERE log_id=? LIMIT 1').get(logId) : null;
  if (shared) throw new Error('已共享旧日志需通过迁移核对，不能私下建立基线');
  const backupPath = createConsistentSqliteBackup(db, path.join(runtimeConfig.caseStorageRoot, '.litigation-harness.db'));
  writeCollabLocalTransaction(db, () => {
    ensureLocalLogBaselineInTx(db, logId, log.authorId || log.authorName || 'local:default');
  });
  return { versions: listLocalLogVersions(db, caseId, logId), backupPath };
}
