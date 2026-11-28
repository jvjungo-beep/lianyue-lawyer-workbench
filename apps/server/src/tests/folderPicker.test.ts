import test from 'node:test';
import assert from 'node:assert/strict';
import { pickFolderNative } from '../folderPicker.js';

const okRunner = (stdout: string) => (_f: string, _a: string[], _o: { timeout: number }, cb: (e: Error | null, s: string, se: string) => void) =>
  cb(null, stdout, '');
const errRunner = (err: Error | null, stderr = '') => (_f: string, _a: string[], _o: { timeout: number }, cb: (e: Error | null, s: string, se: string) => void) =>
  cb(err, '', stderr);

test('弹窗选目录：用户选定后返回去除尾部斜杠的绝对路径', async () => {
  const res = await pickFolderNative(okRunner('/Users/jujun/案件总目录/\n') as never);
  assert.deepEqual(res, { path: '/Users/jujun/案件总目录', cancelled: false });
});

test('弹窗选目录：用户取消（AppleScript -128）返回 cancelled', async () => {
  const res = await pickFolderNative(errRunner(new Error('Command failed: -128')) as never);
  assert.deepEqual(res, { path: null, cancelled: true });
});

test('弹窗选目录：取消信息含 cancel 字样也视为取消', async () => {
  const res = await pickFolderNative(errRunner(new Error('user canceled')) as never);
  assert.equal(res.cancelled, true);
  assert.equal(res.path, null);
});

test('弹窗选目录：其他失败返回错误信息而不是卡死', async () => {
  const res = await pickFolderNative(errRunner(new Error('spawn osascript ENOENT')) as never);
  assert.equal(res.cancelled, false);
  assert.equal(res.path, null);
  assert.match(res.error || '', /osascript/);
});
