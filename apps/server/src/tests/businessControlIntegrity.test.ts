import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { strToU8, zipSync } from 'fflate';
import type { DeadlineRecord } from '@litigation/shared';

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-business-integrity-')));
process.env.CASE_STORAGE_ROOT = root;

const { createNewCase, closeAllCaseWatchers, getActiveWatcherCount } = await import('../caseManager.js');
const { importBusinessControlDeadlines } = await import('../businessControlImport.js');
const { createDeadline, getDashboardData, listDeadlines } = await import('../workflowService.js');
const { closeDb, getDb } = await import('../db.js');

after(async () => {
  await closeAllCaseWatchers();
  closeDb();
  fs.rmSync(root, { recursive: true, force: true });
});

function sourceJson(label: string, records: unknown[]): string {
  const file = path.join(root, `${label}.json`);
  fs.writeFileSync(file, JSON.stringify({ records }));
  return file;
}

function hearing(casePath: string, id: number, overrides: Record<string, unknown> = {}) {
  return {
    id, caseno: '', case_name: `虚构总控案${id}`, event: '开庭', date: '2099-12-09', time: '10:30',
    place: '虚构法院 第一庭', status: 'pending', notes: '虚构来源内容', source: '虚构总控',
    case_id: `external-${id}`, case_path: casePath, ...overrides
  };
}

test('总控 apply 整批事务：第二条失败同时回滚第一条、案件登记与 watcher 副作用', async () => {
  const folder = path.join(root, '事务回滚新卷宗');
  fs.mkdirSync(folder);
  const source = sourceJson('transaction', [
    hearing(folder, 101, { case_id: 'tx', date: '2099-12-01', caseno: '（2099）测民初101号' }),
    hearing(folder, 102, { case_id: 'tx', date: '2099-12-02', caseno: '（2099）测民初101号' })
  ]);
  const db = getDb();
  db.exec(`CREATE TEMP TRIGGER fixture_business_second_failure BEFORE INSERT ON deadlines
    WHEN NEW.operation_id='business-control:tx:102' BEGIN SELECT RAISE(ABORT, 'synthetic second record failure'); END;`);
  const watchersBefore = getActiveWatcherCount();
  await assert.rejects(importBusinessControlDeadlines(source, true), /synthetic second record failure/);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM deadlines WHERE operation_id IN ('business-control:tx:101','business-control:tx:102')").get()?.n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM cases WHERE root_path=?').get(folder)?.n, 0);
  assert.equal(getActiveWatcherCount(), watchersBefore, '回滚案件不得遗留 watcher');
  db.exec('DROP TRIGGER fixture_business_second_failure');
});

test('preview/apply 指纹绑定源路径、SHA、规范化 overrides 与选项，失配 409 且备份和数据库零写入', async () => {
  const target = createNewCase({ caseName: '指纹目标案件' });
  const source = sourceJson('fingerprint', [hearing(target.rootPath, 201, { case_id: 'fingerprint' })]);
  const preview = await importBusinessControlDeadlines(source, { apply: false, caseOverrides: { b: ' case-b ', a: 'case-a' }, includePast: true }) as any;
  const reordered = await importBusinessControlDeadlines(source, { apply: false, caseOverrides: { a: 'case-a', b: 'case-b' }, includePast: true }) as any;
  assert.ok(preview.previewFingerprint);
  assert.equal(preview.sourceSha256.length, 64);
  assert.equal(preview.previewFingerprint, reordered.previewFingerprint, '映射顺序和首尾空白不得改变指纹');
  const backupDir = path.join(root, '_同步记录', 'backups');
  const backupCount = () => fs.existsSync(backupDir) ? fs.readdirSync(backupDir).length : 0;
  const beforeBackups = backupCount();

  await assert.rejects(importBusinessControlDeadlines(source, {
    apply: true, caseOverrides: { a: 'different-case', b: 'case-b' }, includePast: true,
    previewFingerprint: preview.previewFingerprint
  }), (error: Error & { statusCode?: number }) => { assert.equal(error.statusCode, 409); return true; });
  await assert.rejects(importBusinessControlDeadlines(source, {
    apply: true, caseOverrides: { a: 'case-a', b: 'case-b' }, includePast: false,
    previewFingerprint: preview.previewFingerprint
  }), (error: Error & { statusCode?: number }) => { assert.equal(error.statusCode, 409); return true; });
  const sameBytesOtherPath = sourceJson('fingerprint-other-path', [hearing(target.rootPath, 201, { case_id: 'fingerprint' })]);
  await assert.rejects(importBusinessControlDeadlines(sameBytesOtherPath, {
    apply: true, caseOverrides: { a: 'case-a', b: 'case-b' }, includePast: true,
    previewFingerprint: preview.previewFingerprint
  }), (error: Error & { statusCode?: number }) => { assert.equal(error.statusCode, 409); return true; });

  fs.writeFileSync(source, JSON.stringify({ records: [hearing(target.rootPath, 201, { case_id: 'fingerprint', notes: '源文件已改变' })] }));
  await assert.rejects(importBusinessControlDeadlines(source, {
    apply: true, caseOverrides: { a: 'case-a', b: 'case-b' }, includePast: true,
    previewFingerprint: preview.previewFingerprint
  }), (error: Error & { statusCode?: number }) => { assert.equal(error.statusCode, 409); return true; });
  assert.equal(backupCount(), beforeBackups, '指纹失配不得创建备份');
  assert.equal(listDeadlines(target.profile.caseId).length, 0, '指纹失配不得写节点');
});

