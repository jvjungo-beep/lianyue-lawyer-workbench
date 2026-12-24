import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { removeTempDir } from './helpers/winCompat.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-dismiss-'));
process.env.CASE_STORAGE_ROOT = root;

const { createNewCase, closeAllCaseWatchers, registerExistingCaseFolder } = await import('../caseManager.js');
const { getCaseRow, listCases, listCaseDismissals, upsertDocument } = await import('../db.js');
const { dismissCase, restoreDismissal, removeDismissal } = await import('../caseDismissalService.js');
const { scanLocalCasesWithAi } = await import('../localCaseScanner.js');

after(async () => {
  await closeAllCaseWatchers();
  await removeTempDir(root);
});

function seedCaseWithDocument(caseName: string) {
  const created = createNewCase({ caseName, ourParties: [{ name: '测试委托人', aliases: [] }] });
  const caseId = created.profile.caseId;
  const docDir = path.join(created.rootPath, '01_基础信息与代理手续');
  fs.mkdirSync(docDir, { recursive: true });
  const fileAbs = path.join(docDir, '起诉状.txt');
  fs.writeFileSync(fileAbs, '起诉状正文', 'utf-8');
  const stat = fs.statSync(fileAbs);
  upsertDocument({
    id: `doc_${caseId.slice(-4)}`,
    caseId,
    folderPath: '01_基础信息与代理手续',
    fileName: '起诉状.txt',
    originalFileName: '起诉状.txt',
    relPath: '01_基础信息与代理手续/起诉状.txt',
    ext: '.txt',
    mimeType: 'text/plain',
    sizeBytes: stat.size,
    sha256: 'x'.repeat(64),
    pageCount: 1,
    parseStatus: 'ready',
    parseMethod: 'plain_text',
    isArchived: true,
    needsReview: false,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  });
  return { caseId, rootPath: created.rootPath };
}

function snapshotDirectoryBytes(rootPath: string): Record<string, string> {
  const snapshot: Record<string, string> = {};
  const walk = (directory: string) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const absolute = path.join(directory, entry.name);
      const relative = path.relative(rootPath, absolute);
      if (entry.isDirectory()) {
        snapshot[relative] = '<directory>';
        walk(absolute);
      } else if (entry.isFile()) {
        snapshot[relative] = fs.readFileSync(absolute).toString('base64');
      }
    }
  };
  walk(rootPath);
  return snapshot;
}

test('移出平台：只删登记与材料索引，材料原件不变并写入跨机排除标记', async () => {
  const { caseId, rootPath } = seedCaseWithDocument('误扫参考资料目录');
  const beforeFileContent = fs.readFileSync(path.join(rootPath, '01_基础信息与代理手续', '起诉状.txt'), 'utf-8');

  const result = await dismissCase(caseId);
  assert.equal(result.ok, true);
  assert.equal(result.documentCount, 1);
  assert.equal(result.physicalFilesUntouched, true);

  // 平台登记已删除
  assert.equal(getCaseRow(caseId), null);
  assert.equal(listCases().some((c) => c.id === caseId), false);

  // 新建案件自带【民事】标记；移出后自动消除文件夹名标记，材料原件不变并写入跨机排除标记
  assert.equal(path.basename(rootPath).startsWith('【民事】'), true);
  assert.equal(result.folderRename?.renamed, true);
  assert.equal(path.basename(result.rootPath).includes('【民事】'), false);
  const finalRoot = result.rootPath;
  assert.equal(fs.readFileSync(path.join(finalRoot, '01_基础信息与代理手续', '起诉状.txt'), 'utf-8'), beforeFileContent);
  assert.equal(fs.existsSync(path.join(finalRoot, '_并非案件项目.md')), true, '必须写入跨机排除标记');
  const portable = JSON.parse(fs.readFileSync(path.join(finalRoot, '_案件元数据.json'), 'utf-8')) as { excluded?: boolean };
  assert.equal(portable.excluded, true, '可移植元数据必须标记 excluded');

  // 进入排除清单
  const dismissals = listCaseDismissals();
  const record = dismissals.find((d) => d.rootPath === path.resolve(finalRoot));
  assert.ok(record, '应写入排除清单');
  assert.equal(record?.caseName, '误扫参考资料目录');
  assert.equal(record?.documentCount, 1);
});

