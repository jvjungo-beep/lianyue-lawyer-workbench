/**
 * R1-12：旧版 Word 转换失败不得暴露命令行/绝对路径，也不得把失败结果当作缓存直接返回成功。
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { removeTempDir } from './helpers/winCompat.js';

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'legacy-word-conversion-'));
process.env.CASE_STORAGE_ROOT = path.join(sandbox, 'storage');

const { runtimeConfig } = await import('../config.js');
const { closeDb } = await import('../db.js');
const { closeAllCaseWatchers, createNewCase } = await import('../caseManager.js');
const { registerCaseFile } = await import('../wordEditor.js');
const { getDb } = await import('../db.js');

after(async () => {
  await closeAllCaseWatchers();
  closeDb();
  await removeTempDir(sandbox);
});

test('R1-12 旧 Word 转换失败错误已脱敏，重复登记会重试而不是复用失败缓存', async () => {
  const previousBin = runtimeConfig.libreOfficeBin;
  const previousRoot = runtimeConfig.caseStorageRoot;
  runtimeConfig.caseStorageRoot = path.join(sandbox, 'case-root');
  const fakeBin = path.join(sandbox, 'fake-soffice.sh');
  fs.writeFileSync(fakeBin, '#!/bin/sh\necho "soffice --convert-to leaked" >&2\nexit 1\n', { mode: 0o755 });
  runtimeConfig.libreOfficeBin = fakeBin;
  try {
    const created = createNewCase({ caseName: '合成旧格式测试案' });
    const relPath = '04_法院程序文件/旧版文档.doc';
    const absPath = path.join(created.rootPath, relPath);
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    fs.writeFileSync(absPath, Buffer.from('fake legacy word bytes', 'utf8'));

    const sanitized = (error: unknown) => {
      const typed = error as Error & { code?: string; statusCode?: number };
      assert.equal(typed.code, 'LEGACY_WORD_CONVERSION_FAILED');
      assert.equal(typed.statusCode, 422);
      assert.doesNotMatch(typed.message, /soffice/i);
      assert.doesNotMatch(typed.message, new RegExp(sandbox.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
      assert.match(typed.message, /请.*重试|改用 WPS/);
      return true;
    };

    await assert.rejects(registerCaseFile(created.profile.caseId, relPath, { previewOnly: true }), sanitized);
    // 第二次登记不能把上一次 failed 的索引记录直接当成功返回，必须再次尝试并给出同样可理解的失败。
    await assert.rejects(registerCaseFile(created.profile.caseId, relPath, { previewOnly: true }), sanitized);
    const failedRow = getDb().prepare('SELECT page_count, parse_status FROM documents WHERE case_id=? AND rel_path=?')
      .get(created.profile.caseId, relPath) as { page_count?: number; parse_status?: string } | undefined;
    assert.equal(failedRow?.parse_status, 'failed');
    assert.equal(failedRow?.page_count, 0, '失败登记不得保留诱导性的 pageCount=1');
  } finally {
    runtimeConfig.libreOfficeBin = previousBin;
    runtimeConfig.caseStorageRoot = previousRoot;
  }
});

test('R3-04 上传入口解析失败旧 Word 同样落库 pageCount=0', async () => {
  const previousBin = runtimeConfig.libreOfficeBin;
  const previousRoot = runtimeConfig.caseStorageRoot;
  runtimeConfig.caseStorageRoot = path.join(sandbox, 'case-root-upload');
  const fakeBin = path.join(sandbox, 'fake-soffice-upload.sh');
  fs.writeFileSync(fakeBin, '#!/bin/sh\necho "soffice leak" >&2\nexit 1\n', { mode: 0o755 });
  runtimeConfig.libreOfficeBin = fakeBin;
  const { createApp } = await import('../index.js');
  const app = await createApp();
  try {
    const created = createNewCase({ caseName: '合成上传旧格式测试案' });
    const form = new FormData();
    form.append('files', new File([Buffer.from('fake upload legacy word', 'utf8')], '上传损坏旧版.doc', { type: 'application/msword' }));
    const res = await app.inject({
      method: 'POST',
      url: `/api/cases/${created.profile.caseId}/upload`,
      headers: { 'X-Litigation-Workbench': '1', 'X-Litigation-Direct-User': '1' },
      body: form
    });
    assert.equal(res.statusCode, 200, res.body);
    const row = getDb().prepare('SELECT page_count, parse_status, parse_error FROM documents WHERE case_id=? AND original_file_name=?')
      .get(created.profile.caseId, '上传损坏旧版.doc') as { page_count?: number; parse_status?: string; parse_error?: string } | undefined;
    assert.equal(row?.parse_status, 'failed');
    assert.equal(row?.page_count, 0, '上传失败不得写入诱导性的 pageCount=1');
    assert.doesNotMatch(String(row?.parse_error || ''), /soffice|fake-soffice-upload/i);
  } finally {
    await app.close();
    runtimeConfig.libreOfficeBin = previousBin;
    runtimeConfig.caseStorageRoot = previousRoot;
  }
});