test('同案同日不同财产/法院的保全分别建 operationId，重复同步幂等且提醒天数可同步修正', async () => {
  const target = createNewCase({ caseName: '多财产保全案件', caseNumber: '（2099）虚构执保1号' });
  const csv = path.join(root, '虚构保全总控.csv');
  const content = `案号,对方当事人,管辖法院,保全到期日,保全金额\n（2099）虚构执保1号,甲公司,甲法院,2099-12-20,房产一处\n（2099）虚构执保1号,甲公司,乙法院,2099-12-20,银行账户\n`;
  fs.writeFileSync(csv, content);
  const first = await importBusinessControlDeadlines(csv, true);
  assert.equal(first.createdCount, 2);
  let nodes = listDeadlines(target.profile.caseId);
  assert.equal(nodes.length, 2);
  assert.deepEqual(new Set(nodes.map(item => item.propertySummary)), new Set(['保全金额/标的：房产一处；对方：甲公司', '保全金额/标的：银行账户；对方：甲公司']));
  assert.equal(new Set(nodes.map(item => item.operationId)).size, 2);

  getDb().prepare('UPDATE deadlines SET remind_before_days=NULL WHERE case_id=?').run(target.profile.caseId);
  const corrected = await importBusinessControlDeadlines(csv, true);
  assert.equal(corrected.updatedCount, 2, '缺失提醒天数应被同步修正');
  nodes = listDeadlines(target.profile.caseId);
  assert.ok(nodes.every(item => JSON.stringify(item.remindBeforeDays) === JSON.stringify([30, 15, 7, 1])));
  const repeated = await importBusinessControlDeadlines(csv, true);
  assert.equal(repeated.createdCount, 0);
  assert.equal(repeated.updatedCount, 0);
  assert.equal(repeated.existingCount, 2);
  assert.equal(listDeadlines(target.profile.caseId).length, 2);
});

function minimalHearingXlsx(time: string, numeric = false): Uint8Array {
  const esc = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const inline = (ref: string, value: string) => value ? `<c r="${ref}" t="inlineStr"><is><t>${esc(value)}</t></is></c>` : '';
  const timeCell = time ? numeric ? `<c r="C2"><v>${time}</v></c>` : inline('C2', time) : '';
  const sheet = `<?xml version="1.0"?><worksheet><sheetData>
    <row r="1">${inline('A1', '开庭日期')}${inline('B1', '时间')}${inline('C1', '时间')}${inline('D1', '案号')}${inline('E1', '法院')}</row>
    <row r="2">${inline('A2', '2099-12-08')}${timeCell}${inline('D2', '（2099）虚构民初8号')}${inline('E2', '虚构法院')}</row>
  </sheetData></worksheet>`;
  // Use B for time as detected by the header; C is deliberately blank in the first column layout.
  const fixedSheet = sheet.replace('<row r="1">', '<row r="1">').replace(timeCell, timeCell.replace('r="C2"', 'r="B2"'));
  return zipSync({
    'xl/workbook.xml': strToU8('<?xml version="1.0"?><workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="待开庭" sheetId="1" r:id="rId1"/></sheets></workbook>'),
    'xl/_rels/workbook.xml.rels': strToU8('<?xml version="1.0"?><Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>'),
    'xl/worksheets/sheet1.xml': strToU8(fixedSheet)
  });
}

test('Excel 小数天转换为 HH:MM，旧无时间记录修正原节点而不新增副本', async () => {
  const target = createNewCase({ caseName: '小数时间修正案件', caseNumber: '（2099）虚构民初8号' });
  const xlsx = path.join(root, '虚构开庭时间.xlsx');
  fs.writeFileSync(xlsx, minimalHearingXlsx(''));
  const initial = await importBusinessControlDeadlines(xlsx, true);
  assert.equal(initial.createdCount, 1);
  const original = listDeadlines(target.profile.caseId)[0];
  assert.equal(original.eventTime, undefined);

  fs.writeFileSync(xlsx, minimalHearingXlsx('0.375', true));
  const corrected = await importBusinessControlDeadlines(xlsx, true);
  assert.equal(corrected.updatedCount, 1);
  assert.equal(corrected.createdCount, 0);
  const nodes = listDeadlines(target.profile.caseId);
  assert.equal(nodes.length, 1);
  assert.equal(nodes[0].id, original.id);
  assert.equal(nodes[0].eventTime, '09:00');
  const repeated = await importBusinessControlDeadlines(xlsx, true);
  assert.equal(repeated.existingCount, 1);
  assert.equal(listDeadlines(target.profile.caseId).length, 1);
});

test('已绑定共享总控案件禁止文件导入写本地节点，首页排除其本地遗留并与单案共享口径一致', async () => {
  const target = createNewCase({ caseName: '共享绑定导入案件', caseNumber: '（2099）共享001号' });
  const caseId = target.profile.caseId;
  const local = createDeadline({ caseId, eventType: '其他', title: '绑定前本地遗留', eventDate: '2099-11-01' });
  getDb().prepare('INSERT INTO ledger_bindings(case_id,external_id) VALUES (?,?)').run(caseId, 'shared-external-1');
  const source = sourceJson('bound-shared', [hearing(target.rootPath, 301, { case_id: 'bound', caseno: '（2099）共享001号' })]);
  const result = await importBusinessControlDeadlines(source, true);
  assert.equal(result.items[0].action, 'skipped');
  assert.match(result.items[0].reason, /共享|绑定/);
  assert.equal(listDeadlines(caseId).length, 1, '文件导入不得增加本地节点');

  const shared: DeadlineRecord = { ...local, id: 'shared-301', title: '共享总控节点', eventDate: '2099-12-01', sourceKind: 'shared' };
  const dashboard = getDashboardData([shared]);
  const visible = [...dashboard.upcomingDeadlines, ...dashboard.overdueItems].filter(item => item.caseId === caseId);
  assert.deepEqual(visible.map(item => item.id), ['shared-301']);
});
