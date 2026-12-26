import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  lendingRuleDefaults,
  type RehearsalRecord,
} from '@litigation/shared';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { WORKSPACE_ROOT } from '../config.js';
import { previewLendingRules } from '../modules/drafting/lendingRulePlan.js';
import { documentHashes, rehearsalStore } from '../modules/drafting/lendingRehearsalStore.js';

const STORE_PARTS = ['.letter-drafts', 'lending-rehearsal-v1'] as const;
const versions: RehearsalRecord['versions'] = {
  template: 'a'.repeat(64),
  schema: 'virtual-input-1',
  mapping: 'virtual-sources-1',
  rules: 'virtual-lending-5.1',
  renderer: 'virtual-word-5.1',
  dependencies: 'fflate-0.8.3',
};

function fixture(t: TestContext, prefix = 'm7-rehearsal-'): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => {
    try { fs.chmodSync(path.join(root, ...STORE_PARTS), 0o700); } catch { /* fixture may not have created the store */ }
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
  });
  return root;
}

function makeRecord(options: {
  id?: string;
  parent?: string | null;
  created?: string;
  status?: RehearsalRecord['status'];
  scenario?: RehearsalRecord['input']['scenario'];
  result?: RehearsalRecord['result'];
} = {}): RehearsalRecord {
  const status = options.status ?? 'blocked';
  const rules = { ...lendingRuleDefaults };
  return {
    id: options.id ?? randomUUID(),
    parent: options.parent ?? null,
    created: options.created ?? '2026-12-26T10:00:00.000Z',
    status,
    input: { rules, scenario: options.scenario ?? 'missing' },
    review: {
      elements: [{
        rowId: 'payment-2',
        label: '第二笔虚拟放款',
        slots: ['FCT-06', 'CLM-01'],
        candidates: [{
          id: 'receipt',
          value: '8000000',
          origin: 'fact',
          revision: 'r1',
          verified: true,
          source: '虚拟材料/示例回单.pdf',
          page: 1,
          quote: '虚拟转账金额80000元',
        }],
        selected: status === 'generated' ? 'receipt' : null,
      }],
      issues: status === 'generated' ? [] : [{
        code: status === 'failed' ? 'WORD_FAILED' : 'SOURCE_MISSING',
        rowId: 'payment-2',
        slots: ['FCT-06'],
        message: status === 'failed' ? '虚拟 Word 生成失败。' : '缺少固定虚拟来源。',
      }],
      preview: previewLendingRules(rules),
    },
    versions: { ...versions },
    result: options.result ?? null,
  };
}

