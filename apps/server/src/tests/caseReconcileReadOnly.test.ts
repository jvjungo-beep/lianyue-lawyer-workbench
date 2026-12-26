/**
 * 改进项 02：「核对同步」只检查，先找回原案目录。
 * 覆盖验收 02-A（两遍核对零改动并显示候选）、02-B（失联/无权限/占位/重复候选只降级不清理）、
 * 02-C（重定位保留原 ID 与旧材料链接，移出未二次确认零清理）。
 */
import test, { after, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Fastify from 'fastify';
import { removeTempDir } from './helpers/winCompat.js';

const sandbox = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'case-reconcile-')));
process.env.CASE_STORAGE_ROOT = path.join(sandbox, 'db');
const { runtimeConfig } = await import('../config.js');
const { closeDb, getCaseRow, getDb, listCases, saveCaseRow, upsertDocument } = await import('../db.js');
const { getPortableId } = await import('../caseIdentity.js');
const { writePortableCaseMetadata } = await import('../casePortableMetadata.js');
const {
  closeAllCaseWatchers,
  reconcileCaseFolders,
  registerExistingCaseFolder,
  relocateCaseFolder
} = await import('../caseManager.js');
const { previewCaseDismissalImpact } = await import('../caseDismissalService.js');
const { registerCasesAndDashboardRoutes } = await import('../routes/casesAndDashboard.js');
const { registerAllAgentExecutors } = await import('../agentApprovalExecutors.js');
registerAllAgentExecutors();
const app = Fastify();
registerCasesAndDashboardRoutes(app);

let sequence = 0;
let root = '';

beforeEach(() => {
  closeDb();
  root = path.join(sandbox, `fixture-${++sequence}`);
  runtimeConfig.caseStorageRoot = path.join(root, 'private-db');
  fs.mkdirSync(path.join(root, 'cases'), { recursive: true });
});

after(async () => {
  await app.close();
  await closeAllCaseWatchers();
  closeDb();
  await removeTempDir(sandbox);
});

function seedUnbound(caseId: string, name: string, rootPath: string) {
  fs.mkdirSync(rootPath, { recursive: true });
  saveCaseRow(
    {
      caseId,
      caseName: name,
      caseNumber: '',
      court: '',
      causeOfAction: '',
      stage: '一审',
      ourPosition: 'plaintiff',
      ourParties: [],
      opponentParties: [],
      thirdParties: [],
      templateKey: 'civil_first',
      autoArchiveThreshold: 0.85,
      updatedAt: new Date().toISOString()
    },
    rootPath,
    true
  );
}

function addDocument(caseId: string, id: string, sha = id) {
  const now = new Date().toISOString();
  upsertDocument({
    id,
    caseId,
    folderPath: '01_起诉材料',
    fileName: `${id}.pdf`,
    originalFileName: `${id}.pdf`,
    relPath: `01_起诉材料/${id}.pdf`,
    ext: '.pdf',
    mimeType: 'application/pdf',
    sizeBytes: 12,
    sha256: sha,
    pageCount: 1,
    parseStatus: 'ok',
    createdAt: now,
    updatedAt: now
  } as never);
}

function snapshotTree(dir: string): string[] {
  const out: string[] = [];
  const walk = (current: string) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(current, entry.name);
      out.push(path.relative(dir, full));
      if (entry.isDirectory()) walk(full);
    }
  };
  walk(dir);
  return out;
}

test('02-A 有标识与无标识旧案各改名一次，连续核对两遍零改动并显示候选', async () => {
  const parent = path.join(root, 'cases');
  const boundDir = path.join(parent, '有标识案');
  fs.mkdirSync(boundDir, { recursive: true });
  const bound = registerExistingCaseFolder({ rootPath: boundDir, caseName: '有标识案', businessCategory: 'civil' });
  const boundId = bound.profile.caseId;
  assert.ok(getPortableId(boundId), '登记后应有可移植标识');
  addDocument(boundId, 'doc-bound');

  const unboundDir = path.join(parent, '无标识旧案');
  seedUnbound('case_unbound_old', '无标识旧案', unboundDir);

  const before = {
    ids: listCases().map((item) => item.id).sort(),
    documents: (getDb().prepare('SELECT id, case_id FROM documents ORDER BY id').all() as Array<{ id: string; case_id: string }>),
    tree: snapshotTree(parent)
  };

  fs.renameSync(boundDir, path.join(parent, '有标识案-改名'));
  fs.renameSync(unboundDir, path.join(parent, '无标识旧案-改名'));

  const first = await reconcileCaseFolders();
  const second = await reconcileCaseFolders();
  for (const result of [first, second]) {
    assert.deepEqual(result.removed, []);
    const boundItem = result.items.find((item) => item.caseId === boundId);
    assert.equal(boundItem?.status, 'moved');
    assert.equal(boundItem?.candidates.length, 1);
    assert.match(boundItem!.candidates[0].path, /有标识案-改名/);
    const unboundItem = result.items.find((item) => item.caseId === 'case_unbound_old');
    assert.equal(unboundItem?.status, 'needs_manual_locate');
  }

  assert.deepEqual(listCases().map((item) => item.id).sort(), before.ids, '登记 ID 集合不变');
  assert.deepEqual(
    getDb().prepare('SELECT id, case_id FROM documents ORDER BY id').all(),
    before.documents,
    '文档引用不变'
  );
  // 核对不得改写目录：改名后除两处改名外没有新增或删除。
  const after = snapshotTree(parent);
  assert.deepEqual(
    after.filter((entry) => !entry.includes('改名')),
    before.tree.filter((entry) => !entry.includes('有标识案') && !entry.includes('无标识旧案'))
  );
  assert.equal(fs.existsSync(path.join(parent, '有标识案-改名')), true);
  assert.equal(fs.existsSync(path.join(parent, '无标识旧案-改名')), true);
});

