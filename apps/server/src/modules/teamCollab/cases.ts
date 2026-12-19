import { getPortableId, ensureCaseIdentityBinding, findCaseByPortableId } from '../../caseIdentity.js';
import { getDb } from '../../db.js';

// 两台机器早已分别登记同一案时，保留各自的原绑定，另记用户核对过的团队别名。
function aliases() {
  const db = getDb();
  db.exec('CREATE TABLE IF NOT EXISTS team_case_alias (portable TEXT PRIMARY KEY, local_id TEXT NOT NULL)');
  return db;
}

export function localCase(portable: string): string | undefined {
  // 汇聚时只查本机绑定，不读取各案卷宗或触发按需下载。
  const direct = getDb().prepare('SELECT local_case_id FROM case_identity_bindings JOIN cases ON cases.id=local_case_id WHERE portable_id=?')
    .get(portable)?.local_case_id as string | undefined;
  const row = aliases().prepare('SELECT local_id FROM team_case_alias JOIN cases ON cases.id=local_id WHERE portable=?').get(portable);
  if (row && direct && direct !== row.local_id) return;
  return direct || (row?.local_id as string | undefined);
}

export function linkCase(portable: string, local: string) {
  const existing = localCase(portable);
  if (existing === local) return;
  if (existing || findCaseByPortableId(portable) || !getDb().prepare('SELECT id FROM cases WHERE id=?').get(local))
    throw new Error('案件绑定有冲突，请核对后再试');
  aliases().prepare('INSERT INTO team_case_alias VALUES (?,?)').run(portable, local);
}

export function portableCase(local: string) {
  const id = getPortableId(local) || (getDb().prepare('SELECT 1 FROM cases WHERE id=?').get(local)
    ? ensureCaseIdentityBinding(local) : local);
  if (!/^[\p{L}\p{N}._:-]{1,256}$/u.test(id)) throw new Error('案件身份格式不支持共享');
  return id;
}
