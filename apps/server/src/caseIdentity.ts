import { getCaseRow, getDb } from './db.js';
import type { CaseProfile } from '@litigation/shared';

export interface CaseIdentityBinding {
  localCaseId: string;
  portableId: string;
  createdAt: string;
  updatedAt: string;
}

function conflict(message: string): never {
  throw Object.assign(new Error(message), { statusCode: 409 });
}

export function getPortableId(localCaseId: string): string | null {
  const row = getDb()
    .prepare('SELECT portable_id FROM case_identity_bindings WHERE local_case_id=?')
    .get(localCaseId) as { portable_id: string } | undefined;
  return row?.portable_id || null;
}

export function findCaseByPortableId(portableId: string): { caseId: string; rootPath: string; profile: CaseProfile } | null {
  const db = getDb();
  const binding = db.prepare('SELECT local_case_id FROM case_identity_bindings WHERE portable_id=?')
    .get(portableId) as { local_case_id: string } | undefined;
  if (!binding) return null;
  const row = getCaseRow(binding.local_case_id);
  return row ? { caseId: binding.local_case_id, ...row } : null;
}

export function listCaseIdentityBindings(): CaseIdentityBinding[] {
  return getDb()
    .prepare('SELECT local_case_id, portable_id, created_at, updated_at FROM case_identity_bindings ORDER BY updated_at DESC')
    .all()
    .map((row) => {
      const record = row as Record<string, unknown>;
      return {
        localCaseId: String(record.local_case_id),
        portableId: String(record.portable_id),
        createdAt: String(record.created_at),
        updatedAt: String(record.updated_at)
      };
    });
}

/**
 * 绑定本机 caseId 与可移植 caseId。冲突必须失败关闭：
 * - portableId 已绑定到另一个本机案件；
 * - 本机案件已绑定到另一个 portableId。
 */
export function bindCaseIdentity(localCaseId: string, portableId: string): void {
  if (!localCaseId || !portableId) throw new Error('案件身份绑定参数不完整');
  const db = getDb();
  const byPortable = db.prepare('SELECT local_case_id FROM case_identity_bindings WHERE portable_id=?')
    .get(portableId) as { local_case_id: string } | undefined;
  if (byPortable && byPortable.local_case_id !== localCaseId) {
    conflict(`可移植案件身份 ${portableId} 已绑定到另一个本机案件（${byPortable.local_case_id}），请先人工核对`);
  }
  const byLocal = db.prepare('SELECT portable_id FROM case_identity_bindings WHERE local_case_id=?')
    .get(localCaseId) as { portable_id: string } | undefined;
  if (byLocal && byLocal.portable_id !== portableId) {
    conflict(`本机案件 ${localCaseId} 已绑定另一个可移植身份（${byLocal.portable_id}），请先人工核对`);
  }
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO case_identity_bindings(local_case_id, portable_id, created_at, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(local_case_id) DO UPDATE SET updated_at=excluded.updated_at`
  ).run(localCaseId, portableId, now, now);
}

/** 首次登记/导出时为案件补一个默认绑定：优先用磁盘身份，否则用本机 caseId。 */
export function ensureCaseIdentityBinding(localCaseId: string, preferredPortableId?: string | null): string {
  const existing = getPortableId(localCaseId);
  if (existing) {
    if (preferredPortableId && preferredPortableId !== existing) {
      conflict(`案卷元数据身份 ${preferredPortableId} 与本机绑定 ${existing} 不一致，请先人工核对`);
    }
    return existing;
  }
  const portableId = preferredPortableId || localCaseId;
  bindCaseIdentity(localCaseId, portableId);
  return portableId;
}
