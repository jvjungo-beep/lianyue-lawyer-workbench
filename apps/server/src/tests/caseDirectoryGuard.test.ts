import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import Fastify from 'fastify';
import { makeDirLink, removeTempDir } from './helpers/winCompat.js';

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'case-directory-')));
process.env.CASE_STORAGE_ROOT = path.join(root, 'local');
process.env.KINGLEX_DATA_ROOT = path.join(root, 'private');
const { getDb, closeDb, saveCaseRow, updateCaseRootPath } = await import('../db.js');
const { closeAllCaseWatchers, createNewCase, registerExistingCaseFolder, relocateCaseFolder } = await import('../caseManager.js');
const { verifyCaseDirectory } = await import('../caseDirectoryGuard.js');
const { legacyProfilePath, portableMetadataPath } = await import('../casePortableMetadata.js');
const { caseIdentityMarkerPath } = await import('../caseIdentityMarker.js');
const { registerCasesAndDashboardRoutes } = await import('../routes/casesAndDashboard.js');
const app = Fastify();
registerCasesAndDashboardRoutes(app);
const conflict = { statusCode: 409, code: 'CASE_DIRECTORY_CONFLICT' };
let serial = 0;
const fixture = () => createNewCase({ caseName: '合成归属' + ++serial });
const temp = () => fs.mkdtempSync(path.join(root, '位置-'));

after(async () => {
  await app.close();
  await closeAllCaseWatchers();
  closeDb();
  await removeTempDir(root);
});

test('M4-37、M5-27 只读选案，交换两案后即使没有预检快照也阻断；重绑要重选', async () => {
  const a = fixture(), b = fixture();
  const id = a.profile.caseId;
  const select = () => app.inject({ method: 'GET', url: '/api/cases/' + id + '/directory' });
  const before = fs.readdirSync(a.rootPath, { recursive: true });
  const first = await select();
  assert.equal(first.statusCode, 200);
  assert.deepEqual(Object.keys(first.json()).sort(), ['directoryToken', 'profile', 'rootPath']);
  assert.deepEqual(fs.readdirSync(a.rootPath, { recursive: true }), before);
  const expectedDirectory = first.json().directoryToken;
  const moved = a.rootPath + '-新位置';
  fs.renameSync(a.rootPath, moved);
  assert.equal((await select()).statusCode, 409);
  assert.equal(fs.existsSync(a.rootPath), false);
  fs.renameSync(b.rootPath, a.rootPath);
  assert.equal((await select()).statusCode, 409);
  assert.throws(() => verifyCaseDirectory(id), conflict);
  updateCaseRootPath(id, moved);
  updateCaseRootPath(b.profile.caseId, a.rootPath);
  assert.throws(() => verifyCaseDirectory(id, { expectedDirectory }), conflict);
  assert.throws(() => verifyCaseDirectory(id, { targetDir: path.dirname(legacyProfilePath(a.rootPath)) }), conflict);
  assert.equal(verifyCaseDirectory(id).rootReal, moved);
  assert.equal(verifyCaseDirectory(b.profile.caseId).rootReal, a.rootPath);
  assert.deepEqual(fs.readdirSync(a.rootPath, { recursive: true }), before);
});

test('无标识旧案不从当前路径自证，手动登记后重启仍可用，被替换后重扫不能刷新依据', () => {
  const rootPath = temp();
  const caseId = 'case_ab120000';
  saveCaseRow({ ...fixture().profile, caseId }, rootPath, true);
  const input = { rootPath, caseName: '合成旧案', businessCategory: 'civil' as const };
  const writes = () => getDb().prepare('SELECT total_changes() AS n').get();
  const before = writes();
  assert.throws(() => verifyCaseDirectory(caseId), /手动勾选登记/);
  assert.deepEqual(writes(), before);
  registerExistingCaseFolder(input, { watch: false });
  assert.throws(() => verifyCaseDirectory(caseId), conflict);
  registerExistingCaseFolder({ ...input, manualOverride: true }, { watch: false });
  const checked = verifyCaseDirectory(caseId);
  closeDb();
  assert.equal(verifyCaseDirectory(caseId).directoryToken, checked.directoryToken);
  assert.deepEqual(fs.readdirSync(rootPath), []);
  fs.renameSync(rootPath, rootPath + '-原');
  fs.mkdirSync(rootPath);
  registerExistingCaseFolder(input, { watch: false });
  assert.throws(() => verifyCaseDirectory(caseId), conflict);
  assert.deepEqual(fs.readdirSync(rootPath), []);
});

