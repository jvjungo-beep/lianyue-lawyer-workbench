import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  parseCaseFolderTags,
  prependCaseFolderTag,
  replaceCaseFolderTag,
  stripCaseFolderTags
} from '@litigation/shared';

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-folder-tag-'));
process.env.CASE_STORAGE_ROOT = path.join(tempRoot, 'storage');
fs.mkdirSync(process.env.CASE_STORAGE_ROOT, { recursive: true });

const { closeDb, getCaseRow, getDb } = await import('../db.js');
const { closeAllCaseWatchers, createNewCase, registerExistingCaseFolder } = await import('../caseManager.js');
const { dismissCase, restoreDismissal } = await import('../caseDismissalService.js');
const {
  ensureCaseIdentityMarker,
  findCaseIdentityConflictCopies,
  readCaseIdentityMarker,
  rotateCaseIdentityMarkerKey
} = await import('../caseIdentityMarker.js');
const {
  changeCaseCategory,
  clearCaseFolderTag,
  previewFolderRenameForCase,
  resolveDuplicateCaseIdentity,
  resolveIdentityConflictCopy,
  scanCasesByFolderTag,
  upsertCaseIdentityCache
} = await import('../modules/caseManagement/folderTagService.js');

after(async () => {
  await closeAllCaseWatchers();
  closeDb();
  fs.rmSync(tempRoot, { recursive: true, force: true });
});

test('五类规范标记解析：任意位置命中，排除非全角括号与普通词，多标记判冲突（T1/T2/T3）', () => {
  assert.equal(parseCaseFolderTags('【民事】张三诉李四').primaryCategory, 'civil');
  assert.equal(parseCaseFolderTags('2026【刑事】王某').primaryCategory, 'criminal');
  assert.equal(parseCaseFolderTags('某公司常法【法顾】').primaryCategory, 'retainer');
  assert.equal(parseCaseFolderTags('尽调【专项】').primaryCategory, 'non_litigation');
  assert.equal(parseCaseFolderTags('【破产】YY公司').primaryCategory, 'bankruptcy');

  // NFD 形式（macOS 文件名）必须一致命中
  assert.equal(parseCaseFolderTags('【民事】张三'.normalize('NFD')).primaryCategory, 'civil');

  // 噪音/普通词语不命中
  assert.equal(parseCaseFolderTags('民事起诉状').status, 'none');
  assert.equal(parseCaseFolderTags('[民事]参考资料').status, 'none');
  assert.equal(parseCaseFolderTags('破产法笔记').status, 'none');
  assert.equal(parseCaseFolderTags('【 民事 】资料').status, 'none');

  // 同标记重复合并为 matched；不同标记并存为 conflict
  assert.equal(parseCaseFolderTags('【民事】张三【民事】').status, 'matched');
  const conflict = parseCaseFolderTags('【民事】【刑事】某案');
  assert.equal(conflict.status, 'conflict');
  assert.deepEqual(conflict.tags, ['【民事】', '【刑事】']);
});

test('剥离与替换标记：清理残留分隔符、拦截空名（T6/T7/T9）', () => {
  assert.equal(stripCaseFolderTags('【民事】张三诉李四').nextName, '张三诉李四');
  assert.equal(stripCaseFolderTags('【民事】 张三诉李四').nextName, '张三诉李四');
  assert.equal(stripCaseFolderTags('【民事】-张三诉李四').nextName, '张三诉李四');
  assert.equal(stripCaseFolderTags('张三诉李四_【民事】').nextName, '张三诉李四');
  assert.equal(stripCaseFolderTags('2026 【民事】 张三诉李四').nextName, '2026 张三诉李四');
  assert.equal(stripCaseFolderTags('【民事】【刑事】张三诉李四').nextName, '张三诉李四');

  const empty = stripCaseFolderTags('【民事】');
  assert.equal(empty.ok, false);
  assert.equal(empty.reason, 'EMPTY_AFTER_STRIP');

  assert.equal(replaceCaseFolderTag('【民事】张三诉李四', 'criminal').nextName, '【刑事】张三诉李四');
  assert.equal(replaceCaseFolderTag('【民事】【法顾】张三诉李四', 'bankruptcy').nextName, '【破产】张三诉李四');
  assert.equal(replaceCaseFolderTag('老案卷无标记', 'retainer').nextName, '【法顾】老案卷无标记');

  assert.equal(prependCaseFolderTag('张三诉李四', 'civil').name, '【民事】张三诉李四');
  assert.equal(prependCaseFolderTag('【民事】张三诉李四', 'civil').name, '【民事】张三诉李四');
  assert.deepEqual(prependCaseFolderTag('【刑事】张三诉李四', 'civil').tagConflict, ['【刑事】']);
});

