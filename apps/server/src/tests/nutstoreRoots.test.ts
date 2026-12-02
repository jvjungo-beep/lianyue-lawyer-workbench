import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-nutstore-roots-'));
const dbPath = path.join(base, 'nutstore.db');
const rootA = path.join(base, '同步目录A');
const rootB = path.join(base, '同步目录B');
const storageRoot = path.join(base, '本机案卷根');
fs.mkdirSync(rootA, { recursive: true });
fs.mkdirSync(rootB, { recursive: true });
fs.mkdirSync(storageRoot, { recursive: true });

function seedNutstoreDb(filename: string): void {
  const db = new DatabaseSync(filename);
  try {
    for (const [table, id, absPath] of [
      ['sndconfigabc123', 101, rootA],
      ['sndconfigdef456', 202, rootB],
      ['sndconfigaaa111', 303, path.join(base, '当前未挂载的同步目录')]
    ] as const) {
      db.exec(`CREATE TABLE ${table} (id integer PRIMARY KEY, key text NOT NULL UNIQUE, value text)`);
      db.prepare(`INSERT INTO ${table}(id,key,value) VALUES (?,?,?)`).run(
        1,
        'sandbox_name',
        JSON.stringify({ id, absPath, magic: 1 })
      );
    }
    // 重复路径：应去重，不应重复计数。
    db.exec('CREATE TABLE sndconfigbbb222 (id integer PRIMARY KEY, key text NOT NULL UNIQUE, value text)');
    db.prepare('INSERT INTO sndconfigbbb222(id,key,value) VALUES (?,?,?)').run(
      1,
      'sandbox_name',
      JSON.stringify({ id: 404, absPath: rootA, magic: 2 })
    );
  } finally {
    db.close();
  }
}

seedNutstoreDb(dbPath);

after(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

const { discoverNutstoreSyncRoots } = await import('../nutstoreRoots.js');

test('从坚果云数据库识别所有同步目录，去重并标记可用性', () => {
  const result = discoverNutstoreSyncRoots({ dbPath, storageRoot, forceRefresh: true });
  assert.equal(result.ok, true);
  assert.equal(result.source, 'nutstore-db');
  assert.equal(result.dbPath, dbPath);

  const nutstoreRoots = result.roots.filter((root) => root.kind === 'nutstore');
  assert.equal(nutstoreRoots.length, 3, '两个可用 + 一个未挂载；重复路径去重');
  assert.equal(nutstoreRoots.find((root) => root.path === path.resolve(rootA))?.available, true);
  assert.equal(nutstoreRoots.find((root) => root.path === path.resolve(rootB))?.available, true);
  assert.equal(nutstoreRoots.find((root) => root.path.endsWith('当前未挂载的同步目录'))?.available, false);

  const storage = result.roots.find((root) => root.kind === 'storage');
  assert.equal(storage?.path, path.resolve(storageRoot));
  assert.equal(storage?.available, true);
});

test('坚果云数据库不存在时回退并给出明确告警', () => {
  const missingDb = path.join(base, 'missing', 'nutstore.db');
  const result = discoverNutstoreSyncRoots({ dbPath: missingDb, storageRoot, forceRefresh: true });
  assert.equal(result.source, 'fallback');
  assert.equal(result.dbPath, undefined);
  assert.ok(result.warnings.some((warning) => warning.includes('未找到坚果云数据库')));
  assert.ok(result.roots.some((root) => root.kind === 'storage' && root.path === path.resolve(storageRoot)));
});
