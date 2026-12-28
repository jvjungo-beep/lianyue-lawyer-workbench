import childProcess from 'node:child_process';
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Fastify from 'fastify';
import { removeTempDir } from './helpers/winCompat.js';

const temp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'case-condition-')));
process.env.CASE_STORAGE_ROOT = path.join(temp, 'local');
process.env.KINGLEX_DATA_ROOT = path.join(temp, 'private');
const { closeAllCaseWatchers, createNewCase, updateCaseProfile, assertCaseProfileExpected, assertCheckedProfileExpected } = await import('../caseManager.js');
const { verifyCaseDirectory } = await import('../caseDirectoryGuard.js');
const { legacyProfilePath, portableMetadataPath } = await import('../casePortableMetadata.js');
const { registerCasesAndDashboardRoutes } = await import('../routes/casesAndDashboard.js');
const { readProfileFieldManualEdits } = await import('../profileManualEdits.js');
const { getDb, closeDb, getCaseRow, listCases, listDocuments } = await import('../db.js');
const app = Fastify();
registerCasesAndDashboardRoutes(app);

after(async () => {
  await app.close();
  await closeAllCaseWatchers();
  closeDb();
  await removeTempDir(temp);
});

let serial = 0;
function fixture() {
  const { profile, rootPath } = createNewCase({
    caseName: '合成条件写档' + ++serial, court: '合成原法院', attorney: '合成律师',
    ourParties: [{ name: '甲', aliases: ['甲别名'], roleLabel: '申请人' }]
  });
  const id = profile.caseId;
  const patch = (payload: object) => app.inject({ method: 'PATCH', url: '/api/cases/' + id + '/profile', payload });
  const { directoryToken } = verifyCaseDirectory(id);
  const disk = portableMetadataPath(rootPath);
  const legacy = legacyProfilePath(rootPath);
  const summary = path.join(rootPath, '_案件摘要.md');
  const state = () => ({
    db: getDb().prepare('SELECT * FROM cases WHERE id=?').get(id),
    manual: readProfileFieldManualEdits(id),
    files: [disk, legacy, summary].map(file => fs.readFileSync(file, 'utf8')),
    docs: listDocuments(id)
  });
  return { id, patch, profile, rootPath, disk, state, expectedDirectory: directoryToken };
}

test('M5-38 两窗交换先后，较晚的过期 PATCH 不能覆盖人工修改；同值重试不改档', async () => {
  for (const [first, second] of [['甲院', '乙院'], ['乙院', '甲院']]) {
    const { id, profile, patch, state, expectedDirectory } = fixture();
    const condition = { expectedDirectory, expectedProfile: { court: profile.court } };
    assert.equal((await patch({ court: first, ...condition })).statusCode, 200);
    const saved = state();
    assert.equal(saved.manual.court?.value, first);
    assert.equal(JSON.parse(saved.files[0]).court, first);
    assert.equal(JSON.parse(saved.files[1]).court, first);
    assert.match(saved.files[2], new RegExp('办案机关: ' + first));
    const stale = await patch({ court: second, ...condition });
    assert.equal(stale.statusCode, 409);
    assert.equal(stale.json().code, 'CASE_PROFILE_CONFLICT');
    assert.deepEqual(stale.json().fields, ['court']);
    assert.match(stale.json().error, /办案机关/);
    assert.deepEqual(state(), saved);
    const same = await patch({ court: first, ...condition });
    assert.equal(same.statusCode, 200);
    assert.equal(same.json().profile.court, first);
    assert.deepEqual(state(), saved);
    assert.throws(() => assertCaseProfileExpected(verifyCaseDirectory(id).profile, condition.expectedProfile), /办案机关/);
    const retry = await patch({ court: second, expectedDirectory, expectedProfile: { court: first } });
    assert.equal(retry.statusCode, 200);
    assert.equal(JSON.parse(state().files[0]).court, second);
  }
});

