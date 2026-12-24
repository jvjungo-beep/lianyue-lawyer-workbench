import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { inventoryMigrationFixture, runMigrationCli } from '../modules/teamCollab/migration/index.js';
import { MIGRATION_FIXTURE_MARKER } from '../modules/teamCollab/migration/types.js';
import { makeFileLink, removeTempDir, symlinkSkip } from './helpers/winCompat.js';

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'collab-migration-synthetic-'));
after(async () => { await removeTempDir(sandbox); });

const memberA = '00000000-0000-4000-8000-00000000000a';
const logA = '10000000-0000-4000-8000-00000000000a';
const logB = '10000000-0000-4000-8000-00000000000b';
const logC = '10000000-0000-4000-8000-00000000000c';
const logD = '10000000-0000-4000-8000-00000000000d';
const logE = '10000000-0000-4000-8000-00000000000e';
const op = (suffix: string) => `20000000-0000-4000-8000-0000000000${suffix}`;
const todoA = 'todo_30000000-0000-4000-8000-00000000000a';
const todoOrphan = 'todo_30000000-0000-4000-8000-00000000000f';
const eventA = 'event_40000000-0000-4000-8000-00000000000a';
const caseA = 'case_aaaaaaaa';
const personA = `person_${memberA.replaceAll('-', '')}`;

interface Change {
  version: 1;
  operationId: string;
  logId: string;
  memberUuid: string;
  portableCaseId: string;
  caseName: string;
  caseNumber: string;
  author: string;
  date: string;
  createdAt: string;
  kind: 'create' | 'update' | 'withdraw';
  parent: string | null;
  content: string;
}

function change(logId: string, operationId: string, kind: Change['kind'], parent: string | null, content: string): Change {
  return {
    version: 1, operationId, logId, memberUuid: memberA, portableCaseId: caseA,
    caseName: '合成案名不得进入报告', caseNumber: 'SYNTHETIC-001', author: '合成成员',
    date: '2026-12-01', createdAt: '2026-12-01T01:00:00.000Z', kind, parent, content
  };
}

function markdown(value: Change): string {
  const { content, ...meta } = value;
  return `---\n${Object.entries(meta).map(([key, item]) => `${key}: ${JSON.stringify(item)}`).join('\n')}\n---\n\n${content}${content.endsWith('\n') ? '' : '\n'}`;
}

function publishChange(root: string, value: Change, overrideName?: string): string {
  const directory = value.kind === 'create'
    ? path.join(root, 'logs', value.date.slice(0, 7))
    : path.join(root, 'events', value.logId);
  fs.mkdirSync(directory, { recursive: true });
  const name = overrideName || (value.kind === 'create'
    ? `${value.date}_log_${value.logId}.md`
    : `${value.operationId}.json`);
  const file = path.join(directory, name);
  fs.writeFileSync(file, value.kind === 'create' ? markdown(value) : JSON.stringify(value));
  return file;
}

function fixture(name: string) {
  const root = path.join(sandbox, name);
  const member = path.join(root, 'member-a');
  const todos = path.join(root, 'todos');
  const metadata = path.join(root, 'case-metadata');
  fs.mkdirSync(member, { recursive: true });
  fs.mkdirSync(path.join(todos, 'items'), { recursive: true });
  fs.mkdirSync(path.join(todos, 'events'), { recursive: true });
  fs.mkdirSync(metadata, { recursive: true });
  fs.writeFileSync(path.join(root, MIGRATION_FIXTURE_MARKER), JSON.stringify({ kind: 'collab-migration-fixture', synthetic: true }));
  for (const marker of ['.workbench-member.json', 'workbench-member.json']) {
    fs.writeFileSync(path.join(member, marker), JSON.stringify({ memberUuid: memberA }));
  }
  fs.writeFileSync(path.join(member, 'member-aliases.json'), JSON.stringify({ aliases: ['person_legacy_absolute_path_hash'] }));
  fs.writeFileSync(path.join(metadata, '_案件元数据.json'), JSON.stringify({ metadataVersion: 1, caseId: caseA, caseName: '合成案名不得进入报告' }));
  return { root, member, todos, metadata };
}

