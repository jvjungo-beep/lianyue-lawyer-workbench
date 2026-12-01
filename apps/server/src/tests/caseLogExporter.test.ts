import test, { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { strFromU8, unzipSync } from 'fflate';

const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-work-log-export-'));
process.env.CASE_STORAGE_ROOT = storage;
const { runtimeConfig } = await import('../config.js');
const { closeDb, getDb, saveCaseRow } = await import('../db.js');
const { addCaseLog } = await import('../caseLogService.js');
const { buildWorkLogDocx, exportCaseWorkLogs, WORK_LOG_EXPORT_FOLDER } = await import('../caseLogExporter.js');

beforeEach(() => {
  closeDb();
  runtimeConfig.caseStorageRoot = fs.mkdtempSync(path.join(storage, 'fixture-'));
});

after(() => {
  closeDb();
  fs.rmSync(storage, { recursive: true, force: true });
});

function seedCase(id = 'case-a'): string {
  const rootPath = path.join(runtimeConfig.caseStorageRoot, id);
  fs.mkdirSync(rootPath);
  saveCaseRow({
    caseId: id,
    caseName: '虚构买卖合同纠纷',
    caseNumber: '',
    court: '',
    causeOfAction: '',
    stage: '一审',
    ourPosition: 'plaintiff',
    ourParties: [],
    opponentParties: [],
    thirdParties: [],
    templateKey: 'civil_first',
    autoArchiveThreshold: 0.85,
    updatedAt: ''
  }, rootPath, true);
  return rootPath;
}

function addLog(operationId: string, date: string, content: string, authorId?: string): void {
  addCaseLog('case-a', { date, content, operationId, authorId });
}

function documentXml(buffer: Buffer): { document: string; allText: string } {
  const files = unzipSync(buffer);
  const texts = Object.entries(files).filter(([name]) => name.endsWith('.xml')).map(([, data]) => strFromU8(data));
  return { document: strFromU8(files['word/document.xml']), allText: texts.join('\n') };
}

test('客户 Word 只含日期和全文，同日合并、时间正序且不带作者', async () => {
  const buffer = await buildWorkLogDocx('虚构买卖合同纠纷', [
    { workDate: '2026-11-30', content: '后续核对庭审提纲。' },
    { workDate: '2026-11-20', content: '第一段工作。\n补充一行。' },
    { workDate: '2026-11-20', content: '同日第二段工作。' }
  ]);
  const { document } = documentXml(buffer);
  assert.ok(document.indexOf('2026年11月20日') < document.indexOf('2026年11月30日'));
  assert.equal(document.match(/2026年11月20日/g)?.length, 1);
  assert.match(document, /第一段工作。/);
  assert.match(document, /补充一行。/);
  assert.match(document, /同日第二段工作。/);
  assert.match(document, /w:tblHeader/);
  assert.match(document, /w:gridCol w:w="2200"/);
  assert.match(document, /w:gridCol w:w="7438"/);
  assert.match(document, /w:hint="eastAsia"/);
});

test('一键导出登记 Word 和 JPG，作者不进入客户文件且部分失败如实返回', async () => {
  const rootPath = seedCase();
  const now = new Date().toISOString();
  for (const [id, name] of [['lawyer-a', '张律师'], ['lawyer-b', '李律师']] as const) {
    getDb().prepare(`INSERT INTO lawyers (id, name, phone, title, is_default, sort_order, created_at, updated_at)
      VALUES (?, ?, '', '律师', 0, 0, ?, ?)`).run(id, name, now, now);
  }
  addLog('later', '2026-11-30', '整理庭审提纲。', 'lawyer-a');
  addLog('first-a', '2026-11-20', '接待委托人并核对交易经过。', 'lawyer-a');
  addLog('first-b', '2026-11-20', '补充证据清单。', 'lawyer-b');
  const result = await exportCaseWorkLogs({
    caseId: 'case-a',
    caseName: '虚构买卖合同纠纷',
    rootPath,
    now: new Date(2026, 10, 1, 12, 0, 0),
    timelineRenderer: async ({ outputPath }) => { fs.writeFileSync(outputPath, Buffer.from([0xff, 0xd8, 0xff, 0xd9])); }
  });
  assert.equal(result.entryCount, 3);
  assert.equal(result.warning, null);
  assert.ok(result.timelineDocument);
  assert.equal(result.wordDocument.folderPath, WORK_LOG_EXPORT_FOLDER);
  const wordBuffer = fs.readFileSync(path.join(rootPath, result.wordDocument.relPath));
  const { allText } = documentXml(wordBuffer);
  assert.ok(!allText.includes('authorId'));
  assert.ok(!allText.includes('authorName'));
  assert.ok(!allText.includes('张律师'));
  assert.ok(!allText.includes('李律师'));
  assert.ok(fs.existsSync(path.join(rootPath, result.timelineDocument!.relPath)));

  const failed = await exportCaseWorkLogs({
    caseId: 'case-a',
    caseName: '虚构买卖合同纠纷',
    rootPath,
    timelineRenderer: async () => { throw new Error('synthetic renderer unavailable'); }
  });
  assert.equal(failed.timelineDocument, null);
  assert.match(failed.warning || '', /Word 已生成；JPG 时间轴未生成/);
  assert.match(failed.warning || '', /synthetic renderer unavailable/);
  assert.ok(fs.existsSync(path.join(rootPath, failed.wordDocument.relPath)));
});

test('空日志不生成客户文件', async () => {
  const rootPath = seedCase();
  await assert.rejects(exportCaseWorkLogs({ caseId: 'case-a', caseName: '虚构买卖合同纠纷', rootPath }), /本案暂无工作日志/);
  assert.equal(fs.existsSync(path.join(rootPath, WORK_LOG_EXPORT_FOLDER)), false);
});

test('导出登记失败时清理已写 Word 与时间轴，不留下无台账副本', async () => {
  const rootPath = seedCase();
  addLog('orphan-cleanup', '2026-11-30', '虚构导出清理日志');
  // 模拟导出与案件移出并发：文件可以写入，但 documents 外键登记必然失败。
  getDb().prepare('DELETE FROM cases WHERE id=?').run('case-a');
  await assert.rejects(exportCaseWorkLogs({
    caseId: 'case-a', caseName: '虚构买卖合同纠纷', rootPath,
    timelineRenderer: async ({ outputPath }) => { fs.writeFileSync(outputPath, Buffer.from([0xff, 0xd8, 0xff, 0xd9])); }
  }));
  const exportDir = path.join(rootPath, WORK_LOG_EXPORT_FOLDER);
  assert.equal(fs.existsSync(exportDir) ? fs.readdirSync(exportDir).length : 0, 0);
  assert.equal(getDb().prepare('SELECT COUNT(*) AS n FROM documents WHERE case_id=?').get('case-a')?.n, 0);
});
