import type { DatabaseSync } from 'node:sqlite';

function hasTable(db: DatabaseSync, name: string): boolean {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));
}

/** 仅接收调用方数据库，案件移除事务与日志汇聚可以共用而无需反向依赖 getDb。 */
export function ensureTeamLogLifecycleSchema(db: DatabaseSync): void {
  if (!hasTable(db, 'team_log_outbox')) return;
  const columns = new Set(db.prepare('PRAGMA table_info(team_log_outbox)').all().map(row => String(row.name)));
  if (!columns.has('blocked_reason')) db.exec('ALTER TABLE team_log_outbox ADD COLUMN blocked_reason TEXT');
  if (!columns.has('blocked_at')) db.exec('ALTER TABLE team_log_outbox ADD COLUMN blocked_at TEXT');
}

/**
 * 必须在删除 cases 行的同一个 SQLite 事务内调用。
 * sent=2 表示永久取消；payload、原因和时间均保留供审计，绝不物理删除 outbox。
 */
export function prepareTeamLogsForCaseRemoval(db: DatabaseSync, caseId: string): void {
  ensureTeamLogLifecycleSchema(db);
  if (hasTable(db, 'team_log_settings')) {
    db.prepare('UPDATE team_log_settings SET enabled=0 WHERE case_id=?').run(caseId);
  }
  if (!hasTable(db, 'team_log_outbox')) return;
  const pending = db.prepare('SELECT op,payload FROM team_log_outbox WHERE case_id=? AND sent=0 ORDER BY rowid').all(caseId);
  const blockedAt = new Date().toISOString();
  const cancel = db.prepare('UPDATE team_log_outbox SET sent=2, blocked_reason=?, blocked_at=? WHERE op=? AND sent=0');
  for (const job of pending) {
    let kind: unknown;
    try { kind = JSON.parse(String(job.payload)).kind; } catch { /* 损坏任务也不能在删案后外发 */ }
    // 撤回只依赖不可变 payload 中的 portableCaseId；案件和绑定随后删除也仍应允许发布。
    if (kind === 'withdraw') continue;
    const reason = kind === 'create' || kind === 'update'
      ? `案件已移出，取消尚未发布的日志${kind === 'create' ? '新建' : '修订'}`
      : '案件已移出，且待发送记录无效，已隔离';
    cancel.run(reason, blockedAt, job.op);
  }
}
