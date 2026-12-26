import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { removeTempDir } from './helpers/winCompat.js';
import { strToU8, zipSync } from 'fflate';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-business-control-'));
process.env.CASE_STORAGE_ROOT = root;

const { createNewCase, closeAllCaseWatchers } = await import('../caseManager.js');
const { getCaseRow } = await import('../db.js');
const { importBusinessControlDeadlines } = await import('../businessControlImport.js');
const { createDeadline, deleteDeadline, editDeadline, findImportedDeadline, listDeadlines, rescheduleDeadline } = await import('../workflowService.js');

after(async () => {
  await closeAllCaseWatchers();
  await removeTempDir(root);
});

function writeRecords(records: unknown[]): string {
  const file = path.join(root, 'deadlines.json');
  fs.writeFileSync(file, JSON.stringify({ schema_version: 2, records }), 'utf-8');
  return file;
}

function hearing(casePath: string, overrides: Record<string, unknown> = {}) {
  return {
    id: 1,
    caseno: '（2026）湘0103民初22274号',
    case_name: '测试案件',
    event: '开庭',
    date: '2026-12-09',
    time: '10:30',
    place: '测试法院 第一审判庭',
    our_side: '测试当事人（原告）',
    status: 'pending',
    notes: '测试开庭',
    source: '测试总控',
    added_at: '2026-11-20 20:25:16',
    case_id: 'external-case-1',
    case_path: casePath,
    ...overrides
  };
}

test('目录优先于重复案号，dry-run 不写入且重复同步不重复建节点', async () => {
  const target = createNewCase({ caseName: '目标案件', caseNumber: '（2026）湘0103民初22274号' });
  createNewCase({ caseName: '同案号其他目录', caseNumber: '（2026）湘0103民初22274号' });
  const source = writeRecords([hearing(target.rootPath)]);
  const preview = await importBusinessControlDeadlines(source, false);
  assert.equal(preview.items[0].targetCaseId, target.profile.caseId);
  assert.equal(listDeadlines(target.profile.caseId).length, 0);
  const first = await importBusinessControlDeadlines(source, true);
  assert.equal(first.items[0].action, 'created');
  assert.equal(listDeadlines(target.profile.caseId).length, 1);
  const second = await importBusinessControlDeadlines(source, true);
  assert.equal(second.items[0].action, 'existing');
  assert.equal(listDeadlines(target.profile.caseId).length, 1);
});

test('重复表格来源、人工修改与删除后再次同步均不制造重复开庭冲突', async () => {
  const target = createNewCase({ caseName: '重复导入核对案', caseNumber: '（2026）湘0103民初22274号' });
  const tableA = writeRecords([hearing(target.rootPath, { id: 91, case_id: 'table-source-a', place: '甲法院 第一庭' })]);
  const first = await importBusinessControlDeadlines(tableA, true);
  assert.equal(first.items[0].action, 'created');
  assert.equal(listDeadlines(target.profile.caseId).length, 1);

  // 同一开庭从另一份表格导入：编号不同、地点写法略异，仍按同案同类型同日期同时间合并。
  writeRecords([hearing(target.rootPath, { id: 92, case_id: 'table-source-b', place: '甲法院第一庭' })]);
  const duplicate = await importBusinessControlDeadlines(tableA, true);
  assert.equal(duplicate.items[0].action, 'existing');
  assert.equal(listDeadlines(target.profile.caseId).length, 1);

  const deadline = listDeadlines(target.profile.caseId)[0];
  editDeadline(deadline.id, { expectedUpdatedAt: deadline.updatedAt, title: '律师核对后的开庭' });
  writeRecords([hearing(target.rootPath, { id: 91, case_id: 'table-source-a', place: '甲法院 第一庭', notes: '总控备注变化' })]);
  const preserved = await importBusinessControlDeadlines(tableA, true);
  assert.equal(preserved.items[0].action, 'existing');
  assert.match(preserved.items[0].reason || '', /本地修改/);
  assert.equal(listDeadlines(target.profile.caseId)[0].title, '律师核对后的开庭');

  const edited = listDeadlines(target.profile.caseId)[0];
  deleteDeadline(edited.id, edited.updatedAt);
  writeRecords([hearing(target.rootPath, { id: 91, case_id: 'table-source-a', place: '甲法院 第一庭' })]);
  const afterDelete = await importBusinessControlDeadlines(tableA, true);
  assert.equal(afterDelete.items[0].action, 'existing');
  assert.match(afterDelete.items[0].reason || '', /删除/);
  assert.equal(listDeadlines(target.profile.caseId).length, 0);

  writeRecords([hearing(target.rootPath, { id: 93, case_id: 'table-source-c' })]);
  assert.equal((await importBusinessControlDeadlines(tableA, false)).items[0].action, 'existing');
  assert.equal(findImportedDeadline('business-control:table-source-c:93', target.profile.caseId), null);
  assert.equal((await importBusinessControlDeadlines(tableA, true)).items[0].action, 'existing');
  assert.equal(findImportedDeadline('business-control:table-source-c:93', target.profile.caseId)?.deleted, true);
  assert.equal(listDeadlines(target.profile.caseId).length, 0);

  // The secondary source changes to a different time. Repeated imports keep exactly one new slot.
  writeRecords([hearing(target.rootPath, { id: 93, case_id: 'table-source-c', time: '15:00' })]);
  assert.equal((await importBusinessControlDeadlines(tableA, true)).items[0].action, 'created');
  assert.equal((await importBusinessControlDeadlines(tableA, true)).items[0].action, 'existing');
  assert.deepEqual(listDeadlines(target.profile.caseId).map(item => item.eventTime), ['15:00']);
});

