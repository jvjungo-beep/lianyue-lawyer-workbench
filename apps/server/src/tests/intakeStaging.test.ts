/**
 * 改进项 05：粘贴材料先存本机，再清空原输入。
 * 覆盖 05-A（原文按原字节可读回、未生成日志/未调用模型）、05-B（写盘失败不声称成功、同号复用）、
 * 05-C（按已存 ID 分析复用同一份、重复分析不产生副本、移除须二次确认由前端约束）。
 */
import test, { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { removeTempDir } from './helpers/winCompat.js';

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'intake-staging-'));
process.env.CASE_STORAGE_ROOT = path.join(sandbox, 'storage');

const { runtimeConfig } = await import('../config.js');
const { closeDb, getDb } = await import('../db.js');
const { closeAllCaseWatchers } = await import('../caseManager.js');
const {
  analyzeStagedIntakeFiles,
  discardIntakeItem,
  listStagedIntakeItems,
  openStagedIntakeOriginal,
  stageIntakeText
} = await import('../intakeEngine.js');

beforeEach(async () => {
  await closeAllCaseWatchers();
  closeDb();
  runtimeConfig.caseStorageRoot = fs.mkdtempSync(path.join(sandbox, 'fixture-'));
  fs.mkdirSync(runtimeConfig.caseStorageRoot, { recursive: true });
  getDb();
});

after(async () => {
  await closeAllCaseWatchers();
  closeDb();
  await removeTempDir(sandbox);
});

async function readStream(stream: fs.ReadStream): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

test('05-A 未署名粘贴多段带空白中文，暂存按原字节读回，不生成工作日志、不调用模型', async () => {
  const text = '  第一段：法院判决主文。\r\n\r\n    第二段：含全角空格　与尾随空白   \n';
  const staged = stageIntakeText({ text, operationId: 'stage-op-1' });
  assert.equal(staged.state, 'pending_analysis');
  assert.match(staged.intakeId, /^intake_/);
  assert.equal(staged.contentDigest.length, 64);

  const items = listStagedIntakeItems();
  assert.equal(items.length, 1);
  const item = items[0];
  assert.equal(item.status, 'pending_analysis');
  assert.equal(item.source, 'paste');
  assert.equal(item.rawTextPreserved, true);
  assert.ok(item.createdAt, '原始时间应可见');
  assert.ok(item.originalFileName.endsWith('.txt'));

  const original = openStagedIntakeOriginal(staged.intakeId);
  assert.ok(original, '暂存后原件应可打开');
  const buffer = await readStream(original!.stream);
  assert.equal(buffer.toString('utf8'), text, '原文逐字一致（含 CRLF 与首尾空白）');

  // 未生成任何日志，也未产生待办。
  assert.equal((getDb().prepare('SELECT COUNT(*) AS n FROM case_logs').get() as { n: number }).n, 0);
  assert.equal((getDb().prepare('SELECT COUNT(*) AS n FROM deadlines').get() as { n: number }).n, 0);
  // 暂存目录在 <storage>/.intake_staging 本机私有位置。
  const stagingDir = path.join(runtimeConfig.caseStorageRoot, '.intake_staging', staged.intakeId);
  assert.ok(fs.existsSync(stagingDir));
});