test('重复移出幂等：排除清单不产生重复记录', async () => {
  const { caseId } = seedCaseWithDocument('重复移出测试案');
  const firstDismiss = await dismissCase(caseId);
  // 恢复登记会清除跨机标记；再次移出应复用同一条排除记录。
  const firstRecord = listCaseDismissals().find((d) => d.rootPath === path.resolve(firstDismiss.rootPath));
  assert.ok(firstRecord);
  restoreDismissal(firstRecord!.id);
  const row = listCases().find((c) => path.resolve(c.rootPath) === path.resolve(firstDismiss.rootPath));
  assert.ok(row);
  await dismissCase(row!.id);
  const records = listCaseDismissals().filter((d) => d.rootPath === path.resolve(firstDismiss.rootPath));
  assert.equal(records.length, 1, '同一路径只保留一条排除记录');
});

test('扫描跳过排除目录：既不送 AI、也不出现在结果，且不连带跳过其子目录', async () => {
  const parent = path.join(root, '扫描根目录');
  const dismissed = path.join(parent, '已被排除的参考文件夹');
  const normal = path.join(parent, '正常案件文件夹');
  fs.mkdirSync(dismissed, { recursive: true });
  fs.mkdirSync(normal, { recursive: true });
  fs.writeFileSync(path.join(dismissed, '参考材料.txt'), '参考', 'utf-8');
  fs.writeFileSync(path.join(normal, '起诉状.txt'), '起诉状', 'utf-8');

  // 先登记再移出，形成排除记录
  const created = createNewCase({ caseName: '将被排除的参考文件夹' });
  // createNewCase 会创建在自己的目录下；这里直接写排除记录以模拟已移出
  const { upsertCaseDismissal } = await import('../db.js');
  upsertCaseDismissal({
    rootPath: dismissed,
    caseName: '已被排除的参考文件夹',
    profileSnapshot: created.profile,
    documentCount: 0,
    source: 'manual'
  });

  const visited: string[] = [];
  const summary = await scanLocalCasesWithAi({
    rootPath: parent,
    modelLabelOverride: 'Qwen 测试模拟器',
    classifierOverride: async ({ snapshots }) =>
      snapshots.map((s) => {
        visited.push(s.relPath);
        if (s.relPath === '.') return { relPath: s.relPath, decision: 'expand' as const, reason: '容器' };
        return { relPath: s.relPath, decision: 'case' as const, category: 'civil' as const, caseName: s.name, confidence: 0.95, reason: '独立案件' };
      })
  });

  assert.equal(visited.some((p) => p.includes('已被排除的参考文件夹')), false, '排除目录不得送交 AI');
  assert.equal(summary.cases.some((c) => c.absPath.includes('已被排除的参考文件夹')), false, '排除目录不得出现在结果');
  assert.ok(summary.cases.some((c) => c.caseName === '正常案件文件夹'), '其他目录照常识别');
});

test('直接选中已排除目录时不识别，并给出明确提示', async () => {
  const dir = path.join(root, '单独选中的排除目录');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '材料.pdf'), 'x', 'utf-8');
  const { upsertCaseDismissal } = await import('../db.js');
  upsertCaseDismissal({ rootPath: dir, caseName: '排除目录', profileSnapshot: null, documentCount: 0 });

  const statuses: string[] = [];
  const summary = await scanLocalCasesWithAi({
    rootPath: dir,
    modelLabelOverride: 'Qwen 测试模拟器',
    onProgress: (ev) => { if (ev.type === 'status') statuses.push(ev.message); },
    classifierOverride: async ({ snapshots }) =>
      snapshots.map((s) => ({ relPath: s.relPath, decision: 'case' as const, category: 'civil' as const, caseName: '不应出现', confidence: 0.9, reason: 'x' }))
  });
  assert.equal(summary.counts.total, 0);
  assert.ok(statuses.some((m) => m.includes('已排除目录')), '应提示该目录在排除清单中');
});