test('02-B 上级失联、无权限、占位与候选标识重复只降级，不删除、不改名、不重建空案', async () => {
  const parent = path.join(root, 'cases');
  // 上级目录整体失联。
  const lostParent = path.join(root, 'lost-root');
  const lostDir = path.join(lostParent, '失联案');
  fs.mkdirSync(lostDir, { recursive: true });
  const lost = registerExistingCaseFolder({ rootPath: lostDir, caseName: '失联案', businessCategory: 'civil' });
  fs.rmSync(lostParent, { recursive: true, force: true });

  // 占位：登记路径存在但不是目录。
  const placeholder = path.join(parent, '占位案');
  fs.writeFileSync(placeholder, 'placeholder');
  seedUnbound('case_placeholder', '占位案', path.join(parent, '占位案-真目录'));
  const state = getDb();
  state.prepare('UPDATE cases SET root_path = ? WHERE id = ?').run(placeholder, 'case_placeholder');

  // 候选标识重复：两个目录带同一可移植标识。
  const dupDir = path.join(parent, '重复标识案');
  fs.mkdirSync(dupDir, { recursive: true });
  const dup = registerExistingCaseFolder({ rootPath: dupDir, caseName: '重复标识案', businessCategory: 'civil' });
  const dupId = dup.profile.caseId;
  const portableId = getPortableId(dupId)!;
  fs.rmSync(dupDir, { recursive: true, force: true });
  for (const name of ['重复候选一', '重复候选二']) {
    const dir = path.join(parent, name);
    fs.mkdirSync(dir, { recursive: true });
    writePortableCaseMetadata(dir, { ...dup.profile, caseId: portableId } as never);
  }

  // 无权限：让指定路径 stat 抛 EACCES。
  const deniedDir = path.join(parent, '无权限案');
  fs.mkdirSync(deniedDir, { recursive: true });
  seedUnbound('case_denied', '无权限案', deniedDir);
  const originalStat = fs.statSync;
  mock.method(fs, 'statSync', (target: fs.PathLike, ...args: unknown[]) => {
    if (path.resolve(String(target)) === path.resolve(deniedDir)) {
      throw Object.assign(new Error('denied'), { code: 'EACCES' });
    }
    return Reflect.apply(originalStat, fs, [target, ...args]);
  });

  const before = listCases().map((item) => item.id).sort();
  const result = await reconcileCaseFolders();
  mock.restoreAll();

  assert.deepEqual(result.removed, []);
  const statusOf = (id: string) => result.items.find((item) => item.caseId === id);
  assert.equal(statusOf(lost.profile.caseId)?.status, 'parent_unavailable');
  assert.equal(statusOf('case_placeholder')?.status, 'needs_manual_locate');
  assert.equal(statusOf('case_denied')?.status, 'no_permission');
  const duplicated = statusOf(dupId);
  assert.equal(duplicated?.status, 'multiple_candidates');
  assert.equal(duplicated?.candidates.length, 2);
  assert.ok(duplicated?.reason, '降级原因必须可见');
  assert.deepEqual(listCases().map((item) => item.id).sort(), before, '不得删除或错误归并');
  assert.equal(fs.existsSync(path.join(parent, '重复候选一')), true);
  assert.equal(fs.existsSync(path.join(parent, '重复候选二')), true);
});