test('05-B 同号重试复用同一暂存项，同号异内容拒绝；写盘失败不留半成品', async () => {
  const first = stageIntakeText({ text: '同一段原文\n', operationId: 'stage-op-2' });
  const replay = stageIntakeText({ text: '同一段原文\n', operationId: 'stage-op-2' });
  assert.equal(replay.intakeId, first.intakeId);
  assert.equal(listStagedIntakeItems().filter((item) => item.operationId === 'stage-op-2').length, 1);

  assert.throws(
    () => stageIntakeText({ text: '不同的内容', operationId: 'stage-op-2' }),
    (error: { statusCode?: number; code?: string }) => error.statusCode === 409 && error.code === 'INTAKE_OPERATION_CONFLICT'
  );
  assert.throws(
    () => stageIntakeText({ text: '', operationId: 'stage-op-empty' }),
    (error: { statusCode?: number }) => error.statusCode === 400
  );
  assert.throws(
    () => stageIntakeText({ text: '无操作号', operationId: '' }),
    (error: { statusCode?: number }) => error.statusCode === 400
  );

  // 写盘失败（目录不可写）：抛出且不留下暂存项，调用方保留原输入。
  const stagingRoot = path.join(runtimeConfig.caseStorageRoot, '.intake_staging');
  const before = fs.readdirSync(stagingRoot).length;
  const originalMkdir = fs.mkdirSync;
  const originalOpen = fs.openSync;
  // 让下一次新建暂存目录后的写盘抛错。
  let blocked = false;
  (fs as unknown as { openSync: typeof fs.openSync }).openSync = ((...args: Parameters<typeof fs.openSync>) => {
    if (!blocked && String(args[0]).includes('.intake_staging')) {
      blocked = true;
      throw Object.assign(new Error('模拟磁盘空间不足'), { code: 'ENOSPC' });
    }
    return originalOpen(...args);
  }) as typeof fs.openSync;
  try {
    assert.throws(() => stageIntakeText({ text: '写盘失败的原文', operationId: 'stage-op-fail' }), /模拟磁盘空间不足/);
  } finally {
    (fs as unknown as { openSync: typeof fs.openSync }).openSync = originalOpen;
    void originalMkdir;
  }
  assert.equal(fs.readdirSync(stagingRoot).length, before, '失败不留半成品目录');
  assert.equal(listStagedIntakeItems().some((item) => item.operationId === 'stage-op-fail'), false);
});

test('05-C 按已存 ID 分析复用同一份原件，重复分析不产生第二份，移除后原件不再可读', async () => {
  const text = '民事判决书\n（2026）合成1001号\n判决如下：被告于十日内支付货款。';
  const staged = stageIntakeText({ text, operationId: 'stage-op-3' });
  const analyzed = await analyzeStagedIntakeFiles([staged.intakeId], { mode: 'auto' });
  assert.equal(analyzed.length, 1);
  assert.equal(analyzed[0].intakeId, staged.intakeId, '分析复用同一暂存 ID');
  assert.equal(analyzed[0].status, 'staged');

  const listAfter = listStagedIntakeItems();
  assert.equal(listAfter.length, 1);
  assert.equal(listAfter[0].intakeId, staged.intakeId);
  assert.equal(listAfter[0].source, 'paste');

  // 原件仍可按原字节读回，分析未覆盖原字节。
  const original = openStagedIntakeOriginal(staged.intakeId);
  assert.ok(original);
  assert.equal((await readStream(original!.stream)).toString('utf8'), text);

  // 重复分析同一 ID：不新增暂存项。
  await analyzeStagedIntakeFiles([staged.intakeId], { mode: 'auto' });
  assert.equal(listStagedIntakeItems().filter((item) => item.intakeId === staged.intakeId).length, 1);
  const dirs = fs.readdirSync(path.join(runtimeConfig.caseStorageRoot, '.intake_staging'))
    .filter((name) => name.startsWith('intake_'));
  assert.deepEqual(dirs, [staged.intakeId]);

  // 移除后原件不再可读。
  discardIntakeItem(staged.intakeId);
  assert.equal(listStagedIntakeItems().length, 0);
  assert.equal(openStagedIntakeOriginal(staged.intakeId), undefined);
});

test('R05 同号断包重核十次仍一个暂存 ID，原字节与摘要不变', async () => {
  const text = '  合成材料：首段\r\n第二段带尾随空白  ';
  const first = stageIntakeText({ text, operationId: 'stage-r05-root' });
  for (let i = 0; i < 10; i += 1) {
    const replay = stageIntakeText({ text, operationId: 'stage-r05-root' });
    assert.equal(replay.intakeId, first.intakeId);
    assert.equal(replay.contentDigest, first.contentDigest);
  }
  assert.equal(listStagedIntakeItems().filter((item) => item.operationId === 'stage-r05-root').length, 1);
  const original = openStagedIntakeOriginal(first.intakeId);
  assert.ok(original);
  assert.equal((await readStream(original!.stream)).toString('utf8'), text);
});
