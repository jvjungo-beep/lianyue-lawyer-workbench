import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const storage = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-intake-hearing-')));
process.env.CASE_STORAGE_ROOT = storage;
const { createNewCase, closeAllCaseWatchers, computeSha256 } = await import('../caseManager.js');
const { analyzeIntakeFiles, commitIntakeAssignments, commitIntakeTodoOnly, listStagedIntakeItems, openStagedIntakeOriginal } = await import('../intakeEngine.js');
const { classifyAndArchiveDocument } = await import('../archiveEngine.js');
const { runtimeConfig } = await import('../config.js');
const { listStandaloneTodos } = await import('../standaloneTodoService.js');
const { getDb, getDocument, getDocumentPages, listCases, listDocuments, saveDocumentPages } = await import('../db.js');

after(async () => {
  await closeAllCaseWatchers();
  fs.rmSync(storage, { recursive: true, force: true });
});

function stageHearing(intakeId: string) {
  const itemDir = path.join(storage, '.intake_staging', intakeId);
  fs.mkdirSync(itemDir, { recursive: true });
  const rawFileName = '虚拟传票.txt';
  const raw = Buffer.from('虚构传票内容；本院定于2030年1月2日09:30开庭。');
  fs.writeFileSync(path.join(itemDir, rawFileName), raw);
  const folderPath = '06_待确认收件箱/待人工复核归档';
  const bundle = {
    rawFileName,
    mimeType: 'text/plain',
    sha256: computeSha256(raw),
    pages: [{ pageNumber: 1, startLine: 1, endLine: 1, text: raw.toString(), locatorType: 'line_range' }],
    item: {
      intakeId, originalFileName: rawFileName, ext: '.txt', sizeBytes: raw.length,
      pageCount: 1, parseStatus: 'ready', parseMethod: 'plain_text',
      extractedCaseNumber: '', extractedCourt: '虚拟法院', extractedParties: [], extractedCauseOfAction: '',
      docType: '开庭传票', docDate: '', summary: '虚拟传票', suggestedFileName: '虚拟传票.txt',
      matchedCaseId: undefined, matchedCaseName: undefined, matchConfidence: 1,
      matchReason: '虚拟测试', matchMethod: 'manual', targetFolderPath: folderPath, status: 'staged',
      hearing: { eventType: '开庭', title: '开庭', eventDate: '2030-01-02', eventTime: '09:30', sourcePage: 1, sourceLabel: '第1页', quote: raw.toString() }
    }
  };
  fs.writeFileSync(path.join(itemDir, 'bundle.json'), JSON.stringify(bundle));

  return { itemDir, folderPath };
}

test('收材料已提交后 hearing 写入失败仍返回 ok=true+hearingError，不把已入卷材料伪装为失败', async () => {
  const { rootPath, profile } = createNewCase({ caseName: '虚拟收材料hearing补偿' });
  const intakeId = 'intake_virtual_hearing_failure';
  const { itemDir, folderPath } = stageHearing(intakeId);
  const [reminder] = commitIntakeTodoOnly(intakeId).todos;
  const result = await commitIntakeAssignments([{ intakeId, caseId: profile.caseId, targetFolderPath: folderPath, confirmHearing: true }], async () => {
    throw new Error('mock hearing database failure');
  });
  assert.equal(result.results.length, 1);
  const committed = result.results[0];
  assert.equal(committed.ok, true);
  assert.equal(committed.caseId, profile.caseId);
  assert.ok(committed.docId);
  assert.match(committed.hearingError || '', /mock hearing database failure/);
  assert.ok(getDocument(committed.docId!));
  assert.ok(listStandaloneTodos().some((item) => item.id === reminder.id), '节点登记失败时保留原提醒');
  assert.equal(fs.existsSync(path.join(rootPath, folderPath, '虚拟传票.txt')), true);
  assert.equal(fs.existsSync(itemDir), false, '提交成功后清理暂存，避免用户重试造成重复材料');
});

test('暂存原件指纹不符时拒绝归档，并避免创建空案卷', async () => {
  const intakeId = 'intake_changed_before_create';
  const itemDir = path.join(storage, '.intake_staging', intakeId);
  fs.mkdirSync(itemDir, { recursive: true });
  fs.writeFileSync(path.join(itemDir, '材料.txt'), '已经变化的仿真材料');
  fs.writeFileSync(path.join(itemDir, 'bundle.json'), JSON.stringify({
    rawFileName: '材料.txt', sha256: computeSha256(Buffer.from('原始仿真材料')),
    item: { originalFileName: '材料.txt', ext: '.txt' }
  }));
  const before = listCases().length;
  const { results } = await commitIntakeAssignments([{ intakeId, targetFolderPath: '06_待确认收件箱/待人工复核归档', createNewCase: {
    caseName: '不应创建的空案件', caseNumber: '', court: '', causeOfAction: '', ourPosition: 'plaintiff', ourParties: [], opponentParties: []
  } }]);
  assert.match(results[0].error || '', /指纹已变化/);
  assert.equal(listCases().length, before);
  assert.ok(fs.existsSync(itemDir));
});

