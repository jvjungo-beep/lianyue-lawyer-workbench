import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { removeTempDir } from './helpers/winCompat.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-unassigned-logs-'));
process.env.CASE_STORAGE_ROOT = root;
process.env.TEAM_COLLAB_DATA_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-unassigned-logs-data-'));

const { createApp } = await import('../index.js');
const { closeAllCaseWatchers, createNewCase } = await import('../caseManager.js');
const { getDb, closeDb } = await import('../db.js');
const { ensureCollabLocalSchema } = await import('../modules/teamCollab/localStore.js');
const { recordNewLocalLogInTx, recordUpdatedLocalLogInTx, recordDeletedLocalLogInTx, listLocalLogVersions, currentLocalLogRevision } = await import('../modules/teamCollab/localLogVersions.js');

const app = await createApp();
const headers = { 'X-Litigation-Workbench': '1', 'X-Litigation-Direct-User': '1', 'content-type': 'application/json' };

after(async () => {
  await app.close();
  await closeAllCaseWatchers();
  closeDb();
  await removeTempDir(root);
  if (process.env.TEAM_COLLAB_DATA_ROOT) await removeTempDir(process.env.TEAM_COLLAB_DATA_ROOT);
});

function insertUnassignedLog(id: string, content: string, date = '2026-12-27'): void {
  const db = getDb();
  ensureCollabLocalSchema(db);
  db.prepare(`INSERT INTO case_logs (id,case_id,case_name,log_date,content,source,operation_id,daily_item_id,author_id,author_name,created_at,local_deleted_revision)
    VALUES (?,NULL,'未委托事项',?,?,'manual',?,NULL,NULL,'合成作者',?,NULL)`).run(id, date, content, `manual:${id}`, new Date().toISOString());
  recordNewLocalLogInTx(db, id, 'local:default', `create:${id}`);
}

test('R10c 未委托日志独立核对：空列表找回、版本/已删、101条/混传/有案日志越权均拒绝', async () => {
  const logId = 'log-unassigned-r10c-1';
  insertUnassignedLog(logId, '第一版未委托内容');
  const caseA = createNewCase({ caseName: 'R10c有案日志案件' });

  const list = await app.inject({ method: 'GET', url: '/api/team-collab/unassigned-logs' });
  assert.equal(list.statusCode, 200, list.body);
  assert.equal((list.json() as { logs: Array<{ id: string; caseId: null }> }).logs.length, 1);
  assert.equal((list.json() as { logs: Array<{ id: string }> }).logs[0].id, logId);
  assert.equal((list.json() as { logs: Array<{ caseId: null }> }).logs[0].caseId, null);

  const versions = await app.inject({
    method: 'POST', url: '/api/team-collab/unassigned-logs/versions', headers,
    payload: JSON.stringify({ unassignedLogIds: [logId] })
  });
  assert.equal(versions.statusCode, 200, versions.body);
  assert.equal((versions.json() as { items: Array<{ versions: unknown[] }> }).items[0].versions.length, 1);

  const mixed = await app.inject({
    method: 'POST', url: '/api/team-collab/unassigned-logs/versions', headers,
    payload: JSON.stringify({ caseIds: [caseA.profile.caseId], unassignedLogIds: [logId] })
  });
  assert.equal(mixed.statusCode, 400);
  assert.equal(mixed.json().code, 'MIXED_SCOPE_FORBIDDEN');

  const tooMany = await app.inject({
    method: 'POST', url: '/api/team-collab/unassigned-logs/versions', headers,
    payload: JSON.stringify({ unassignedLogIds: Array.from({ length: 101 }, (_, i) => `synthetic-${i}`) })
  });
  assert.equal(tooMany.statusCode, 400);
  assert.equal(tooMany.json().code, 'UNASSIGNED_LOG_LIMIT_EXCEEDED');

  // 有案日志不得通过未委托入口访问。
  const db = getDb();
  const caseLogId = 'log-case-r10c-1';
  db.prepare(`INSERT INTO case_logs (id,case_id,case_name,log_date,content,source,operation_id,daily_item_id,author_id,author_name,created_at,local_deleted_revision)
    VALUES (?,?,?,?,?,'manual',?,NULL,NULL,'合成作者',?,NULL)`).run(caseLogId, caseA.profile.caseId, caseA.profile.caseName, '2026-12-27', '有案日志', `manual:${caseLogId}`, new Date().toISOString());
  recordNewLocalLogInTx(db, caseLogId, 'local:default', `create:${caseLogId}`);
  for (const request of [
    () => app.inject({ method: 'POST', url: '/api/team-collab/unassigned-logs/versions', headers, payload: JSON.stringify({ unassignedLogIds: [caseLogId] }) }),
    () => app.inject({ method: 'POST', url: '/api/team-collab/unassigned-logs/restore-preview', headers, payload: JSON.stringify({ logId: caseLogId, sourceRevision: 1, expectedRevision: 1 }) }),
    () => app.inject({ method: 'POST', url: '/api/team-collab/unassigned-logs/deleted', headers, payload: JSON.stringify({ caseIds: [caseA.profile.caseId] }) })
  ]) {
    const res = await request();
    assert.equal(res.statusCode >= 400, true);
  }
  const forbidden = await app.inject({
    method: 'POST', url: '/api/team-collab/unassigned-logs/versions', headers,
    payload: JSON.stringify({ unassignedLogIds: [caseLogId] })
  });
  assert.equal(forbidden.statusCode, 403);
  assert.equal(forbidden.json().code, 'CASE_SCOPE_VIOLATION');
});

