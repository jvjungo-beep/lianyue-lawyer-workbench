import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-ux-schema-')));
process.env.CASE_STORAGE_ROOT = root;
const { closeDb, getDb, ensureWorkbenchUxSchema } = await import('../db.js');

after(() => {
  closeDb();
  fs.rmSync(root, { recursive: true, force: true });
});

test('UX 本机侧表在空库幂等初始化，重复启动不破坏历史记录', () => {
  getDb();
  ensureWorkbenchUxSchema();
  const expected = [
    'ux_task_context', 'ux_task_reads', 'ux_task_approvals', 'ux_private_drafts',
    'ux_approval_targets', 'ux_evidence_operations', 'ux_deadline_completions'
  ];
  const tables = getDb().prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'ux_%'").all() as Array<{ name: string }>;
  for (const table of expected) assert.ok(tables.some((item) => item.name === table), table);
  getDb().prepare(`INSERT INTO ux_task_reads(scope_id,task_id,seen_revision,seen_at) VALUES ('scope-a','task-a',2,'2026-12-29T00:00:00.000Z')`).run();
  ensureWorkbenchUxSchema();
  const saved = getDb().prepare("SELECT seen_revision AS revision FROM ux_task_reads WHERE scope_id='scope-a' AND task_id='task-a'").get() as { revision: number } | undefined;
  assert.equal(saved?.revision, 2);
});
