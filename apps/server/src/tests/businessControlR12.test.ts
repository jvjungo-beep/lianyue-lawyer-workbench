import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { removeTempDir } from './helpers/winCompat.js';

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-business-r12-')));
process.env.CASE_STORAGE_ROOT = root;

const { createNewCase, closeAllCaseWatchers, updateCaseProfile } = await import('../caseManager.js');
const { setCaseExcluded } = await import('../caseExclusion.js');
const { importBusinessControlDeadlines } = await import('../businessControlImport.js');
const { listDeadlines, createDeadline } = await import('../workflowService.js');
const { getDb, closeDb } = await import('../db.js');

after(async () => {
  await closeAllCaseWatchers();
  closeDb();
  await removeTempDir(root);
});

function writeSource(label: string, records: unknown[]): string {
  const file = path.join(root, `${label}.json`);
  fs.writeFileSync(file, JSON.stringify({ records }), 'utf-8');
  return file;
}

function record(casePath: string, id: number, overrides: Record<string, unknown> = {}) {
  return {
    id,
    caseno: overrides.caseno ?? '（2099）测民初600号',
    case_name: overrides.case_name ?? 'R12合成案件',
    event: '开庭',
    date: '2099-12-09',
    time: '10:30',
    place: '合成法院第一庭',
    status: 'pending',
    notes: 'R12合成来源',
    source: 'R12合成总控',
    case_id: `external-r12-${id}`,
    case_path: casePath,
    ...overrides
  };
}

const is409 = (error: Error & { statusCode?: number; code?: string }) => {
  assert.equal(error.statusCode, 409);
  return true;
};

function backupCount(): number {
  const dir = path.join(root, '_同步记录', 'backups');
  return fs.existsSync(dir) && fs.statSync(dir).isDirectory() ? fs.readdirSync(dir).length : 0;
}

test('R12 目录甲与唯一案号乙相悖时保持待选，不静默写入甲或乙；目录能消解重复案号时仍可用', async () => {
  const pathA = path.join(root, '甲案目录');
  const pathB = path.join(root, '乙案目录');
  fs.mkdirSync(pathA);
  fs.mkdirSync(pathB);
  const a = createNewCase({ caseName: '甲案', caseNumber: '（2099）测民初601号' });
  const b = createNewCase({ caseName: '乙案', caseNumber: '（2099）测民初602号' });
  // 目录为甲，但案号唯一指向乙：必须待选且两个候选都在。
  const conflictSource = writeSource('r12-conflict', [
    record(a.rootPath, 601, { caseno: '（2099）测民初602号' })
  ]);
  const conflict = await importBusinessControlDeadlines(conflictSource, false);
  assert.equal(conflict.items[0].action, 'skipped');
  assert.equal(conflict.items[0].needsCaseSelection, true);
  assert.equal(conflict.items[0].targetCaseId, undefined);
  assert.deepEqual(new Set(conflict.items[0].candidateCaseIds), new Set([a.profile.caseId, b.profile.caseId]));
  assert.match(conflict.items[0].reason, /目录与案号指向不同案件/);
  assert.equal(listDeadlines(a.profile.caseId).length, 0);
  assert.equal(listDeadlines(b.profile.caseId).length, 0);

  // 两个案件重复同案号，但目录唯一指向其中之一：仍按目录消解重复案号。
  const c = createNewCase({ caseName: '重复案号甲', caseNumber: '（2099）测民初603号' });
  createNewCase({ caseName: '重复案号乙', caseNumber: '（2099）测民初603号' });
  const duplicateSource = writeSource('r12-duplicate', [
    record(c.rootPath, 603, { caseno: '（2099）测民初603号' })
  ]);
  const preview = await importBusinessControlDeadlines(duplicateSource, false);
  assert.equal(preview.items[0].targetCaseId, c.profile.caseId);
  assert.equal(preview.items[0].action, 'created');
});