test('新建案件自动带标记与 _案件标识.md；移出自动消除标记并保留原件（T6）', async () => {
  const created = createNewCase({ caseName: '标签联动测试案', businessCategory: 'bankruptcy' });
  assert.ok(path.basename(created.rootPath).startsWith('【破产】'));
  const marker = readCaseIdentityMarker(created.rootPath);
  assert.equal(marker.state, 'ok');
  if (marker.state === 'ok') {
    assert.equal(marker.marker.portableCaseId, created.profile.caseId);
    assert.ok(marker.marker.caseShareKey.length >= 43);
    assert.equal(marker.marker.keyVersion, 1);
  }
  fs.writeFileSync(path.join(created.rootPath, '证据.txt'), '重要原件', 'utf-8');

  const preview = previewFolderRenameForCase(created.profile.caseId, 'dismiss_strip');
  assert.equal(preview.canRename, true);
  assert.ok(!preview.newBasename.includes('【破产】'));

  const dismissed = await dismissCase(created.profile.caseId);
  assert.equal(dismissed.folderRename?.renamed, true);
  assert.equal(fs.existsSync(created.rootPath), false);
  assert.equal(fs.existsSync(dismissed.rootPath), true);
  assert.equal(fs.readFileSync(path.join(dismissed.rootPath, '证据.txt'), 'utf-8'), '重要原件');
  assert.equal(fs.existsSync(path.join(dismissed.rootPath, '_并非案件项目.md')), true);

  // journal 记录为 committed
  const journal = getDb().prepare('SELECT state FROM folder_rename_journal WHERE case_id = ? ORDER BY created_at DESC LIMIT 1')
    .get(created.profile.caseId) as { state: string } | undefined;
  assert.equal(journal?.state, 'committed');

  // 恢复时可选补回类型标记
  const dismissalRow = getDb().prepare('SELECT id FROM case_dismissals WHERE root_path = ?').get(dismissed.rootPath) as { id: string };
  const restored = restoreDismissal(dismissalRow.id, { addFolderTag: true });
  assert.ok(path.basename(restored.rootPath).startsWith('【破产】'));
});

test('改分类同步替换文件夹标记并保持 portableCaseId 与 caseShareKey 不变；拦截合同审查归专项（T4/T9）', async () => {
  const created = createNewCase({ caseName: '改分类测试案', businessCategory: 'civil' });
  const beforeMarker = readCaseIdentityMarker(created.rootPath);
  assert.equal(beforeMarker.state, 'ok');

  const changed = await changeCaseCategory(created.profile.caseId, 'criminal');
  assert.equal(changed.businessCategory, 'criminal');
  assert.ok(path.basename(changed.rootPath).startsWith('【刑事】'));
  assert.equal(path.basename(changed.rootPath).includes('【民事】'), false);
  const afterMarker = readCaseIdentityMarker(changed.rootPath);
  assert.equal(afterMarker.state, 'ok');
  if (beforeMarker.state === 'ok' && afterMarker.state === 'ok') {
    assert.equal(afterMarker.marker.portableCaseId, beforeMarker.marker.portableCaseId);
    assert.equal(afterMarker.marker.caseShareKey, beforeMarker.marker.caseShareKey);
  }

  // 合同审查改归专项必须被拦下
  const contractCase = createNewCase({ caseName: '某公司采购合同审查', businessCategory: 'retainer' });
  await assert.rejects(
    () => changeCaseCategory(contractCase.profile.caseId, 'non_litigation'),
    /常年顾问/
  );
  assert.equal(getCaseRow(contractCase.profile.caseId)?.profile.businessCategory, 'retainer');
});