test('明确重定位到无标识目录可重选，旧快照失效；未更新绑定时按实体发现已搬走的异案祖先', async () => {
  const a = fixture(), b = fixture();
  const id = a.profile.caseId;
  const prior = verifyCaseDirectory(id);
  const dest = temp();
  await relocateCaseFolder(id, { newPath: dest, expectedKeyVersion: 1, acknowledgeManual: true });
  assert.throws(() => verifyCaseDirectory(id, { expectedDirectory: prior.directoryToken }), conflict);
  assert.equal(verifyCaseDirectory(id).rootReal, dest);
  assert.deepEqual(fs.readdirSync(dest), []);
  const moved = dest + '-已换址';
  fs.renameSync(dest, moved);
  const child = path.join(moved, '自选');
  fs.mkdirSync(child);
  assert.throws(() => verifyCaseDirectory(b.profile.caseId, { targetDir: child }), conflict);
  assert.throws(() => verifyCaseDirectory(id), conflict);
});

test('建目录前只核验现有祖先，建好后冻结实际保存目录，案外位置和替换亦逐次复核', () => {
  const { rootPath, profile: { caseId } } = fixture();
  const parent = path.join(rootPath, '父目录');
  const targetDir = path.join(parent, '子目录', '末级');
  fs.mkdirSync(parent);
  const prior = verifyCaseDirectory(caseId, { targetDir });
  assert.equal(prior.targetInsideCase, true);
  assert.equal(fs.existsSync(targetDir), false);
  fs.mkdirSync(targetDir, { recursive: true });
  const now = verifyCaseDirectory(caseId, { targetDir, expectedTarget: prior.targetToken });
  assert.notEqual(prior.targetToken, now.targetToken);
  fs.renameSync(targetDir, targetDir + '-移出');
  fs.mkdirSync(targetDir);
  assert.throws(() => verifyCaseDirectory(caseId, { targetDir, expectedTarget: now.targetToken }), conflict);
  fs.renameSync(parent, parent + '-移出');
  fs.mkdirSync(parent);
  assert.throws(() => verifyCaseDirectory(caseId, { targetDir, expectedTarget: prior.targetToken }), conflict);
  const external = temp();
  const selected = verifyCaseDirectory(caseId, { targetDir: external });
  assert.equal(selected.targetInsideCase, false);
  fs.renameSync(external, external + '-移出');
  assert.throws(() => verifyCaseDirectory(caseId, { targetDir: external }), conflict);
  fs.mkdirSync(external);
  assert.throws(() => verifyCaseDirectory(caseId, { targetDir: external, expectedTarget: selected.targetToken }), conflict);
});

test('本机绑定、磁盘标识、两份元数据和冲突副本分别核对，忽略无关噪音', () => {
  const b = fixture();
  for (const file of [caseIdentityMarkerPath, portableMetadataPath, legacyProfilePath]) {
    const a = fixture();
    fs.copyFileSync(file(b.rootPath), file(a.rootPath));
    assert.throws(() => verifyCaseDirectory(a.profile.caseId), conflict);
    assert.equal(fs.readFileSync(file(a.rootPath), 'utf8'), fs.readFileSync(file(b.rootPath), 'utf8'));
  }
  const a = fixture();
  fs.writeFileSync(path.join(a.rootPath, '._案件元数据.json.tmp'), '噪音');
  assert.equal(verifyCaseDirectory(a.profile.caseId).profile.caseId, a.profile.caseId);
  fs.writeFileSync(path.join(a.rootPath, '_案件标识（冲突副本）.md'), '保留');
  assert.throws(() => verifyCaseDirectory(a.profile.caseId), /冲突副本/);
  assert.equal(fs.readFileSync(path.join(a.rootPath, '_案件标识（冲突副本）.md'), 'utf8'), '保留');
  const c = fixture();
  getDb().prepare('UPDATE case_identity_bindings SET portable_id=? WHERE local_case_id=?').run('case_0000abcd', c.profile.caseId);
  assert.throws(() => verifyCaseDirectory(c.profile.caseId), conflict);
});

test('案内跳案外、案外跳异案、异案祖先指向案外及未登记异案均不可写；NFC 同址可复核', () => {
  const a = fixture(), b = fixture();
  const external = temp();
  const sub = '合成e\u0301';
  for (const dir of [external, b.rootPath]) fs.mkdirSync(path.join(dir, sub));
  const selected = verifyCaseDirectory(a.profile.caseId, { targetDir: path.join(external, sub) });
  const nfc = path.join(external, sub.normalize('NFC'));
  if (fs.existsSync(nfc)) verifyCaseDirectory(a.profile.caseId, { targetDir: nfc, expectedTarget: selected.targetToken });
  for (const [parent, target] of [[a.rootPath, external], [external, b.rootPath], [b.rootPath, external]]) {
    const link = path.join(parent, '链接');
    makeDirLink(target, link);
    assert.throws(() => verifyCaseDirectory(a.profile.caseId, { targetDir: path.join(link, sub) }), conflict);
  }
  fs.copyFileSync(caseIdentityMarkerPath(b.rootPath), caseIdentityMarkerPath(external));
  assert.throws(() => verifyCaseDirectory(a.profile.caseId, { targetDir: path.join(external, sub) }), conflict);
});

