import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const { ensureCollabLocalSchema } = await import('../modules/teamCollab/localStore.js');

test('P0-03/P0-07 协作操作旧表升级前备份，并按 owner_key 正确回填远程工作区键', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'collab-migration-'));
  const dbPath = path.join(dir, '.litigation-harness.db');
  const db = new DatabaseSync(dbPath);
  db.exec(`CREATE TABLE collab_cross_system_operations (
    batch_operation_id TEXT PRIMARY KEY,
    owner_key TEXT NOT NULL,
    request_json TEXT NOT NULL,
    request_fingerprint TEXT NOT NULL,
    state TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );`);
  const insert = db.prepare(`INSERT INTO collab_cross_system_operations
    (batch_operation_id,owner_key,request_json,request_fingerprint,state,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?)`);
  const now = new Date().toISOString();
  insert.run('op-remote-old', 'remote:ws-1:member-1', JSON.stringify({
    caseId: 'case_1', deadlineId: 'dl_1', date: '2026-12-26', content: '远程旧日志',
    authorId: 'member-1', completeDeadline: true, expectedUpdatedAt: now, logId: 'log_remote', shared: false, intent: 'default'
  }), 'fp1', 'committed', now, now);
  insert.run('op-local-old', 'local:lawyer-1', JSON.stringify({
    caseId: 'case_1', deadlineId: 'dl_2', date: '2026-12-26', content: '本地旧日志',
    authorId: 'lawyer-1', completeDeadline: true, expectedUpdatedAt: now, logId: 'log_local', shared: false, intent: 'default'
  }), 'fp2', 'committed', now, now);
  db.close();

  const reopened = new DatabaseSync(dbPath);
  ensureCollabLocalSchema(reopened);
  const backupDir = path.join(dir, '_同步记录', 'db-backups');
  assert.equal(fs.existsSync(backupDir), true, '旧表升级前必须先生成备份');
  assert.ok(fs.readdirSync(backupDir).some((name) => name.startsWith('pre-migration-') && name.endsWith('.db')));
  const remote = reopened.prepare('SELECT workspace_key FROM collab_cross_system_operations WHERE batch_operation_id=?')
    .get('op-remote-old') as { workspace_key: string };
  assert.equal(remote.workspace_key, 'remote:ws-1:member-1', '远程存量行保留原 owner_key，不能写成本地键');
  const local = reopened.prepare('SELECT workspace_key FROM collab_cross_system_operations WHERE batch_operation_id=?')
    .get('op-local-old') as { workspace_key: string };
  assert.equal(local.workspace_key, 'local');
  reopened.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
