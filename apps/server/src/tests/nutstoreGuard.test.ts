import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  assertSafeLocalSqliteRoot,
  atomicPublishImmutableFile,
  isIgnoredSyncNoiseFile,
  isInsideNutstoreSyncRoot,
  isNutstoreConflictFileName,
  normalizeSyncPathNFC,
  parseMarkdownFrontmatter,
  writeMarkdownFrontmatter
} from '../nutstoreGuard.js';
import { localPath } from '../modules/teamCollab/logFiles.js';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-nutstore-guard-'));
after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

test('共享文本本机路径识别覆盖中文紧邻与 ASCII 冒号，普通业务文本不误报', async () => {
  for (const unsafe of [
    '材料紧邻/Users/zhang/案件.pdf',
    '位置:/Volumes/external 4t/案件/证据.pdf',
    '目录~/Documents/案件.pdf',
    'Windows 路径 C:\\Users\\zhang\\案件.pdf',
    'UNC \\\\server\\share\\案件.pdf',
    'file:///Users/zhang/案件.pdf'
  ]) assert.equal(localPath.test(unsafe), true, unsafe);
  for (const safe of [
    '普通链接 https://example.com/path/to/resource',
    '相对路径 案件材料/证据/清单.pdf',
    './案件材料/清单.pdf',
    '（2026）京0105民初123号'
  ]) assert.equal(localPath.test(safe), false, safe);
  const guard = await import('../nutstoreGuard.js');
  assert.equal(guard.localPath, localPath, '日志与待办必须共用 nutstoreGuard 公共检测器');
});

test('通用 POSIX、正斜杠 UNC 与 ~user 均按本机路径拦截', () => {
  for (const unsafe of [
    '材料紧邻/tmp/案件.pdf',
    'PATH=/var/folders/abc/证据.pdf',
    '共享 //server/share/案件.pdf',
    '~zhang/Documents/案件.pdf',
    'C://Users/zhang/案件.pdf'
  ]) assert.equal(localPath.test(unsafe), true, unsafe);
});

test('非 file 合法 URI 先掩码，URI host 或路径中的路径样文本不误报', () => {
  for (const safe of [
    'https://example.com/~/docs',
    'profile://user/profile',
    'https://users/path',
    'HTTPS://example.com/Volumes/external/path',
    '普通 https://example.com/tmp/案件'
  ]) assert.equal(localPath.test(safe), false, safe);
  assert.equal(localPath.test('file:///Users/zhang/案件.pdf'), true);
  assert.equal(localPath.test('C://Users/zhang/案件.pdf'), true);
});

test('URI 在引号和 Markdown 括号终止后，紧邻绝对路径仍应检出', () => {
  for (const unsafe of [
    'https://example.com"/Users/zhang/案件.pdf',
    '[官网](https://example.com)/Users/zhang/案件.pdf'
  ]) assert.equal(localPath.test(unsafe), true, unsafe);
});

test('中文首段加 ASCII 子目录按相对路径处理，可判定系统根目录仍拦截', () => {
  for (const safe of [
    '案件材料/docs/清单.pdf',
    '案卷/scan/证据.pdf'
  ]) assert.equal(localPath.test(safe), false, safe);
  for (const unsafe of [
    '程序位于/Applications/MyApp.app/Contents/run',
    '系统文件/System/Library/Frameworks/run',
    '工具/bin/tools/run'
  ]) assert.equal(localPath.test(unsafe), true, unsafe);
});

test('可判定 POSIX 系统根目录均可中文紧邻识别，URI 掩码不得吞并后续中文路径', () => {
  for (const unsafe of [
    '程序位于/Applications/MyApp.app/Contents/run',
    '系统文件/System/Library/Frameworks/run',
    '工具/bin/tools/run',
    '链接https://example.com，另有/tmp/案件.pdf',
    '见https://example.com，原件位于/Users/zhang/案件.pdf'
  ]) assert.equal(localPath.test(unsafe), true, unsafe);
  assert.equal(localPath.test('相对目录 documents/files/a.pdf'), false);
});

test('坚果云路径检测同时支持注入同步根、Nutstore Files 段与 NFD/NFC 归一', () => {
  const rootNfc = path.join(tmpDir, '团队同步根', '业务总控').normalize('NFC');
  const childNfd = path.join(tmpDir, '团队同步根', '业务总控', '日志文件').normalize('NFD');
  const check = isInsideNutstoreSyncRoot(childNfd, { roots: [rootNfc] });
  assert.equal(check.inside, true);
  assert.equal(check.matchedRoot, normalizeSyncPathNFC(rootNfc));
  assert.throws(() => assertSafeLocalSqliteRoot(childNfd, { roots: [rootNfc] }), /坚果云同步目录/);

  const fallbackPath = path.join(tmpDir, 'Nutstore Files', '共享团队', '案件平台日志文件');
  assert.equal(isInsideNutstoreSyncRoot(fallbackPath, { roots: [] }).inside, true);

  const safeLocal = path.join(tmpDir, 'LitigationHarnessLocal');
  assert.equal(isInsideNutstoreSyncRoot(safeLocal, { roots: [rootNfc] }).inside, false);
  assert.doesNotThrow(() => assertSafeLocalSqliteRoot(safeLocal, { roots: [rootNfc] }));
});

test('同步噪音文件与坚果云冲突副本文件名识别准确', () => {
  assert.equal(isNutstoreConflictFileName('log_abc (居君 的冲突副本 2026-12-13).md'), true);
  assert.equal(isNutstoreConflictFileName('case-index (张瑜 conflicted copy 2026-12-13).json'), true);
  assert.equal(isNutstoreConflictFileName('2026-12-13_log_abc.md'), false);

  for (const noisy of [
    '.hidden',
    '~$委托合同.docx',
    '.DS_Store',
    'Thumbs.db',
    'log_1.md.tmp',
    'sync.partial',
    '2026-12-13_log_1 (居君 的冲突副本 2026-12-13).md'
  ]) {
    assert.equal(isIgnoredSyncNoiseFile(noisy), true, `${noisy} 应被忽略`);
  }
  assert.equal(isIgnoredSyncNoiseFile('2026-12-13_log_1.md'), false);
  assert.equal(isIgnoredSyncNoiseFile('todo_1234.json'), false);
});

test('不可变文件排他发布原子落盘且拒绝覆盖已有记录', () => {
  const target = path.join(tmpDir, 'member-a', 'logs', '2026-12-13_log_01.md');
  atomicPublishImmutableFile(target, 'first-version');
  assert.equal(fs.readFileSync(target, 'utf-8'), 'first-version');
  assert.throws(() => atomicPublishImmutableFile(target, 'second-version'), (err: unknown) => {
    return err instanceof Error && (err as { statusCode?: number }).statusCode === 409;
  });
  assert.equal(fs.readFileSync(target, 'utf-8'), 'first-version');
});

test('团队办案日志 YAML Frontmatter + Markdown 往返序列化无损', () => {
  const meta = {
    schemaVersion: 1,
    logId: 'log_001',
    logDate: '2026-12-13',
    authorName: '居君',
    portableCaseId: 'case_d18dd3be',
    status: 'logged'
  };
  const body = '明天准备给蓝冬卫案件立案。\n\n- 核对起诉状\n- 整理证据清单';
  const md = writeMarkdownFrontmatter(meta, body);
  const parsed = parseMarkdownFrontmatter(md);
  assert.deepEqual(parsed.frontmatter, meta);
  assert.equal(parsed.body, body);
});
