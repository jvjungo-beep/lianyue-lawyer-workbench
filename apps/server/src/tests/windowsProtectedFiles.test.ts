import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after, type TestContext } from 'node:test';
import { atomicPublishImmutableFile, withVerifiedSyncDirectory } from '../nutstoreGuard.js';
import { windowsProtectedFiles } from '../windowsProtectedFiles.js';
import { removeTempDir } from './helpers/winCompat.js';

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'synthetic-win-')));
process.env.CASE_STORAGE_ROOT = path.join(root, 'local');
process.env.KINGLEX_DATA_ROOT = path.join(root, 'private');
const { createNewCase, updateCaseProfile, closeAllCaseWatchers } = await import('../caseManager.js');
const { verifyCaseDirectory } = await import('../caseDirectoryGuard.js');
const { getDb, closeDb } = await import('../db.js');
const { legacyProfilePath, portableMetadataPath } = await import('../casePortableMetadata.js');

after(async () => {
  await closeAllCaseWatchers();
  closeDb();
  await removeTempDir(root);
});

test('模拟 Windows 本地固定卷，逐层禁止共享写入与删除，嵌套旧档复用卷标识，异常释放句柄', () => {
  const volume = '\\\\?\\Volume{00000000-0000-0000-0000-111111111111}\\';
  for (const phase of ['ok', 'network', 'exfat', 'junction', 'busy', 'unreadable']) {
    const opened: string[] = [], closed: number[] = [];
    const api: NonNullable<Parameters<typeof windowsProtectedFiles.pin>[1]> = {
      volumeName: (drive, out) => {
        assert.equal(drive, 'C:\\');
        return (out as Buffer).write(volume, 'utf16le');
      },
      driveType: name => { assert.equal(name, volume); return phase === 'network' ? 4 : 3; },
      volumeInfo: (...args) => (args[6] as Buffer).write(phase === 'exfat' ? 'exFAT' : 'NTFS', 'utf16le'),
      open: (dir, ...options) => {
        assert.deepEqual(options, [0x81, 1, null, 3, 0x02200000, 0]);
        opened.push(String(dir));
        return phase === 'busy' && opened.length === 2 ? -1 : opened.length;
      },
      info: (handle, out) => {
        (out as Buffer).writeUInt32LE(phase === 'junction' && handle === 2 ? 0x410 : 0x10);
        return phase === 'unreadable' ? 0 : 1;
      },
      close: handle => closed.push(Number(handle)),
      replace: () => assert.fail('固定目录不应替换文件')
    };
    const pin = () => windowsProtectedFiles.pin('C:\\合成\\案卷\\目录', api);
    if (phase === 'ok') {
      const parent = pin();
      assert.deepEqual(opened, ['合成', '合成\\案卷', '合成\\案卷\\目录'].map(s => volume + s));
      const child = windowsProtectedFiles.pin(parent.stableDir + '\\旧档', api);
      assert.equal(child.stableDir, volume + '合成\\案卷\\目录\\旧档');
      assert.deepEqual(closed, []);
      child.close();
      parent.close();
      assert.deepEqual(closed, [7, 6, 5, 4, 3, 2, 1]);
    } else {
      assert.throws(pin);
      assert.deepEqual(closed, phase === 'junction' ? [2, 1] : ['busy', 'unreadable'].includes(phase) ? [1] : []);
    }
    assert.throws(() => windowsProtectedFiles.pin('\\\\server\\share\\案卷', api));
  }
});

// 仅在同步调用期间切换分支。实际系统调用用本机文件操作替代，不加载 Windows 库。
function simulate<T>(run: () => T) {
  const desc = Object.getOwnPropertyDescriptor(process, 'platform')!;
  try {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    return run();
  } finally {
    Object.defineProperty(process, 'platform', desc);
  }
}

function simulatedPins(t: TestContext) {
  const held: string[] = [];
  t.mock.method(windowsProtectedFiles, 'disposeFile', (file: string, verify: () => void) => {
    verify();
    fs.unlinkSync(file);
  });
  t.mock.method(windowsProtectedFiles, 'pin', (dir: string) => {
    held.push(dir);
    return { stableDir: dir, close: () => assert.equal(held.pop(), dir) };
  });
  return held;
}