test('重名冲突拦截与顶层同步根降级保护（T7/T8）', async () => {
  const parent = path.join(tempRoot, 'conflict-parent');
  fs.mkdirSync(parent, { recursive: true });
  const created = createNewCase({ caseName: '重名测试', businessCategory: 'civil', parentDir: parent });
  const stripped = stripCaseFolderTags(path.basename(created.rootPath)).nextName!;
  fs.mkdirSync(path.join(parent, stripped));

  const preview = previewFolderRenameForCase(created.profile.caseId, 'clear_tag');
  assert.equal(preview.canRename, false);
  assert.equal(preview.conflict, true);
  await assert.rejects(() => clearCaseFolderTag(created.profile.caseId), /同名文件夹/);

  // 顶层同步根模拟：禁止物理改名，但移出可降级为只写内部排除标记
  const topRoot = path.join(tempRoot, '【民事】顶层同步根案件');
  fs.mkdirSync(topRoot, { recursive: true });
  const reg = registerExistingCaseFolder({ rootPath: topRoot, caseName: '顶层同步根案件', businessCategory: 'civil' }, { ensureIdentityMarker: true });
  const syncPreview = previewFolderRenameForCase(reg.profile.caseId, 'dismiss_strip', { syncRoots: [topRoot] });
  assert.equal(syncPreview.isSyncRoot, true);
  assert.equal(syncPreview.canRename, false);

  const dismissed = await dismissCase(reg.profile.caseId, 'manual', { syncRoots: [topRoot] });
  assert.equal(dismissed.folderRename?.renamed, false);
  assert.equal(dismissed.folderRename?.downgradedToMarkerOnly, true);
  assert.equal(fs.existsSync(topRoot), true, '顶层同步根绝不能被重命名');
  assert.equal(fs.existsSync(path.join(topRoot, '_并非案件项目.md')), true);
});

