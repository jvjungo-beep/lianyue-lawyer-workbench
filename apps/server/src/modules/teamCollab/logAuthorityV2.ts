import type { DatabaseSync } from 'node:sqlite';
import { WorkLogV2Error, ensureLogLocalSchemaV2, isLogTakenOverByV2 } from './logLocalStoreV2.js';

/**
 * 统一判定本机案件是否已由 V2 个人空间接管。
 * 同时覆盖 `case_identity_bindings` 与用户确认过的 `log_case_links_v2`，避免仅有 V2 映射时旧入口漏判。
 */
export function v2TakeoverPortableCaseId(db: DatabaseSync, localCaseId: string): string | null {
  ensureLogLocalSchemaV2(db);
  try {
    const hasBindingTable = Boolean(db.prepare(
      "SELECT 1 FROM sqlite_master WHERE type='table' AND name='case_identity_bindings'"
    ).get());
    if (hasBindingTable) {
      const binding = db.prepare('SELECT portable_id FROM case_identity_bindings WHERE local_case_id=?')
        .get(localCaseId) as { portable_id: string } | undefined;
      if (binding?.portable_id) {
        const authority = db.prepare(
          "SELECT 1 FROM case_log_authority_v2 WHERE portable_case_id=? AND authority IN ('personal_sync','team_sync') LIMIT 1"
        ).get(binding.portable_id);
        if (authority) return binding.portable_id;
      }
    }
  } catch {
    // 精简测试库可能没有案件身份表；此时仅依赖下方 V2 链接映射判定。
  }
  const linked = db.prepare(`
    SELECT l.portable_case_id AS portable_id FROM log_case_links_v2 l
    JOIN case_log_authority_v2 a ON a.portable_case_id = l.portable_case_id
    WHERE l.local_case_id=? AND l.confirmed=1 AND a.authority IN ('personal_sync','team_sync')
    ORDER BY l.updated_at DESC LIMIT 1
  `).get(localCaseId) as { portable_id: string } | undefined;
  return linked?.portable_id ?? null;
}

export function assertCaseNotTakenOverByV2(db: DatabaseSync, localCaseId: string | null | undefined): void {
  if (!localCaseId) return;
  const portable = v2TakeoverPortableCaseId(db, localCaseId);
  if (portable) {
    throw new WorkLogV2Error(
      '该案件已由个人空间同步接管，旧本机写/恢复/导出/备份入口已冻结，请使用新版协议',
      426, 'CLIENT_UPGRADE_REQUIRED', { portableCaseId: portable }
    );
  }
}

export function assertLogNotTakenOverByV2(db: DatabaseSync, logId: string, localCaseId?: string | null): void {
  ensureLogLocalSchemaV2(db);
  if (isLogTakenOverByV2(db, logId)) {
    throw new WorkLogV2Error(
      '该日志已由个人空间同步接管，旧本机入口禁止写入或恢复',
      426, 'CLIENT_UPGRADE_REQUIRED'
    );
  }
  if (localCaseId) assertCaseNotTakenOverByV2(db, localCaseId);
}
