import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AiDirDecision, DirSnapshot } from '../localCaseScanner.js';

const testRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-fulldisk-'));
const storageRoot = path.join(testRoot, 'storage');
fs.mkdirSync(storageRoot, { recursive: true });
process.env.CASE_STORAGE_ROOT = storageRoot;

const { scanLocalCasesWithAi, FULL_DISK_LABEL, isClosedCaseName } = await import('../localCaseScanner.js');

after(() => {
  fs.rmSync(testRoot, { recursive: true, force: true });
});

const seenRelPaths: string[] = [];

const fakeClassifier = async ({ snapshots }: { snapshots: DirSnapshot[] }): Promise<AiDirDecision[]> => {
  return snapshots.map((snap) => {
    seenRelPaths.push(snap.relPath);
    if (/纠纷|顾问/.test(snap.name)) {
      return {
        relPath: snap.relPath,
        decision: 'case',
        category: snap.name.includes('顾问') ? 'retainer' : 'civil',
        caseName: snap.name,
        confidence: 0.9,
        reason: '测试判定'
      };
    }
    return { relPath: snap.relPath, decision: 'expand' };
  });
};

test('全盘模式：穿透隐藏同步目录与软链、跳过系统目录、防软链循环', async () => {
  const home = path.join(testRoot, 'home');
  const nutstore = path.join(testRoot, 'nutstore-real');
  const vol2 = path.join(testRoot, 'volume-ext');

  // 用户主目录：隐藏同步目录 .symlinks -> 软链 坚果云 -> 真实案件库
  fs.mkdirSync(path.join(home, '.symlinks'), { recursive: true });
  fs.mkdirSync(path.join(nutstore, '某集团客户/2026年诉丙公司借款合同纠纷'), { recursive: true });
  fs.writeFileSync(
    path.join(nutstore, '某集团客户', '2026年诉丙公司借款合同纠纷', '起诉状.txt'),
    'x'
  );
  fs.symlinkSync(nutstore, path.join(home, '.symlinks', '坚果云'));
  // 自环软链：不应导致死循环
  fs.symlinkSync(home, path.join(home, '.symlinks', 'loop'));

  // 系统目录：即使名字像案件也必须被硬跳过
  fs.mkdirSync(path.join(home, 'Library', '伪装案件'), { recursive: true });
  fs.writeFileSync(path.join(home, 'Library', '伪装案件', '材料.txt'), 'x');

  // 外挂磁盘：常年顾问客户
  fs.mkdirSync(path.join(vol2, '常法客户/2025年度常年法律顾问'), { recursive: true });
  fs.writeFileSync(path.join(vol2, '常法客户/2025年度常年法律顾问', '台账.txt'), 'x');

  seenRelPaths.length = 0;
  const summary = await scanLocalCasesWithAi({
    rootPath: '',
    fullDisk: true,
    fullDiskRoots: [home, vol2],
    classifierOverride: fakeClassifier
  });

  assert.equal(summary.rootPath, FULL_DISK_LABEL);
  const names = summary.cases.map((c) => c.caseName);
  assert.ok(names.includes('2026年诉丙公司借款合同纠纷'), `应找到软链背后的民事案件，实际：${names}`);
  assert.ok(names.includes('2025年度常年法律顾问'), `应找到外挂磁盘上的常顾项目，实际：${names}`);
  assert.ok(
    summary.cases.every((c) => !c.absPath.includes(`${path.sep}Library${path.sep}`)),
    'Library 下的伪装案件不得被扫出'
  );
  assert.ok(
    !seenRelPaths.includes('.symlinks'),
    `隐藏穿透目录自身不得上送 AI，实际收到：${seenRelPaths}`
  );
  assert.ok(seenRelPaths.includes('.symlinks/坚果云'), '软链目录本身应正常参与 AI 判定');
});

test('追加文件夹可与指定目录合并扫描，自动去重并忽略失效路径', async () => {
  const rootA = path.join(testRoot, 'multi-rootA');
  const rootB = path.join(testRoot, 'multi-rootB');
  fs.mkdirSync(path.join(rootA, '甲诉乙买卖合同纠纷'), { recursive: true });
  fs.mkdirSync(path.join(rootB, '丙常年法律顾问服务'), { recursive: true });

  const summary = await scanLocalCasesWithAi({
    rootPath: rootA,
    extraRoots: [rootB, rootB, path.join(testRoot, 'not-exists')],
    classifierOverride: fakeClassifier
  });

  const names = summary.cases.map((c) => c.caseName);
  assert.ok(names.includes('甲诉乙买卖合同纠纷'), '指定目录仍应扫描');
  assert.ok(names.includes('丙常年法律顾问服务'), '追加文件夹应一并扫描');
  assert.equal(names.filter((n) => n === '丙常年法律顾问服务').length, 1, '重复追加应去重');
});