test('模拟 Windows 新建子目录与排他发布，能力缺失或目录不一致时不写，普通调用不依赖固定目录', t => {
  const dir = fs.mkdtempSync(path.join(root, '案卷-'));
  const child = path.join(dir, '子目录');
  const file = path.join(child, '合成.docx');
  const held = simulatedPins(t);
  simulate(() => {
    withVerifiedSyncDirectory(dir, () => {}, stable => {
      assert.deepEqual(held, [dir]);
      fs.mkdirSync(path.join(stable, '子目录'));
    });
    atomicPublishImmutableFile(file, '原件', () => {});
    assert.throws(() => atomicPublishImmutableFile(file, '不应覆盖', () => {}), { statusCode: 409 });
    assert.deepEqual(fs.readdirSync(child), ['合成.docx']);
    assert.equal(fs.readFileSync(file, 'utf8'), '原件');
    assert.deepEqual(held, []);
    t.mock.restoreAll();
    let releases = 0;
    t.mock.method(windowsProtectedFiles, 'pin', () => ({ stableDir: dir, close: () => ++releases }));
    const other = path.join(child, '第二件.docx');
    const act = () => atomicPublishImmutableFile(other, '未发布', () => {});
    assert.throws(act, { code: 'IMMUTABLE_PUBLISH_UNCERTAIN' });
    assert.equal(releases, 1);
    t.mock.restoreAll();
    t.mock.method(windowsProtectedFiles, 'pin', () => { throw new Error('无绑定'); });
    assert.throws(act, { code: 'IMMUTABLE_PUBLISH_UNCERTAIN', statusCode: 409 });
    assert.deepEqual(fs.readdirSync(child), ['合成.docx']);
    atomicPublishImmutableFile(other, '普通');
    assert.equal(fs.readFileSync(other, 'utf8'), '普通');
  });
});

test('模拟 Windows 仅在关闭写句柄时更新临时件时间，仍须核对文件身份和内容', t => {
  simulatedPins(t);
  const dir = fs.mkdtempSync(path.join(root, '关闭-'));
  const { fstatSync } = fs;
  let changed = 0;
  t.mock.method(fs, 'fstatSync', (...args: Parameters<typeof fstatSync>) => {
    const stat = fstatSync(...args);
    if (typeof stat.ino === 'bigint' && stat.isFile() && !changed) {
      changed++;
      Object.assign(stat, { mtimeNs: 0n });
    }
    return stat;
  });
  const file = path.join(dir, '合成.docx');
  simulate(() => atomicPublishImmutableFile(file, '应当保存', () => {}));
  assert.equal(changed, 1);
  assert.equal(fs.readFileSync(file, 'utf8'), '应当保存');
  assert.deepEqual(fs.readdirSync(dir), ['合成.docx']);
});

test('模拟 Windows 关闭后同长度改动或同名替换，不能发布或清理接手内容', t => {
  simulatedPins(t);
  const check = windowsProtectedFiles.closedTemp;
  for (const mode of ['edit', 'replace']) {
    const dir = fs.mkdtempSync(path.join(root, '换件-'));
    const mock = t.mock.method(windowsProtectedFiles, 'closedTemp', (...args: Parameters<typeof check>) => {
      const [tmp] = args;
      if (mode === 'replace') fs.renameSync(tmp, tmp + '.orig');
      fs.writeFileSync(tmp, mode === 'edit' ? '乙稿' : '甲稿');
      return check(...args);
    });
    assert.throws(() => simulate(() => atomicPublishImmutableFile(path.join(dir, '合成.docx'), '甲稿', () => {})),
      { code: 'IMMUTABLE_PUBLISH_UNCERTAIN' });
    const names = fs.readdirSync(dir);
    assert.ok(!names.includes('合成.docx'));
    assert.equal(fs.readFileSync(path.join(dir, names.find(name => name.endsWith('.tmp'))!), 'utf8'),
      mode === 'edit' ? '乙稿' : '甲稿');
    mock.mock.restore();
  }
});