test('R10c 未委托整条回退：预览/确认/执行追加一版，旧预览、备份不符、重复确认零写', async () => {
  const logId = 'log-unassigned-r10c-2';
  insertUnassignedLog(logId, '原始版本甲');
  const db = getDb();
  db.prepare('UPDATE case_logs SET content=?,log_date=? WHERE id=?').run('当前版本乙', '2026-12-28', logId);
  recordUpdatedLocalLogInTx(db, logId, 'local:default', `update:${logId}`, 1);
  const revisionBefore = currentLocalLogRevision(db, logId);
  assert.equal(revisionBefore, 2);

  const previewRes = await app.inject({
    method: 'POST', url: '/api/team-collab/unassigned-logs/restore-preview', headers,
    payload: JSON.stringify({ logId, sourceRevision: 1, expectedRevision: 2 })
  });
  assert.equal(previewRes.statusCode, 200, previewRes.body);
  const preview = (previewRes.json() as { preview: { previewId: string; caseId: null; sourceRevision: number; expectedRevision: number } }).preview;
  assert.equal(preview.caseId, null);
  assert.equal(preview.sourceRevision, 1);

  // 备份来源不符：拒绝预览且零新写。
  const badBackup = await app.inject({
    method: 'POST', url: '/api/team-collab/unassigned-logs/restore-preview', headers,
    payload: JSON.stringify({ logId, sourceRevision: 1, expectedRevision: 2, backupId: 'nonexistent-backup' })
  });
  assert.equal(badBackup.statusCode >= 400, true);

  // 复制只由前端进入草稿；服务端版本数不变。
  assert.equal(listLocalLogVersions(db, null, logId).length, 2);

  const opId = 'r10c-restore-op-1';
  const confirmed = await app.inject({
    method: 'POST', url: '/api/team-collab/unassigned-logs/confirm', headers,
    payload: JSON.stringify({ previewId: preview.previewId, operationId: opId, reason: '合成理由：校对后回退', userConfirmed: true })
  });
  assert.equal(confirmed.statusCode, 200, confirmed.body);
  const confirmationId = (confirmed.json() as { confirmation: { confirmationId: string } }).confirmation.confirmationId;

  const restored = await app.inject({
    method: 'POST', url: '/api/team-collab/unassigned-logs/restore', headers,
    payload: JSON.stringify({
      previewId: preview.previewId, logId, operationId: opId, sourceRevision: 1, expectedRevision: 2,
      reason: '合成理由：校对后回退', confirmationId
    })
  });
  assert.equal(restored.statusCode, 200, restored.body);
  assert.equal(restored.json().state, 'committed');
  assert.equal(restored.json().revision, 3);
  assert.equal(listLocalLogVersions(db, null, logId).length, 3);
  assert.equal((db.prepare('SELECT content FROM case_logs WHERE id=?').get(logId) as { content: string }).content, '原始版本甲');

  // 原操作号同参重放：只返回原回执，不追加版本。
  const replay = await app.inject({
    method: 'POST', url: '/api/team-collab/unassigned-logs/restore', headers,
    payload: JSON.stringify({
      previewId: preview.previewId, logId, operationId: opId, sourceRevision: 1, expectedRevision: 2,
      reason: '合成理由：校对后回退', confirmationId
    })
  });
  assert.equal(replay.statusCode, 200, replay.body);
  assert.equal(replay.json().revision, 3);
  assert.equal(listLocalLogVersions(db, null, logId).length, 3);

  // 旧预览提交失败（当前所见版本已变化）零追加。
  const staleRes = await app.inject({
    method: 'POST', url: '/api/team-collab/unassigned-logs/restore', headers,
    payload: JSON.stringify({
      previewId: preview.previewId, logId, operationId: 'r10c-stale-new-op', sourceRevision: 1, expectedRevision: 2,
      reason: '不应写入', confirmationId
    })
  });
  assert.equal(staleRes.statusCode, 409, staleRes.body);
  assert.equal(listLocalLogVersions(db, null, logId).length, 3);
});

