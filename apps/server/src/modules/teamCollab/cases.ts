import { getPortableId, findCaseByPortableId } from '../../caseIdentity.js';
import { getDb } from '../../db.js';

// 两台机器早已分别登记同一案时，保留各自的原绑定，另记用户核对过的团队别名。
function aliases() {
  const db = getDb();
  db.exec('CREATE TABLE IF NOT EXISTS team_case_alias (portable TEXT PRIMARY KEY, local_id TEXT NOT NULL)');
  return db;
}

export function localCase(portable: string): string | undefined {
  const direct = findCaseByPortableId(portable)?.caseId;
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
  const id = getPortableId(local) || local;
  if (!/^[\p{L}\p{N}._:-]{1,256}$/u.test(id)) throw new Error('案件身份格式不支持共享');
  return id;
}