for (const phase of ['normal', 'busy', 'partial', 'after', 'concurrent', 'rollback-race']) {
  test('模拟 Windows 双档、摘要和本机镜像，按实际替换件补偿 ' + phase, t => {
    const { profile, rootPath } = createNewCase({ caseName: '合成条件文件' + phase, court: '原法院' });
    const id = profile.caseId;
    const { directoryToken: expectedDirectory } = verifyCaseDirectory(id);
    const disk = portableMetadataPath(rootPath);
    const files = [legacyProfilePath(rootPath), disk, path.join(rootPath, '_案件摘要.md')];
    const read = () => files.map(file => fs.readFileSync(file, 'utf8'));
    const row = () => getDb().prepare('SELECT * FROM cases WHERE id=?').get(id);
    const before = read(), db = row();
    const concurrent = JSON.stringify({ ...JSON.parse(before[1]), court: '另一窗法院' });
    const held = simulatedPins(t);
    let calls = 0;
    t.mock.method(windowsProtectedFiles, 'replace', (file: string, tmp: string, backup: string) => {
      assert.deepEqual(held, [rootPath, path.dirname(files[0])]);
      assert.equal(path.dirname(file), path.dirname(backup));
      assert.equal(path.dirname(tmp), path.dirname(backup));
      assert.ok(!fs.existsSync(backup));
      calls++;
      if (calls === 2 && phase === 'busy') throw new Error('占用');
      if ((calls === 2 && phase === 'concurrent') || (calls === 3 && phase === 'rollback-race')) {
        fs.writeFileSync(file, concurrent);
      }
      // 仅模拟 ReplaceFileW 在调用边界留下的文件状态。
      fs.renameSync(file, backup);
      if (calls === 2 && phase === 'partial') throw new Error('仅移出原件');
      fs.renameSync(tmp, file);
      if (calls === 2 && ['after', 'rollback-race'].includes(phase)) throw new Error('替换后报错');
    });
    const save = () => simulate(() => updateCaseProfile(id, { court: '新法院' }, {
      expectedDirectory, expectedProfile: { court: '原法院' }
    }));
    if (phase === 'normal') {
      assert.equal(save()?.court, '新法院');
      assert.equal(save()?.court, '新法院'); // 同值重试不能再次替换
      assert.equal(calls, 3);
      for (const file of read().slice(0, 2)) assert.equal(JSON.parse(file).court, '新法院');
      assert.match(read()[2], /办案机关: 新法院/);
      assert.notDeepEqual(row(), db);
    } else {
      assert.throws(save, ['busy', 'after'].includes(phase)
        ? { statusCode: 503, code: 'CASE_PROFILE_EXCHANGE_FAILED' } : { statusCode: 409 });
      assert.ok(calls >= 3);
      assert.deepEqual(row(), db);
      if (['concurrent', 'rollback-race'].includes(phase)) before[1] = concurrent;
      assert.deepEqual(read(), before);
    }
    assert.deepEqual(held, []);
    const temps = [rootPath, path.dirname(files[0])].flatMap(dir =>
      fs.readdirSync(dir).filter(file => file.endsWith('.tmp')).map(file => path.join(dir, file)));
    if (phase === 'partial' || phase === 'rollback-race') {
      assert.equal(temps.length, 1);
      assert.equal(JSON.parse(fs.readFileSync(temps[0], 'utf8')).court, '原法院');
    } else assert.deepEqual(temps, []);
  });
}

test('模拟 Windows 后续写入期间备份被接手或移走，不提交本机镜像，保留现场并提示', t => {
  simulatedPins(t);
  for (const phase of ['changed', 'missing', 'replaced']) {
    const { rootPath, profile } = createNewCase({ caseName: '合成备份' + phase, court: '原法院' });
    const id = profile.caseId;
    const row = () => getDb().prepare('SELECT * FROM cases WHERE id=?').get(id);
    const original = row();
    const { directoryToken: expectedDirectory } = verifyCaseDirectory(id);
    let retained = '';
    const stub = t.mock.method(windowsProtectedFiles, 'replace', (file: string, tmp: string, backup: string) => {
      fs.renameSync(file, backup);
      fs.renameSync(tmp, file);
      if (file === portableMetadataPath(rootPath) && !retained) {
        retained = backup;
        if (phase === 'missing' || phase === 'replaced') fs.renameSync(backup, backup + '.moved');
        if (phase === 'replaced') fs.writeFileSync(backup, JSON.stringify({ ...profile, court: '备份名接手件' }), { flag: 'wx' });
      } else if (phase === 'changed' && file.endsWith('_案件摘要.md') && retained) {
        fs.writeFileSync(retained, '另一个窗口写入的内容');
      }
    });
    assert.throws(() => simulate(() => updateCaseProfile(id, { court: '新法院' }, {
      expectedDirectory, expectedProfile: { court: '原法院' }
    })), { statusCode: 409, message: /核对.*隐藏备份/ });
    assert.deepEqual(row(), original);
    assert.equal(JSON.parse(fs.readFileSync(legacyProfilePath(rootPath), 'utf8')).court, '原法院');
    assert.equal(JSON.parse(fs.readFileSync(portableMetadataPath(rootPath), 'utf8')).court, '原法院');
    if (phase === 'replaced') assert.equal(JSON.parse(fs.readFileSync(retained, 'utf8')).court, '备份名接手件');
    if (phase === 'changed') assert.equal(fs.readFileSync(retained, 'utf8'), '另一个窗口写入的内容');
    else assert.equal(JSON.parse(fs.readFileSync(retained + '.moved', 'utf8')).court, '原法院');
    stub.mock.restore();
  }
});