test('律师手动改期后新来源识别原庭期，同日其他来源事项分别保留', async () => {
  const target = createNewCase({ caseName: '人工改期与独立事项测试', caseNumber: '（2026）湘0103民初22274号' });
  const caseId = target.profile.caseId;
  const original = createDeadline({ caseId, eventType: '开庭', title: '手动登记', eventDate: '2026-12-09', eventTime: '10:30' });
  rescheduleDeadline(original.id, '2026-12-10', '11:00', original.updatedAt);
  const source = writeRecords([
    hearing(target.rootPath, { id: 41, case_id: 'manual-original' }),
    hearing(target.rootPath, { id: 42, case_id: 'manual-original', event: '保全到期', time: '', property_summary: '房产' }),
    hearing(target.rootPath, { id: 43, case_id: 'manual-original', event: '保全到期', time: '', property_summary: '银行账户' })
  ]);
  const result = await importBusinessControlDeadlines(source, true);
  assert.deepEqual(result.items.map(item => item.action), ['existing', 'created', 'created']);
  const records = listDeadlines(caseId);
  assert.equal(records.find(item => item.id === original.id)?.eventDate, '2026-12-10');
  assert.deepEqual(new Set(records.filter(item => item.eventType === '保全到期').map(item => item.propertySummary)), new Set(['房产', '银行账户']));
});

test('唯一案号可匹配既有案件并按总控更新时间', async () => {
  const caseNumber = '（2025）粤0309民初52176号';
  const target = createNewCase({ caseName: '案号匹配案件', caseNumber });
  const source = writeRecords([hearing('/不存在/卷宗目录', { caseno: caseNumber, case_id: 'external-unique-number' })]);
  const first = await importBusinessControlDeadlines(source, true);
  assert.equal(first.items[0].targetCaseId, target.profile.caseId);
  assert.equal(first.items[0].action, 'created');
  assert.equal(listDeadlines(target.profile.caseId)[0].operationId, 'business-control:external-unique-number:1');
  writeRecords([hearing('/不存在/卷宗目录', { caseno: caseNumber, case_id: 'external-unique-number', time: '15:00', notes: '改期后的庭期' })]);
  const updated = await importBusinessControlDeadlines(source, true);
  assert.equal(updated.items[0].action, 'updated');
  const nodes = listDeadlines(target.profile.caseId);
  assert.equal(nodes.length, 1);
  assert.equal(nodes[0].eventTime, '15:00');
  assert.match(nodes[0].notes || '', /改期后的庭期/);
});

test('未登记但真实存在的卷宗可先登记再导入，无法匹配的仅跳过', async () => {
  const folder = path.join(root, '现有卷宗');
  fs.mkdirSync(folder, { recursive: true });
  const caseNumber = '（2026）粤19民初168号';
  const source = writeRecords([
    hearing(folder, { id: 2, case_id: 'external-case-2', caseno: caseNumber }),
    hearing('/不存在/无法登记', { id: 3, case_id: 'external-case-3', caseno: '（2024）无对应案号' })
  ]);
  const result = await importBusinessControlDeadlines(source, true);
  assert.equal(result.items[0].action, 'register-and-create');
  assert.equal(result.items[1].action, 'skipped');
  const targetCaseId = result.items[0].targetCaseId!;
  assert.equal(listDeadlines(targetCaseId).length, 1);
  assert.equal(listDeadlines(targetCaseId)[0].operationId, 'business-control:external-case-2:2');
});