function createDatabase(root: string): void {
  const db = new DatabaseSync(path.join(root, 'fixture.sqlite'));
  db.exec(`
    CREATE TABLE case_logs (
      id TEXT PRIMARY KEY, case_id TEXT, case_name TEXT, log_date TEXT, content TEXT,
      source TEXT, operation_id TEXT, daily_item_id TEXT, author_id TEXT, author_name TEXT, created_at TEXT
    );
    CREATE TABLE daily_case_log_batches (
      id TEXT PRIMARY KEY, operation_id TEXT UNIQUE, log_date TEXT, original_text TEXT,
      mode TEXT, author_id TEXT, author_name TEXT, created_at TEXT
    );
    CREATE TABLE daily_case_log_items (
      id TEXT PRIMARY KEY, batch_id TEXT, position INTEGER, content TEXT, candidates_json TEXT
    );
    CREATE TABLE team_log_outbox (op TEXT PRIMARY KEY, scope TEXT, case_id TEXT, log_id TEXT, payload TEXT, sent INTEGER);
    CREATE TABLE team_log_cache (scope TEXT, op TEXT, payload TEXT, PRIMARY KEY(scope, op));
    CREATE TABLE case_identity_bindings (local_case_id TEXT PRIMARY KEY, portable_id TEXT, created_at TEXT, updated_at TEXT);
    CREATE TABLE team_case_alias (portable TEXT PRIMARY KEY, local_id TEXT);
  `);
  const insertLog = db.prepare('INSERT INTO case_logs VALUES (?,?,?,?,?,?,?,?,?,?,?)');
  insertLog.run('private-log', 'local-a', '合成案名不得进入报告', '2026-12-01', '私有正文不得进入报告', 'manual', 'private-op', null, null, '合成成员', '2026-12-01T00:00:00Z');
  insertLog.run('shared-log', 'local-a', '合成案名不得进入报告', '2026-12-01', '显式共享正文', 'manual', 'shared-op', null, null, '合成成员', '2026-12-01T00:00:00Z');
  insertLog.run('daily-log', 'local-a', '合成案名不得进入报告', '2026-12-01', '每日共享正文', 'daily', null, 'daily-item-1', null, '合成成员', '2026-12-01T00:00:00Z');
  db.prepare('INSERT INTO daily_case_log_batches VALUES (?,?,?,?,?,?,?,?)')
    .run('batch-1', 'batch-op-1', '2026-12-01', '每日原始正文', 'manual', null, '合成成员', '2026-12-01T00:00:00Z');
  db.prepare('INSERT INTO daily_case_log_items VALUES (?,?,?,?,?)')
    .run('daily-item-1', 'batch-1', 0, '每日共享正文', '[]');
  db.prepare('INSERT INTO case_identity_bindings VALUES (?,?,?,?)')
    .run('local-a', caseA, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z');
  db.prepare('INSERT INTO team_case_alias VALUES (?,?)').run('case_bbbbbbbb', 'local-only-alias');
  db.close();
}

function outbox(root: string, value: Change, sent: number): void {
  const db = new DatabaseSync(path.join(root, 'fixture.sqlite'));
  db.prepare('INSERT INTO team_log_outbox VALUES (?,?,?,?,?,?)')
    .run(value.operationId, 'synthetic-scope', 'local-a', value.logId, JSON.stringify(value), sent);
  db.close();
}

function cache(root: string, value: Change): void {
  const db = new DatabaseSync(path.join(root, 'fixture.sqlite'));
  db.prepare('INSERT INTO team_log_cache VALUES (?,?,?)').run('synthetic-scope', value.operationId, JSON.stringify(value));
  db.close();
}

function addTodos(root: string): void {
  const item = {
    schemaVersion: 1, todoId: todoA, content: '合成待办', recordedBy: personA,
    assignee: personA, status: 'pending', active: true, createdAt: '2026-12-01T00:00:00Z',
    events: [], portableCaseId: caseA, source: 'workbench', operationId: 'todo-create-op'
  };
  fs.writeFileSync(path.join(root, 'items', `${todoA}.json`), JSON.stringify(item));
  const directory = path.join(root, 'events', todoA);
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, `${eventA}.json`), JSON.stringify({
    schemaVersion: 1, eventId: eventA, type: 'completed', operator: 'person_legacy_absolute_path_hash',
    createdAt: '2026-12-01T02:00:00Z', operationId: 'todo-complete-op'
  }));
  const orphanDirectory = path.join(root, 'events', todoOrphan);
  fs.mkdirSync(orphanDirectory, { recursive: true });
  fs.writeFileSync(path.join(orphanDirectory, 'event_40000000-0000-4000-8000-00000000000f.json'), JSON.stringify({
    schemaVersion: 1, eventId: 'event_40000000-0000-4000-8000-00000000000f', type: 'comment',
    operator: personA, content: '孤儿事件', createdAt: '2026-12-01T02:00:00Z', operationId: 'orphan-todo-op'
  }));
}

