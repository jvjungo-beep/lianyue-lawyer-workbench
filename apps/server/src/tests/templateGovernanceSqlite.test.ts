import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Fastify from 'fastify';
import { removeTempDir } from './helpers/winCompat.js';

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-template-sqlite-')));
process.env.CASE_STORAGE_ROOT = root;
process.env.KINGLEX_DATA_ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-template-sqlite-private-')));

const { createNewCase, closeAllCaseWatchers } = await import('../caseManager.js');
const { closeDb, getDb } = await import('../db.js');
const { listAppliedMigrations } = await import('../dbMigrations.js');
const { registerTemplateRoutes } = await import('../routes/templates.js');
const {
  importLegacyTemplateGenerationRecords,
  listTemplateGenerationRecords,
  templateGenerationRecordsDir,
  writeTemplateGenerationRecord
} = await import('../templateRegistry.js');

after(async () => {
  await closeAllCaseWatchers();
  closeDb();
  await removeTempDir(root);
  if (process.env.KINGLEX_DATA_ROOT) await removeTempDir(process.env.KINGLEX_DATA_ROOT);
});

function legacyRecord(caseId: string) {
  return {
    id: 'tplgen_legacy_1',
    caseId,
    registryVersion: 'retainer-templates-v1',
    templateSnapshot: [{ key: 'civil_individual_fixed_retainer', profile: '个人-固定', fileName: '委托代理合同.docx', kind: 'retainer_contract', role: '委托代理合同', version: 'v1', sha256: 'a'.repeat(64) }],
    inputsSnapshot: { caseType: 'civil', plaintiff: '旧版合成当事人' },
    outputFiles: [{ fileName: '委托代理合同.docx', kind: 'retainer_contract', role: '委托代理合同', relPath: '01_基础信息与代理手续/01_委托合同与授权委托书/委托代理合同.docx', sha256: 'b'.repeat(64) }],
    batchDirRelPath: '01_基础信息与代理手续/01_委托合同与授权委托书',
    createdAt: '2026-12-17T10:00:00.000Z'
  };
}

test('0002 迁移建表且空库/重复执行幂等', () => {
  const db = getDb();
  const applied = listAppliedMigrations(db).map((item) => item.version);
  assert.ok(applied.includes('0002'), `已应用迁移应包含 0002：${applied.join(',')}`);
  const columns = (db.prepare('PRAGMA table_info(template_generation_records)').all() as Array<{ name: string }>).map((c) => c.name);
  assert.deepEqual(columns, [
    'id', 'case_id', 'registry_version', 'template_snapshot_json', 'inputs_snapshot_json',
    'output_files_json', 'batch_dir_rel_path', 'created_at'
  ]);
  const indexes = (db.prepare('PRAGMA index_list(template_generation_records)').all() as Array<{ name: string }>).map((item) => item.name);
  assert.ok(indexes.includes('idx_template_generation_case_created'));
  assert.equal(getDb(), db, '重复获取数据库必须复用同一连接与幂等迁移结果');
});