test('R12 人工指定甲后甲不可用：不自动改选乙，待人工重选且零写入', async () => {
  const pathA = path.join(root, '人工甲目录');
  const pathB = path.join(root, '人工乙目录');
  fs.mkdirSync(pathA);
  fs.mkdirSync(pathB);
  const a = createNewCase({ caseName: '人工甲', caseNumber: '（2099）测民初611号' });
  const b = createNewCase({ caseName: '人工乙', caseNumber: '（2099）测民初612号', parentDir: root });
  // 把源目录设为乙目录 + 案号指向乙，使“自动改选乙”本应发生；人工指定甲后甲失效时必须拒绝回退。
  const source = writeSource('r12-override-lost', [
    record(b.rootPath, 611, { caseno: '（2099）测民初612号' })
  ]);
  const first = await importBusinessControlDeadlines(source, {
    apply: false,
    caseOverrides: { 'json:external-r12-611:611': a.profile.caseId }
  });
  assert.equal(first.items[0].targetCaseId, a.profile.caseId);
  assert.equal(first.items[0].reason, '人工确认指定目标案件');

  // 模拟甲被移出/排除（登记仍保留在库中但不再可选）。
  setCaseExcluded(a.profile.caseId, true);
  const afterExcluded = await importBusinessControlDeadlines(source, {
    apply: false,
    caseOverrides: { 'json:external-r12-611:611': a.profile.caseId }
  });
  assert.equal(afterExcluded.items[0].action, 'skipped');
  assert.equal(afterExcluded.items[0].needsCaseSelection, true);
  assert.equal(afterExcluded.items[0].targetCaseId, undefined);
  assert.match(afterExcluded.items[0].reason, /不会自动改选/);

  // 再用旧指纹执行也必须整批 409，不落到乙。
  await assert.rejects(importBusinessControlDeadlines(source, {
    apply: true,
    caseOverrides: { 'json:external-r12-611:611': a.profile.caseId },
    previewFingerprint: first.previewFingerprint
  }), is409);
  assert.equal(listDeadlines(a.profile.caseId).length, 0);
  assert.equal(listDeadlines(b.profile.caseId).length, 0);
});

test('R12 预演后目标消失/改案号/改根路径/排除/改期均 409 整批零业务写，源与备份不被破坏', async () => {
  const caseA = createNewCase({ caseName: '失效甲', caseNumber: '（2099）测民初621号' });
  const caseB = createNewCase({ caseName: '失效乙', caseNumber: '（2099）测民初622号' });
  const sourceA = writeSource('r12-stale-a', [record(caseA.rootPath, 621, { caseno: '（2099）测民初621号' })]);
  const sourceB = writeSource('r12-stale-b', [record(caseB.rootPath, 622, { caseno: '（2099）测民初622号' })]);
  const sourceDigest = fs.readFileSync(sourceA);

  // 1) 改根路径
  const p1 = await importBusinessControlDeadlines(sourceA, false);
  const movedRoot = path.join(root, '改根路径目标');
  fs.mkdirSync(movedRoot, { recursive: true });
  getDb().prepare('UPDATE cases SET root_path=? WHERE id=?').run(movedRoot, caseA.profile.caseId);
  await assert.rejects(importBusinessControlDeadlines(sourceA, {
    apply: true, previewFingerprint: p1.previewFingerprint
  }), is409);
  assert.equal(listDeadlines(caseA.profile.caseId).length, 0);

  // 2) 改案号
  const p2 = await importBusinessControlDeadlines(sourceA, false);
  updateCaseProfile(caseA.profile.caseId, { caseNumber: '（2099）测民初699号' });
  await assert.rejects(importBusinessControlDeadlines(sourceA, {
    apply: true, previewFingerprint: p2.previewFingerprint
  }), is409);
  assert.equal(listDeadlines(caseA.profile.caseId).length, 0);

  // 3) 改期（本地核准字段变化）
  const p3 = await importBusinessControlDeadlines(sourceA, false);
  const existing = createDeadline({
    caseId: caseA.profile.caseId,
    eventType: '开庭',
    title: '律师核准庭期',
    eventDate: '2099-12-10',
    eventTime: '15:00'
  });
  await assert.rejects(importBusinessControlDeadlines(sourceA, {
    apply: true, previewFingerprint: p3.previewFingerprint
  }), is409);
  assert.equal(listDeadlines(caseA.profile.caseId).length, 1);
  assert.equal(listDeadlines(caseA.profile.caseId)[0].id, existing.id);

  // 4) 排除目标
  const p4 = await importBusinessControlDeadlines(sourceB, false);
  setCaseExcluded(caseB.profile.caseId, true);
  await assert.rejects(importBusinessControlDeadlines(sourceB, {
    apply: true, previewFingerprint: p4.previewFingerprint
  }), is409);
  assert.equal(listDeadlines(caseB.profile.caseId).length, 0);

  // 5) 改源文件
  setCaseExcluded(caseB.profile.caseId, false);
  const p5 = await importBusinessControlDeadlines(sourceB, false);
  fs.writeFileSync(sourceB, JSON.stringify({ records: [record(caseB.rootPath, 622, { caseno: '（2099）测民初622号', notes: '改源后内容' })] }));
  await assert.rejects(importBusinessControlDeadlines(sourceB, {
    apply: true, previewFingerprint: p5.previewFingerprint
  }), is409);
  assert.equal(listDeadlines(caseB.profile.caseId).length, 0);
  assert.deepEqual(fs.readFileSync(sourceA), sourceDigest, '总控源文件不得被改写');
});

