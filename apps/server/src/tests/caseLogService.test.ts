import test, { after, afterEach, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import OpenAI from 'openai';
import type { CaseProfile } from '@litigation/shared';
import { removeTempDir } from './helpers/winCompat.js';

const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-case-logs-'));
process.env.CASE_STORAGE_ROOT = storage;
const { runtimeConfig } = await import('../config.js');
const { closeDb, deleteCaseRow, getCaseRow, getDb, saveCaseRow, setSkillOverride } = await import('../db.js');
const { reconcileCaseFolders } = await import('../caseManager.js');
const { getDailyCaseLogSkill, getSkillWithBody, listPublicSkills } = await import('../skillLoader.js');
const { addCaseLog, assignDailyCaseLog, cancelDailyCaseLogItem, listCaseLogs, listPendingDailyCaseLogs, recordDailyCaseLog } = await import('../caseLogService.js');
const { getTeamTodoOverview, updateTeamTodoConfig } = await import('../teamTodoService.js');

const date = '2026-11-30';
type Fragment = { content: string; reference: string | null };
type CompletionFixture = { choices: Array<{ finish_reason: string; message: { content: string | null; refusal?: string } }> };
type CompletionRequest = OpenAI.ChatCompletionCreateParamsNonStreaming;
const transport = OpenAI.Chat.Completions.prototype as unknown as { create: (request: CompletionRequest) => Promise<CompletionFixture> };
const requests: CompletionRequest[] = [];
let respond: () => CompletionFixture;

function completion(items: Fragment[]): CompletionFixture {
  return { choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ items }) } }] };
}

beforeEach(() => {
  closeDb();
  runtimeConfig.caseStorageRoot = fs.mkdtempSync(path.join(storage, 'fixture-'));
  runtimeConfig.localSkillDirs = [];
  runtimeConfig.chatProvider = 'openai-compatible';
  runtimeConfig.chatBaseUrl = 'http://127.0.0.1:1/v1';
  runtimeConfig.chatApiKey = '';
  runtimeConfig.chatModel = 'mock-chat';
  runtimeConfig.allowCloudModels = true;
  requests.length = 0;
  respond = () => { throw new Error('fixture has no model response'); };
  mock.method(transport, 'create', async (request: CompletionRequest) => {
    requests.push(request);
    return respond();
  });
});

afterEach(() => mock.restoreAll());

after(async () => {
  closeDb();
  await removeTempDir(storage);
});

function seedCase(id: string, name: string, caseNumber = '', options: Partial<CaseProfile> = {}): string {
  const rootPath = path.join(runtimeConfig.caseStorageRoot, id);
  fs.mkdirSync(rootPath);
  saveCaseRow({
    caseId: id,
    caseName: name,
    caseNumber,
    court: '',
    causeOfAction: '',
    stage: '一审',
    ourPosition: 'plaintiff',
    ourParties: [],
    opponentParties: [],
    thirdParties: [],
    templateKey: 'civil_first',
    autoArchiveThreshold: 0.85,
    updatedAt: '',
    ...options
  }, rootPath, true);
  return rootPath;
}

const parties = {
  ourParties: [{ name: '清泉物流有限公司', aliases: ['清泉'] }],
  opponentParties: [{ name: '青石建材有限公司', aliases: ['青石'] }]
};