test('快速标记扫描：覆盖 5 类、嵌套子案、多标记、合同规则冲突、复制撞 ID 与冲突副本（T1/T3/T4/T5/T11/T12）', () => {
  const scanRoot = path.join(tempRoot, 'tag-scan-root');
  fs.mkdirSync(path.join(scanRoot, '【民事】甲案'), { recursive: true });
  fs.mkdirSync(path.join(scanRoot, '【刑事】乙案'), { recursive: true });
  fs.mkdirSync(path.join(scanRoot, '【法顾】丙公司', '【民事】子诉讼'), { recursive: true });
  fs.mkdirSync(path.join(scanRoot, '【专项】丁公司合同审查'), { recursive: true });
  fs.mkdirSync(path.join(scanRoot, '【破产】戊公司'), { recursive: true });
  fs.mkdirSync(path.join(scanRoot, '【民事】【刑事】冲突案'), { recursive: true });
  fs.mkdirSync(path.join(scanRoot, '民事普通参考资料'), { recursive: true });

  // 复制撞 ID
  const dupA = path.join(scanRoot, '【民事】原案A');
  const dupB = path.join(scanRoot, '【民事】复制案B');
  fs.mkdirSync(dupA, { recursive: true });
  fs.mkdirSync(dupB, { recursive: true });
  const ensured = ensureCaseIdentityMarker(dupA, { portableCaseId: 'case_12345678', initialCategory: 'civil' });
  fs.copyFileSync(ensured.filePath, path.join(dupB, '_案件标识.md'));

  // 冲突副本（放在正常案卷文件夹内，文件名含坚果云冲突副本标记）
  const conflictDir = path.join(scanRoot, '【民事】标识同步冲突案');
  fs.mkdirSync(conflictDir, { recursive: true });
  const cMarker = ensureCaseIdentityMarker(conflictDir, { portableCaseId: 'case_abcdef12', initialCategory: 'civil' });
  const copyName = '_案件标识 (张三的冲突副本 2026-12-24).md';
  fs.copyFileSync(cMarker.filePath, path.join(conflictDir, copyName));
  assert.deepEqual(findCaseIdentityConflictCopies(conflictDir), [copyName]);

  const result = scanCasesByFolderTag({ roots: [scanRoot] });
  const byName = new Map(result.items.map((item) => [item.folderName, item]));

  assert.equal(byName.get('【民事】甲案')?.group, 'matched');
  assert.equal(byName.get('【刑事】乙案')?.group, 'matched');
  assert.equal(byName.get('【法顾】丙公司')?.group, 'matched');
  assert.equal(byName.get('【子诉讼】'), undefined);
  assert.equal(byName.get('【民事】子诉讼')?.group, 'nested_tagged_case');
  assert.equal(byName.get('【专项】丁公司合同审查')?.group, 'category_rule_conflict');
  assert.equal(byName.get('【破产】戊公司')?.group, 'matched');
  assert.equal(byName.get('【民事】【刑事】冲突案')?.group, 'tag_conflict');
  assert.equal(byName.has('民事普通参考资料'), false);
  assert.equal(byName.get('【民事】原案A')?.group, 'duplicate_identity');
  assert.equal(byName.get('【民事】复制案B')?.group, 'duplicate_identity');
  assert.equal(byName.get('【民事】标识同步冲突案')?.group, 'identity_conflict_copy');

  // 解决重复 ID：给 dupB 重新生成独立 ID
  const resolvedDup = resolveDuplicateCaseIdentity({
    targetPath: dupB,
    resolution: 'reissue_new',
    confirmed: true
  });
  assert.notEqual(resolvedDup.portableCaseId, 'case_12345678');
  const dupBMarker = readCaseIdentityMarker(dupB);
  assert.equal(dupBMarker.state, 'ok');
  if (dupBMarker.state === 'ok') {
    assert.equal(dupBMarker.marker.portableCaseId, resolvedDup.portableCaseId);
    assert.notEqual(dupBMarker.marker.caseShareKey, ensured.marker.caseShareKey);
  }

  // 解决冲突副本：归档为 .bak（不删除！）
  const regConflict = registerExistingCaseFolder({ rootPath: conflictDir, caseName: '冲突副本案', businessCategory: 'civil' });
  const resolvedCopy = resolveIdentityConflictCopy(regConflict.profile.caseId, {
    keepFileName: '_案件标识.md',
    confirmed: true
  });
  assert.equal(resolvedCopy.archivedCopies.length, 1);
  assert.equal(fs.existsSync(path.join(conflictDir, resolvedCopy.archivedCopies[0])), true);
  assert.equal(findCaseIdentityConflictCopies(conflictDir).length, 0);

  // 轮换协作码：保持 portableCaseId 不变、keyVersion 递增
  const rotated = rotateCaseIdentityMarkerKey(dupA, 1);
  assert.equal(rotated.previousKeyVersion, 1);
  assert.equal(rotated.marker.keyVersion, 2);
  assert.equal(rotated.marker.portableCaseId, 'case_12345678');
  assert.notEqual(rotated.marker.caseShareKey, ensured.marker.caseShareKey);
});