test('同一暂存项并发只能入卷一次，案件庭期写入后才办结原提醒', async () => {
  const first = createNewCase({ caseName: '仿真入卷第一个案件' });
  const second = createNewCase({ caseName: '仿真入卷第二个案件' });
  const intakeId = 'intake_concurrent_assignment';
  const { folderPath } = stageHearing(intakeId);
  const [reminder] = commitIntakeTodoOnly(intakeId).todos;
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  const inProgress = commitIntakeAssignments(
    [{ intakeId, caseId: first.profile.caseId, targetFolderPath: folderPath, confirmHearing: true }],
    () => pending
  );
  try {
    const competing = await commitIntakeAssignments([{ intakeId, caseId: second.profile.caseId, targetFolderPath: folderPath }]);
    assert.equal(competing.results[0].ok, false);
    assert.match(competing.results[0].error || '', /正在归档/);
    assert.ok(listStandaloneTodos().some((item) => item.id === reminder.id));
  } finally {
    release();
    const { results } = await inProgress;
    assert.equal(results[0].ok, true);
  }
  assert.ok(!listStandaloneTodos().some((item) => item.id === reminder.id));
  assert.equal(fs.existsSync(path.join(second.rootPath, folderPath, '虚拟传票.txt')), false);
});

test('用户只归档材料时，已有未立项庭期仍保留', async () => {
  const { profile } = createNewCase({ caseName: '仿真只归档材料' });
  const intakeId = 'intake_archive_without_hearing';
  const { folderPath } = stageHearing(intakeId);
  const [reminder] = commitIntakeTodoOnly(intakeId).todos;
  const { results } = await commitIntakeAssignments([{ intakeId, caseId: profile.caseId, targetFolderPath: folderPath }]);
  assert.equal(results[0].ok, true);
  assert.ok(listStandaloneTodos().some((item) => item.id === reminder.id));
});

test('归档页索引写入失败时回滚文件和登记，保留暂存原件供重试', async () => {
  const { rootPath, profile } = createNewCase({ caseName: '仿真索引写入失败' });
  const intakeId = 'intake_failed_index_write';
  const { itemDir, folderPath } = stageHearing(intakeId);
  const assignment = { intakeId, caseId: profile.caseId, targetFolderPath: folderPath };
  const db = getDb();
  db.exec("CREATE TEMP TRIGGER reject_test_page BEFORE INSERT ON document_pages BEGIN SELECT RAISE(ABORT, 'simulated index failure'); END");
  try {
    const { results } = await commitIntakeAssignments([assignment]);
    assert.equal(results[0].ok, false);
    assert.match(results[0].error || '', /simulated index failure/);
    assert.deepEqual(listDocuments(profile.caseId), []);
    assert.equal(fs.existsSync(path.join(rootPath, folderPath, '虚拟传票.txt')), false);
    assert.ok(fs.existsSync(path.join(itemDir, '虚拟传票.txt')));
  } finally {
    db.exec('DROP TRIGGER reject_test_page');
  }
  const { results } = await commitIntakeAssignments([assignment]);
  assert.equal(results[0].ok, true);
  assert.equal(results[0].duplicate, undefined);
  assert.equal(getDocumentPages(results[0].docId!).length, 1);
});

test('磁盘原件缺失或内容已变化时不能把新入卷的同哈希材料丢弃', async () => {
  for (const change of ['missing', 'changed']) {
    const { rootPath, profile } = createNewCase({ caseName: `仿真旧文书状态 ${change}` });
    const oldId = `intake_dedup_${change}_old`;
    const { folderPath } = stageHearing(oldId);
    const old = (await commitIntakeAssignments([{ intakeId: oldId, caseId: profile.caseId, targetFolderPath: folderPath }])).results[0];
    assert.ok(old.ok);
    const oldFile = path.join(rootPath, folderPath, old.fileName!);
    if (change === 'missing') fs.unlinkSync(oldFile);
    else fs.writeFileSync(oldFile, '后续替换成不同的虚构材料');
    const newId = `intake_dedup_${change}_new`;
    stageHearing(newId);
    const next = (await commitIntakeAssignments([{ intakeId: newId, caseId: profile.caseId, targetFolderPath: folderPath }])).results[0];
    assert.ok(next.ok);
    assert.equal(next.duplicate, undefined);
    assert.match(fs.readFileSync(path.join(rootPath, folderPath, next.fileName!), 'utf-8'), /虚构传票内容/);
    if (change === 'changed') assert.equal(fs.readFileSync(oldFile, 'utf-8'), '后续替换成不同的虚构材料');
  }
});

