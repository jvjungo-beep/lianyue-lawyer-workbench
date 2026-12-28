import { syncFileCleanup } from '../syncFileCleanup.js';
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  assertSafeLocalSqliteRoot,
  atomicPublishImmutableFile,
  discardVerifiedSyncFile,
  isIgnoredSyncNoiseFile,
  isInsideNutstoreSyncRoot,
  isNutstoreConflictFileName,
  normalizeSyncPathNFC,
  parseMarkdownFrontmatter,
  syncFileIdentity,
  withVerifiedSyncDirectory,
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

test('N5 最后一次检查之后才换主，创建、发布和临时清理仍只能作用于原目录实体', (t) => {
  const { openSync, linkSync } = fs;
  const { unlinkSync } = syncFileCleanup;
  for (const phase of ['open', 'link', 'unlink', 'exception']) {
    const a = fs.mkdtempSync(path.join(tmpDir, '原-'));
    const b = fs.mkdtempSync(path.join(tmpDir, '另-'));
    const id = fs.statSync(a).ino;
    let temp = '', swapped = false;
    const swap = () => {
      // 乙案预置同名临时件。不能用它建立链接，也不能按甲案的名字删它。
      if (temp) fs.writeFileSync(path.join(b, path.basename(temp)), '乙案原稿');
      fs.renameSync(a, a + '-移走');
      fs.renameSync(b, a);
      swapped = true;
    };
    t.mock.method(fs, 'openSync', (...args: Parameters<typeof openSync>) => {
      if (args[1] === 'wx' && String(args[0]).endsWith('.tmp')) {
        if (phase === 'open') swap();
        temp = String(args[0]);
      }
      return openSync(...args);
    });
    t.mock.method(fs, 'linkSync', (from: fs.PathLike, to: fs.PathLike) => {
      if (phase === 'link') swap();
      if (phase === 'exception') throw new Error('合成硬链接失败');
      linkSync(from, to);
    });
    t.mock.method(syncFileCleanup, 'unlinkSync', (...args: Parameters<typeof unlinkSync>) => {
      if (!swapped && (phase === 'unlink' || phase === 'exception')) swap();
      unlinkSync(...args);
    });
    try {
      const check = () => { if (fs.statSync(a).ino !== id) throw new Error('已换主'); };
      assert.throws(() => atomicPublishImmutableFile(path.join(a, '甲.docx'), '甲案内容', check), /已换主/);
      assert.ok(swapped && temp);
      assert.deepEqual(fs.readdirSync(a), phase === 'open' ? [] : [path.basename(temp)]);
      if (phase !== 'open') assert.equal(fs.readFileSync(path.join(a, path.basename(temp)), 'utf8'), '乙案原稿');
    } finally {
      t.mock.restoreAll();
    }
  }
});

