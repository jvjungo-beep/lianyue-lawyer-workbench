import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getAllValidFolderPaths, type IntakeStagedItem } from '@litigation/shared';
import { removeTempDir } from './helpers/winCompat.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-guidance-'));
process.env.CASE_STORAGE_ROOT = root;

const { createNewCase, closeAllCaseWatchers } = await import('../caseManager.js');
const { applyIntakeGuidance, applyIntakeGuidanceUpdates, scopeIntakeGuidanceUpdates } = await import('../intakeEngine.js');

after(async () => {
  await closeAllCaseWatchers();
  await removeTempDir(root);
});

const VALID_FOLDER = getAllValidFolderPaths('civil_first')[0].path;
const INBOX_FOLDER = '06_待确认收件箱/待人工复核归档';

function seedStagedItem(intakeId: string): void {
  const dir = path.join(root, '.intake_staging', intakeId);
  fs.mkdirSync(dir, { recursive: true });
  const item: IntakeStagedItem = {
    intakeId,
    originalFileName: '开庭传票.pdf',
    ext: '.pdf',
    sizeBytes: 10,
    pageCount: 1,
    extractedCaseNumber: '',
    extractedCourt: '上海市徐汇区人民法院',
    extractedParties: ['甲公司'],
    extractedCauseOfAction: '买卖合同纠纷',
    docType: '开庭传票',
    docDate: '',
    summary: '测试材料',
    suggestedFileName: '开庭传票.pdf',
    matchedCaseId: null,
    matchedCaseName: null,
    matchConfidence: 0,
    matchReason: '尚未匹配到已有案件',
    matchMethod: 'none',
    targetFolderPath: INBOX_FOLDER,
    status: 'staged'
  };
  fs.writeFileSync(
    path.join(dir, 'bundle.json'),
    JSON.stringify(
      {
        item,
        rawFileName: '开庭传票.pdf',
        mimeType: 'application/pdf',
        sha256: 'sha-test',
        pages: [{ pageNumber: 1, text: '测试正文' }]
      },
      null,
      2
    ),
    'utf-8'
  );
}

function readStagedItem(intakeId: string): IntakeStagedItem {
  const bundlePath = path.join(root, '.intake_staging', intakeId, 'bundle.json');
  return (JSON.parse(fs.readFileSync(bundlePath, 'utf-8')) as { item: IntakeStagedItem }).item;
}

test('valid reassignment updates the item and persists the bundle', () => {
  const created = createNewCase({ caseName: '甲公司诉乙公司买卖合同纠纷' });
  seedStagedItem('intake_ok01');
  const res = applyIntakeGuidanceUpdates(
    [
      {
        intakeId: 'intake_ok01',
        matchedCaseId: created.profile.caseId,
        targetFolderPath: VALID_FOLDER,
        suggestedBaseName: '[20260101]_开庭传票_甲公司',
        matchReason: '律师在对话中明确指定'
      }
    ],
    ['intake_ok01']
  );
  assert.equal(res.rejected.length, 0);
  assert.equal(res.applied.length, 1);
  const item = res.items.find((it) => it.intakeId === 'intake_ok01')!;
  assert.equal(item.matchedCaseId, created.profile.caseId);
  assert.equal(item.matchedCaseName, '甲公司诉乙公司买卖合同纠纷');
  assert.equal(item.matchMethod, 'llm');
  assert.equal(item.targetFolderPath, VALID_FOLDER);
  assert.equal(item.suggestedFileName, '[20260101]_开庭传票_甲公司.pdf');
  assert.equal(item.matchReason, '律师在对话中明确指定');
  assert.ok(res.applied[0].summary.includes('改判至'));
  // Persisted on disk, so the subsequent commit picks up the guided values.
  assert.equal(readStagedItem('intake_ok01').matchedCaseId, created.profile.caseId);
});

test('hallucinated intakeId is rejected without touching real items', () => {
  seedStagedItem('intake_ok02');
  const res = applyIntakeGuidanceUpdates(
    [{ intakeId: 'intake_ghost', matchedCaseId: null, matchReason: '幻觉材料' }],
    ['intake_ok02']
  );
  assert.equal(res.applied.length, 0);
  assert.equal(res.rejected.length, 1);
  assert.equal(res.rejected[0].intakeId, 'intake_ghost');
  assert.equal(res.items[0].matchedCaseId, null);
});