test('重复案件重绑（relocate_existing）拒绝异案/不一致身份并零写，兼容同案与无标识旧案', async () => {
  const db = getDb();
  const { directoryIdentity } = await import('../caseDirectoryGuard.js');
  const a = createNewCase({ caseName: '重绑身份甲案', businessCategory: 'civil' });
  const b = createNewCase({ caseName: '重绑身份乙案', businessCategory: 'civil' });
  const aId = a.profile.caseId;
  const binding = db.prepare('SELECT portable_id FROM case_identity_bindings WHERE local_case_id=?')
    .get(aId) as { portable_id: string };
  assert.ok(binding?.portable_id);
  upsertCaseIdentityCache(aId, { portableCaseId: binding.portable_id, keyVersion: 1, syncState: 'ok' });

  const snapshotA = () => ({
    rootPath: getCaseRow(aId)?.rootPath,
    binding: db.prepare('SELECT portable_id, updated_at FROM case_identity_bindings WHERE local_case_id=?').get(aId),
    registration: db.prepare('SELECT directory_id FROM case_directory_registration WHERE case_id=?').get(aId),
    cache: db.prepare(
      'SELECT portable_case_id, key_version, sync_state, detail_json, updated_at FROM case_folder_identity_cache WHERE local_case_id=?'
    ).get(aId)
  });
  const snapshotFiles = (dir: string) =>
    fs.readdirSync(dir).sort().map((name) => [name, fs.readFileSync(path.join(dir, name))] as const);
  const assertRejectedZeroWrite = (
    target: string,
    expectedCode: string
  ): { statusCode?: number; code?: string; message?: string } => {
    const before = snapshotA();
    const filesBefore = snapshotFiles(target);
    let caught: { statusCode?: number; code?: string; message?: string } | undefined;
    assert.throws(
      () => resolveDuplicateCaseIdentity({ caseId: aId, targetPath: target, resolution: 'relocate_existing', confirmed: true }),
      (error: { statusCode?: number; code?: string; message?: string }) => {
        caught = error;
        return error.statusCode === 409 && error.code === expectedCode;
      }
    );
    assert.deepEqual(snapshotA(), before, '拒绝后原 root/绑定/登记/缓存必须保持不变');
    const filesAfter = snapshotFiles(target);
    assert.deepEqual(filesAfter.map(([name]) => name), filesBefore.map(([name]) => name));
    for (const [name, bytes] of filesBefore) {
      assert.deepEqual(fs.readFileSync(path.join(target, name)), bytes, `目标文件 ${name} 不得改写`);
    }
    return caught!;
  };

  const aAway = a.rootPath + '-旧位置';
  fs.renameSync(a.rootPath, aAway);

  // 反例 1：目标目录有效标识属于另一本机案件乙。
  const targetForeign = path.join(tempRoot, 'relocate-foreign-target');
  fs.mkdirSync(targetForeign);
  fs.copyFileSync(path.join(b.rootPath, '_案件标识.md'), path.join(targetForeign, '_案件标识.md'));
  if (fs.existsSync(path.join(b.rootPath, '_案件元数据.json'))) {
    fs.copyFileSync(path.join(b.rootPath, '_案件元数据.json'), path.join(targetForeign, '_案件元数据.json'));
  }
  const foreignError = assertRejectedZeroWrite(targetForeign, 'IDENTITY_MISMATCH');
  assert.match(foreignError.message || '', /属于另一案件/);

  // 反例 2：目标标识为未绑定的另一 identity，与原案件绑定不一致。
  const targetUnbound = path.join(tempRoot, 'relocate-unbound-target');
  fs.mkdirSync(targetUnbound);
  const unboundId = 'case_0badf00d';
  assert.equal(db.prepare('SELECT 1 FROM case_identity_bindings WHERE portable_id=?').get(unboundId), undefined);
  ensureCaseIdentityMarker(targetUnbound, { portableCaseId: unboundId, initialCategory: 'civil' });
  const unboundError = assertRejectedZeroWrite(targetUnbound, 'IDENTITY_MISMATCH');
  assert.match(unboundError.message || '', /与原案件.*不一致/);

  // 正例 1：同案标识允许重定位，登记与缓存同步到新目录，目标文件原样不变。
  const targetSame = path.join(tempRoot, 'relocate-same-target');
  fs.mkdirSync(targetSame);
  fs.copyFileSync(path.join(aAway, '_案件标识.md'), path.join(targetSame, '_案件标识.md'));
  if (fs.existsSync(path.join(aAway, '_案件元数据.json'))) {
    fs.copyFileSync(path.join(aAway, '_案件元数据.json'), path.join(targetSame, '_案件元数据.json'));
  }
  const sameFilesBefore = snapshotFiles(targetSame);
  const sameResult = resolveDuplicateCaseIdentity({
    caseId: aId,
    targetPath: targetSame,
    resolution: 'relocate_existing',
    confirmed: true
  });
  assert.equal(sameResult.ok, true);
  assert.equal(sameResult.resolution, 'relocate_existing');
  assert.equal(sameResult.portableCaseId, binding.portable_id);
  assert.equal(sameResult.rootPath, path.resolve(targetSame));
  assert.equal(getCaseRow(aId)?.rootPath, path.resolve(targetSame));
  assert.equal(
    (db.prepare('SELECT directory_id FROM case_directory_registration WHERE case_id=?').get(aId) as { directory_id: string }).directory_id,
    directoryIdentity(path.resolve(targetSame))
  );
  const sameCache = db.prepare(
    'SELECT portable_case_id, key_version, sync_state FROM case_folder_identity_cache WHERE local_case_id=?'
  ).get(aId) as { portable_case_id: string; key_version: number; sync_state: string };
  assert.deepEqual({ ...sameCache }, { portable_case_id: binding.portable_id, key_version: 1, sync_state: 'ok' });
  assert.deepEqual(fs.readdirSync(targetSame).sort(), sameFilesBefore.map(([name]) => name));
  for (const [name, bytes] of sameFilesBefore) {
    assert.deepEqual(fs.readFileSync(path.join(targetSame, name)), bytes, '同案重定位不得改写目标元数据');
  }

  // 正例 2：无 _案件标识.md 的旧案卷沿用本机绑定完成重定位，不额外写标识。
  const c = createNewCase({ caseName: '重绑旧案丙', businessCategory: 'civil' });
  const cId = c.profile.caseId;
  const cBinding = db.prepare('SELECT portable_id FROM case_identity_bindings WHERE local_case_id=?')
    .get(cId) as { portable_id: string };
  const cAway = c.rootPath + '-旧位置';
  fs.renameSync(c.rootPath, cAway);
  const targetLegacy = path.join(tempRoot, 'relocate-legacy-target');
  fs.mkdirSync(targetLegacy);
  if (fs.existsSync(path.join(cAway, '_案件元数据.json'))) {
    fs.copyFileSync(path.join(cAway, '_案件元数据.json'), path.join(targetLegacy, '_案件元数据.json'));
  }
  const legacyFilesBefore = snapshotFiles(targetLegacy);
  const legacyResult = resolveDuplicateCaseIdentity({
    caseId: cId,
    targetPath: targetLegacy,
    resolution: 'relocate_existing',
    confirmed: true
  });
  assert.equal(legacyResult.ok, true);
  assert.equal(legacyResult.portableCaseId, cBinding.portable_id);
  assert.equal(getCaseRow(cId)?.rootPath, path.resolve(targetLegacy));
  assert.equal(
    (db.prepare('SELECT directory_id FROM case_directory_registration WHERE case_id=?').get(cId) as { directory_id: string }).directory_id,
    directoryIdentity(path.resolve(targetLegacy))
  );
  assert.equal(readCaseIdentityMarker(targetLegacy).state, 'missing');
  assert.deepEqual(fs.readdirSync(targetLegacy).sort(), legacyFilesBefore.map(([name]) => name));
  for (const [name, bytes] of legacyFilesBefore) {
    assert.deepEqual(fs.readFileSync(path.join(targetLegacy, name)), bytes, '旧案重定位不得改写目标元数据');
  }
  const legacyCache = db.prepare(
    'SELECT portable_case_id, key_version, sync_state FROM case_folder_identity_cache WHERE local_case_id=?'
  ).get(cId) as { portable_case_id: string; key_version: number; sync_state: string };
  assert.deepEqual({ ...legacyCache }, { portable_case_id: cBinding.portable_id, key_version: 1, sync_state: 'ok' });
});