test('N5 稳定目录不可访问时拒绝带归属校验的写入，普通调用仍可用', (t) => {
  const dir = fs.mkdtempSync(path.join(tmpDir, '目录不可用-'));
  const dest = path.join(dir, '合成.docx');
  const { statSync } = fs;
  t.mock.method(fs, 'statSync', (...args: Parameters<typeof statSync>) => {
    if (/^\/(?:\.vol|proc\/self\/fd)\//.test(String(args[0]))) throw new Error('合成卷不支持实体寻址');
    return statSync(...args);
  });
  assert.throws(() => atomicPublishImmutableFile(dest, '有归属', () => {}), {
    code: 'IMMUTABLE_PUBLISH_UNCERTAIN', statusCode: 409
  });
  assert.deepEqual(fs.readdirSync(dir), []);
  atomicPublishImmutableFile(dest, '普通写入');
  assert.equal(fs.readFileSync(dest, 'utf8'), '普通写入');
});

test('N5 只撤回本批正式件，移动瞬间换主或补回时再次接手均不得删除或覆盖他件', t => {
  const data = Buffer.from('本批原文');
  const digest = createHash('sha256').update(data).digest('hex');
  const rename = fs.renameSync;
  for (const mode of ['normal', 'before', 'move', 'same-bytes', 'taken-again']) {
    const dir = fs.mkdtempSync(path.join(tmpDir, '清理-'));
    const file = path.join(dir, '原件.docx');
    const original = file + '.batch';
    fs.writeFileSync(file, data);
    const version = syncFileIdentity(fs.lstatSync(file, { bigint: true }));
    const replace = () => {
      rename(file, original);
      fs.writeFileSync(file, mode === 'same-bytes' ? data : Buffer.from('接手稿'), { flag: 'wx' });
      return fs.statSync(file).ino;
    };
    let other = mode === 'before' ? replace() : 0;
    let moved = 0;
    const hook = t.mock.method(fs, 'renameSync', (source: fs.PathLike, target: fs.PathLike) => {
      assert.equal(path.basename(String(source)), '原件.docx');
      assert.equal(fs.statSync(path.dirname(String(source))).ino, fs.statSync(dir).ino);
      moved++;
      if (mode !== 'normal') other = replace();
      rename(source, target);
      if (mode === 'taken-again') fs.writeFileSync(file, '第三稿', { flag: 'wx' });
    });
    const remove = () => withVerifiedSyncDirectory(dir, () => {}, stable =>
      discardVerifiedSyncFile(path.join(stable, '原件.docx'), version, digest));
    if (mode === 'normal') {
      remove();
      assert.deepEqual(fs.readdirSync(dir), []);
    } else {
      assert.throws(remove, { statusCode: 409, code: 'IMMUTABLE_PUBLISH_UNCERTAIN', message: /核对.*隔离件/ });
      assert.deepEqual(fs.readFileSync(original), data);
      if (mode === 'taken-again') {
        assert.equal(fs.readFileSync(file, 'utf8'), '第三稿');
        const kept = fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter(entry => entry.endsWith('.tmp'));
        assert.equal(kept.length, 1);
        assert.equal(fs.statSync(path.join(dir, kept[0])).ino, other);
        assert.equal(fs.readFileSync(path.join(dir, kept[0]), 'utf8'), '接手稿');
      } else assert.equal(fs.statSync(file).ino, other);
    }
    assert.equal(moved, mode === 'before' ? 0 : 1);
    hook.mock.restore();
  }
});

test('N5 发布凭据来自本批原件，普通调用仍无返回，建链即同字节换主不能取得凭据', t => {
  const dir = fs.mkdtempSync(path.join(tmpDir, '发布凭据-'));
  const ordinary = path.join(dir, '普通');
  assert.equal(atomicPublishImmutableFile(ordinary, '同文'), undefined);
  const file = path.join(dir, '本批');
  const receipt = atomicPublishImmutableFile(file, '同文', () => {});
  const original = fs.statSync(file, { bigint: true });
  assert.equal(syncFileIdentity(receipt), syncFileIdentity(original));
  assert.equal(receipt.ctimeNs, original.ctimeNs);
  const link = fs.linkSync;
  const dest = path.join(dir, '换主');
  let hit = 0;
  t.mock.method(fs, 'linkSync', (from: fs.PathLike, to: fs.PathLike) => {
    link(from, to);
    if (path.basename(String(to)) !== '换主') return;
    hit++;
    fs.renameSync(dest, dest + '.batch');
    link(ordinary, dest);
  });
  assert.throws(() => atomicPublishImmutableFile(dest, '同文', () => {}), { code: 'IMMUTABLE_PUBLISH_UNCERTAIN' });
  assert.equal(hit, 1);
  assert.equal(fs.statSync(dest).ino, fs.statSync(ordinary).ino);
  assert.notEqual(fs.statSync(dest + '.batch').ino, fs.statSync(dest).ino);
  assert.equal(fs.readFileSync(dest + '.batch', 'utf8'), '同文');
});

test('N5 单名撤回、明确保留备份和临时别名，拒绝错误链接且不积累正常副本', () => {
  const dir = fs.mkdtempSync(path.join(tmpDir, '备份-'));
  const bytes = Buffer.from('待核对');
  const name = '正式';
  const file = path.join(dir, name);
  for (let i = 0; i < 3; i++) {
    const receipt = atomicPublishImmutableFile(file, bytes, () => {});
    const version = syncFileIdentity(receipt);
    withVerifiedSyncDirectory(dir, () => {}, stable => {
      const target = path.join(stable, name);
      const backup = path.join(stable, '备份');
      fs.linkSync(target, backup);
      assert.throws(() => discardVerifiedSyncFile(target, version, bytes, target), { statusCode: 409 });
      assert.throws(() => discardVerifiedSyncFile(target, version, bytes, backup + '-缺'), { statusCode: 409 });
      discardVerifiedSyncFile(target, version, bytes, backup);
      assert.deepEqual(fs.readdirSync(dir), ['备份']);
      assert.equal(fs.lstatSync(backup, { bigint: true }).ino, receipt.ino);
      assert.deepEqual(fs.readFileSync(backup), bytes);
      discardVerifiedSyncFile(backup, version, bytes);
    });
    assert.deepEqual(fs.readdirSync(dir), []);
  }
});

test('N5 实际清理前旧句柄另存、保存关闭和同名接手均须保留，并提示核对', t => {
  const original = syncFileCleanup.unlinkSync;
  const data = Buffer.from('甲案原文');
  for (const when of ['open', 'closed', 'replace']) {
    const dir = fs.mkdtempSync(path.join(tmpDir, '保稿-'));
    const file = path.join(dir, '原件');
    fs.writeFileSync(file, data);
    const version = syncFileIdentity(fs.lstatSync(file, { bigint: true }));
    const external = path.join(dir, '外部稿');
    const later = Buffer.from('并发编辑');
    fs.writeFileSync(external, later);
    let fd = when === 'replace' ? undefined : fs.openSync(file, 'r+');
    let hits = 0;
    const hook = t.mock.method(syncFileCleanup, 'unlinkSync', (...args: Parameters<typeof original>) => {
      hits++;
      if (fd === undefined) {
        fs.renameSync(args[0], file + '.原件');
        fs.linkSync(external, args[0]);
      } else {
        fs.writeSync(fd, later, 0, later.length, 0);
        fs.fsyncSync(fd);
        if (when === 'closed') { fs.closeSync(fd); fd = undefined; }
      }
      original(...args);
    });
    try {
      assert.throws(() => withVerifiedSyncDirectory(dir, () => {}, stable =>
        discardVerifiedSyncFile(path.join(stable, '原件'), version, data)), {
        statusCode: 409, code: 'IMMUTABLE_PUBLISH_UNCERTAIN', message: /核对.*隔离件/
      });
      assert.equal(hits, 1);
      assert.deepEqual(fs.readFileSync(file), later);
      assert.deepEqual(fs.readFileSync(external), later);
      if (fd !== undefined && process.platform === 'darwin') assert.ok(fs.fstatSync(fd).nlink > 0);
      if (when === 'replace') {
        assert.deepEqual(fs.readFileSync(file + '.原件'), data);
        assert.equal(fs.statSync(external).ino, fs.statSync(file).ino);
      }
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
      hook.mock.restore();
    }
  }
});

test('N5 清理能力不可用在发布或移走原件前报错，普通两参可用', t => {
  const dir = fs.mkdtempSync(path.join(tmpDir, '依赖-'));
  const source = path.join(dir, '原件');
  const target = path.join(dir, '受保护');
  const bytes = Buffer.from('普通调用');
  const unavailable = Object.assign(new Error('原生保护不可用'), { statusCode: 503 });
  const prepare = t.mock.method(syncFileCleanup, 'prepare', () => { throw unavailable; });
  assert.equal(atomicPublishImmutableFile(source, bytes), undefined);
  const stat = fs.statSync(source, { bigint: true });
  assert.equal(prepare.mock.callCount(), 0);
  assert.throws(() => atomicPublishImmutableFile(target, bytes, () => {}), unavailable);
  assert.throws(() => withVerifiedSyncDirectory(dir, () => {}, stable =>
    discardVerifiedSyncFile(path.join(stable, '原件'), syncFileIdentity(stat), bytes)), unavailable);
  assert.equal(prepare.mock.callCount(), 2);
  assert.deepEqual(fs.readdirSync(dir), ['原件']);
  assert.equal(fs.statSync(source, { bigint: true }).ino, stat.ino);
  assert.deepEqual(fs.readFileSync(source), bytes);
  prepare.mock.restore();
  assert.equal(atomicPublishImmutableFile(target, bytes, () => {}).nlink, 1n);
});

test('N5 隔离名单链接接手件在实际清理入口保留，显式保留链接也不误认', t => {
  const original = syncFileCleanup.unlinkSync;
  for (const alias of [false, true]) {
    const dir = fs.mkdtempSync(path.join(tmpDir, '隔离接手-'));
    const file = path.join(dir, '本批');
    const incoming = path.join(dir, '独立稿');
    const data = Buffer.from('本批字节');
    fs.writeFileSync(file, data);
    if (alias) fs.linkSync(file, file + '.备份');
    const version = syncFileIdentity(fs.statSync(file, { bigint: true }));
    fs.writeFileSync(incoming, '另存稿');
    const next = fs.statSync(incoming, { bigint: true });
    const hook = t.mock.method(syncFileCleanup, 'unlinkSync', (...args: Parameters<typeof original>) => {
      assert.equal(args[1], !alias);
      fs.renameSync(args[0], file + '.原件');
      fs.renameSync(incoming, args[0]);
      assert.equal(fs.statSync(args[0]).nlink, 1);
      original(...args);
    });
    try {
      assert.throws(() => withVerifiedSyncDirectory(dir, () => {}, stable => {
        const entry = path.join(stable, '本批');
        discardVerifiedSyncFile(entry, version, data, alias ? entry + '.备份' : undefined);
      }), { code: 'IMMUTABLE_PUBLISH_UNCERTAIN', statusCode: 409 });
      assert.equal(hook.mock.callCount(), 1);
      assert.equal(fs.statSync(file, { bigint: true }).ino, next.ino);
      assert.equal(fs.readFileSync(file, 'utf8'), '另存稿');
      assert.deepEqual(fs.readFileSync(file + '.原件'), data);
      if (alias) assert.equal(syncFileIdentity(fs.statSync(file + '.备份', { bigint: true })), version);
    } finally {
      hook.mock.restore();
    }
  }
});

test('N5 本机最后一次实体核对后，系统拒绝另一进程换入单链接稿，保留其原位', {
  skip: process.platform !== 'darwin'
}, async t => {
  const { spawnSync } = await import('node:child_process');
  const original = syncFileCleanup.unlinkSync;
  for (const alias of [false, true]) {
    const dir = fs.mkdtempSync(path.join(tmpDir, '临界清理-'));
    const file = path.join(dir, '本批');
    const incoming = path.join(dir, '独立稿');
    const data = Buffer.from('本批内容');
    fs.writeFileSync(file, data);
    if (alias) fs.linkSync(file, file + '.备份');
    const version = syncFileIdentity(fs.statSync(file, { bigint: true }));
    fs.writeFileSync(incoming, '另存稿');
    const before = fs.statSync(incoming, { bigint: true });
    let result = '';
    const hook = t.mock.method(syncFileCleanup, 'unlinkSync', (...args: Parameters<typeof original>) => {
      const [claimed, single, same, verify] = args;
      assert.equal(single, !alias);
      original(claimed, single, () => {
        same();
        const child = spawnSync(process.execPath, ['-e', `
          try { require('node:fs').renameSync(process.argv[1], process.argv[2]); console.log('replaced'); }
          catch (error) { console.log(error.code); }
        `, incoming, claimed], { encoding: 'utf8' });
        assert.equal(child.status, 0);
        result = child.stdout.trim();
      }, verify);
    });
    try {
      withVerifiedSyncDirectory(dir, () => {}, stable => {
        const entry = path.join(stable, '本批');
        discardVerifiedSyncFile(entry, version, data, alias ? entry + '.备份' : undefined);
      });
      assert.equal(hook.mock.callCount(), 1);
      assert.equal(result, 'EACCES');
      assert.equal(fs.statSync(incoming, { bigint: true }).ino, before.ino);
      assert.equal(fs.readFileSync(incoming, 'utf8'), '另存稿');
      assert.deepEqual(fs.readdirSync(dir).sort(), alias ? ['本批.备份', '独立稿'] : ['独立稿']);
      if (alias) assert.equal(syncFileIdentity(fs.statSync(file + '.备份', { bigint: true })), version);
    } finally {
      hook.mock.restore();
    }
  }
});

test('N5 卷宣称支持但隔离规则未生效时，先拒绝受保护发布，保留普通调用与重试', {
  skip: process.platform !== 'darwin'
}, t => {
  const dir = fs.mkdtempSync(path.join(tmpDir, '预检-'));
  const target = path.join(dir, '正式件');
  const original = fs.accessSync;
  const probe = t.mock.method(fs, 'accessSync', (file: fs.PathLike, mode?: number) => {
    if (mode === fs.constants.W_OK && String(file).startsWith('/.vol/')) return;
    original(file, mode);
  });
  try {
    atomicPublishImmutableFile(path.join(dir, '普通'), '普通');
    assert.equal(probe.mock.callCount(), 0);
    assert.throws(() => atomicPublishImmutableFile(target, '本批', () => {}), {
      code: 'SYNC_CLEANUP_UNAVAILABLE', statusCode: 503, message: /访问控制.*重试/
    });
    assert.equal(probe.mock.callCount(), 1);
    assert.deepEqual(fs.readdirSync(dir), ['普通']);
  } finally {
    probe.mock.restore();
  }
  assert.equal(atomicPublishImmutableFile(target, '本批', () => {}).nlink, 1n);
  assert.equal(fs.readFileSync(target, 'utf8'), '本批');
});

test('N5 隔离目录在首次打开前被接手，不改变已有目录的权限或内容', {
  skip: process.platform !== 'darwin'
}, t => {
  const dir = fs.mkdtempSync(path.join(tmpDir, '首开-'));
  const other = fs.mkdtempSync(path.join(tmpDir, '原有目录-'));
  fs.writeFileSync(path.join(other, '原件'), '原稿');
  const prior = fs.statSync(other, { bigint: true });
  let moved = '';
  const open = fs.openSync;
  const hook = t.mock.method(fs, 'openSync', (...args: Parameters<typeof open>) => {
    const file = String(args[0]);
    if (!moved && path.basename(file).startsWith('.cleanup-')) {
      moved = path.join(dir, path.basename(file));
      fs.renameSync(file, path.join(dir, '原隔离目录'));
      fs.renameSync(other, file);
    }
    return open(...args);
  });
  try {
    assert.throws(() => atomicPublishImmutableFile(path.join(dir, '正式'), '本批', () => {}), {
      code: 'SYNC_CLEANUP_UNAVAILABLE', statusCode: 503
    });
    assert.ok(moved);
    assert.equal(fs.statSync(moved, { bigint: true }).ino, prior.ino);
    fs.accessSync(moved, fs.constants.W_OK);
    assert.deepEqual(fs.readdirSync(moved), ['原件']);
    assert.equal(fs.readFileSync(path.join(moved, '原件'), 'utf8'), '原稿');
    assert.equal(fs.existsSync(path.join(dir, '正式')), false);
  } finally {
    hook.mock.restore();
  }
});

test('合并后原子发布保留目录复核凭据与按案禁止重建父目录选项', () => {
  const base = fs.mkdtempSync(path.join(tmpDir, '合并选项-'));
  const missing = path.join(base, '不存在父目录', '文件');
  assert.throws(() => atomicPublishImmutableFile(missing, '内容', { createParents: false }), (err: unknown) => {
    return err instanceof Error && (err as { statusCode?: number }).statusCode === 503;
  });
  assert.equal(fs.existsSync(path.dirname(missing)), false, '缺父目录时不得重建目录');
  atomicPublishImmutableFile(missing, '内容', { createParents: true });
  assert.equal(fs.readFileSync(missing, 'utf8'), '内容');

  const ordinary = fs.mkdtempSync(path.join(tmpDir, '普通目录-'));
  const target = path.join(ordinary, '按案文件');
  assert.equal(atomicPublishImmutableFile(target, '按案', { createParents: false }), undefined);
  assert.equal(fs.readFileSync(target, 'utf8'), '按案');
  const checked = atomicPublishImmutableFile(path.join(ordinary, '受保护'), '受保护', () => {});
  assert.equal(checked.nlink, 1n);

  if (process.platform !== 'win32') {
    const linked = path.join(base, '链接父目录');
    fs.symlinkSync(ordinary, linked, 'dir');
    assert.throws(() => atomicPublishImmutableFile(path.join(linked, '拒绝'), '禁止', { createParents: false }), (err: unknown) => {
      return err instanceof Error && (err as { statusCode?: number }).statusCode === 409;
    });
    assert.equal(fs.existsSync(path.join(ordinary, '拒绝')), false);
  }
});