test('unknown caseId rejects the whole update and keeps the bundle unchanged', () => {
  const created = createNewCase({ caseName: '真实存在的案件' });
  seedStagedItem('intake_ok03');
  const res = applyIntakeGuidanceUpdates(
    [
      {
        intakeId: 'intake_ok03',
        matchedCaseId: 'case_not_exist',
        targetFolderPath: VALID_FOLDER
      }
    ],
    ['intake_ok03']
  );
  assert.equal(res.applied.length, 0);
  assert.equal(res.rejected.length, 1);
  assert.ok(res.rejected[0].reason.includes('不存在'));
  const onDisk = readStagedItem('intake_ok03');
  assert.equal(onDisk.matchedCaseId, null);
  // Even the otherwise-legal folder in the same update must not be applied.
  assert.equal(onDisk.targetFolderPath, INBOX_FOLDER);
  assert.ok(created.profile.caseId);
});

test('illegal folder path is rejected', () => {
  seedStagedItem('intake_ok04');
  const res = applyIntakeGuidanceUpdates(
    [{ intakeId: 'intake_ok04', targetFolderPath: '99_不存在的目录' }],
    ['intake_ok04']
  );
  assert.equal(res.applied.length, 0);
  assert.equal(res.rejected.length, 1);
  assert.ok(res.rejected[0].reason.includes('合法目录'));
});

test('null matchedCaseId detaches the material from its case', () => {
  const created = createNewCase({ caseName: '待解除匹配的案件' });
  seedStagedItem('intake_ok05');
  applyIntakeGuidanceUpdates([{ intakeId: 'intake_ok05', matchedCaseId: created.profile.caseId }], ['intake_ok05']);
  const res = applyIntakeGuidanceUpdates(
    [{ intakeId: 'intake_ok05', matchedCaseId: null, matchReason: '律师指出匹配错误' }],
    ['intake_ok05']
  );
  assert.equal(res.applied.length, 1);
  const item = res.items[0];
  assert.equal(item.matchedCaseId, null);
  assert.equal(item.matchedCaseName, null);
  assert.equal(item.matchConfidence, 0);
  assert.equal(item.matchMethod, 'none');
  assert.equal(item.matchReason, '律师指出匹配错误');
});

test('reassigning to an existing case clears any stale new-case suggestion', () => {
  const created = createNewCase({ caseName: '覆盖新案建议的案件' });
  seedStagedItem('intake_ok06');
  applyIntakeGuidanceUpdates(
    [
      {
        intakeId: 'intake_ok06',
        matchedCaseId: null,
        suggestedNewCase: {
          caseName: '丙公司诉丁公司新案',
          caseNumber: '',
          court: '',
          causeOfAction: '',
          ourPosition: 'plaintiff',
          ourParties: [],
          opponentParties: []
        }
      }
    ],
    ['intake_ok06']
  );
  const res = applyIntakeGuidanceUpdates([{ intakeId: 'intake_ok06', matchedCaseId: created.profile.caseId }], [
    'intake_ok06'
  ]);
  assert.equal(res.items[0].suggestedNewCase, undefined);
});

test('duplicate updates for one item only apply the first', () => {
  seedStagedItem('intake_ok07');
  const res = applyIntakeGuidanceUpdates(
    [
      { intakeId: 'intake_ok07', suggestedBaseName: '第一份指令' },
      { intakeId: 'intake_ok07', suggestedBaseName: '第二份指令' }
    ],
    ['intake_ok07']
  );
  assert.equal(res.applied.length, 1);
  assert.equal(res.rejected.length, 1);
  assert.equal(res.items[0].suggestedFileName, '第一份指令.pdf');
});

test('updates without any actionable field are rejected', () => {
  seedStagedItem('intake_ok08');
  const res = applyIntakeGuidanceUpdates([{ intakeId: 'intake_ok08' }], ['intake_ok08']);
  assert.equal(res.applied.length, 0);
  assert.equal(res.rejected.length, 1);
  assert.ok(res.rejected[0].reason.includes('未包含'));
});

test('empty updates leave items untouched (pure Q&A turn)', () => {
  seedStagedItem('intake_ok09');
  const res = applyIntakeGuidanceUpdates([], ['intake_ok09']);
  assert.equal(res.items.length, 1);
  assert.equal(res.applied.length, 0);
  assert.equal(res.rejected.length, 0);
});