test('旧 JSON 留痕无损回填 SQLite；新写入只进 SQLite，不覆盖旧文件', () => {
  const created = createNewCase({ caseName: '模板留痕迁表测试案', causeOfAction: '买卖合同纠纷' });
  const legacyDir = templateGenerationRecordsDir(created.rootPath);
  fs.mkdirSync(legacyDir, { recursive: true });
  const legacyFile = path.join(legacyDir, 'tplgen_legacy_1.json');
  const original = legacyRecord(created.profile.caseId);
  fs.writeFileSync(legacyFile, JSON.stringify(original, null, 2), 'utf-8');

  const firstImport = importLegacyTemplateGenerationRecords(created.profile.caseId, created.rootPath);
  assert.deepEqual(firstImport, { imported: 1, totalLegacy: 1 });
  const secondImport = importLegacyTemplateGenerationRecords(created.profile.caseId, created.rootPath);
  assert.deepEqual(secondImport, { imported: 0, totalLegacy: 1 });

  const migrated = listTemplateGenerationRecords(created.profile.caseId, created.rootPath);
  assert.equal(migrated.length, 1);
  assert.equal(migrated[0].id, 'tplgen_legacy_1');
  assert.deepEqual(migrated[0].inputsSnapshot, original.inputsSnapshot);
  assert.deepEqual(migrated[0].outputFiles, original.outputFiles);
  assert.equal(fs.readFileSync(legacyFile, 'utf-8'), JSON.stringify(original, null, 2), '旧 JSON 必须原样保留，不得删除或改写');

  const written = writeTemplateGenerationRecord(created.profile.caseId, created.rootPath, {
    registryVersion: 'retainer-templates-v1',
    templateSnapshot: original.templateSnapshot,
    inputsSnapshot: { caseType: 'civil', plaintiff: '新浪合成当事人' },
    outputFiles: original.outputFiles,
    batchDirRelPath: '01_基础信息与代理手续/01_委托合同与授权委托书',
    createdAt: '2026-12-18T10:00:00.000Z'
  });
  assert.ok(written && written.id.startsWith('tplgen_'));
  if (!written) throw new Error('新留痕未写入');
  assert.deepEqual(fs.readdirSync(legacyDir), ['tplgen_legacy_1.json'], '新写入不得新增 JSON 文件');
  const dbRows = getDb()
    .prepare('SELECT id, inputs_snapshot_json FROM template_generation_records WHERE case_id = ? ORDER BY created_at ASC')
    .all(created.profile.caseId) as Array<{ id: string; inputs_snapshot_json: string }>;
  assert.equal(dbRows.length, 2);
  assert.equal(dbRows[1].id, written.id);
  assert.match(dbRows[1].inputs_snapshot_json, /新浪合成当事人/);

  const listed = listTemplateGenerationRecords(created.profile.caseId, created.rootPath);
  assert.deepEqual(listed.map((item) => item.id), [written.id, 'tplgen_legacy_1'], '按 createdAt 倒序且旧记录不丢');
  assert.equal(fs.readFileSync(legacyFile, 'utf-8'), JSON.stringify(original, null, 2));
});

test('损坏的旧 JSON 不阻断其它记录与 SQLite 写入', () => {
  const created = createNewCase({ caseName: '模板留痕损坏兼容案', causeOfAction: '买卖合同纠纷' });
  const legacyDir = templateGenerationRecordsDir(created.rootPath);
  fs.mkdirSync(legacyDir, { recursive: true });
  fs.writeFileSync(path.join(legacyDir, 'tplgen_broken.json'), '{broken', 'utf-8');
  fs.writeFileSync(path.join(legacyDir, 'tplgen_good.json'), JSON.stringify(legacyRecord(created.profile.caseId)), 'utf-8');
  const listed = listTemplateGenerationRecords(created.profile.caseId, created.rootPath);
  assert.deepEqual(listed.map((item) => item.id), ['tplgen_legacy_1']);
  assert.ok(fs.existsSync(path.join(legacyDir, 'tplgen_broken.json')), '损坏旧文件保留供排查，不静默删除');
});

test('旧留痕先核对容器与时间再去重，坏项不占同 ID，首读与回填后记录一致', async (t) => {
  const { rootPath, profile: { caseId } } = createNewCase({ caseName: '合成留痕字段异常案' });
  const dir = templateGenerationRecordsDir(rootPath);
  fs.mkdirSync(dir, { recursive: true });
  const valid = { ...legacyRecord(caseId), id: 'tplgen_valid' };
  const compatible = {
    id: 'tplgen_compatible', caseId, templateSnapshot: [], inputsSnapshot: {}, outputFiles: [],
    createdAt: '2025/12/01 10:00:00'
  };
  const originals = [
    { ...valid, outputFiles: '损坏' }, valid,
    { caseId, id: 'tplgen_incomplete' },
    { ...valid, id: 'tplgen_templates', templateSnapshot: {} },
    { ...valid, id: 'tplgen_inputs', inputsSnapshot: [] },
    { ...valid, id: 'tplgen_no_time', createdAt: ' ' },
    compatible
  ].map((item) => JSON.stringify(item));
  originals.forEach((data, i) => fs.writeFileSync(path.join(dir, i + '.json'), data));
  const app = Fastify();
  t.after(() => app.close());
  registerTemplateRoutes(app);
  const list = async () => (await app.inject({ method: 'GET', url: `/api/cases/${caseId}/template-generations` })).json();
  const first = await list();
  assert.equal(first.degraded, true);
  assert.match(first.warnings.join(''), /5 份旧版留痕读取失败/);
  assert.deepEqual(first.records, [valid, { ...compatible, registryVersion: '', batchDirRelPath: '' }]);
  assert.deepEqual(await list(), first);
  assert.deepEqual(importLegacyTemplateGenerationRecords(caseId, rootPath), { imported: 0, totalLegacy: 2, warnings: first.warnings });
  originals.forEach((data, i) => assert.equal(fs.readFileSync(path.join(dir, i + '.json'), 'utf8'), data));
});