test('单案日志按案件和日期筛选，重试幂等，目录清理和重开数据库后仍保留', async () => {
  const rootPath = seedCase('case-a', '云帆设备买卖争议');
  seedCase('case-b', '远山专项顾问项目');
  const input = { date, content: '  合成记录：核对付款时间。\r\n  ', operationId: 'manual-first' };
  const saved = addCaseLog('case-a', input);
  assert.deepEqual(addCaseLog('case-a', input), saved);
  assert.equal(saved.content, input.content);
  assert.equal(saved.source, 'manual');
  assert.throws(() => addCaseLog('case-b', input), { statusCode: 409 });
  assert.throws(() => addCaseLog('case-a', { ...input, content: '修改记录' }), { statusCode: 409 });
  assert.throws(() => addCaseLog('case-a', { ...input, date: '2026-02-30' }), { statusCode: 400 });
  assert.throws(() => addCaseLog('case-a', { ...input, content: ' ' }), { statusCode: 400 });
  const other = addCaseLog('case-b', { ...input, operationId: 'manual-second', date: '2026-11-29' });
  assert.deepEqual(listCaseLogs(), [saved, other]);
  assert.deepEqual(listCaseLogs('case-a'), [saved]);
  assert.deepEqual(listCaseLogs(undefined, date), [saved]);
  assert.deepEqual(listCaseLogs('case-b', date), []);

  fs.rmdirSync(rootPath);
  // 核对只读，不再删除登记；日志保留语义改由显式移出登记后验证。
  const reconciliation = await reconcileCaseFolders();
  assert.deepEqual(reconciliation.removed, []);
  assert.equal(reconciliation.items.find((item) => item.caseId === 'case-a')?.status, 'needs_manual_locate');
  assert.ok(getCaseRow('case-a'), '核对不得删除登记');
  deleteCaseRow('case-a');
  closeDb();
  const retained = listCaseLogs('case-a');
  assert.deepEqual(retained.map(entry => Object.fromEntries(Object.entries(entry).filter(([key]) => !['historyRetained', 'caseRemoved'].includes(key)))), [saved]);
  assert.equal((retained[0] as any).historyRetained, true);
  assert.equal((retained[0] as any).caseRemoved, true);
  assert.deepEqual(addCaseLog('case-a', input), saved);
  assert.throws(() => addCaseLog('case-a', { ...input, operationId: 'new-after-removal' }), { statusCode: 404 });
  assert.equal(requests.length, 0);
});

function seedLawyer(id: string, name: string): void {
  const now = new Date().toISOString();
  getDb().prepare(`INSERT INTO lawyers (id, name, phone, title, is_default, sort_order, created_at, updated_at)
    VALUES (?, ?, '', '律师', 0, 0, ?, ?)`).run(id, name, now, now);
}

test('手工与跨案日志保存作者快照，待分配后归入仍保留原作者', async () => {
  seedCase('case-a', '云帆设备买卖争议');
  seedLawyer('lawyer-a', '张律师');
  const input = { date, content: '核对付款时间。', operationId: 'signed-manual', authorId: 'lawyer-a' };
  const saved = addCaseLog('case-a', input);
  assert.equal(saved.authorId, 'lawyer-a');
  assert.equal(saved.authorName, '张律师');
  assert.throws(() => addCaseLog('case-a', { ...input, operationId: 'unknown-author', authorId: 'missing' }), /署名律师不在名册中/);

  getDb().prepare('UPDATE lawyers SET name = ? WHERE id = ?').run('张律师（新）', 'lawyer-a');
  assert.equal(listCaseLogs('case-a')[0].authorName, '张律师');

  respond = () => completion([{ content: '整理同事交接材料。', reference: null }]);
  const batch = await recordDailyCaseLog({ date, text: '整理同事交接材料。', operationId: 'signed-daily', authorId: 'lawyer-a' });
  assert.equal(batch.authorName, '张律师（新）');
  assert.equal(batch.items[0].status, 'pending');
  getDb().prepare('DELETE FROM lawyers WHERE id = ?').run('lawyer-a');
  const assigned = await assignDailyCaseLog({ batchId: batch.id, itemId: batch.items[0].id, caseId: 'case-a' });
  assert.equal(assigned.items[0].log?.authorId, 'lawyer-a');
  assert.equal(assigned.items[0].log?.authorName, '张律师（新）');
  assert.equal(assigned.items[0].log?.source, 'daily');
});