function entries(root: string): string[] {
  const result: string[] = [];
  const visit = (directory: string, prefix: string): void => {
    for (const name of fs.readdirSync(directory).sort()) {
      const file = path.join(directory, name);
      const stat = fs.lstatSync(file);
      const relative = path.join(prefix, name);
      if (stat.isDirectory() && !stat.isSymbolicLink()) visit(file, relative);
      else result.push(`${relative}:${stat.isSymbolicLink() ? 'symlink' : createHash('sha256').update(fs.readFileSync(file)).digest('hex')}`);
    }
  };
  visit(root, '');
  return result.sort();
}

test('dry-run 盘点全来源、撤回、outbox/cache、待办及身份，重放确定且零写入', () => {
  const f = fixture('complete');
  createDatabase(f.root);
  const createA = change(logA, op('0a'), 'create', null, '合成原文');
  const updateA = change(logA, op('1a'), 'update', createA.operationId, '合成修订');
  const withdrawA = change(logA, op('2a'), 'withdraw', updateA.operationId, '');
  for (const value of [createA, updateA, withdrawA]) {
    publishChange(f.member, value);
    outbox(f.root, value, 1);
    cache(f.root, value);
  }
  const createB = change(logB, op('0b'), 'create', null, '相同副本');
  publishChange(f.member, createB);
  publishChange(f.member, createB, `${createB.date}_冲突副本_log_${logB}.md`);
  outbox(f.root, createB, 2);
  const pending = change(logD, op('0d'), 'create', null, '尚未发送');
  outbox(f.root, pending, 0);
  cache(f.root, change(logE, op('0e'), 'create', null, '缓存副本不是删除证据'));
  addTodos(f.todos);
  fs.writeFileSync(path.join(f.root, 'todo-cache.json'), JSON.stringify([{ synthetic: true }]));
  const input = {
    fixtureRoot: f.root, sourceId: 'synthetic-source-a', sqlitePath: 'fixture.sqlite',
    teamLogRoots: ['member-a'], teamTodoRoots: ['todos'], caseMetadataRoots: ['case-metadata'],
    todoCachePaths: ['todo-cache.json'], sharedCaseLogIds: ['shared-log'], sharedDailyItemIds: ['daily-item-1']
  };
  const before = entries(f.root);
  const report = inventoryMigrationFixture(input);
  assert.deepEqual(entries(f.root), before, '扫描不得创建、修改或删除夹具文件');
  assert.equal(report.dryRun, true);
  assert.equal(report.centralWrites, 0);
  assert.deepEqual(report.deletionCandidates, []);
  assert.equal(report.missingPolicy, 'absence_is_not_deletion');
  assert.ok(report.replayMappings.some(item => item.action === 'import_withdrawal'), 'withdraw 必须作为撤回映射保留');
  assert.equal(report.manifest.filter(item => item.entityType === 'case_log' && item.category === 'allowed_shared').length, 2);
  assert.ok(report.manifest.some(item => item.entityType === 'case_log' && item.category === 'retained_private'));
  assert.ok(report.manifest.every(item => item.entityType !== 'daily_batch' && item.entityType !== 'daily_item' || item.category === 'retained_private'));
  assert.ok(report.manifest.some(item => item.outboxState === 'pending' && item.reasons.includes('pending_outbox')));
  assert.ok(report.manifest.some(item => item.outboxState === 'cancelled' && item.category === 'quarantined'));
  assert.ok(report.manifest.some(item => item.entityType === 'team_log_cache' && item.reasons.includes('source_file_missing_not_deletion')));
  assert.ok(report.manifest.some(item => item.entityType === 'team_todo_event' && item.reasons.includes('orphan_event')));
  assert.ok(report.manifest.some(item => item.entityType === 'member_alias' && item.category === 'retained_private'));
  assert.ok(report.manifest.some(item => item.entityType === 'case_alias' && item.category === 'allowed_shared'));
  assert.ok(report.manifest.some(item => item.entityType === 'team_log_markdown' && item.category === 'duplicate' && item.reasons.includes('conflict_copy')),
    JSON.stringify(report.manifest.filter(item => item.entityType === 'team_log_markdown')));
  const serialized = JSON.stringify(report);
  assert.ok(!serialized.includes('私有正文不得进入报告'));
  assert.ok(!serialized.includes('合成案名不得进入报告'));
  assert.ok(!serialized.includes(f.root));
  assert.deepEqual(inventoryMigrationFixture(input), report, '同一冻结夹具必须得到相同摘要、分类和映射');
  const cli = runMigrationCli([
    '--fixture-root', f.root, '--source-id', 'synthetic-source-a', '--sqlite', 'fixture.sqlite',
    '--team-log-root', 'member-a', '--team-todo-root', 'todos', '--case-metadata-root', 'case-metadata',
    '--todo-cache', 'todo-cache.json', '--share-case-log-id', 'shared-log', '--share-daily-item-id', 'daily-item-1'
  ]);
  assert.equal(cli?.manifestSha256, report.manifestSha256);
});

