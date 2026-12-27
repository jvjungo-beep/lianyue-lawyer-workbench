import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import {
  discardLocalLogDraft,
  ensureCollabLocalSchema,
  getLocalLogDraft,
  getRemotePendingOperation,
  listLocalLogDrafts,
  persistRemotePendingOperation,
  saveLocalLogDraft,
  updateRemotePendingOperation
} from '../modules/teamCollab/localStore.js';
import {
  ensureLocalLogBaselineInTx,
  listDeletedLocalLogs,
  listLocalLogVersions,
  recordDeletedLocalLogInTx,
  recordUpdatedLocalLogInTx,
  restoreLocalLogVersionInTx
} from '../modules/teamCollab/localLogVersions.js';

function fixture() {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE case_logs (
    id TEXT PRIMARY KEY, case_id TEXT, case_name TEXT NOT NULL, log_date TEXT NOT NULL,
    content TEXT NOT NULL, author_id TEXT, author_name TEXT, created_at TEXT NOT NULL,
    source_deadline_id TEXT, daily_item_id TEXT
  )`);
  ensureCollabLocalSchema(db);
  db.prepare('INSERT INTO case_logs(id,case_id,case_name,log_date,content,author_id,author_name,created_at) VALUES (?,?,?,?,?,?,?,?)')
    .run('log-1', 'case-1', '合成案件', '2026-12-20', '  原始 v1\r\n', 'lawyer-a', '甲', '2026-12-20T08:00:00.000Z');
  return db;
}

test('本机草稿按版本持久化，清缓存和重建读模型不会删除草稿', () => {
  const db = fixture();
  const saved = saveLocalLogDraft(db, {
    draftId: 'draft-1', ownerKey: 'member-a', scope: 'team', caseId: 'case-1',
    logId: 'log-1', baseRevision: 1, date: '2026-12-24', content: '  未提交\r\n'
  });
  assert.equal(saved.version, 1);
  assert.throws(() => saveLocalLogDraft(db, {
    draftId: 'draft-1', ownerKey: 'member-a', scope: 'team', caseId: 'case-1',
    date: '2026-12-24', content: '其他窗口覆盖', expectedVersion: 0
  }));
  const saved2 = saveLocalLogDraft(db, {
    draftId: 'draft-1', ownerKey: 'member-a', scope: 'team', caseId: 'case-1', logId: 'log-1',
    date: '2026-12-24', content: '  第二稿\n', expectedVersion: 1
  });
  db.exec('DELETE FROM remote_log_cache; DELETE FROM remote_todo_cache; DELETE FROM remote_sync_events');
  assert.equal(getLocalLogDraft(db, 'draft-1', 'member-a')?.content, '  第二稿\n');
  assert.equal(listLocalLogDrafts(db, 'member-a', 'case-1').length, 1);
  assert.equal(discardLocalLogDraft(db, 'draft-1', 'member-a', 1), false);
  assert.equal(discardLocalLogDraft(db, 'draft-1', 'member-a', saved2.version), true);
  db.close();
});

test('未决操作同键同指纹复用，异请求拒绝，状态回查后保留不可变请求', () => {
  const db = fixture();
  const input = {
    operationId: 'op-1', ownerKey: 'member-a', workspaceId: 'lianyue-pilot', epoch: 2,
    action: 'log.create', targetId: 'log-1', requestJson: '{"content":"原文"}', requestFingerprint: 'a'.repeat(64)
  };
  persistRemotePendingOperation(db, input);
  assert.equal(persistRemotePendingOperation(db, input).state, 'pending');
  assert.throws(() => persistRemotePendingOperation(db, { ...input, requestFingerprint: 'b'.repeat(64) }), /不同请求/);
  updateRemotePendingOperation(db, 'op-1', 'member-a', 'unknown');
  updateRemotePendingOperation(db, 'op-1', 'member-a', 'committed', { receiptJson: '{"state":"committed"}' });
  const committed = getRemotePendingOperation(db, 'op-1', 'member-a');
  assert.equal(committed?.state, 'committed');
  assert.equal(committed?.requestJson, '{"content":"原文"}');
  assert.equal(getRemotePendingOperation(db, 'op-1', 'member-b'), null);
  db.close();
});

test('私有日志只追加版本与删除标记，单条恢复不改其他日志', () => {
  const db = fixture();
  ensureLocalLogBaselineInTx(db, 'log-1', 'lawyer-a');
  db.prepare('UPDATE case_logs SET content=?,log_date=? WHERE id=?').run('修订 v2\n', '2026-12-21', 'log-1');
  recordUpdatedLocalLogInTx(db, 'log-1', 'lawyer-a', 'op-edit', 1);
  assert.throws(() => recordDeletedLocalLogInTx(db, 'log-1', 'lawyer-a', 'op-stale-delete', 1), /版本/);
  recordDeletedLocalLogInTx(db, 'log-1', 'lawyer-a', 'op-delete', 2);
  assert.equal(listDeletedLocalLogs(db, 'case-1').length, 1);
  assert.equal(listLocalLogVersions(db, 'case-1', 'log-1').length, 3);
  const restored = restoreLocalLogVersionInTx(db, 'case-1', 'log-1', {
    ownerKey: 'lawyer-a', operationId: 'op-restore', sourceRevision: 2, expectedRevision: 3, reason: '误删恢复'
  });
  assert.equal(restored.revision, 4);
  const current = db.prepare('SELECT * FROM case_logs WHERE id=?').get('log-1') as { content: string; local_deleted_revision: number | null };
  assert.equal(current.content, '修订 v2\n');
  assert.equal(current.local_deleted_revision, null);
  assert.throws(() => restoreLocalLogVersionInTx(db, 'case-1', 'log-1', {
    ownerKey: 'lawyer-a', operationId: 'op-restore-stale', sourceRevision: 1, expectedRevision: 3, reason: '旧预览'
  }), /重新核对/);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM local_log_receipts').get()?.n, 4);
  assert.throws(() => restoreLocalLogVersionInTx(db, 'case-1', 'log-1', {
    ownerKey: 'lawyer-a', operationId: 'op-restore', sourceRevision: 1, expectedRevision: 4, reason: '异请求复用'
  }), /无需回退|不同日志版本/);
  db.close();
});

test('N03 本机草稿更新必须带 expectedVersion，竞争 409 保留原稿，同名人员按稳定 ID 隔离', () => {
  const db = fixture();
  const first = saveLocalLogDraft(db, {
    draftId: 'draft-n03', ownerKey: 'lawyer-a-id', scope: 'private', caseId: null,
    date: '2026-12-24', content: '甲律师 v1'
  });
  assert.equal(first.version, 1);
  assert.throws(() => saveLocalLogDraft(db, {
    draftId: 'draft-n03', ownerKey: 'lawyer-a-id', scope: 'private', caseId: null,
    date: '2026-12-24', content: '缺版本覆盖'
  }), (error: any) => error.statusCode === 409 && error.code === 'DRAFT_VERSION_REQUIRED');
  assert.throws(() => saveLocalLogDraft(db, {
    draftId: 'draft-n03', ownerKey: 'lawyer-a-id', scope: 'private', caseId: null,
    date: '2026-12-24', content: '旧窗口覆盖', expectedVersion: 0
  }), (error: any) => error.statusCode === 409 && error.code === 'DRAFT_VERSION_CONFLICT');
  assert.equal(getLocalLogDraft(db, 'draft-n03', 'lawyer-a-id')?.content, '甲律师 v1');
  assert.throws(() => saveLocalLogDraft(db, {
    draftId: 'draft-n03', ownerKey: 'lawyer-b-id', scope: 'private', caseId: null,
    date: '2026-12-24', content: '越权改他人稿', expectedVersion: 1
  }), (error: any) => error.statusCode === 403 && error.code === 'DRAFT_OWNER_MISMATCH');
  assert.throws(() => saveLocalLogDraft(db, {
    draftId: 'draft-n03', ownerKey: 'lawyer-a-id', scope: 'team', caseId: null,
    date: '2026-12-24', content: '跨模式覆盖', expectedVersion: 1
  }), (error: any) => error.statusCode === 409 && error.code === 'DRAFT_SCOPE_CONFLICT');
  assert.throws(() => saveLocalLogDraft(db, {
    draftId: 'draft-n03', ownerKey: 'lawyer-a-id', scope: 'private', caseId: 'case-other',
    date: '2026-12-24', content: '跨案覆盖', expectedVersion: 1
  }), (error: any) => error.statusCode === 409 && error.code === 'DRAFT_SCOPE_CONFLICT');
  assert.equal(listLocalLogDrafts(db, 'lawyer-b-id', null).length, 0, '旧归属不明草稿不向另一身份开放');
  assert.equal(getLocalLogDraft(db, 'draft-n03', 'lawyer-b-id'), null);

  // 两名同名律师（显示名相同、稳定 ID 不同）各自草稿互不串写
  const a = saveLocalLogDraft(db, {
    draftId: 'draft-same-name-a', ownerKey: 'lawyer-1-id', scope: 'private', caseId: null,
    date: '2026-12-24', content: '同名甲的第一份稿'
  });
  const b = saveLocalLogDraft(db, {
    draftId: 'draft-same-name-b', ownerKey: 'lawyer-2-id', scope: 'private', caseId: null,
    date: '2026-12-24', content: '同名乙的第一份稿'
  });
  assert.equal(a.ownerKey, 'lawyer-1-id');
  assert.equal(b.ownerKey, 'lawyer-2-id');
  assert.equal(listLocalLogDrafts(db, 'lawyer-1-id', null).find((item) => item.draftId === a.draftId)?.content, '同名甲的第一份稿');
  assert.equal(listLocalLogDrafts(db, 'lawyer-2-id', null).find((item) => item.draftId === b.draftId)?.content, '同名乙的第一份稿');
  db.close();
});