test('替换文书页时第二页插入失败，原有页索引仍完整', async () => {
  const { profile } = createNewCase({ caseName: '仿真替换页索引失败' });
  const intakeId = 'intake_failed_page_replace';
  const { folderPath } = stageHearing(intakeId);
  const { results } = await commitIntakeAssignments([{ intakeId, caseId: profile.caseId, targetFolderPath: folderPath }]);
  const docId = results[0].docId!;
  const original = getDocumentPages(docId);
  assert.equal(original.length, 1);
  const db = getDb();
  db.exec("CREATE TEMP TRIGGER reject_second_page BEFORE INSERT ON document_pages WHEN NEW.page_number = 2 BEGIN SELECT RAISE(ABORT, 'simulated second page failure'); END");
  try {
    assert.throws(() => saveDocumentPages(profile.caseId, docId, [
      { pageNumber: 1, text: '替换首页' },
      { pageNumber: 2, text: '替换第二页' }
    ]), /simulated second page failure/);
    assert.deepEqual(getDocumentPages(docId), original);
  } finally {
    db.exec('DROP TRIGGER reject_second_page');
  }
});

test('隐私模式禁止云端分类时，跨案收件仍保留本地匹配、庭期和归档能力', async (t) => {
  const { profile } = createNewCase({ caseName: '仿真本地解析庭期' });
  const old = { ...runtimeConfig };
  t.after(() => Object.assign(runtimeConfig, old));
  Object.assign(runtimeConfig, { allowCloudModels: false, chatBaseUrl: 'https://classification.invalid/v1', chatApiKey: 'test-key' });
  const request = t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('隐私模式不得发出请求');
  });
  const [item] = await analyzeIntakeFiles({
    files: [{ filename: '传票.txt', mimetype: 'text/plain', buffer: Buffer.from('开庭传票。本院定于2030年1月2日09:30开庭。') }],
    mode: 'manual',
    manualCaseId: profile.caseId
  });
  assert.equal(item.status, 'staged');
  assert.equal(item.parseStatus, 'ready');
  assert.equal(item.matchedCaseId, profile.caseId);
  assert.equal(item.hearing?.eventDate, '2030-01-02');
  const { results } = await commitIntakeAssignments([{ intakeId: item.intakeId, caseId: profile.caseId, targetFolderPath: item.targetFolderPath }]);
  assert.equal(results[0].ok, true);
  assert.equal(request.mock.callCount(), 0);
});

test('分类服务拒绝请求时，案内上传仍保留已解析的材料供人工归档', async (t) => {
  const { profile } = createNewCase({ caseName: '仿真分类服务失败' });
  const intakeId = 'intake_offline_classification';
  const { folderPath } = stageHearing(intakeId);
  const { results } = await commitIntakeAssignments([{ intakeId, caseId: profile.caseId, targetFolderPath: folderPath }]);
  const doc = getDocument(results[0].docId!)!;
  const old = { ...runtimeConfig };
  t.after(() => Object.assign(runtimeConfig, old));
  Object.assign(runtimeConfig, { allowCloudModels: false, chatBaseUrl: 'http://127.0.0.1:19191/v1', chatApiKey: 'test-key' });
  t.mock.method(globalThis, 'fetch', async () => new Response('{"error":{"message":"simulated classification unavailable"}}', {
    status: 400, headers: { 'Content-Type': 'application/json' }
  }));

  const proposal = await classifyAndArchiveDocument({ batchId: 'batch_mock', profile, doc, pages: getDocumentPages(doc.id) });
  assert.equal(proposal.needsReview, true);
  assert.equal(proposal.targetFolderPath, folderPath);
  assert.equal(getDocument(doc.id)?.parseStatus, 'ready');
});

test('恢复待处理清单时列出原件完整的暂存项，跳过损坏或已归档的暂存项', async () => {
  const retainedId = 'intake_retained_after_reload';
  const missingId = 'intake_missing_raw_after_reload';
  const committedId = 'intake_committed_before_reload';
  const invalidId = 'intake_invalid_manifest_after_reload';
  stageHearing(retainedId);
  const missing = stageHearing(missingId);
  fs.unlinkSync(path.join(missing.itemDir, '虚拟传票.txt'));
  const invalid = stageHearing(invalidId);
  fs.writeFileSync(path.join(invalid.itemDir, 'bundle.json'), 'null');
  const committed = stageHearing(committedId);
  const { profile } = createNewCase({ caseName: '仿真刷新后收件' });
  const { results } = await commitIntakeAssignments([{
    intakeId: committedId, caseId: profile.caseId, targetFolderPath: committed.folderPath
  }]);
  assert.equal(results[0].ok, true);
  const ids = new Set(listStagedIntakeItems().map((item) => item.intakeId));
  assert.ok(ids.has(retainedId));
  assert.ok(!ids.has(missingId) && !ids.has(committedId) && !ids.has(invalidId));
  const original = openStagedIntakeOriginal(retainedId);
  assert.equal(original?.fileName, '虚拟传票.txt');
  const parts: Buffer[] = [];
  for await (const chunk of original!.stream) parts.push(Buffer.from(chunk));
  assert.match(Buffer.concat(parts).toString('utf8'), /虚构传票内容/);
  assert.equal(openStagedIntakeOriginal(missingId), undefined);
  assert.equal(openStagedIntakeOriginal(committedId), undefined);
});