test('专用技能只收到日志原文，案号、全名和双方匹配均在本地写入', async () => {
  seedCase('case-a', '云帆设备买卖争议', '（2026）测0105民初62号');
  seedCase('case-b', '远山专项顾问项目');
  seedCase('case-c', '远帆货款追偿项目', '', parties);
  seedCase('unrelated-case', '不能发送的合成案件列表', '（2025）测0104民终107号');
  const docket = '【２０２６】测0105民初62号';
  const name = '远山专项顾问项目';
  const pair = '青石建材有限公司诉清泉物流有限公司';
  const fragments = [
    { content: `${docket}：核对付款回单。`, reference: docket },
    { content: `${name}：发出审核稿。`, reference: name },
    { content: `跟进${pair}案，已确认调解时间。`, reference: pair },
    { content: '整理同事交接材料。', reference: null }
  ];
  const text = `  ${fragments.map((item) => item.content).join('\r\n\t')}\n  `;
  respond = () => completion(fragments);
  const input = { date, text, operationId: 'daily-first' };
  const batch = await recordDailyCaseLog(input);
  assert.equal(batch.mode, 'model');
  assert.equal(batch.text, text);
  assert.equal(batch.items.map((item) => item.content).join(''), text);
  assert.deepEqual(batch.items.map((item) => item.log?.caseId), ['case-a', 'case-b', 'case-c', undefined]);
  assert.equal(batch.items[3].status, 'pending');
  const skill = getDailyCaseLogSkill();
  assert.ok(skill);
  assert.equal(getSkillWithBody('daily-case-log'), null);
  assert.ok(!listPublicSkills().some((item) => item.id === 'daily-case-log'));
  assert.equal(requests.length, 1);
  assert.deepEqual(requests[0].messages, [{ role: 'system', content: skill.body }, { role: 'user', content: text }]);
  assert.equal(requests[0].tools, undefined);
  assert.equal(listCaseLogs(undefined, date).length, 3);
});

test('重复案号、重名、简称、对象冲突及额外未知案号均等待手选', async () => {
  const docket = '（2026）测0101民初33号';
  seedCase('case-a', '云帆争议一审', docket, parties);
  seedCase('case-b', '云帆争议另项', docket, parties);
  seedCase('case-c', '同名服务事项');
  seedCase('case-d', '同名服务事项');
  seedCase('case-e', '远山专项顾问项目', '（2026）测0101民初44号');
  const fragments = [
    { content: `${docket}：交付材料。`, reference: docket },
    { content: '同名服务事项：校对文稿。', reference: '同名服务事项' },
    { content: '清泉与青石：安排材料交接。', reference: '清泉与青石' },
    { content: `远山专项顾问项目及${docket}：完成文件扫描。`, reference: '远山专项顾问项目' },
    { content: '远山专项顾问项目对应（2026）测0101民初99号：拟沟通。', reference: '远山专项顾问项目' },
    { content: '清泉物流有限公司与青石建材有限公司案：拟催款。', reference: '清泉物流有限公司与青石建材有限公司' }
  ];
  respond = () => completion(fragments);
  const batch = await recordDailyCaseLog({ date, text: fragments.map((item) => item.content).join('\n'), operationId: 'ambiguous' });
  assert.equal(batch.mode, 'model');
  assert.ok(batch.items.every((item) => item.status === 'pending'));
  assert.deepEqual(batch.items[0].candidates.map((item) => item.caseId).sort(), ['case-a', 'case-b']);
  assert.deepEqual(batch.items[1].candidates.map((item) => item.caseId).sort(), ['case-c', 'case-d']);
  assert.deepEqual(batch.items[2].candidates, []);
  assert.deepEqual(listCaseLogs(), []);
});

test('唯一案号可区分双方相同的案件，单方和嵌套姓名不会自动归入', async () => {
  const docket = '（2026）测0101民初33号';
  seedCase('case-a', '云帆争议一审', docket, parties);
  seedCase('case-b', '云帆争议另项', '（2026）测0101民初44号', parties);
  seedCase('case-c', '自然人争议', '', {
    ourParties: [{ name: '张三', aliases: [] }],
    opponentParties: [{ name: '李四', aliases: [] }]
  });
  const fragments = [
    { content: `${docket}，清泉物流有限公司与青石建材有限公司案：补交材料。`, reference: docket },
    { content: '联系清泉物流有限公司补开发票。', reference: '清泉物流有限公司' },
    { content: '张三诉李四丰案：讨论证据。', reference: '张三诉李四' },
    { content: `${docket}，清泉物流有限公司与青石建材有限公司案、张三诉李四案均需补材料。`, reference: docket }
  ];
  respond = () => completion(fragments);
  const batch = await recordDailyCaseLog({ date, text: fragments.map((item) => item.content).join('\n'), operationId: 'disambiguate' });
  assert.deepEqual(batch.items.map((item) => item.log?.caseId), ['case-a', undefined, undefined, undefined]);
});

