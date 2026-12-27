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
const { closeAllCaseWatchers, createNewCase, updateCaseProfile, assertCaseProfileExpected } = await import('../caseManager.js');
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