test('坏 JSON、超大文件、同号异内容、缺 parent、噪音和缺失源均 fail-closed 且不推断删除', () => {
  const f = fixture('defects');
  createDatabase(f.root);
  const createC = change(logC, op('0c'), 'create', null, '原文');
  const updateC = change(logC, op('1c'), 'update', createC.operationId, '修订');
  publishChange(f.member, createC);
  publishChange(f.member, updateC);
  publishChange(f.member, { ...updateC, content: '同号异内容' }, `${updateC.operationId}.冲突副本.json`);
  const missingParent = change('10000000-0000-4000-8000-000000000099', op('99'), 'withdraw', op('98'), '');
  publishChange(f.member, missingParent);
  const badDirectory = path.join(f.member, 'events', logB);
  fs.mkdirSync(badDirectory, { recursive: true });
  fs.writeFileSync(path.join(badDirectory, `${op('8b')}.json`), '{bad json');
  fs.writeFileSync(path.join(f.member, 'logs', '2026-12', '.DS_Store'), 'noise');
  const huge = change('10000000-0000-4000-8000-000000000098', op('97'), 'create', null, 'x'.repeat(512 * 1024 + 1));
  publishChange(f.member, huge);
  const report = inventoryMigrationFixture({
    fixtureRoot: f.root, sourceId: 'synthetic-defects', sqlitePath: 'fixture.sqlite',
    teamLogRoots: ['member-a', 'missing-member'], teamTodoRoots: ['missing-todos'], caseMetadataRoots: ['case-metadata']
  });
  const conflicting = report.manifest.filter(item => item.reasons.includes('duplicate_operation_different_content'));
  assert.equal(conflicting.length, 2);
  assert.ok(conflicting.every(item => item.category === 'conflict'));
  assert.ok(report.manifest.some(item => item.reasons.includes('bad_json') && item.category === 'quarantined'));
  assert.ok(report.manifest.some(item => item.reasons.includes('oversize') && item.sha256 === null));
  assert.ok(report.manifest.some(item => item.reasons.includes('orphan_event') && item.reasons.includes('missing_parent')));
  assert.ok(report.manifest.some(item => item.reasons.includes('noise')));
  assert.ok(report.diagnostics.some(item => item.code === 'source_missing_not_deletion'));
  assert.ok(report.sources.some(item => !item.present && item.missingIsNotDeletion));
  assert.equal(report.replayMappings.some(item => item.action === 'import_withdrawal'), false);
  assert.deepEqual(report.deletionCandidates, []);
});

test('软链只登记为隔离项，绝不跟随或读取目标', symlinkSkip(), () => {
  const f = fixture('symlink');
  createDatabase(f.root);
  const target = path.join(f.root, 'target.md');
  fs.writeFileSync(target, '不得跟随读取');
  const directory = path.join(f.member, 'logs', '2026-12');
  fs.mkdirSync(directory, { recursive: true });
  const link = path.join(directory, '2026-12-01_log_10000000-0000-4000-8000-000000000001.md');
  makeFileLink(target, link);
  const before = fs.readFileSync(target, 'utf8');
  const report = inventoryMigrationFixture({
    fixtureRoot: f.root, sourceId: 'synthetic-symlink', sqlitePath: 'fixture.sqlite', teamLogRoots: ['member-a']
  });
  const linked = report.manifest.find(item => item.reasons.includes('symlink'));
  assert.ok(linked);
  assert.equal(linked.category, 'quarantined');
  assert.equal(linked.sha256, null);
  assert.equal(fs.readFileSync(target, 'utf8'), before);
});

test('CLI 与纯函数拒绝未标记目录、仓库外路径及任何执行开关', () => {
  const f = fixture('cli-guard');
  createDatabase(f.root);
  assert.throws(() => inventoryMigrationFixture({
    fixtureRoot: f.root, sourceId: 'outside', sqlitePath: path.join(sandbox, 'complete', 'fixture.sqlite')
  }), /fixtureRoot 内/);
  const unmarked = path.join(sandbox, 'unmarked');
  fs.mkdirSync(unmarked);
  assert.throws(() => inventoryMigrationFixture({ fixtureRoot: unmarked, sourceId: 'unmarked', sqlitePath: 'db.sqlite' }), /合成标记/);
  assert.throws(() => runMigrationCli(['--fixture-root', f.root, '--source-id', 'x', '--sqlite', 'fixture.sqlite', '--execute']), /参数无效/);
  assert.throws(() => runMigrationCli(['--fixture-root', f.root, '--source-id', 'x', '--sqlite', 'fixture.sqlite', '--max-file-bytes', 'abc']), /正整数/);
  assert.equal(runMigrationCli(['--help']), null);
});