test('02-C 重新定位保留原 ID 与旧材料链接；标识冲突与一址多案停止；移出未二次确认零清理', async () => {
  const parent = path.join(root, 'cases');
  const originalDir = path.join(parent, '原位置');
  fs.mkdirSync(originalDir, { recursive: true });
  const registered = registerExistingCaseFolder({ rootPath: originalDir, caseName: '重定位案', businessCategory: 'civil' });
  const caseId = registered.profile.caseId;
  const materialDir = path.join(originalDir, '01_起诉材料');
  fs.mkdirSync(materialDir, { recursive: true });
  const materialPath = path.join(materialDir, 'doc-relocate.pdf');
  const materialBytes = Buffer.from('%PDF-1.7\nrelocate-material\n%%EOF');
  fs.writeFileSync(materialPath, materialBytes);
  const materialSha = (await import('../caseManager.js')).computeSha256(materialBytes);
  addDocument(caseId, 'doc-relocate', materialSha);
  const newDir = path.join(parent, '新位置');
  fs.renameSync(originalDir, newDir);

  // 标识冲突：另一个目录带不同标识。
  const foreignDir = path.join(parent, '他人案');
  fs.mkdirSync(foreignDir, { recursive: true });
  registerExistingCaseFolder({ rootPath: foreignDir, caseName: '他人案', businessCategory: 'civil' });

  const mismatchDir = path.join(parent, '标识不符');
  fs.mkdirSync(mismatchDir, { recursive: true });
  writePortableCaseMetadata(mismatchDir, { ...registered.profile, caseId: 'case_abcdef012345' } as never);
  await assert.rejects(
    () => relocateCaseFolder(caseId, { newPath: mismatchDir, expectedKeyVersion: 1 }),
    (error: { code?: string }) => error.code === 'IDENTITY_MISMATCH'
  );

  // 一址多案：目标目录已是别的案件。
  await assert.rejects(
    () => relocateCaseFolder(caseId, { newPath: foreignDir, expectedKeyVersion: 1 }),
    (error: { code?: string }) => error.code === 'MULTIPLE_CASES_AT_PATH'
  );
  assert.equal(getCaseRow(caseId)?.rootPath, originalDir, '失败的预演不得改变登记');

  // 取消（不调用）无变化；确认后仍是原 ID，旧材料链接可用。
  const relocated = await relocateCaseFolder(caseId, { newPath: newDir, expectedKeyVersion: 1 });
  assert.equal(relocated.caseId, caseId);
  assert.equal(relocated.rootPath, fs.realpathSync(newDir));
  assert.equal(relocated.preserved.documents, 1);
  assert.equal(getCaseRow(caseId)?.rootPath, fs.realpathSync(newDir));
  const doc = getDb().prepare('SELECT id, case_id FROM documents WHERE id = ?').get('doc-relocate') as { id: string; case_id: string };
  assert.equal(doc.id, 'doc-relocate');
  assert.equal(doc.case_id, caseId);

  // 独立移出入口：未带影响清单摘要或未确认时零清理。
  const impact = previewCaseDismissalImpact(caseId);
  assert.equal(impact.counts.documents, 1);
  assert.ok(impact.effects.length >= 3);
  const headers = { 'x-litigation-workbench': '1', 'x-litigation-direct-user': '1' };
  const refused = await app.inject({ method: 'POST', url: `/api/cases/${caseId}/dismiss`, headers, payload: {} });
  assert.equal(refused.statusCode, 409);
  assert.equal(refused.json().code, 'DISMISS_CONFIRMATION_REQUIRED');
  const stale = await app.inject({
    method: 'POST',
    url: `/api/cases/${caseId}/dismiss`,
    headers,
    payload: { impactDigest: 'stale-digest', confirmed: true }
  });
  assert.equal(stale.statusCode, 409);
  assert.equal(stale.json().code, 'DISMISS_IMPACT_CHANGED');
  assert.ok(getCaseRow(caseId), '未完成二次确认不得清理登记');

  // 清单变化后旧摘要失效。
  addDocument(caseId, 'doc-relocate-2');
  assert.notEqual(previewCaseDismissalImpact(caseId).digest, impact.digest);
});