test('未登记卷宗按案号区分民事和刑事，案号无法判断时不默认民事', async () => {
  const civilDir = path.join(root, '民事卷宗');
  const criminalDir = path.join(root, '刑事卷宗');
  const unknownDir = path.join(root, '未知卷宗');
  fs.mkdirSync(civilDir);
  fs.mkdirSync(criminalDir);
  fs.mkdirSync(unknownDir);
  const source = writeRecords([
    hearing(civilDir, { id: 11, case_id: 'cat-civil', caseno: '（2026）粤0304民初1号', case_name: '民事卷宗' }),
    hearing(criminalDir, { id: 12, case_id: 'cat-crime', caseno: '（2026）粤0304刑初2号', case_name: '刑事卷宗' }),
    hearing(unknownDir, { id: 13, case_id: 'cat-unknown', caseno: '（2026）粤0304号', case_name: '未知卷宗' })
  ]);
  const result = await importBusinessControlDeadlines(source, true);
  assert.deepEqual(result.items.map((item) => item.action), ['register-and-create', 'register-and-create', 'skipped']);
  assert.equal(getCaseRow(result.items[0].targetCaseId!)?.profile.businessCategory, 'civil');
  assert.equal(getCaseRow(result.items[1].targetCaseId!)?.profile.businessCategory, 'criminal');
  assert.equal(result.items[2].needsCaseSelection, true);
  assert.match(result.items[2].reason, /业务类型/);
});

function buildMinimalXlsx(sheets: Array<{ name: string; rows: string[][] }>, rawSharedStrings = false): Uint8Array {
  const strings: string[] = [];
  const strMap = new Map<string, number>();
  const getIdx = (val: string) => {
    const existing = strMap.get(val);
    if (existing !== undefined) return existing;
    const idx = strings.length;
    strings.push(val);
    strMap.set(val, idx);
    return idx;
  };
  const esc = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const colName = (idx: number) => {
    let n = idx + 1;
    let out = '';
    while (n > 0) {
      const rem = (n - 1) % 26;
      out = String.fromCharCode(65 + rem) + out;
      n = Math.floor((n - 1) / 26);
    }
    return out;
  };

  const files: Record<string, Uint8Array> = {};
  const wbSheetsXml: string[] = [];
  const relsXml: string[] = [];

  sheets.forEach((sheet, sheetIdx) => {
    const num = sheetIdx + 1;
    const rowsXml = sheet.rows
      .map((row, rIdx) => {
        const cellsXml = row
          .map((cell, cIdx) => {
            if (!cell) return '';
            const sIdx = getIdx(cell);
            return `<c r="${colName(cIdx)}${rIdx + 1}" t="s"><v>${sIdx}</v></c>`;
          })
          .join('');
        return `<row r="${rIdx + 1}">${cellsXml}</row>`;
      })
      .join('');
    files[`xl/worksheets/sheet${num}.xml`] = strToU8(
      `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rowsXml}</sheetData></worksheet>`
    );
    wbSheetsXml.push(`<sheet name="${esc(sheet.name)}" sheetId="${num}" r:id="rId${num}"/>`);
    relsXml.push(
      `<Relationship Id="rId${num}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${num}.xml"/>`
    );
  });

  const sstXml = strings.map((s) => `<si><t>${rawSharedStrings ? s : esc(s)}</t></si>`).join('');
  files['xl/sharedStrings.xml'] = strToU8(
    `<?xml version="1.0" encoding="UTF-8"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${strings.length}" uniqueCount="${strings.length}">${sstXml}</sst>`
  );
  files['xl/workbook.xml'] = strToU8(
    `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${wbSheetsXml.join('')}</sheets></workbook>`
  );
  files['xl/_rels/workbook.xml.rels'] = strToU8(
    `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${relsXml.join('')}</Relationships>`
  );
  return zipSync(files);
}