test('最终合并后的磁盘值优先，未修改的依赖字段、同名当事人别名和身份都要检查', async () => {
  for (const changed of [{ aliases: ['别名变更'] }, { roleLabel: '被申请人' }]) {
    const { id, profile, disk, patch, state, expectedDirectory } = fixture();
    const previous = JSON.parse(fs.readFileSync(disk, 'utf8'));
    const expectedProfile = { attorney: profile.attorney, caseNumber: profile.caseNumber, ourParties: profile.ourParties };
    fs.writeFileSync(disk, JSON.stringify({
      ...previous, caseNumber: '合成新案号', ourParties: [{ ...previous.ourParties[0], ...changed }]
    }));
    const before = state();
    const resp = await patch({ attorney: '合成新律师', expectedProfile, expectedDirectory });
    assert.equal(resp.statusCode, 409);
    assert.deepEqual(resp.json().fields, ['caseNumber', 'ourParties']);
    assert.match(resp.json().error, /案号、委托方/);
    assert.throws(() => updateCaseProfile(id, { ourParties: [...profile.ourParties, { name: '乙', aliases: [] }] }, {
      expectedDirectory, expectedProfile: { ourParties: profile.ourParties }
    }), { statusCode: 409, fields: ['ourParties'] });
    assert.deepEqual(state(), before);
  }
});

test('常规 PATCH 与条件 PATCH 共存，无关并发值、人工登记、别名和身份不丢，不落盘条件参数', async () => {
  const { id, profile, disk, patch, state, expectedDirectory } = fixture();
  assert.equal((await patch({ court: '其他窗口法院', notes: '保留', caseId: '无效覆盖' })).statusCode, 200);
  const saved = state().manual;
  const original = JSON.parse(fs.readFileSync(disk, 'utf8'));
  fs.writeFileSync(disk, JSON.stringify({ ...original, stage: '二审' }));
  const result = await patch({
    attorney: '新律师', expectedDirectory,
    expectedProfile: { caseId: id, attorney: profile.attorney, ourParties: profile.ourParties }
  });
  assert.equal(result.statusCode, 200);
  assert.equal(result.json().profile.caseId, id);
  const after = state();
  assert.deepEqual(after.manual, saved);
  for (const json of after.files.slice(0, 2)) {
    const data = JSON.parse(json);
    assert.equal(data.court, '其他窗口法院');
    assert.equal(data.notes, '保留');
    assert.equal(data.stage, '二审');
    assert.equal(data.attorney, '新律师');
    assert.deepEqual(data.ourParties, profile.ourParties);
    assert.doesNotMatch(json, /expectedDirectory|expectedProfile|fieldManualEdits/);
  }
});

test('M5-38 出件前只读复核无 PATCH 和已 PATCH 后的旧档独改，不写档、不更改镜像', async () => {
  for (const save of [false, true]) {
    const a = fixture();
    const court = save ? '已保存法院' : a.profile.court;
    if (save) {
      const result = await a.patch({ expectedDirectory: a.expectedDirectory, expectedProfile: { court: a.profile.court }, court });
      assert.equal(result.statusCode, 200);
    }
    const check = () => assertCheckedProfileExpected(verifyCaseDirectory(a.id), { court });
    const file = legacyProfilePath(a.rootPath);
    const legacy = { ...JSON.parse(a.state().files[1]), notes: '另一窗手填' };
    fs.writeFileSync(file, JSON.stringify(legacy));
    const same = a.state();
    check();
    assert.deepEqual(a.state(), same);
    fs.writeFileSync(file, JSON.stringify({ ...legacy, court: '旧档另改' }));
    const pending = a.state();
    assert.throws(check, { statusCode: 409, code: 'CASE_PROFILE_CONFLICT', fields: ['court'], message: /办案机关.*旧档案/ });
    assert.deepEqual(a.state(), pending);
    assert.equal(getDb().isTransaction, false);
  }
});