test('R12 备份失败零业务写；稳定输入按原号只新增一次并保留人工核定值', async () => {
  const target = createNewCase({ caseName: '备份失败与幂等案件', caseNumber: '（2099）测民初631号' });
  const source = writeSource('r12-backup', [
    record(target.rootPath, 631, { caseno: '（2099）测民初631号' })
  ]);
  const preview = await importBusinessControlDeadlines(source, false);
  assert.equal(preview.items[0].action, 'created');
  assert.ok(preview.items[0].sourceCasePath);
  assert.equal(preview.items[0].nextValues?.eventDate, '2099-12-09');

  // 阻断备份目录：同名位置被普通文件占用，VACUUM INTO 前 mkdirSync 失败。
  const backupDir = path.join(root, '_同步记录', 'backups');
  const parked = path.join(root, '_同步记录', 'backups-parked-r12');
  let parkedMoved = false;
  if (fs.existsSync(backupDir)) {
    fs.renameSync(backupDir, parked);
    parkedMoved = true;
  } else {
    fs.mkdirSync(path.dirname(backupDir), { recursive: true });
  }
  fs.writeFileSync(backupDir, 'synthetic backup blocker', 'utf-8');
  try {
    await assert.rejects(importBusinessControlDeadlines(source, {
      apply: true, previewFingerprint: preview.previewFingerprint
    }), /backups|EISDIR|ENOTDIR|EEXIST|备份/i);
    assert.equal(listDeadlines(target.profile.caseId).length, 0, '备份失败不得写节点');
  } finally {
    fs.rmSync(backupDir, { force: true });
    if (parkedMoved) fs.renameSync(parked, backupDir);
  }

  // 正常应用后，同号重放（重新预演或直接重放）只保留一条。
  const fresh = await importBusinessControlDeadlines(source, false);
  const applied = await importBusinessControlDeadlines(source, {
    apply: true, previewFingerprint: fresh.previewFingerprint
  });
  assert.equal(applied.createdCount, 1);
  const after = await importBusinessControlDeadlines(source, true);
  assert.equal(after.items[0].action, 'existing');
  assert.equal(listDeadlines(target.profile.caseId).length, 1);

  // 人工核定值稳定保留：律师改期后再次预演显示待保留，应用后不覆盖本地值。
  const created = listDeadlines(target.profile.caseId)[0];
  getDb().prepare('UPDATE deadlines SET event_time=?, locally_edited=1 WHERE id=?').run('16:00', created.id);
  const locked = await importBusinessControlDeadlines(source, false);
  assert.equal(locked.items[0].action, 'existing');
  assert.match(locked.items[0].reason, /本地修改|删除/);
  await importBusinessControlDeadlines(source, {
    apply: true, previewFingerprint: locked.previewFingerprint
  });
  assert.equal(listDeadlines(target.profile.caseId)[0].eventTime, '16:00');
  assert.equal(listDeadlines(target.profile.caseId).length, 1);
});