test('独立登记子案可用，父案不能写到子案；案外祖先只剩身份冲突副本也要拦截', () => {
  const parent = fixture();
  const child = createNewCase({ caseName: '独立子案', parentDir: parent.rootPath });
  const targetDir = path.join(child.rootPath, '工作底稿');
  assert.equal(verifyCaseDirectory(child.profile.caseId, { targetDir }).targetInsideCase, true);
  assert.throws(() => verifyCaseDirectory(parent.profile.caseId, { targetDir }), conflict);
  const external = temp();
  const selected = path.join(external, '自选');
  fs.mkdirSync(selected);
  fs.writeFileSync(path.join(external, '_案件元数据（冲突副本）.json'), '{}');
  assert.throws(() => verifyCaseDirectory(parent.profile.caseId, { targetDir: selected }), /冲突副本/);
  assert.deepEqual(fs.readdirSync(selected), []);
});

test('旧案明确指认后首次写档补上本机 ID，仍可沿用同目录预检快照', async () => {
  const caseId = 'case_ab120001';
  saveCaseRow({ ...fixture().profile, caseId }, temp(), true);
  const dest = temp();
  await relocateCaseFolder(caseId, { newPath: dest, expectedKeyVersion: 1, acknowledgeManual: true });
  const { directoryToken: expectedDirectory, profile } = verifyCaseDirectory(caseId);
  assert.deepEqual(fs.readdirSync(dest), []);
  const saved = await app.inject({
    method: 'PATCH', url: '/api/cases/' + caseId + '/profile',
    payload: { expectedDirectory, expectedProfile: { court: profile.court }, court: '合成新法院' }
  });
  assert.equal(saved.statusCode, 200);
  assert.equal(verifyCaseDirectory(caseId, { expectedDirectory }).profile.court, '合成新法院');
  assert.equal(fs.existsSync(caseIdentityMarkerPath(dest)), false);
});

test('M5-38 旧案首写和补摘要遇到登记失败，撤回建链，原条件可重试且无多余链接', async () => {
  const { getCaseRow, listDocuments } = await import('../db.js');
  for (const first of [true, false]) {
    const base = createNewCase({ caseName: '合成补档' + ++serial, court: '原院' });
    const id = first ? 'case_ab120002' : base.profile.caseId;
    const dest = first ? temp() : base.rootPath;
    const summary = path.join(dest, '_案件摘要.md');
    if (first) {
      saveCaseRow({ ...base.profile, caseId: id }, temp(), true);
      await relocateCaseFolder(id, { newPath: dest, expectedKeyVersion: 1, acknowledgeManual: true });
    } else {
      fs.renameSync(summary, path.join(temp(), '原摘要'));
    }
    const { directoryToken: expectedDirectory } = verifyCaseDirectory(id);
    const patch = () => app.inject({
      method: 'PATCH', url: '/api/cases/' + id + '/profile',
      payload: { expectedDirectory, expectedProfile: { court: '原院' }, court: '补档新院' }
    });
    const db = getDb();
    const snapshot = () => ({
      db: db.prepare('SELECT * FROM cases WHERE id=?').get(id),
      read: getCaseRow(id)?.profile.court,
      docs: listDocuments(id),
      files: fs.readdirSync(dest, { recursive: true, encoding: 'utf8' }).sort().map(p => {
        const file = path.join(dest, p);
        const st = fs.statSync(file);
        return st.isFile() ? [p, st.ino, st.nlink, fs.readFileSync(file, 'utf8')] : [p];
      })
    });
    const before = snapshot();
    db.exec(`CREATE TEMP TRIGGER reject_first BEFORE UPDATE OF profile_json ON cases
      BEGIN SELECT RAISE(ABORT, '合成补档登记拒绝'); END`);
    try {
      const failed = await patch();
      assert.equal(failed.statusCode, 500, failed.body);
      assert.match(failed.body, /合成补档登记拒绝/);
      assert.deepEqual(snapshot(), before);
    } finally {
      db.exec('DROP TRIGGER reject_first');
    }
    const succeeded = await patch();
    assert.equal(succeeded.statusCode, 200, succeeded.body);
    const saved = snapshot();
    assert.equal(saved.db?.court, '补档新院');
    assert.equal(saved.read, '补档新院');
    assert.deepEqual(saved.docs, before.docs);
    assert.equal(saved.files.length, before.files.length + (first ? 2 : 1));
    for (const file of [portableMetadataPath(dest), ...(first ? [] : [legacyProfilePath(dest)])]) {
      assert.equal(fs.statSync(file).nlink, 1);
      assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).court, '补档新院');
    }
    assert.equal(fs.statSync(summary).nlink, 1);
    assert.match(fs.readFileSync(summary, 'utf8'), /办案机关: 补档新院/);
    assert.equal((await patch()).statusCode, 200);
    assert.deepEqual(snapshot(), saved);
  }
});