test('M5-38 预检后仅旧档另改依赖，双档未核对前拒绝覆盖，明确冲突且重试不丢修改', async () => {
  for (const field of ['court', 'aliases', 'roleLabel']) {
    const a = fixture();
    const legacy = legacyProfilePath(a.rootPath);
    const old = JSON.parse(a.state().files[1]);
    if (field === 'court') old.court = '旧档新院';
    else old.ourParties[0][field] = field === 'aliases' ? ['新别名'] : '被申请人';
    old.notes = '另一设备手填';
    fs.writeFileSync(legacy, JSON.stringify(old));
    const pending = a.state();
    const expectedProfile = { court: a.profile.court, ourParties: a.profile.ourParties };
    const body = { expectedDirectory: a.expectedDirectory, expectedProfile, court: '草稿法院' };
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = await a.patch(body);
      assert.equal(result.statusCode, 409, result.body);
      assert.deepEqual(result.json().fields, [field === 'court' ? 'court' : 'ourParties']);
      assert.match(result.json().error, field === 'court' ? /办案机关.*旧档案/ : /委托方.*旧档案/);
      assert.deepEqual(a.state(), pending);
    }
    assert.equal(getCaseRow(a.id)?.profile.court, a.profile.court);
    // 人工确认旧档内容，同步主档并重新加载后可保存。
    fs.writeFileSync(a.disk, JSON.stringify({ ...JSON.parse(pending.files[0]), ...old }));
    const retry = await a.patch({ ...body, expectedProfile: { court: old.court, ourParties: old.ourParties } });
    assert.equal(retry.statusCode, 200, retry.body);
    const after = a.state();
    for (const file of after.files.slice(0, 2)) {
      const actual = JSON.parse(file);
      assert.equal(actual.court, body.court);
      assert.equal(actual.notes, old.notes);
      assert.deepEqual(actual.ourParties, old.ourParties);
    }
    assert.equal(after.manual.court?.value, body.court);
  }
});

test('M5-38 旧档同值或只改无关信息，保留独有值且不提升为主档、本机镜像或手填值', async () => {
  for (const same of [false, true]) {
    const a = fixture();
    const old = JSON.parse(a.state().files[1]);
    if (same) old.court = '草稿法院';
    old.notes = '只在旧档的备注';
    old.ourParties[0].aliases = ['旧档新别名'];
    fs.writeFileSync(legacyProfilePath(a.rootPath), JSON.stringify(old));
    fs.writeFileSync(a.disk, JSON.stringify({ ...JSON.parse(a.state().files[0]), stage: '二审', notes: '主档新备注' }));
    const body = { expectedDirectory: a.expectedDirectory, expectedProfile: { court: a.profile.court }, court: '草稿法院' };
    const result = await a.patch(body);
    assert.equal(result.statusCode, 200, result.body);
    const after = a.state();
    const mirror = JSON.parse(String(after.db!.profile_json));
    for (const main of [result.json().profile, JSON.parse(after.files[0]), mirror, getCaseRow(a.id)?.profile]) {
      assert.equal(main.court, body.court);
      assert.equal(main.stage, '二审');
      assert.equal(main.notes, '主档新备注');
      assert.deepEqual(main.ourParties, a.profile.ourParties);
    }
    const legacy = JSON.parse(after.files[1]);
    assert.equal(legacy.court, body.court);
    assert.equal(legacy.stage, '二审');
    assert.equal(legacy.notes, old.notes);
    assert.deepEqual(legacy.ourParties, old.ourParties);
    assert.deepEqual(Object.keys(after.manual), ['court']);
    assert.equal((await a.patch(body)).statusCode, 200);
    assert.deepEqual(a.state(), after);
  }
});

