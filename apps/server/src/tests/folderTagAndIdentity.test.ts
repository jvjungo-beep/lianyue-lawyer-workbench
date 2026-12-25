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
  scanCasesByFolderTag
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