test('目录名含结案自动归类：已结案/结案归档命中，未结案与待结案排除', async () => {
  assert.equal(isClosedCaseName('2024年结案归档/某买卖合同纠纷'), true);
  assert.equal(isClosedCaseName('某案（已结案）'), true);
  assert.equal(isClosedCaseName('C:\\案卷\\2025已结案\\某案'), true);
  assert.equal(isClosedCaseName('未结案/某借贷纠纷'), false);
  assert.equal(isClosedCaseName('C:\\案卷\\尚未结案\\某案'), false);
  assert.equal(isClosedCaseName('待结案案件'), false);
  assert.equal(isClosedCaseName('某劳动争议'), false);

  const root = path.join(testRoot, 'closed-scenario');
  fs.mkdirSync(path.join(root, '2023年已结案/甲诉乙货款纠纷'), { recursive: true });
  fs.mkdirSync(path.join(root, '在办/丙诉丁股权纠纷'), { recursive: true });
  const summary = await scanLocalCasesWithAi({
    rootPath: root,
    classifierOverride: fakeClassifier
  });
  const closed = summary.cases.filter((c) => c.closed).map((c) => c.caseName);
  const open = summary.cases.filter((c) => !c.closed).map((c) => c.caseName);
  assert.deepEqual(closed, ['甲诉乙货款纠纷']);
  assert.deepEqual(open, ['丙诉丁股权纠纷']);
});

test('直接扫描已结案根目录或其后代时，完整路径仍继承默认结案状态', async () => {
  const directRoot = path.join(testRoot, 'direct-closed', '乙诉丙合同纠纷（已结案）');
  fs.mkdirSync(directRoot, { recursive: true });
  const directSummary = await scanLocalCasesWithAi({ rootPath: directRoot, classifierOverride: fakeClassifier });
  assert.equal(directSummary.cases.length, 1);
  assert.equal(directSummary.cases[0].closed, true);

  const childRoot = path.join(testRoot, 'direct-closed-parent', '2025年已结案', '甲诉乙借款纠纷');
  fs.mkdirSync(childRoot, { recursive: true });
  const childSummary = await scanLocalCasesWithAi({ rootPath: childRoot, classifierOverride: fakeClassifier });
  assert.equal(childSummary.cases.length, 1);
  assert.equal(childSummary.cases[0].closed, true);

  const nestedRoot = path.join(testRoot, 'nested-closed-parent', '历史已结案', '分组');
  fs.mkdirSync(path.join(nestedRoot, '第二层', '丙诉丁租赁纠纷'), { recursive: true });
  const nestedSummary = await scanLocalCasesWithAi({ rootPath: nestedRoot, classifierOverride: fakeClassifier });
  const nestedCase = nestedSummary.cases.find((item) => item.caseName === '丙诉丁租赁纠纷');
  assert.equal(nestedCase?.closed, true);
});

test('普通目录扫描不受影响：隐藏目录与软链仍被跳过', async () => {
  const root = path.join(testRoot, 'normal-target');
  fs.mkdirSync(path.join(root, 'visible', '2026年诉丁公司租赁合同纠纷'), { recursive: true });
  fs.mkdirSync(path.join(root, '.hidden', '隐藏案件'), { recursive: true });
  fs.mkdirSync(path.join(root, 'linkcase'), { recursive: true });
  fs.symlinkSync(path.join(root, 'linkcase'), path.join(root, '软链案件'));

  seenRelPaths.length = 0;
  const summary = await scanLocalCasesWithAi({
    rootPath: root,
    classifierOverride: fakeClassifier
  });

  const names = summary.cases.map((c) => c.caseName);
  assert.ok(names.includes('2026年诉丁公司租赁合同纠纷'));
  assert.ok(!names.includes('隐藏案件'), '普通模式仍跳过隐藏目录');
  assert.ok(!names.includes('软链案件'), '普通模式仍跳过软链目录');
  assert.ok(seenRelPaths.every((p) => p !== '.hidden' && p !== '软链案件'));
});