test('预检后自选目录被替换、案件被换主或条件残缺，档案、登记及手填保护均不变', async () => {
  const a = fixture(), b = fixture();
  const { patch, expectedDirectory } = a;
  const targetDir = fs.mkdtempSync(path.join(temp, '自选-'));
  const expectedTarget = verifyCaseDirectory(a.id, { targetDir }).targetToken;
  const body = { court: '过期写入', expectedDirectory, expectedProfile: { court: a.profile.court }, targetDir, expectedTarget };
  assert.equal((await b.patch({ court: '合成乙院', attorney: '乙律师' })).statusCode, 200);
  const before = a.state(), other = b.state();
  for (const invalid of [{ expectedProfile: null }, { expectedProfile: { stage: '一审' } },
    { expectedDirectory: '' }, { expectedTarget: undefined }, { targetDir: undefined }]) {
    assert.equal((await patch({ ...body, ...invalid })).statusCode, 400);
  }
  fs.renameSync(targetDir, targetDir + '-原');
  fs.mkdirSync(targetDir);
  assert.equal((await patch(body)).statusCode, 409);
  assert.deepEqual(a.state(), before);
  fs.renameSync(a.rootPath, a.rootPath + '-移出');
  fs.renameSync(b.rootPath, a.rootPath);
  const stale = await patch({ ...body, targetDir: undefined, expectedTarget: undefined });
  assert.equal(stale.statusCode, 409);
  assert.equal(stale.json().code, 'CASE_DIRECTORY_CONFLICT');
  const after = a.state();
  assert.deepEqual(after.files, other.files);
  assert.deepEqual(after.db, before.db);
  for (const view of [getCaseRow(a.id)?.profile, listCases().find(row => row.id === a.id)]) {
    assert.equal(view?.court, a.profile.court);
    assert.equal(view?.attorney, a.profile.attorney);
  }
  assert.deepEqual(after.manual, before.manual);
  assert.deepEqual(after.docs, before.docs);
});

test('M5-38 每个合并读取点返回后交换案卷，最终写档不得沿已换主的路径落笔', () => {
  let total = 0;
  // 正常对照先测出本次实现的读取次数，再逐次在读后、写前切换。不能只覆盖首次读取。
  for (let at = 0; at <= total; at++) {
    const a = fixture(), b = fixture();
    const other = b.state();
    let reads = 0;
    const read = fs.readFileSync;
    fs.readFileSync = ((file, options) => {
      const result = read(file, options);
      if (file === a.disk && ++reads === at) {
        fs.renameSync(a.rootPath, a.rootPath + '-原甲');
        fs.renameSync(b.rootPath, a.rootPath);
      }
      return result;
    }) as typeof read;
    try {
      const save = () => updateCaseProfile(a.id, { court: '合成新院' }, {
        expectedDirectory: a.expectedDirectory, expectedProfile: { court: a.profile.court }
      });
      if (!at) {
        assert.equal(save()?.court, '合成新院');
        total = reads;
        assert.ok(total > 0);
      } else {
        assert.throws(save, { statusCode: 409 });
        assert.ok(reads >= at);
      }
    } finally {
      fs.readFileSync = read;
    }
    if (at) assert.deepEqual(a.state().files, other.files);
  }
});

test('M5-38 打开临时件前换主，原目录和接手目录的双档与摘要均不改写', async t => {
  const a = fixture(), b = fixture();
  const before = a.state(), other = b.state(), moved = a.rootPath + '-原甲';
  const parent = fs.statSync(path.dirname(legacyProfilePath(a.rootPath)), { bigint: true });
  let hit = false;
  const open = fs.openSync;
  t.mock.method(fs, 'openSync', (...args: Parameters<typeof open>) => {
    const name = String(args[0]);
    if (!hit && args[1] === 'wx' && path.basename(name).startsWith('.case_profile.json.')) {
      hit = true;
      fs.renameSync(a.rootPath, moved);
      fs.renameSync(b.rootPath, a.rootPath);
      const actual = fs.statSync(path.dirname(name), { bigint: true });
      assert.deepEqual([actual.dev, actual.ino], [parent.dev, parent.ino]);
    }
    return open(...args);
  });
  const result = await a.patch({ expectedDirectory: a.expectedDirectory, expectedProfile: { court: a.profile.court }, court: '甲院' });
  assert.ok(hit);
  assert.equal(result.statusCode, 409);
  assert.deepEqual(a.state().files, other.files);
  assert.deepEqual(a.state().db, before.db);
  fs.renameSync(a.rootPath, b.rootPath);
  fs.renameSync(moved, a.rootPath);
  assert.deepEqual(a.state(), before);
  assert.deepEqual(b.state(), other);
});