test('云端关闭、技能停用或模型不可用时保留整段供手选，本地配置仍可调用', async () => {
  seedCase('case-a', '云帆设备买卖争议');
  const text = ' 云帆设备买卖争议：核对金额。\n ';
  respond = () => completion([{ content: text, reference: '云帆设备买卖争议' }]);
  const record = (operationId: string) => recordDailyCaseLog({ date, text, operationId });
  runtimeConfig.chatBaseUrl = 'https://synthetic-model.invalid/v1';
  runtimeConfig.chatApiKey = 'fixture-only';
  runtimeConfig.allowCloudModels = false;
  const denied = await record('privacy-denied');
  assert.equal(denied.mode, 'manual');
  assert.equal(denied.items[0].content, text);
  assert.equal(denied.items[0].status, 'pending');
  assert.equal(requests.length, 0);

  runtimeConfig.chatBaseUrl = 'http://127.0.0.1:1/v1';
  setSkillOverride('daily-case-log', false);
  assert.equal((await record('disabled-skill')).mode, 'manual');
  assert.equal(requests.length, 0);
  setSkillOverride('daily-case-log', true);
  assert.equal((await record('configured-local')).items[0].log?.caseId, 'case-a');
  assert.equal(requests.length, 1);

  runtimeConfig.chatBaseUrl = 'https://synthetic-model.invalid/v1';
  runtimeConfig.chatApiKey = '';
  runtimeConfig.allowCloudModels = true;
  assert.equal((await record('no-key')).mode, 'manual');
  assert.equal(requests.length, 1);
});

test('模型拒绝、截断、篡改、漏字、乱序、重复和 Unicode 断裂均只保存完整原文', async () => {
  seedCase('case-a', '云帆设备买卖争议');
  const first = '云帆设备买卖争议：核对回单。';
  const second = '另整理文件📑，归还钥匙。';
  const text = `${first}\r\n${second}`;
  const firstItem = { content: first, reference: '云帆设备买卖争议' };
  const secondItem = { content: second, reference: null };
  const good = completion([firstItem, secondItem]);
  const invalid: CompletionFixture[] = [
    { choices: [{ finish_reason: 'stop', message: { content: good.choices[0].message.content, refusal: '无法处理' } }] },
    { choices: [{ ...good.choices[0], finish_reason: 'length' }] },
    { choices: [{ finish_reason: 'stop', message: { content: '非 JSON 内容' } }] },
    completion([firstItem]),
    completion([firstItem, { ...secondItem, content: '整理文件📑，归还钥匙。' }]),
    completion([firstItem, { ...secondItem, reference: '虚构案件' }]),
    completion([secondItem, firstItem]),
    completion([firstItem, firstItem, secondItem]),
    completion([firstItem, { content: second.slice(0, 6), reference: null }, { content: second.slice(6), reference: null }])
  ];
  for (const [index, fixture] of invalid.entries()) {
    respond = () => fixture;
    const batch = await recordDailyCaseLog({ date, text, operationId: `bad-response-${index}` });
    assert.equal(batch.mode, 'manual', `fixture ${index}`);
    assert.equal(batch.text, text);
    assert.equal(batch.items.length, 1);
    assert.equal(batch.items[0].content, text);
    assert.equal(batch.items[0].status, 'pending');
  }
  respond = () => { throw new Error('synthetic outage'); };
  assert.equal((await recordDailyCaseLog({ date, text, operationId: 'transport-outage' })).mode, 'manual');
  assert.deepEqual(listCaseLogs(), []);
});