test('留痕只读合并不回填，坏本机行不遮挡同 ID 旧记录，有效本机行优先', async (t) => {
  const { rootPath, profile: { caseId } } = createNewCase({ caseName: '合成留痕只读合并案' });
  const dir = templateGenerationRecordsDir(rootPath);
  fs.mkdirSync(dir, { recursive: true });
  const db = getDb();
  const rows = () => db.prepare('SELECT * FROM template_generation_records WHERE case_id = ? ORDER BY id').all(caseId);
  const legacy = { ...legacyRecord(caseId), id: 'readonly-json' };
  fs.writeFileSync(path.join(dir, 'json.json'), JSON.stringify(legacy));
  const warnings: string[] = [];
  assert.deepEqual(listTemplateGenerationRecords(caseId, rootPath, warnings, { backfill: false }), [legacy]);
  assert.deepEqual(warnings, []);
  assert.deepEqual(rows(), []);
  const expected = [legacy];
  for (const [id, inputs, outputs, createdAt] of [
    ['array', '[]', '[]', legacy.createdAt], ['blank-time', '{}', '[]', '  '],
    ['bad-output', '{}', '{', legacy.createdAt], ['blank-input', '', '[]', legacy.createdAt],
    ['good', '{}', '[]', legacy.createdAt]
  ]) {
    db.prepare(`INSERT INTO template_generation_records
      (id,case_id,registry_version,template_snapshot_json,inputs_snapshot_json,output_files_json,batch_dir_rel_path,created_at)
      VALUES (?, ?, 'local', '[]', ?, ?, '', ?)`).run(id, caseId, inputs, outputs, createdAt);
    const record = { ...legacy, id };
    fs.writeFileSync(path.join(dir, id + '.json'), JSON.stringify(record));
    if (id !== 'good') expected.push(record);
  }
  const before = rows();
  db.exec('PRAGMA query_only=ON');
  let merged;
  try {
    merged = listTemplateGenerationRecords(caseId, rootPath, warnings, { backfill: false });
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /本机留痕无法解析/);
    assert.equal(merged.length, expected.length + 1);
    assert.equal(merged.find((record) => record.id === 'good')?.registryVersion, 'local');
    for (const item of expected) assert.deepEqual(merged.find((record) => record.id === item.id), item);
  } finally {
    db.exec('PRAGMA query_only=OFF');
  }
  assert.deepEqual(rows(), before);
  const app = Fastify();
  t.after(() => app.close());
  registerTemplateRoutes(app);
  const list = async () => (await app.inject({ method: 'GET', url: `/api/cases/${caseId}/template-generations` })).json();
  const first = await list();
  assert.equal(first.degraded, true);
  assert.deepEqual(first.warnings, warnings);
  assert.deepEqual(first.records, merged);
  const second = await list();
  assert.equal(second.degraded, true);
  for (const item of expected) assert.deepEqual(second.records.find((record: { id: string }) => record.id === item.id), item);
  const after = rows();
  assert.equal(after.length, before.length + 1);
  assert.deepEqual(after.filter((row) => row.id !== legacy.id), before);
  for (const item of expected) {
    const file = item.id === legacy.id ? 'json' : item.id;
    assert.equal(fs.readFileSync(path.join(dir, file + '.json'), 'utf8'), JSON.stringify(item));
  }
});

test('旧留痕过滤隐藏文件、锁和同 ID 冲突副本，查询报告冲突且不改动原文件', async (t) => {
  const { rootPath, profile: { caseId } } = createNewCase({ caseName: '合成留痕冲突案' });
  const dir = templateGenerationRecordsDir(rootPath);
  fs.mkdirSync(dir, { recursive: true });
  const original = legacyRecord(caseId);
  const copied = { ...original, registryVersion: 'conflict' };
  for (const [name, record] of [
    ['a-冲突副本.json', copied], ['z-normal.json', original], ['duplicate.json', original],
    ['.hidden.json', { ...original, id: 'hidden' }], ['~$lock.json', { ...original, id: 'lock' }],
    ['other.json', { ...original, id: 'other', caseId: 'another' }]
  ] as const) fs.writeFileSync(path.join(dir, name), JSON.stringify(record));
  const app = Fastify();
  t.after(() => app.close());
  registerTemplateRoutes(app);
  const result = (await app.inject({ method: 'GET', url: `/api/cases/${caseId}/template-generations` })).json();
  assert.equal(result.degraded, true);
  assert.match(result.warnings.join(''), /1 份.*冲突副本/);
  assert.deepEqual(result.records, [original]);
  assert.equal(importLegacyTemplateGenerationRecords(caseId, rootPath).imported, 0);
  assert.deepEqual(listTemplateGenerationRecords(caseId, rootPath), [original]);
  assert.equal(fs.readFileSync(path.join(dir, 'a-冲突副本.json'), 'utf8'), JSON.stringify(copied));
  assert.equal(fs.readdirSync(dir).length, 6);
});