test('M5-38 双档间换主、同目录并发和交换后异常，核对实际替换的文件并保留人工改动', async t => {
  const exec = childProcess.execFileSync;
  for (const phase of ['swap', 'edit', 'replace', 'throw', 'during-old', 'after-meta', 'summary']) {
    const a = fixture(), b = fixture();
    const before = a.state(), other = b.state(), moved = a.rootPath + '-原甲';
    const body = { expectedDirectory: a.expectedDirectory, expectedProfile: { court: a.profile.court }, court: '甲院' };
    const concurrent = JSON.stringify({ ...JSON.parse(before.files[phase === 'during-old' ? 1 : 0]), court: '另一窗', notes: '保留原文' });
    const target = phase === 'summary' ? path.join(a.rootPath, '_案件摘要.md')
      : ['replace', 'after-meta'].includes(phase) ? a.disk : legacyProfilePath(a.rootPath);
    let hit = false;
    const hook = t.mock.method(childProcess, 'execFileSync', (file: string, args: string[], options: { stdio: number[] }) => {
      const name = args.at(-1);
      const run = () => Reflect.apply(exec, childProcess, [file, args, options]);
      if (hit || !args.includes('-IS') || name !== path.basename(target)) return run();
      hit = true;
      const actual = fs.fstatSync(options.stdio[3], { bigint: true });
      const expected = fs.statSync(path.dirname(target), { bigint: true });
      assert.deepEqual([actual.dev, actual.ino], [expected.dev, expected.ino]);
      if (phase === 'replace') {
        fs.writeFileSync(a.disk + '.tmp', concurrent);
        fs.renameSync(a.disk + '.tmp', a.disk);
      }
      if (phase === 'during-old') fs.writeFileSync(target, concurrent);
      if (phase === 'summary') fs.appendFileSync(target, '并发笔记');
      const result = run();
      if (phase === 'throw') throw new Error('交换后失去回执');
      if (phase === 'swap') {
        fs.renameSync(a.rootPath, moved);
        fs.renameSync(b.rootPath, a.rootPath);
      }
      if (phase === 'edit' || phase === 'after-meta') fs.writeFileSync(a.disk, concurrent);
      return result;
    });
    const res = await a.patch(body);
    hook.mock.restore();
    assert.ok(hit, phase);
    assert.equal(res.statusCode, phase === 'throw' ? 503 : 409, res.body);
    if (phase === 'swap') {
      assert.deepEqual(a.state().files, other.files);
      fs.renameSync(a.rootPath, b.rootPath);
      fs.renameSync(moved, a.rootPath);
    }
    if (['edit', 'replace', 'after-meta', 'during-old'].includes(phase)) {
      assert.deepEqual(res.json().fields, ['court']);
      assert.match(res.json().error, /办案机关.*核对/);
      if (phase === 'after-meta') {
        assert.match(res.json().error, /无法确认全部撤回.*隐藏备份/);
        const backups = fs.readdirSync(a.rootPath).filter(name => name.endsWith('.tmp'));
        assert.equal(backups.length, 1);
        assert.equal(fs.readFileSync(path.join(a.rootPath, backups[0]), 'utf8'), before.files[0]);
      }
      before.files[phase === 'during-old' ? 1 : 0] = concurrent;
      if (phase !== 'during-old') body.expectedProfile.court = '另一窗';
    } else if (phase === 'summary') {
      assert.equal(res.json().fields, undefined);
      before.files[2] += '并发笔记';
    }
    assert.deepEqual(a.state(), before);
    assert.deepEqual(b.state(), other);
    if (phase === 'during-old') {
      assert.match(res.json().error, /旧档案/);
      // 人工核对后选择以外部版本为准。
      fs.writeFileSync(a.disk, concurrent);
      body.expectedProfile.court = '另一窗';
    }
    assert.equal((await a.patch(body)).statusCode, 200);
    assert.equal(a.state().manual.court?.value, '甲院');
    if (['edit', 'replace', 'after-meta', 'during-old'].includes(phase)) assert.equal(getCaseRow(a.id)?.profile.notes, '保留原文');
    if (phase === 'summary') assert.match(a.state().files[2], /并发笔记/);
  }
});