test('支持只读解析开庭与财产保全 Excel 表、自动备份数据库且绝不推算法定保全期限', async () => {
  const hearingCase = createNewCase({ caseName: '甲公司诉乙公司买卖合同纠纷', caseNumber: '（2026）粤0304民初9001号' });
  const presCase = createNewCase({ caseName: '甲公司诉丙公司保全执行案', caseNumber: '（2026）粤0304执保888号' });
  const overrideCase = createNewCase({ caseName: '人工指定关联案件' });

  const xlsxPath = path.join(root, '待开庭与保全排期汇总.xlsx');
  const xlsxBytes = buildMinimalXlsx([
    {
      name: '待开庭',
      rows: [
        ['序号', '开庭日期', '时间', '案号', '案由', '法院', '法庭', '我方当事人', '对方当事人'],
        ['1', '2099-12-08', '10:30', '（2026）粤0304民初9001号', '买卖合同纠纷', '福田区人民法院', '第六审判庭', '甲公司', '乙公司'],
        ['2', '2099-12-18', '08:45', '（2026）未登记案号1号', '服务合同纠纷', '高新区法院', '第三法庭', '甲公司', '丁公司']
      ]
    },
    {
      name: '已开庭',
      rows: [
        ['开庭日期', '案号', '案由'],
        ['2026-08-01', '（2026）粤0304民初9001号', '不应重复导入的历史已开庭']
      ]
    },
    {
      name: '保全期限',
      rows: [
        ['对方当事人', '管辖法院', '保全起止时间', '保全期限', '保全金额', '案号'],
        ['丙公司（明确区间）', '福田法院', '2026/01/01-2099/12/20', '一年', '500000', '（2026）粤0304执保888号'],
        ['戊公司（仅有起算和期限）', '龙华法院', '2026/01/01', '一年', '300000', '（2026）粤0309执保999号'],
        ['己公司（已撤诉）', '南山法院', '已撤诉', '', '100000', '（2026）粤0305执保111号']
      ]
    }
  ]);
  fs.writeFileSync(xlsxPath, xlsxBytes);
  const originalContent = fs.readFileSync(xlsxPath);

  const dryRun = await importBusinessControlDeadlines(xlsxPath, { apply: false });
  assert.equal(dryRun.createdCount, 2);
  assert.equal(dryRun.needsSelectionCount, 1);
  const missingExpiryItem = dryRun.items.find((i) => i.caseName.includes('戊公司'));
  assert.equal(missingExpiryItem?.action, 'skipped');
  assert.match(missingExpiryItem?.reason || '', /不推算法定保全期限/);
  assert.equal(dryRun.items.some((i) => i.caseName.includes('已开庭')), false);

  const overrideTarget = dryRun.items.find((i) => i.needsCaseSelection);
  assert.ok(overrideTarget);
  const applied = await importBusinessControlDeadlines(xlsxPath, {
    apply: true,
    caseOverrides: { [overrideTarget.recordKey]: overrideCase.profile.caseId }
  });
  assert.equal(applied.createdCount, 3);
  assert.ok(applied.backupPath && fs.existsSync(applied.backupPath));
  assert.equal(Buffer.compare(fs.readFileSync(xlsxPath), originalContent), 0);

  const presDeadlines = listDeadlines(presCase.profile.caseId);
  assert.equal(presDeadlines.length, 1);
  assert.equal(presDeadlines[0].eventType, '保全到期');
  assert.equal(presDeadlines[0].eventDate, '2099-12-20');
  assert.deepEqual(presDeadlines[0].remindBeforeDays, [30, 15, 7, 1]);
  assert.equal(listDeadlines(hearingCase.profile.caseId).length, 1);
  assert.equal(listDeadlines(overrideCase.profile.caseId).length, 1);

  // Repeat apply must be idempotent
  const second = await importBusinessControlDeadlines(xlsxPath, {
    apply: true,
    caseOverrides: { [overrideTarget.recordKey]: overrideCase.profile.caseId }
  });
  assert.equal(second.createdCount, 0);
  assert.equal(second.existingCount, 3);
});

test('业务总控 Excel 复用单遍 XML 解码，非法数字引用明确返回 400', async () => {
  createNewCase({ caseName: 'XML 单遍解码目标', caseNumber: '（2026）粤0304民初6001号' });
  const source = path.join(root, '实体引用排期.xlsx');
  const rows = [
    ['开庭日期', '时间', '案号', '案由', '法院'],
    ['2099-12-08', '10:30', '（2026）粤0304民初6001号', 'A&amp;#66;&#67;&#x44;', '测试法院']
  ];
  fs.writeFileSync(source, buildMinimalXlsx([{ name: '待开庭', rows }], true));
  const result = await importBusinessControlDeadlines(source, false);
  assert.match(result.items[0].caseName, /A&#66;CD/);
  assert.doesNotMatch(result.items[0].caseName, /ABCD/);

  for (const entity of ['&#xD800;', '&#x110000;']) {
    const invalidRows = [rows[0], [...rows[1].slice(0, 3), entity, '测试法院']];
    fs.writeFileSync(source, buildMinimalXlsx([{ name: '待开庭', rows: invalidRows }], true));
    await assert.rejects(importBusinessControlDeadlines(source, false), (error) => {
      assert.equal((error as { statusCode?: number })?.statusCode, 400);
      return true;
    });
  }
});