test('回填遇只读仍合并两种来源，恢复可写后幂等入库', () => {
  const { rootPath, profile: { caseId } } = createNewCase({ caseName: '合成留痕只读案' });
  const dir = templateGenerationRecordsDir(rootPath);
  fs.mkdirSync(dir, { recursive: true });
  const original = legacyRecord(caseId);
  const local = writeTemplateGenerationRecord(caseId, rootPath, { ...original, createdAt: '2026-12-20T10:00:00.000Z' });
  fs.writeFileSync(path.join(dir, 'old.json'), JSON.stringify(original));
  fs.writeFileSync(path.join(dir, 'existing.json'), JSON.stringify({ ...local, registryVersion: 'old' }));
  const db = getDb();
  const warnings: string[] = [];
  db.exec('PRAGMA query_only=ON');
  try {
    assert.deepEqual(listTemplateGenerationRecords(caseId, rootPath, warnings), [local, original]);
    assert.match(warnings.join(''), /回填失败/);
  } finally {
    db.exec('PRAGMA query_only=OFF');
  }
  const restored: string[] = [];
  assert.deepEqual(listTemplateGenerationRecords(caseId, rootPath, restored), [local, original]);
  assert.deepEqual(restored, []);
  assert.equal(importLegacyTemplateGenerationRecords(caseId, rootPath).imported, 0);
});

test('旧目录不可读时仍返回本机记录，目录不存在的正常案件不误报', () => {
  const { rootPath, profile: { caseId } } = createNewCase({ caseName: '合成留痕旧目录异常案' });
  const local = writeTemplateGenerationRecord(caseId, rootPath, legacyRecord(caseId));
  const warnings: string[] = [];
  assert.deepEqual(listTemplateGenerationRecords(caseId, rootPath, warnings), [local]);
  assert.deepEqual(warnings, []);
  const dir = templateGenerationRecordsDir(rootPath);
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  fs.writeFileSync(dir, '合成不可读旧目录');
  assert.deepEqual(listTemplateGenerationRecords(caseId, rootPath, warnings), [local]);
  assert.match(warnings.join(''), /旧版留痕目录不可读/);
});

test('本机留痕表暂不可读时仍展示旧记录，带降级提示且不重复计数', () => {
  const { rootPath, profile: { caseId } } = createNewCase({ caseName: '合成留痕旧版回退案' });
  const dir = templateGenerationRecordsDir(rootPath);
  fs.mkdirSync(dir, { recursive: true });
  const record = legacyRecord(caseId);
  for (const name of ['a.json', 'b.json']) fs.writeFileSync(path.join(dir, name), JSON.stringify(record));
  const warnings: string[] = [];
  const db = getDb();
  db.exec('ALTER TABLE template_generation_records RENAME TO template_generation_unavailable');
  try {
    assert.deepEqual(listTemplateGenerationRecords(caseId, rootPath, warnings), [record]);
    assert.match(warnings.join(''), /本机留痕读取失败/);
  } finally {
    db.exec('ALTER TABLE template_generation_unavailable RENAME TO template_generation_records');
  }
});