test('M5-38 交换回执前备份名被接手，不把接手稿恢复为正式档，保留两份现场', async t => {
  const a = fixture(), before = a.state();
  const third = JSON.stringify({ ...JSON.parse(before.files[0]), court: '未经确认的他件法院' });
  const exec = childProcess.execFileSync;
  let backup = '';
  t.mock.method(childProcess, 'execFileSync', (file: string, args: string[], options: { stdio: number[] }) => {
    const result = Reflect.apply(exec, childProcess, [file, args, options]);
    if (!backup && args.includes('-IS') && args.at(-1) === path.basename(a.disk)) {
      const held = fs.fstatSync(options.stdio[3], { bigint: true });
      const root = fs.statSync(a.rootPath, { bigint: true });
      assert.deepEqual([held.dev, held.ino], [root.dev, root.ino]);
      backup = path.join(a.rootPath, args.at(-2)!);
      assert.equal(fs.readFileSync(backup, 'utf8'), before.files[0]);
      fs.renameSync(backup, backup + '.displaced');
      fs.writeFileSync(backup, third, { flag: 'wx' });
    }
    return result;
  });
  const result = await a.patch({ expectedDirectory: a.expectedDirectory, expectedProfile: { court: a.profile.court }, court: '待保存法院' });
  assert.ok(backup);
  assert.equal(result.statusCode, 409);
  assert.equal(result.json().fields, undefined);
  assert.match(result.json().error, /核对.*隐藏备份/);
  assert.deepEqual(a.state(), before);
  assert.equal(getCaseRow(a.id)?.profile.court, a.profile.court);
  assert.equal(fs.readFileSync(backup, 'utf8'), third);
  assert.equal(fs.readFileSync(backup + '.displaced', 'utf8'), before.files[0]);
});

test('M5-38 已提交清理前备份名被接手，明确提示保存结果，重试不影响接手件', async t => {
  const a = fixture(), before = a.state();
  const external = path.join(temp, '第三方原稿');
  fs.writeFileSync(external, '接手稿', { flag: 'wx' });
  const rename = fs.renameSync;
  let backup = '';
  t.mock.method(fs, 'renameSync', (from: fs.PathLike, to: fs.PathLike) => {
    const name = path.basename(String(from));
    if (name.startsWith('._案件元数据.json.') && name.endsWith('.tmp')) {
      backup = path.join(a.rootPath, name);
      assert.equal(fs.readFileSync(backup, 'utf8'), before.files[0]);
      rename(backup, backup + '.displaced');
      fs.linkSync(external, backup);
    }
    rename(from, to);
  });
  const body = { expectedDirectory: a.expectedDirectory, expectedProfile: { court: a.profile.court }, court: '已存法院' };
  const result = await a.patch(body);
  assert.ok(backup);
  assert.equal(result.statusCode, 409);
  assert.match(result.json().error, /已保存.*清理.*核对.*隐藏备份/);
  assert.equal(result.json().fields, undefined);
  const saved = a.state();
  assert.equal(saved.db!.court, body.court);
  assert.equal(saved.manual.court?.value, body.court);
  for (const file of saved.files.slice(0, 2)) assert.equal(JSON.parse(file).court, body.court);
  assert.match(saved.files[2], /办案机关: 已存法院/);
  assert.equal((await a.patch(body)).statusCode, 200);
  assert.deepEqual(a.state(), saved);
  assert.equal(fs.statSync(backup).ino, fs.statSync(external).ino);
  assert.equal(fs.readFileSync(backup, 'utf8'), '接手稿');
  assert.equal(fs.readFileSync(backup + '.displaced', 'utf8'), before.files[0]);
});