test('同一批次并发重试只调用一次，待确认持久保存且不能跨批或二次改归属', async () => {
  seedCase('case-a', '合成项目一');
  seedCase('case-b', '合成项目二');
  seedCase('excluded', '排除项目', '', { excluded: true });
  const input = { date, text: '整理日志内容。', operationId: 'concurrent' };
  respond = () => completion([{ content: input.text, reference: null }]);
  const first = recordDailyCaseLog(input);
  const second = recordDailyCaseLog(input);
  await assert.rejects(recordDailyCaseLog({ ...input, text: '不同日志' }), { statusCode: 409 });
  const original = await first;
  assert.deepEqual(await second, original);
  assert.equal(requests.length, 1);
  const other = await recordDailyCaseLog({ ...input, operationId: 'other' });
  const selection = { batchId: original.id, itemId: original.items[0].id, caseId: 'case-a' };
  closeDb();
  assert.ok(listPendingDailyCaseLogs().some((item) => item.id === original.id));
  await assert.rejects(assignDailyCaseLog({ ...selection, batchId: other.id }), { statusCode: 404 });
  await assert.rejects(assignDailyCaseLog({ ...selection, caseId: 'excluded' }), { statusCode: 404 });
  const assigned = await assignDailyCaseLog(selection);
  assert.deepEqual(await assignDailyCaseLog(selection), assigned);
  await assert.rejects(assignDailyCaseLog({ ...selection, caseId: 'case-b' }), { statusCode: 409 });
  assert.equal(assigned.items[0].log?.caseId, 'case-a');
  assert.equal(assigned.items[0].log?.date, date);
  assert.deepEqual(listCaseLogs('case-a'), [assigned.items[0].log]);
  assert.deepEqual(listCaseLogs('case-b'), []);
  assert.deepEqual(listPendingDailyCaseLogs().map((item) => item.id), [other.id]);
  assert.deepEqual(await recordDailyCaseLog(input), assigned);
  await assert.rejects(recordDailyCaseLog({ ...input, date: '2026-11-29' }), { statusCode: 409 });
  assert.equal(requests.length, 2);
});

test('批次写入中断时回滚原文、分项和已写日志，原操作可重新提交', async () => {
  seedCase('case-a', '合成项目一');
  seedCase('case-b', '合成项目二');
  const items = [
    { content: '合成项目一：归还资料。', reference: '合成项目一' },
    { content: '合成项目二：补发清单。', reference: '合成项目二' }
  ];
  const input = { date, text: items.map((item) => item.content).join('\n'), operationId: 'rollback' };
  respond = () => completion(items);
  const db = getDb();
  db.exec(`CREATE TEMP TRIGGER fixture_write_error BEFORE INSERT ON case_logs
    WHEN NEW.case_id = 'case-b' BEGIN SELECT RAISE(ABORT, 'simulated write error'); END;`);
  await assert.rejects(recordDailyCaseLog(input), /simulated write error/);
  assert.deepEqual(listCaseLogs(), []);
  assert.deepEqual(listPendingDailyCaseLogs(), []);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM daily_case_log_batches').get()?.n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM daily_case_log_items').get()?.n, 0);

  db.exec('DROP TRIGGER fixture_write_error');
  const retried = await recordDailyCaseLog(input);
  assert.deepEqual(retried.items.map((item) => item.log?.caseId), ['case-a', 'case-b']);
  assert.equal(listCaseLogs().length, 2);
});