test('guidance without staged materials replies immediately without a model', async () => {
  const res = await applyIntakeGuidance({ message: '把这份归到张三案', history: [], intakeIds: ['intake_none'] });
  assert.ok(res.reply.includes('没有可指导的暂存材料'));
  assert.equal(res.items.length, 0);
  assert.equal(res.applied.length, 0);
});

test('blank message never reaches the model', async () => {
  const res = await applyIntakeGuidance({ message: '   ', history: [], intakeIds: [] });
  assert.ok(res.reply.includes('请告诉我'));
});

test('改判案件时只认新目标案件的真实目录，拒绝旧案独有目录', () => {
  const old = createNewCase({ caseName: '仿真原案件' });
  const next = createNewCase({ caseName: '仿真正确案件' });
  fs.mkdirSync(path.join(old.rootPath, '原案材料'));
  fs.mkdirSync(path.join(next.rootPath, '法院文件新目录'));
  const id = 'intake_reassign_folder';
  seedStagedItem(id);
  applyIntakeGuidanceUpdates([{ intakeId: id, matchedCaseId: old.profile.caseId, targetFolderPath: '原案材料' }], [id]);
  const wrong = applyIntakeGuidanceUpdates([{ intakeId: id, matchedCaseId: next.profile.caseId, targetFolderPath: '原案材料' }], [id]);
  assert.equal(wrong.applied.length, 0);
  assert.equal(wrong.items[0].matchedCaseId, old.profile.caseId);
  const right = applyIntakeGuidanceUpdates([{ intakeId: id, matchedCaseId: next.profile.caseId, targetFolderPath: '法院文件新目录' }], [id]);
  assert.equal(right.applied.length, 1);
  assert.equal(right.items[0].matchedCaseId, next.profile.caseId);
});

test('R11 服务端只返回选中材料的允许字段，越界/锁定字段丢弃，空选不调用模型', async () => {
  seedStagedItem('intake_r11_a');
  seedStagedItem('intake_r11_b');
  const scoped = scopeIntakeGuidanceUpdates([
    { intakeId: 'intake_r11_a', suggestedBaseName: '仅改第一件名称', matchedCaseId: 'case_hack', targetFolderPath: '04_法院程序文件/03_裁定书与判决书' },
    { intakeId: 'intake_r11_b', suggestedBaseName: '未选第二件也要改' }
  ], ['intake_r11_a'], [{
    intakeId: 'intake_r11_a',
    allowedFields: ['suggestedBaseName'],
    lockedFields: ['matchedCaseId', 'targetFolderPath', 'matchReason', 'suggestedNewCase']
  }]);
  assert.equal(scoped.updates.length, 1);
  assert.equal(scoped.updates[0].intakeId, 'intake_r11_a');
  assert.equal(scoped.updates[0].suggestedBaseName, '仅改第一件名称');
  assert.equal(scoped.updates[0].matchedCaseId, undefined);
  assert.equal(scoped.updates[0].targetFolderPath, undefined);
  assert.ok(scoped.rejected.some((item) => item.intakeId === 'intake_r11_a' && /锁定|允许/.test(item.reason)));
  assert.ok(scoped.rejected.some((item) => item.intakeId === 'intake_r11_b' && /未被选中/.test(item.reason)));

  const applied = applyIntakeGuidanceUpdates(scoped.updates, ['intake_r11_a']);
  assert.equal(applied.items.find((it) => it.intakeId === 'intake_r11_a')?.suggestedFileName, '仅改第一件名称.pdf');
  assert.equal(applied.items.find((it) => it.intakeId === 'intake_r11_a')?.matchedCaseId, null);
  assert.equal(readStagedItem('intake_r11_b').suggestedFileName, '开庭传票.pdf', '未选件完全不变');

  const oldBatch = await applyIntakeGuidance({
    message: '把两份都改名', history: [], intakeIds: ['intake_r11_a', 'intake_r11_b']
  });
  assert.match(oldBatch.reply, /旧客户端未提供允许字段范围，已停用批量指导/);
  assert.equal(oldBatch.applied.length, 0);
  const empty = await applyIntakeGuidance({ message: '空选择不应调用模型', history: [], intakeIds: [], items: [] });
  assert.match(empty.reply, /没有可指导的暂存材料/);
});