test('M5-33 逐件验证旧留痕与本机行，混合批补缺，坏路径和坏摘要不能占号', () => {
  const { rootPath, profile: { caseId } } = createNewCase({ caseName: '合成留痕明细' });
  const dir = templateGenerationRecordsDir(rootPath);
  fs.mkdirSync(dir, { recursive: true });
  const old = legacyRecord(caseId);
  const file = old.outputFiles[0];
  const external = { fileName: file.fileName, kind: file.kind, role: file.role, relPath: '' };
  const newer = { ...file, sha256: 'C'.repeat(64) };
  const bad = [null, {}, { ...file, sha256: '' }, { ...file, sha256: null }, { ...file, role: {} },
    ...[' ', '../', '/手续/', 'C:\\', '手续/../', '手续冲突副本/'].map((prefix) => ({ ...file, relPath: prefix + file.fileName }))];
  const local = writeTemplateGenerationRecord(caseId, rootPath, { ...old, outputFiles: [file] });
  const bytes = JSON.stringify({ ...old, id: local.id });
  const json = path.join(dir, 'old.json');
  fs.writeFileSync(json, bytes);
  const read = (files: unknown[], degraded: boolean) => {
    getDb().prepare('UPDATE template_generation_records SET output_files_json=? WHERE id=?').run(JSON.stringify(files), local.id);
    const warnings: string[] = [];
    const records = listTemplateGenerationRecords(caseId, rootPath, warnings, { backfill: false });
    assert.equal(!!warnings.length, degraded, JSON.stringify(files));
    assert.equal(records.length, 1);
    return records[0].outputFiles;
  };
  for (const item of bad) assert.deepEqual(read([item], true), [file]);
  assert.deepEqual(read([external, null], true), [external, file]);
  assert.deepEqual(read([newer, {}], true), [newer]);
  assert.deepEqual(read([newer], false), [newer]);
  // 本机空清单本身合法，本机独读仍为空。合并读取时同号旧件不能被空清单遮住。
  assert.deepEqual(read([], false), [file]);
  assert.deepEqual(listTemplateGenerationRecords(caseId, rootPath, [], { localOnly: true })[0].outputFiles, []);
  assert.equal(fs.readFileSync(json, 'utf8'), bytes);
  const other = { ...old, id: 'legacy-mixed', outputFiles: [...bad, external, file] };
  fs.writeFileSync(path.join(dir, 'mixed.json'), JSON.stringify(other));
  const warnings: string[] = [];
  const first = listTemplateGenerationRecords(caseId, rootPath, warnings);
  assert.equal(first.find((r) => r.id === other.id)?.outputFiles.length, 2);
  assert.match(warnings.join(''), /部分输出/);
  assert.deepEqual(listTemplateGenerationRecords(caseId, rootPath), first);
});

test('M5-33 同号空清单或缺摘要补取完整旧依据，已登记不同稿、案外和不同路径不串摘要', () => {
  const { rootPath, profile: { caseId } } = createNewCase({ caseName: '合成同号缺摘要' });
  const db = getDb();
  const old = legacyRecord(caseId);
  const [known] = old.outputFiles;
  const local = writeTemplateGenerationRecord(caseId, rootPath, { ...old, registryVersion: 'local', outputFiles: [] });
  const folder = templateGenerationRecordsDir(rootPath);
  fs.mkdirSync(folder, { recursive: true });
  const json = path.join(folder, 'old.json');
  let before = JSON.stringify({ ...old, id: local.id });
  fs.writeFileSync(json, before);
  const read = (items: unknown[], backfill = false) => {
    const original = JSON.stringify(items);
    db.prepare('UPDATE template_generation_records SET output_files_json=? WHERE id=?').run(original, local.id);
    const [merged] = listTemplateGenerationRecords(caseId, rootPath, [], { backfill });
    assert.equal(merged.registryVersion, 'local');
    assert.equal(db.prepare('SELECT output_files_json FROM template_generation_records WHERE id=?').get(local.id)?.output_files_json, original);
    assert.equal(fs.readFileSync(json, 'utf8'), before);
    return merged.outputFiles;
  };
  const incomplete = { ...known, sha256: undefined, role: '本机手续' };
  const distinct = { ...incomplete, relPath: '其他目录/' + known.fileName };
  const newer = { ...known, sha256: 'c'.repeat(64) };
  const outside = { ...known, relPath: '' };
  assert.deepEqual(read([]), [known]);
  assert.deepEqual(read([incomplete]), [{ ...incomplete, sha256: known.sha256 }]);
  assert.deepEqual(read([incomplete, null], true), [{ ...incomplete, sha256: known.sha256 }]);
  assert.deepEqual(read([newer, null]), [newer]);
  assert.deepEqual(read([newer]), [newer]);
  assert.deepEqual(read([outside]), [outside]);
  const pair = read([distinct, null]);
  assert.equal(pair[0].relPath, distinct.relPath);
  assert.equal(pair[0].sha256, undefined);
  assert.deepEqual(pair[1], known);
  assert.deepEqual(listTemplateGenerationRecords(caseId, rootPath, [], { localOnly: true })[0].outputFiles.map(x => x.sha256), [undefined]);
  before = JSON.stringify({ ...old, id: local.id, outputFiles: [known, newer] });
  fs.writeFileSync(json, before);
  assert.equal(read([incomplete])[0].sha256, undefined);
  assert.deepEqual(read([newer]), [newer]);
  before = JSON.stringify({ ...old, id: local.id, outputFiles: [] });
  fs.writeFileSync(json, before);
  assert.deepEqual(read([]), []);
});