test('未委托事项不归入案件且计入团队待办，重试幂等并与归入案件互斥', async () => {
  process.env.TEAM_TODO_DATA_ROOT = fs.mkdtempSync(path.join(storage, 'team-todo-private-'));
  const todoRoot = fs.mkdtempSync(path.join(storage, 'todo-root-'));
  const workLogRoot = fs.mkdtempSync(path.join(storage, 'worklog-root-'));
  fs.mkdirSync(path.join(workLogRoot, '居君'));
  seedCase('case-a', '云帆设备买卖争议');

  respond = () => completion([{ content: '潜在客户顾问洽谈，待报价。', reference: null }]);
  const batch = await recordDailyCaseLog({ date, text: '潜在客户顾问洽谈，待报价。', operationId: 'unengaged-daily' });
  const itemId = batch.items[0].id;
  assert.equal(batch.items[0].status, 'pending');

  // 团队待办未就绪时不能静默降级为普通日志，必须明确报错让用户先配置
  await assert.rejects(assignDailyCaseLog({ batchId: batch.id, itemId, unengaged: true }), /团队待办/);
  await updateTeamTodoConfig({ todoRoot, workLogRoot });
  await assert.rejects(assignDailyCaseLog({ batchId: batch.id, itemId, unengaged: true }), /当前记录人/);
  assert.equal(listCaseLogs(undefined, date).length, 0);
  assert.equal((await getTeamTodoOverview()).activeItems.length, 0);

  const discovered = await updateTeamTodoConfig({});
  const operator = discovered.members.find((member) => member.name === '居君');
  assert.ok(operator);
  await updateTeamTodoConfig({ currentOperatorPersonKey: operator.personKey });

  const assigned = await assignDailyCaseLog({ batchId: batch.id, itemId, unengaged: true });
  assert.equal(assigned.items[0].status, 'logged');
  assert.equal(assigned.items[0].log?.caseId, null);
  assert.equal(assigned.items[0].log?.caseName, '未委托事项');
  assert.equal(assigned.items[0].log?.content, '潜在客户顾问洽谈，待报价。');
  assert.equal(assigned.items[0].log?.caseRemoved, undefined);
  assert.deepEqual(listCaseLogs(undefined, date).map((entry) => entry.caseId), [null]);
  assert.deepEqual(listPendingDailyCaseLogs(), []);

  const overview = await getTeamTodoOverview();
  assert.equal(overview.activeItems.length, 1);
  assert.equal(overview.activeItems[0].content, '潜在客户顾问洽谈，待报价。');
  assert.equal(overview.activeItems[0].caseId, undefined);
  assert.equal(overview.activeItems[0].recordedBy, operator.personKey);
  assert.equal(overview.activeItems[0].assignee, operator.personKey);
  assert.equal(overview.activeItems[0].operationId, `daily-log-${itemId}`);

  // 重试幂等：日志与待办都不重复
  assert.deepEqual(await assignDailyCaseLog({ batchId: batch.id, itemId, unengaged: true }), assigned);
  assert.equal((await getTeamTodoOverview()).activeItems.length, 1);

  // 与归入案件互斥：两个方向都必须 409/400，不能覆盖既有归属
  await assert.rejects(assignDailyCaseLog({ batchId: batch.id, itemId, caseId: 'case-a' }), { statusCode: 409 });
  await assert.rejects(assignDailyCaseLog({ batchId: batch.id, itemId, caseId: 'case-a', unengaged: true }), { statusCode: 400 });

  respond = () => completion([{ content: '另一潜在客户尽调沟通。', reference: null }]);
  const caseFirst = await recordDailyCaseLog({ date, text: '另一潜在客户尽调沟通。', operationId: 'case-first-daily' });
  const caseFirstItemId = caseFirst.items[0].id;
  await assignDailyCaseLog({ batchId: caseFirst.id, itemId: caseFirstItemId, caseId: 'case-a' });
  await assert.rejects(assignDailyCaseLog({ batchId: caseFirst.id, itemId: caseFirstItemId, unengaged: true }), { statusCode: 409 });
  assert.equal((await getTeamTodoOverview()).activeItems.length, 1);

  // 重开数据库后未委托日志仍保留，团队待办文件也可独立读回
  closeDb();
  const retained = listCaseLogs(undefined, date);
  assert.equal(retained.length, 2);
  assert.equal(retained.find((entry) => entry.caseId === null)?.caseName, '未委托事项');
  assert.equal((await getTeamTodoOverview()).activeItems.length, 1);
});

test('案名提取当事人与关键词推荐候选案件，且不放宽自动归档并支持历史待选补算', async () => {
  seedCase('case-lan', '刘瑄颖诉蓝冬卫民间借贷合同纠纷');
  seedCase('case-jia-1', '吴晓宇诉贾永鹏民间借贷纠纷');
  seedCase('case-jia-2', '贾永鹏诉吴晓宇民间借贷纠纷（吴晓宇被告）', '（2025）粤0309民初25184号');
  seedCase('case-jia-3', '贾永鹏伪造印章刑事控告');
  seedCase('case-peng', '鹏新瑞实业诉叶冰娜执行异议案');

  const fragments = [
    { content: '明天准备给蓝冬卫案件立案，', reference: null },
    { content: '今天收到吴晓宇vs贾永鹏再审案件判决书。', reference: null },
    { content: '今天跟鹏新瑞案件当事人开会，核对庭前材料。', reference: null }
  ];
  respond = () => completion(fragments);
  const batch = await recordDailyCaseLog({
    date,
    text: fragments.map((item) => item.content).join(''),
    operationId: 'name-entity-candidates'
  });
  assert.equal(batch.mode, 'model');
  assert.ok(batch.items.every((item) => item.status === 'pending'));
  assert.deepEqual(batch.items[0].candidates.map((item) => item.caseId), ['case-lan']);
  assert.deepEqual(batch.items[1].candidates.map((item) => item.caseId), ['case-jia-2', 'case-jia-1', 'case-jia-3']);
  assert.deepEqual(batch.items[2].candidates.map((item) => item.caseId), ['case-peng']);

  // 模拟历史数据库中已存为 [] 的待选条目，读取 pending 时自动补算候选案件
  getDb().prepare('UPDATE daily_case_log_items SET candidates_json = ? WHERE batch_id = ?').run('[]', batch.id);
  const refreshed = listPendingDailyCaseLogs().find((entry) => entry.id === batch.id);
  assert.ok(refreshed);
  assert.deepEqual(refreshed.items[0].candidates.map((item) => item.caseId), ['case-lan']);
  assert.deepEqual(refreshed.items[1].candidates.map((item) => item.caseId), ['case-jia-2', 'case-jia-1', 'case-jia-3']);
  assert.deepEqual(refreshed.items[2].candidates.map((item) => item.caseId), ['case-peng']);
});