test('P0-03 登记目录被他人身份占用不得判为正常；缺失或过期映射版本拒绝重定位', async () => {
  const parent = path.join(root, 'cases');
  const caseDir = path.join(parent, '原甲案目录');
  fs.mkdirSync(caseDir, { recursive: true });
  const registered = registerExistingCaseFolder({ rootPath: caseDir, caseName: '原甲案', businessCategory: 'civil' });
  const caseId = registered.profile.caseId;
  const reconciled = await reconcileCaseFolders();
  assert.equal(reconciled.items.find((item) => item.caseId === caseId)?.status, 'ok');

  // 原甲案目录被另一身份目录占用（例如甲案目录移走、乙案恰好复用原路径）。
  const foreignDir = path.join(parent, '乙案目录');
  fs.mkdirSync(foreignDir, { recursive: true });
  writePortableCaseMetadata(foreignDir, { ...registered.profile, caseId: 'case_abcdef012345' } as never);
  fs.rmSync(caseDir, { recursive: true, force: true });
  fs.renameSync(foreignDir, caseDir);

  const after = await reconcileCaseFolders();
  const item = after.items.find((entry) => entry.caseId === caseId);
  assert.equal(item?.status, 'needs_manual_locate');
  assert.match(item?.reason || '', /身份|不一致|占用/);
  assert.equal(typeof item?.mappingVersion, 'number');

  const targetDir = path.join(parent, '合法新目录');
  fs.mkdirSync(targetDir, { recursive: true });
  writePortableCaseMetadata(targetDir, registered.profile as never);
  await assert.rejects(
    () => relocateCaseFolder(caseId, { newPath: targetDir } as never),
    (error: { statusCode?: number; code?: string }) => error.statusCode === 409 && error.code === 'MAPPING_VERSION_REQUIRED'
  );
  await assert.rejects(
    () => relocateCaseFolder(caseId, { newPath: targetDir, expectedKeyVersion: 99 }),
    (error: { statusCode?: number; code?: string }) => error.statusCode === 409 && error.code === 'MAPPING_VERSION_CHANGED'
  );
  const ok = await relocateCaseFolder(caseId, { newPath: targetDir, expectedKeyVersion: 1 });
  assert.equal(ok.rootPath, fs.realpathSync(targetDir));
});

test('P0-03 解除排除、移除排除记录与批量移出缺二次确认时零写入', async () => {
  const headers = { 'x-litigation-workbench': '1', 'x-litigation-direct-user': '1' };
  const restoreRefused = await app.inject({
    method: 'POST', url: '/api/case-dismissals/restore', headers, payload: { id: 'any', confirmed: false }
  });
  assert.equal(restoreRefused.statusCode, 409);
  assert.equal(restoreRefused.json().code, 'CONFIRMATION_REQUIRED');
  const removeRefused = await app.inject({
    method: 'POST', url: '/api/case-dismissals/remove', headers, payload: { id: 'any', confirmed: false }
  });
  assert.equal(removeRefused.statusCode, 409);
  assert.equal(removeRefused.json().code, 'CONFIRMATION_REQUIRED');
  const bulkRefused = await app.inject({
    method: 'POST', url: '/api/case-audit/bulk-dismiss', headers, payload: { caseIds: ['case_any'] }
  });
  assert.equal(bulkRefused.statusCode, 409);
  assert.equal(bulkRefused.json().code, 'DISMISS_CONFIRMATION_REQUIRED');
});

test('P0-02 重定位映射版本独立递增，旧窗口不能再覆盖新位置', async () => {
  const parent = path.join(root, 'cases-version');
  fs.mkdirSync(parent, { recursive: true });
  const originalDir = path.join(parent, '版本原位置');
  fs.mkdirSync(originalDir, { recursive: true });
  const registered = registerExistingCaseFolder({ rootPath: originalDir, caseName: '版本锁合成案', businessCategory: 'civil' });
  const caseId = registered.profile.caseId;
  const dirB = path.join(parent, '版本新位置B');
  const dirC = path.join(parent, '版本新位置C');
  fs.mkdirSync(dirB, { recursive: true });
  fs.mkdirSync(dirC, { recursive: true });
  writePortableCaseMetadata(dirB, registered.profile as never);
  writePortableCaseMetadata(dirC, registered.profile as never);

  const first = await relocateCaseFolder(caseId, { newPath: dirB, expectedKeyVersion: 1, expectedRootPath: originalDir });
  assert.equal(first.rootPath, fs.realpathSync(dirB));
  await assert.rejects(
    () => relocateCaseFolder(caseId, { newPath: dirC, expectedKeyVersion: 1, expectedRootPath: originalDir }),
    (error: { statusCode?: number; code?: string }) => error.statusCode === 409 && error.code === 'MAPPING_VERSION_CHANGED'
  );
  assert.equal(getCaseRow(caseId)?.rootPath, fs.realpathSync(dirB), '旧窗口不得覆盖新位置');
  const second = await relocateCaseFolder(caseId, { newPath: dirC, expectedKeyVersion: 2, expectedRootPath: dirB });
  assert.equal(second.rootPath, fs.realpathSync(dirC));
  const reconciled = await reconcileCaseFolders();
  assert.equal(reconciled.items.find((item) => item.caseId === caseId)?.mappingVersion, 3);
});