test('恢复登记：按快照回填案件资料并移除排除记录', async () => {
  const { caseId } = seedCaseWithDocument('恢复登记测试案');
  const dismissed = await dismissCase(caseId);
  const finalRoot = dismissed.rootPath;
  const record = listCaseDismissals().find((d) => d.rootPath === path.resolve(finalRoot));
  assert.ok(record);

  const restored = restoreDismissal(record!.id);
  assert.equal(restored.ok, true);
  assert.equal(restored.caseName, '恢复登记测试案');
  const row = getCaseRow(restored.caseId);
  assert.ok(row, '恢复后应重新出现在平台');
  assert.equal(row?.profile.caseName, '恢复登记测试案');
  assert.equal(listCaseDismissals().some((d) => d.id === record!.id), false, '恢复后应移除排除记录');
  assert.equal(fs.existsSync(path.join(finalRoot, '_并非案件项目.md')), false, '恢复后应移除跨机排除标记');
  const portable = JSON.parse(fs.readFileSync(path.join(finalRoot, '_案件元数据.json'), 'utf-8')) as { excluded?: boolean };
  assert.equal(Boolean(portable.excluded), false, '恢复后可移植元数据不得再标记 excluded');
});

test('手动勾选登记优先于历史排除标记：清除标记并重新登记', async () => {
  const { caseId } = seedCaseWithDocument('手动覆盖排除测试案');
  const dismissed = await dismissCase(caseId);
  const finalRoot = dismissed.rootPath;
  assert.equal(fs.existsSync(path.join(finalRoot, '_并非案件项目.md')), true);

  const registered = registerExistingCaseFolder({
    rootPath: finalRoot,
    caseName: '手动覆盖排除测试案',
    businessCategory: 'civil',
    manualOverride: true
  });
  assert.equal(registered.existed, false);
  assert.equal(registered.overrodeExclusion, true);
  assert.ok(getCaseRow(registered.profile.caseId));
  assert.equal(fs.existsSync(path.join(finalRoot, '_并非案件项目.md')), false, '手动登记必须清除排除标记');
  const portable = JSON.parse(fs.readFileSync(path.join(finalRoot, '_案件元数据.json'), 'utf-8')) as { excluded?: boolean };
  assert.equal(Boolean(portable.excluded), false);
  assert.equal(listCaseDismissals().some((item) => item.rootPath === path.resolve(finalRoot)), false);
});

test('解除排除（不登记）：仅删除排除记录', async () => {
  const dir = path.join(root, '仅解除排除目录');
  fs.mkdirSync(dir, { recursive: true });
  const { upsertCaseDismissal } = await import('../db.js');
  const record = upsertCaseDismissal({ rootPath: dir, caseName: '仅解除', profileSnapshot: null, documentCount: 0 });
  removeDismissal(record.id);
  assert.equal(listCaseDismissals().some((d) => d.id === record.id), false);
  assert.equal(listCases().some((c) => path.resolve(c.rootPath) === path.resolve(dir)), false, '解除排除不应登记案件');
});