test('R10c 已删未委托日志找回：额外绑定一次性确认，缺确认零写，确认后只追加一版', async () => {
  const logId = 'log-unassigned-r10c-deleted';
  insertUnassignedLog(logId, '待删除日志内容');
  const db = getDb();
  db.prepare('UPDATE case_logs SET content=? WHERE id=?').run('删除前版本乙', logId);
  recordUpdatedLocalLogInTx(db, logId, 'local:default', `update:${logId}`, 1);
  recordDeletedLocalLogInTx(db, logId, 'local:default', `delete:${logId}`, 2);

  const deleted = await app.inject({ method: 'GET', url: '/api/team-collab/unassigned-logs/deleted' });
  assert.equal(deleted.statusCode, 200, deleted.body);
  const deletedLogs = (deleted.json() as { logs: Array<{ logId: string; revision: number; deleted: boolean }> }).logs;
  assert.equal(deletedLogs.some((item) => item.logId === logId && item.deleted), true);

  const previewRes = await app.inject({
    method: 'POST', url: '/api/team-collab/unassigned-logs/restore-preview', headers,
    payload: JSON.stringify({ logId, sourceRevision: 2, expectedRevision: 3 })
  });
  assert.equal(previewRes.statusCode, 200, previewRes.body);
  const preview = (previewRes.json() as { preview: { previewId: string; currentDeleted: boolean } }).preview;
  assert.equal(preview.currentDeleted, true);

  const opId = 'r10c-deleted-restore';
  const confirmed = await app.inject({
    method: 'POST', url: '/api/team-collab/unassigned-logs/confirm', headers,
    payload: JSON.stringify({ previewId: preview.previewId, operationId: opId, reason: '误删找回', userConfirmed: true })
  });
  assert.equal(confirmed.statusCode, 200, confirmed.body);
  const confirmationId = (confirmed.json() as { confirmation: { confirmationId: string } }).confirmation.confirmationId;

  const noConfirm = await app.inject({
    method: 'POST', url: '/api/team-collab/unassigned-logs/restore', headers,
    payload: JSON.stringify({ previewId: preview.previewId, logId, operationId: opId, sourceRevision: 2, expectedRevision: 3, reason: '误删找回' })
  });
  assert.equal(noConfirm.statusCode, 409, noConfirm.body);
  assert.equal(currentLocalLogRevision(db, logId), 3, '缺一次性确认不得追加版本');
  const stillDeleted = await app.inject({ method: 'GET', url: '/api/team-collab/unassigned-logs/deleted' });
  assert.equal((stillDeleted.json() as { logs: Array<{ logId: string }> }).logs.some((item) => item.logId === logId), true);

  const restored = await app.inject({
    method: 'POST', url: '/api/team-collab/unassigned-logs/restore', headers,
    payload: JSON.stringify({
      previewId: preview.previewId, logId, operationId: opId, sourceRevision: 2, expectedRevision: 3,
      reason: '误删找回', confirmationId
    })
  });
  assert.equal(restored.statusCode, 200, restored.body);
  assert.equal(restored.json().revision, 4);
  const row = db.prepare('SELECT content,local_deleted_revision FROM case_logs WHERE id=?').get(logId) as { content: string; local_deleted_revision: number | null };
  assert.equal(row.content, '删除前版本乙');
  assert.equal(row.local_deleted_revision, null);
  const active = await app.inject({ method: 'GET', url: '/api/team-collab/unassigned-logs' });
  assert.equal((active.json() as { logs: Array<{ id: string }> }).logs.some((log) => log.id === logId), true);
});