test('M5-38 手填登记异常时回滚原始行与三份文件，失败条件可重试', async () => {
  const a = fixture(), before = a.state();
  const body = { expectedDirectory: a.expectedDirectory, expectedProfile: { court: a.profile.court }, court: '甲院' };
  getDb().exec(`CREATE TEMP TRIGGER reject_manual BEFORE UPDATE OF profile_json ON cases
    WHEN json_extract(NEW.profile_json, '$.fieldManualEdits.court.value') = '甲院'
    BEGIN SELECT RAISE(ABORT, '合成手填登记异常'); END`);
  try {
    const result = await a.patch(body);
    assert.equal(result.statusCode, 500);
    assert.match(result.body, /合成手填登记异常/);
    assert.deepEqual(a.state(), before);
  } finally {
    getDb().exec('DROP TRIGGER reject_manual');
  }
  assert.equal((await a.patch(body)).statusCode, 200);
  assert.equal(a.state().manual.court?.value, '甲院');
});

test('M5-38 条件保存缺解释器时给出明确失败，常规 PATCH 和同值重试不依赖解释器', async () => {
  const { resetPythonResolution } = await import('../pythonRuntime.js');
  const a = fixture(), before = a.state(), saved = process.env.PYTHON_BIN;
  const conditions = { expectedDirectory: a.expectedDirectory, expectedProfile: { court: a.profile.court } };
  try {
    process.env.PYTHON_BIN = path.join(temp, '不存在的解释器');
    resetPythonResolution();
    const result = await a.patch({ ...conditions, court: '甲院' });
    assert.equal(result.statusCode, 503);
    assert.equal(result.json().code, 'CASE_PROFILE_PYTHON_UNAVAILABLE');
    assert.equal((await a.patch({ ...conditions, court: a.profile.court })).statusCode, 200);
    assert.deepEqual(a.state(), before);
    assert.equal((await a.patch({ court: '常规保存' })).statusCode, 200);
    assert.equal(a.state().manual.court?.value, '常规保存');
  } finally {
    if (saved === undefined) delete process.env.PYTHON_BIN;
    else process.env.PYTHON_BIN = saved;
    resetPythonResolution();
  }
});

test('M5-38 清理依赖缺失先拒写，普通保存和同值重试不受影响', async t => {
  const { syncFileCleanup } = await import('../syncFileCleanup.js');
  const a = fixture(), before = a.state();
  const names = () => fs.readdirSync(a.rootPath, { recursive: true }).sort();
  const previous = names();
  const prepare = t.mock.method(syncFileCleanup, 'prepare', () => {
    throw Object.assign(new Error('请检查原生依赖后重试'), { statusCode: 503, code: 'SYNC_CLEANUP_UNAVAILABLE' });
  });
  const conditions = { expectedDirectory: a.expectedDirectory, expectedProfile: { court: a.profile.court } };
  const result = await a.patch({ ...conditions, court: '另一院' });
  assert.equal(result.statusCode, 503);
  assert.equal(result.json().code, 'SYNC_CLEANUP_UNAVAILABLE');
  assert.match(result.json().error, /原生.*重试/);
  assert.equal((await a.patch({ ...conditions, court: a.profile.court })).statusCode, 200);
  assert.deepEqual(a.state(), before);
  assert.deepEqual(names(), previous);
  assert.equal((await a.patch({ court: '普通院' })).statusCode, 200);
  assert.equal(prepare.mock.callCount(), 1);
  prepare.mock.restore();
  const retry = await a.patch({ ...conditions, expectedProfile: { court: '普通院' }, court: '另一院' });
  assert.equal(retry.statusCode, 200);
  assert.equal(a.state().manual.court?.value, '另一院');
  assert.deepEqual(names(), previous);
});