test('疑似误扫审计：正确识别嵌套、不纳入看板、已结案三组且可重复归属', async () => {
  const { registerExistingCaseFolder } = await import('../caseManager.js');
  const { auditSuspectCases } = await import('../caseDismissalService.js');

  const groupRoot = path.join(root, 'audit-fixtures');
  const parentDir = path.join(groupRoot, '父案件');
  const childDir = path.join(parentDir, '参考文件夹');
  fs.mkdirSync(childDir, { recursive: true });
  const parent = registerExistingCaseFolder({ rootPath: parentDir, caseName: '审计父案件', businessCategory: 'civil' });
  const child = registerExistingCaseFolder({ rootPath: childDir, caseName: '审计子文件夹', businessCategory: 'civil' });

  const boardDir = path.join(groupRoot, '不纳入看板', '看板外案件');
  fs.mkdirSync(boardDir, { recursive: true });
  const board = registerExistingCaseFolder({ rootPath: boardDir, caseName: '看板外案件', businessCategory: 'civil' });

  const closedDir = path.join(groupRoot, '已结案', '结案案件');
  fs.mkdirSync(closedDir, { recursive: true });
  const closed = registerExistingCaseFolder({ rootPath: closedDir, caseName: '结案案件', businessCategory: 'civil' });

  const audit = auditSuspectCases();
  const childItem = audit.items.find((item) => item.caseId === child.profile.caseId);
  assert.ok(childItem, '嵌套子目录应出现在审计清单');
  assert.ok(childItem!.groups.includes('nested'));
  assert.equal(childItem!.nestedParentName, '审计父案件');

  const parentItem = audit.items.find((item) => item.caseId === parent.profile.caseId);
  assert.equal(parentItem, undefined, '父案件本身不应因嵌套被标记');

  const boardItem = audit.items.find((item) => item.caseId === board.profile.caseId);
  assert.ok(boardItem?.groups.includes('not_in_board'));

  const closedItem = audit.items.find((item) => item.caseId === closed.profile.caseId);
  assert.ok(closedItem?.groups.includes('closed'));

  assert.ok(audit.groups.nested >= 1);
  assert.ok(audit.groups.not_in_board >= 1);
  assert.ok(audit.groups.closed >= 1);
});

test('批量移出：删除登记与索引、跳过已不存在项、写入跨机排除标记、来源记为 bulk', async () => {
  const { bulkDismissCases } = await import('../caseDismissalService.js');
  const first = seedCaseWithDocument('批量移出甲');
  const second = seedCaseWithDocument('批量移出乙');
  const firstMaterial = path.join(first.rootPath, '01_基础信息与代理手续', '起诉状.txt');
  const firstBytes = fs.readFileSync(firstMaterial, 'utf-8');

  const result = await bulkDismissCases([first.caseId, first.caseId, second.caseId, 'case_missing', 'case_missing']);
  assert.equal(result.ok, true);
  assert.equal(result.dismissed.length, 2);
  assert.equal(result.skipped.length, 1);
  assert.equal(result.skipped[0].caseId, 'case_missing');
  assert.equal(result.physicalFilesUntouched, true);

  assert.equal(getCaseRow(first.caseId), null);
  assert.equal(getCaseRow(second.caseId), null);

  const finalPaths = result.dismissed.map((item) => path.resolve(item.rootPath));
  const dismissals = listCaseDismissals().filter((d) => finalPaths.includes(d.rootPath));
  assert.equal(dismissals.length, 2);
  assert.ok(dismissals.every((d) => d.source === 'bulk'));
  const firstFinal = result.dismissed.find((item) => item.caseId === first.caseId)!.rootPath;
  assert.equal(fs.readFileSync(path.join(firstFinal, '01_基础信息与代理手续', '起诉状.txt'), 'utf-8'), firstBytes, '材料原件不得改变');
  for (const finalRoot of finalPaths) {
    assert.equal(path.basename(finalRoot).includes('【'), false, '批量移出后应已消除类型标记');
    assert.equal(fs.existsSync(path.join(finalRoot, '_并非案件项目.md')), true);
    const portable = JSON.parse(fs.readFileSync(path.join(finalRoot, '_案件元数据.json'), 'utf-8')) as { excluded?: boolean };
    assert.equal(portable.excluded, true);
  }
});