test('M5-38 真实移入移出与登记版本不同，保留另存的正式稿，不能恢复接手的备份名', t => {
  const held = simulatedPins(t);
  for (const direction of ['save', 'undo']) for (const timing of ['before', 'after']) {
    const { rootPath, profile } = createNewCase({ caseName: '合成版本' + direction + timing, court: '原院' });
    const id = profile.caseId, expectedDirectory = verifyCaseDirectory(id).directoryToken;
    const file = portableMetadataPath(rootPath), legacy = legacyProfilePath(rootPath), summary = path.join(rootPath, '_案件摘要.md');
    const row = () => getDb().prepare('SELECT * FROM cases WHERE id=?').get(id);
    const base = row(), bytes = [legacy, summary].map(name => fs.readFileSync(name));
    const third = path.join(rootPath, '另一份');
    fs.writeFileSync(third, JSON.stringify({ ...profile, court: '另一院' }));
    let hits = 0, backup = '';
    const replace = t.mock.method(windowsProtectedFiles, 'replace', (dest: string, tmp: string, old: string) => {
      if (direction === 'undo' && dest === summary) throw new Error('摘要中断');
      const target = dest === file && (direction === 'save' ? !backup : tmp === backup);
      const change = (name: string) => {
        hits++;
        fs.renameSync(name, name + '.另存');
        fs.linkSync(third, name);
      };
      if (target && timing === 'before') change(direction === 'save' ? dest : tmp);
      fs.renameSync(dest, old);
      fs.renameSync(tmp, dest);
      if (target && timing === 'after') change(direction === 'save' ? old : dest);
      if (dest === file && !backup) backup = old;
    });
    const official = (direction === 'save') === (timing === 'before');
    assert.throws(() => simulate(() => updateCaseProfile(id, { court: '本次' }, {
      expectedDirectory, expectedProfile: { court: '原院' }
    })), official ? { statusCode: 409, fields: ['court'] } : { statusCode: 409, message: /核对.*隐藏备份/ });
    replace.mock.restore();
    assert.equal(hits, 1);
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).court, official ? '另一院' : '原院');
    assert.equal(fs.statSync(file).ino === fs.statSync(third).ino, official);
    assert.ok(fs.statSync(third).nlink >= 2);
    assert.deepEqual([legacy, summary].map(name => fs.readFileSync(name)), bytes);
    assert.deepEqual(row(), base);
    assert.deepEqual(held, []);
  }
});

test('模拟 Windows 清理只标记已锁定和复核的句柄，忙碌、换主及失败保留原件', () => {
  for (const mode of ['ok', 'busy', 'reparse', 'changed', 'error']) {
    const calls: string[] = [];
    const name = '合成隔离件';
    const api: NonNullable<Parameters<typeof windowsProtectedFiles.disposeFile>[2]> = {
      open: (...args) => {
        assert.deepEqual(args, [name, 0x10080, 1, null, 3, 0x00200000, 0]);
        calls.push('open');
        return mode === 'busy' ? -1n : 7;
      },
      info: (handle, data) => {
        assert.equal(handle, 7);
        (data as Buffer).writeUInt32LE(mode === 'reparse' ? 0x400 : 0);
        return 1;
      },
      dispose: (...args) => {
        assert.deepEqual(args, [7, 4, Buffer.from([1]), 1]);
        calls.push('dispose');
        return mode === 'error' ? 0 : 1;
      },
      close: handle => { assert.equal(handle, 7); calls.push('close'); return 1; }
    };
    const run = () => windowsProtectedFiles.disposeFile(name, () => {
      calls.push('verify');
      if (mode === 'changed') throw new Error('已变更');
    }, api);
    if (mode === 'ok') run();
    else assert.throws(run);
    assert.deepEqual(calls, mode === 'busy' ? ['open'] : mode === 'reparse' ? ['open', 'close'] :
      mode === 'changed' ? ['open', 'verify', 'close'] : ['open', 'verify', 'dispose', 'close']);
  }
});