function virtualWord(marker = '虚拟测试，禁止提交'): Buffer {
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
<w:p><w:r><w:t>民事起诉状</w:t></w:r></w:p>
<w:p><w:r><w:t>（民间借贷纠纷）</w:t></w:r></w:p>
<w:p><w:r><w:t>${marker}</w:t></w:r></w:p>
<w:tbl><w:tr><w:tc><w:p><w:r><w:t>虚拟正文</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
<w:sectPr/></w:body></w:document>`;
  const styles = '<?xml version="1.0" encoding="UTF-8"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>';
  return Buffer.from(zipSync({
    'word/document.xml': strToU8(document),
    'word/styles.xml': strToU8(styles),
  }));
}

function uncheckedDocumentHashes(bytes: Buffer): NonNullable<RehearsalRecord['result']> {
  const files = unzipSync(bytes);
  const visible = createHash('sha256');
  for (const name of Object.keys(files).filter((item) => item.startsWith('word/')).sort()) {
    visible.update(JSON.stringify([name, createHash('sha256').update(files[name]).digest('hex')]));
  }
  return {
    sha256: createHash('sha256').update(bytes).digest('hex'),
    visibleSha256: visible.digest('hex'),
  };
}

function generatedRecord(bytes: Buffer, options: Parameters<typeof makeRecord>[0] = {}): RehearsalRecord {
  return makeRecord({
    ...options,
    status: 'generated',
    scenario: options.scenario ?? 'matched',
    result: documentHashes(bytes),
  });
}

function recordFile(root: string, id: string): string {
  return path.join(root, ...STORE_PARTS, `${id}.json`);
}

function assertPathHidden(action: () => unknown, hiddenPath: string): void {
  assert.throws(action, (error: unknown) => {
    return error instanceof Error && error.message.length > 0 && !error.message.includes(hiddenPath);
  });
}

test('list 不建目录；三种状态排他保存、倒序列出并可跨实例完整读回', (t) => {
  const root = fixture(t);
  const store = rehearsalStore(root);
  assert.deepEqual(store.list(), { items: [], unavailable: 0 });
  assert.equal(fs.existsSync(path.join(root, '.letter-drafts')), false);

  const blocked = makeRecord({ created: '2026-12-26T10:00:00.000Z' });
  const word = virtualWord();
  const generated = generatedRecord(word, { created: '2026-12-26T11:00:00.000Z' });
  const failed = makeRecord({ status: 'failed', created: '2026-12-26T12:00:00.000Z' });
  assert.deepEqual(store.save(blocked, null), { record: blocked, bytes: null });
  assert.deepEqual(store.save(generated, word), { record: generated, bytes: word });
  assert.deepEqual(store.save(failed, null), { record: failed, bytes: null });

  const reopened = rehearsalStore(root);
  assert.deepEqual(reopened.read(generated.id), { record: generated, bytes: word });
  assert.deepEqual(reopened.list().items.map((item) => item.id), [failed.id, generated.id, blocked.id]);
  assert.equal(reopened.list().items[1].cutoff, lendingRuleDefaults.cutoff);
  assert.equal(reopened.list().items[1].totalFen, generated.review.preview.totalFen);
  assert.equal(reopened.list().unavailable, 0);
  assert.deepEqual(fs.readdirSync(path.join(root, ...STORE_PARTS)).sort(),
    [blocked.id, generated.id, failed.id].map((id) => `${id}.json`).sort());
  if (process.platform !== 'win32') {
    for (const record of [blocked, generated, failed]) {
      assert.equal(fs.statSync(recordFile(root, record.id)).mode & 0o777, 0o600);
    }
    assert.equal(fs.statSync(path.join(root, ...STORE_PARTS)).mode & 0o077, 0);
  }

  const isolated = fixture(t, 'm7-rehearsal-isolated-');
  assert.throws(() => rehearsalStore(isolated).read(generated.id), { statusCode: 404 });
  assert.equal(fs.existsSync(path.join(isolated, '.letter-drafts')), false);
});

test('重复 id 对相同或不同内容均返回 409，原不可变记录保持不变', (t) => {
  const root = fixture(t);
  const first = makeRecord();
  const one = rehearsalStore(root);
  const two = rehearsalStore(root);
  one.save(first, null);
  assert.throws(() => two.save(first, null), { statusCode: 409 });
  assert.throws(() => two.save({ ...first, created: '2026-12-26T13:00:00.000Z' }, null), { statusCode: 409 });
  assert.deepEqual(one.read(first.id), { record: first, bytes: null });
});

test('保存前校验 input、版本、状态/附件、摘要与虚拟标记，失败不创建目录', (t) => {
  const root = fixture(t);
  const store = rehearsalStore(root);
  const word = virtualWord();
  const generated = generatedRecord(word);
  const invalidScenario = {
    ...makeRecord(), input: { ...makeRecord().input, scenario: 'real-case' },
  } as unknown as RehearsalRecord;
  const invalidVersion = {
    ...makeRecord(), versions: { ...versions, renderer: '' },
  } as RehearsalRecord;
  const wrongDigest = {
    ...generated, result: { ...generated.result!, sha256: '0'.repeat(64) },
  };
  const unmarked = virtualWord('内部草稿');
  const generatedWithoutMark = makeRecord({
    status: 'generated', scenario: 'matched', result: uncheckedDocumentHashes(unmarked),
  });
  const blockedWithAttachment = makeRecord();
  const failedWithResult = {
    ...makeRecord({ status: 'failed' }), result: documentHashes(word),
  };
  for (const [record, bytes] of [
    [invalidScenario, null],
    [invalidVersion, null],
    [wrongDigest, word],
    [generatedWithoutMark, unmarked],
    [blockedWithAttachment, word],
    [failedWithResult, null],
  ] as Array<[RehearsalRecord, Buffer | null]>) {
    assert.throws(() => store.save(record, bytes), /损坏|校验/);
  }
  assert.equal(fs.existsSync(path.join(root, '.letter-drafts')), false);
});

test('list 过滤同步噪音、统计坏记录，并拒绝被篡改的记录摘要', (t) => {
  const root = fixture(t);
  const store = rehearsalStore(root);
  const first = makeRecord({ created: '2026-12-26T09:00:00.000Z' });
  const second = makeRecord({ created: '2026-12-26T10:00:00.000Z' });
  store.save(first, null);
  store.save(second, null);
  const directory = path.join(root, ...STORE_PARTS);
  const brokenId = randomUUID();
  const nonFileId = randomUUID();
  fs.writeFileSync(path.join(directory, `${brokenId}.json`), '{broken', { mode: 0o600 });
  fs.writeFileSync(path.join(directory, 'broken.json'), '{}', { mode: 0o600 });
  fs.mkdirSync(path.join(directory, `${nonFileId}.json`), { mode: 0o700 });
  for (const name of [
    '.DS_Store',
    `.${randomUUID()}.json.tmp`,
    `${randomUUID()} (测试设备 的冲突副本).json`,
    '本机说明.txt',
  ]) fs.writeFileSync(path.join(directory, name), 'noise', { mode: 0o600 });

  assert.deepEqual(store.list().items.map((item) => item.id), [second.id, first.id]);
  assert.equal(store.list().unavailable, 4);
  assert.throws(() => store.read(nonFileId), /损坏|校验/);

  const file = recordFile(root, second.id);
  const envelope = JSON.parse(fs.readFileSync(file, 'utf8')) as {
    record: RehearsalRecord;
    recordSha256: string;
  };
  envelope.record.input.scenario = 'duplicate';
  fs.writeFileSync(file, JSON.stringify(envelope));
  assert.throws(() => store.read(second.id), /损坏|校验/);
  const listed = store.list();
  assert.deepEqual(listed.items.map((item) => item.id), [first.id]);
  assert.equal(listed.unavailable, 5);
});

test('不存在返回 404；非法、同步、工作区和符号链接目录安全拒绝且错误不泄露路径', (t) => {
  const root = fixture(t);
  assert.throws(() => rehearsalStore(root).read(randomUUID()), { statusCode: 404 });
  assert.throws(() => rehearsalStore(root).read('../escape'), { statusCode: 400 });

  const missing = path.join(root, 'missing-root');
  assertPathHidden(() => rehearsalStore(missing), missing);
  const fileRoot = path.join(root, 'not-a-directory');
  fs.writeFileSync(fileRoot, 'x', { mode: 0o600 });
  assertPathHidden(() => rehearsalStore(fileRoot), fileRoot);

  const syncRoot = path.join(root, 'Nutstore Files', 'private-root');
  fs.mkdirSync(syncRoot, { recursive: true, mode: 0o700 });
  assertPathHidden(() => rehearsalStore(syncRoot), syncRoot);
  assert.equal(fs.existsSync(path.join(syncRoot, '.letter-drafts')), false);
  assertPathHidden(() => rehearsalStore(WORKSPACE_ROOT), WORKSPACE_ROOT);

  if (process.platform !== 'win32') {
    const real = fixture(t, 'm7-rehearsal-real-');
    const linked = path.join(root, 'linked-root');
    fs.symlinkSync(real, linked, 'dir');
    assertPathHidden(() => rehearsalStore(linked), linked);

    const outside = fixture(t, 'm7-rehearsal-outside-');
    fs.symlinkSync(outside, path.join(root, '.letter-drafts'), 'dir');
    assertPathHidden(() => rehearsalStore(root).list(), root);
    assert.deepEqual(fs.readdirSync(outside), []);
  }
});

test('目录曾被读取后失联或替换时 fail-closed，不将旧历史当成空库并重建', (t) => {
  const root = fixture(t);
  const store = rehearsalStore(root);
  const record = makeRecord();
  store.save(record, null);
  const original = path.join(root, '.letter-drafts');
  const moved = path.join(root, 'moved-letter-drafts');
  fs.renameSync(original, moved);
  fs.mkdirSync(original, { mode: 0o700 });
  assertPathHidden(() => store.list(), root);
  assertPathHidden(() => store.save(makeRecord(), null), root);
  assert.equal(fs.existsSync(path.join(original, 'lending-rehearsal-v1')), false);
  assert.equal(fs.existsSync(path.join(moved, 'lending-rehearsal-v1', `${record.id}.json`)), true);
});

test('只读私有目录仍可 list/read，但不回退到其他位置写入', {
  skip: process.platform === 'win32' || (typeof process.getuid === 'function' && process.getuid() === 0)
    ? '当前平台无法可靠制造只读目录写失败'
    : false,
}, (t) => {
  const root = fixture(t);
  const store = rehearsalStore(root);
  const record = makeRecord();
  store.save(record, null);
  const directory = path.join(root, ...STORE_PARTS);
  fs.chmodSync(directory, 0o500);
  assert.deepEqual(store.read(record.id), { record, bytes: null });
  assert.deepEqual(store.list().items.map((item) => item.id), [record.id]);
  assertPathHidden(() => store.save(makeRecord(), null), root);
  assert.deepEqual(fs.readdirSync(directory), [`${record.id}.json`]);
  fs.chmodSync(directory, 0o700);
});

function childSave(root: string, record: RehearsalRecord): Promise<string> {
  const storeUrl = pathToFileURL(path.resolve('src/modules/drafting/lendingRehearsalStore.ts')).href;
  const script = `
    const { rehearsalStore } = await import(process.env.M7_STORE_URL);
    const record = JSON.parse(Buffer.from(process.env.M7_RECORD, 'base64').toString('utf8'));
    try {
      rehearsalStore(process.env.M7_ROOT).save(record, null);
      process.stdout.write('saved');
    } catch (error) {
      process.stdout.write('status:' + String(error && error.statusCode || 'none'));
      if (!error || error.statusCode !== 409) process.exitCode = 2;
    }
  `;
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '--eval', script], {
      cwd: path.resolve('.'),
      env: {
        ...process.env,
        M7_STORE_URL: storeUrl,
        M7_ROOT: root,
        M7_RECORD: Buffer.from(JSON.stringify(record)).toString('base64'),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
    child.once('error', reject);
    child.once('exit', (code) => {
      if (code !== 0) reject(new Error(`并发子进程失败(${code})：${stderr || stdout}`));
      else resolve(stdout);
    });
  });
}

test('两个独立进程并发保存同一 id 时恰有一个排他发布成功', async (t) => {
  const root = fixture(t);
  const record = makeRecord();
  const results = await Promise.all([childSave(root, record), childSave(root, record)]);
  assert.deepEqual(results.sort(), ['saved', 'status:409']);
  assert.deepEqual(rehearsalStore(root).read(record.id), { record, bytes: null });
  assert.deepEqual(fs.readdirSync(path.join(root, ...STORE_PARTS)), [`${record.id}.json`]);
});

test('documentHashes 与生成记录保存同时覆盖整包摘要和可见 Word 部件摘要', () => {
  const word = virtualWord();
  const result = documentHashes(word);
  assert.equal(result.sha256, createHash('sha256').update(word).digest('hex'));
  assert.match(result.visibleSha256, /^[a-f0-9]{64}$/);
  const files = unzipSync(word);
  files['word/styles.xml'] = strToU8('<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style/></w:styles>');
  const styleChanged = Buffer.from(zipSync(files));
  assert.notEqual(documentHashes(styleChanged).visibleSha256, result.visibleSha256);
});