test('待归口记录可单项撤销，同批已归口日志保留且不能误撤销', async () => {
  seedCase('case-a', '云帆设备买卖争议');
  const fragments = [
    { content: '暂不决定归属的内部沟通。', reference: null },
    { content: '云帆设备买卖争议：核对付款回单。', reference: '云帆设备买卖争议' }
  ];
  respond = () => completion(fragments);
  const batch = await recordDailyCaseLog({
    date,
    text: fragments.map((item) => item.content).join('\n'),
    operationId: 'cancel-one-preserve-logged'
  });
  const pendingItem = batch.items.find((item) => item.status === 'pending');
  const loggedItem = batch.items.find((item) => item.status === 'logged');
  assert.ok(pendingItem);
  assert.ok(loggedItem);

  assert.deepEqual(cancelDailyCaseLogItem({ batchId: batch.id, itemId: pendingItem.id }), {
    ok: true, batchId: batch.id, itemId: pendingItem.id, removedBatch: false
  });
  assert.deepEqual(listPendingDailyCaseLogs(), []);
  assert.deepEqual(listCaseLogs(undefined, date).map((item) => item.content), [loggedItem.content]);
  assert.throws(
    () => cancelDailyCaseLogItem({ batchId: batch.id, itemId: loggedItem.id }),
    { statusCode: 409 }
  );
  assert.equal(getDb().prepare('SELECT COUNT(*) AS n FROM daily_case_log_batches').get()?.n, 1);
  assert.equal(getDb().prepare('SELECT COUNT(*) AS n FROM daily_case_log_items').get()?.n, 1);
  assert.equal(listCaseLogs(undefined, date).length, 1);
});

test('全部待归口撤销后清理空批次，可用原操作标识重新记录', async () => {
  const fragments = [
    { content: '第一条暂不归口的事项。', reference: null },
    { content: '第二条暂不归口的事项。', reference: null }
  ];
  const input = {
    date,
    text: fragments.map((item) => item.content).join('\n'),
    operationId: 'cancel-all-then-retry'
  };
  respond = () => completion(fragments);
  const batch = await recordDailyCaseLog(input);
  assert.ok(batch.items.every((item) => item.status === 'pending'));

  assert.equal(cancelDailyCaseLogItem({ batchId: batch.id, itemId: batch.items[0].id }).removedBatch, false);
  assert.deepEqual(
    listPendingDailyCaseLogs().flatMap((entry) => entry.items.filter((item) => item.status === 'pending').map((item) => item.id)),
    [batch.items[1].id]
  );
  assert.equal(cancelDailyCaseLogItem({ batchId: batch.id, itemId: batch.items[1].id }).removedBatch, true);
  assert.deepEqual(listPendingDailyCaseLogs(), []);
  assert.equal(getDb().prepare('SELECT COUNT(*) AS n FROM daily_case_log_batches').get()?.n, 0);
  assert.equal(getDb().prepare('SELECT COUNT(*) AS n FROM daily_case_log_items').get()?.n, 0);

  const retried = await recordDailyCaseLog(input);
  assert.notEqual(retried.id, batch.id);
  assert.equal(retried.items.length, 2);
  assert.ok(retried.items.every((item) => item.status === 'pending'));
  assert.equal(requests.length, 2);
});
