import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { INBOX_FOLDER_PATH } from '@litigation/shared';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-bulk-status-'));
process.env.CASE_STORAGE_ROOT = root;

const { createNewCase, closeAllCaseWatchers } = await import('../caseManager.js');
const { bulkUpdateCaseWorkStatus } = await import('../caseStatus.js');
const { getCaseRow, getDb, listDocuments, upsertDocument } = await import('../db.js');

after(async () => {
  await closeAllCaseWatchers();
  fs.rmSync(root, { recursive: true, force: true });
});

function seedRelatedRecords(caseId: string, caseName: string, rootPath: string) {
  const inboxAbs = path.join(rootPath, INBOX_FOLDER_PATH);
  fs.mkdirSync(inboxAbs, { recursive: true });
  const material = path.join(inboxAbs, '待复核证据.txt');
  fs.writeFileSync(material, Buffer.from([0, 1, 2, 255, 72, 73]));
  const stat = fs.statSync(material);
  const now = new Date().toISOString();
  upsertDocument({
    id: `doc_${caseId}`, caseId, folderPath: INBOX_FOLDER_PATH, fileName: '待复核证据.txt',
    originalFileName: '待复核证据.txt', relPath: `${INBOX_FOLDER_PATH}/待复核证据.txt`,
    ext: '.txt', mimeType: 'application/octet-stream', sizeBytes: stat.size, sha256: 'a'.repeat(64),
    pageCount: 1, parseStatus: 'ready', isArchived: false, needsReview: true, createdAt: now, updatedAt: now
  });
  const db = getDb();
  db.prepare(`INSERT INTO deadlines (id, case_id, event_type, title, event_date, status, created_at, updated_at)
    VALUES (?, ?, '其他', '保留这个待办', '2026-12-20', 'pending', ?, ?)`)
    .run(`deadline_${caseId}`, caseId, now, now);
  db.prepare(`INSERT INTO chat_messages (id, case_id, role, content, created_at) VALUES (?, ?, 'user', '保留这个会话', ?)`)
    .run(`message_${caseId}`, caseId, now);
  db.prepare(`INSERT INTO case_logs (id, case_id, case_name, log_date, content, source, operation_id, created_at)
    VALUES (?, ?, ?, '2026-12-01', '保留这条日志', 'manual', ?, ?)`)
    .run(`log_${caseId}`, caseId, caseName, `op_${caseId}`, now);
  return material;
}

function snapshotExceptGenerated(rootPath: string): Record<string, string> {
  const snapshot: Record<string, string> = {};
  const walk = (directory: string) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const absolute = path.join(directory, entry.name);
      const relative = path.relative(rootPath, absolute);
      if (relative === path.join('01_基础信息与代理手续', 'case_profile.json')) continue;
      if (relative === '_案件元数据.json') continue;
      if (entry.isDirectory()) {
        snapshot[relative] = '<directory>';
        walk(absolute);
      } else if (entry.isFile()) {
        snapshot[relative] = fs.readFileSync(absolute).toString('base64');
      }
    }
  };
  walk(rootPath);
  return snapshot;
}

function initializeLedgerRevision(revision: number) {
  fs.writeFileSync(path.join(root, 'case-index.json'), '{}\n');
  fs.writeFileSync(path.join(root, 'deadlines.json'), `${JSON.stringify({ revision })}\n`);
  fs.writeFileSync(path.join(root, '_工作台摘要.md'), 'fixture\n');
}

function ledgerRevision(): number {
  return Number(JSON.parse(fs.readFileSync(path.join(root, 'deadlines.json'), 'utf-8')).revision || 0);
}

