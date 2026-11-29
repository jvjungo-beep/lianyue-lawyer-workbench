import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-business-control-'));
process.env.CASE_STORAGE_ROOT = root;

const { createNewCase, closeAllCaseWatchers } = await import('../caseManager.js');
const { importBusinessControlDeadlines } = await import('../businessControlImport.js');
const { listDeadlines } = await import('../workflowService.js');

after(async () => {
  await closeAllCaseWatchers();
  fs.rmSync(root, { recursive: true, force: true });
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