test('批量结案去重并跳过缺失：保留材料/节点/日志/会话，不编造日期，物理材料逐字节不变且台账不变', () => {
  const first = createNewCase({ caseName: '批量处理甲' });
  const second = createNewCase({ caseName: '批量处理乙' });
  const firstId = first.profile.caseId;
  const secondId = second.profile.caseId;
  const material = seedRelatedRecords(firstId, first.profile.caseName, first.rootPath);
  const firstBefore = snapshotExceptGenerated(first.rootPath);
  const secondBefore = snapshotExceptGenerated(second.rootPath);
  const originalRoots = [first.rootPath, second.rootPath];
  initializeLedgerRevision(20);
  const db = getDb();
  const rawProfileBefore = new Map([firstId, secondId].map((caseId) => [
    caseId,
    (db.prepare('SELECT profile_json FROM cases WHERE id=?').get(caseId) as { profile_json: string }).profile_json
  ]));

  const result = bulkUpdateCaseWorkStatus([firstId, firstId, secondId, 'case_missing', 'case_missing'], 'pending_archive');
  assert.equal(result.ok, true);
  assert.equal(result.workStatus, 'pending_archive');
  assert.deepEqual(result.updated.map((item) => item.caseId).sort(), [firstId, secondId].sort());
  assert.deepEqual(result.skipped, [{ caseId: 'case_missing', reason: '案件不存在（可能已移出）' }]);
  assert.deepEqual(result.failed, []);
  assert.equal(ledgerRevision(), 20, '结案仅写案件 JSON，不得刷新台账');

  for (const [index, caseId] of [firstId, secondId].entries()) {
    const row = getCaseRow(caseId);
    assert.equal(row?.profile.workStatus, 'pending_archive');
    assert.equal(
      (db.prepare('SELECT profile_json FROM cases WHERE id=?').get(caseId) as { profile_json: string }).profile_json,
      rawProfileBefore.get(caseId),
      'SQLite 原始画像不得被结案动作改写'
    );
    assert.equal(row?.profile.closedDate, undefined, '结案不得编造结案日期');
    assert.equal(row?.rootPath, originalRoots[index], '不得移动目录');
  }
  assert.equal(listDocuments(firstId).length, 1, '登记材料不得删除');
  assert.equal(listDocuments(firstId)[0].needsReview, true, '待复核标记不得改变');
  assert.equal(fs.readFileSync(material).toString('base64'), Buffer.from([0, 1, 2, 255, 72, 73]).toString('base64'));
  assert.deepEqual(snapshotExceptGenerated(first.rootPath), firstBefore, '除 case_profile.json 外，摘要、材料和其他文件均不得变化');
  assert.deepEqual(snapshotExceptGenerated(second.rootPath), secondBefore);

  assert.equal((db.prepare('SELECT COUNT(*) AS count FROM deadlines WHERE case_id=? AND status=\'pending\'').get(firstId) as { count: number }).count, 1);
  assert.equal((db.prepare('SELECT completed_at FROM deadlines WHERE case_id=?').get(firstId) as { completed_at: string | null }).completed_at, null, '不得办结待办或编造完成日期');
  assert.equal((db.prepare('SELECT COUNT(*) AS count FROM chat_messages WHERE case_id=?').get(firstId) as { count: number }).count, 1, '会话不得删除');
  assert.equal((db.prepare('SELECT COUNT(*) AS count FROM case_logs WHERE case_id=?').get(firstId) as { count: number }).count, 1, '日志不得删除');
});

test('批量结案单案写入失败归入 failed，其他案件继续，失败案数据库状态不变且台账仍不变', () => {
  const good = createNewCase({ caseName: '部分失败正常案' });
  const bad = createNewCase({ caseName: '部分失败故障案' });
  const profileJson = path.join(bad.rootPath, '01_基础信息与代理手续', 'case_profile.json');
  fs.rmSync(profileJson);
  fs.mkdirSync(profileJson, { recursive: true });
  initializeLedgerRevision(40);

  const result = bulkUpdateCaseWorkStatus([good.profile.caseId, bad.profile.caseId], 'pending_archive');
  assert.deepEqual(result.updated.map((item) => item.caseId), [good.profile.caseId]);
  assert.equal(result.failed.length, 1);
  assert.equal(result.failed[0].caseId, bad.profile.caseId);
  assert.equal(result.failed[0].caseName, '部分失败故障案');
  assert.ok(result.failed[0].error);
  assert.equal(getCaseRow(good.profile.caseId)?.profile.workStatus, 'pending_archive');
  assert.equal(getCaseRow(bad.profile.caseId)?.profile.workStatus, 'active', '失败案不得假装归档成功');
  assert.equal(ledgerRevision(), 40, '部分失败也不得触台账写入');
});

test('批量结案拒绝空集合和超过上限的输入，不产生隐式操作', () => {
  assert.throws(() => bulkUpdateCaseWorkStatus([], 'pending_archive'), /没有要结案处理的案件/);
  assert.throws(
    () => bulkUpdateCaseWorkStatus(Array.from({ length: 1001 }, (_, index) => `case_${index}`), 'pending_archive'),
    /单次最多结案处理 1000 个案件/
  );

  const created = createNewCase({ caseName: '拒绝旧归档请求案' });
  const profilePath = path.join(created.rootPath, '01_基础信息与代理手续', 'case_profile.json');
  const before = fs.readFileSync(profilePath, 'utf-8');
  assert.throws(
    () => bulkUpdateCaseWorkStatus([created.profile.caseId], 'archived' as 'pending_archive'),
    /批量状态操作仅支持结案处理/
  );
  assert.equal(fs.readFileSync(profilePath, 'utf-8'), before);
  assert.equal(getCaseRow(created.profile.caseId)?.profile.workStatus, 'active');
});
