import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import Fastify from 'fastify';
import { removeTempDir } from './helpers/winCompat.js';

const storage = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-reminders-')));
process.env.CASE_STORAGE_ROOT = storage;
const { runtimeConfig } = await import('../config.js');
runtimeConfig.allowCloudModels = false;
const { createNewCase, closeAllCaseWatchers } = await import('../caseManager.js');
const { analyzeIntakeFiles, getStagedIntakeItem } = await import('../intakeEngine.js');
const { registerIntakeRoutes } = await import('../routes/intake.js');
const { getDb, closeDb } = await import('../db.js');
const app = Fastify();
registerIntakeRoutes(app);

after(async () => {
  await app.close();
  await closeAllCaseWatchers();
  closeDb();
  await removeTempDir(storage);
});

test('M6-53、54 收件确认后只登记已选的现行安排和明示期限', async () => {
  const hearing = '本院定于2027年4月3日9时开庭。开庭地点为第六法庭。本次开庭时间调整为2027年4月8日10时。';
  const invalid = '请补交财产\n保全申请材料，期限至2027年4月3日。冻结甲账户，冻结期限从2028年4月3日至2027年4月3日。';
  const house = '查封乙房产，期限至2027年4月9日。';
  for (const mode of ['confirmed', 'unselected', 'cancelled']) {
    const { profile: { caseId } } = createNewCase({ caseName: '合成确认' + mode });
    const text = hearing + (mode === 'cancelled' ? '本次开庭已取消。' : '') + invalid + house;
    const [staged] = await analyzeIntakeFiles({
      files: [{ filename: '合成通知.txt', buffer: Buffer.from(text), mimetype: 'text/plain' }],
      manualCaseId: caseId, mode: 'manual', forceMineru: false
    });
    const item = getStagedIntakeItem(staged.intakeId)!;
    assert.equal(item.hearing?.eventDate, mode === 'cancelled' ? undefined : '2027-04-08');
    assert.deepEqual(item.preservationExpiries?.map(row => row.eventDate), ['2027-04-09']);
    const dates = () => getDb().prepare('SELECT event_date, notes FROM deadlines WHERE case_id=? ORDER BY event_date')
      .all(caseId);
    assert.deepEqual(dates(), []);
    const selected = mode !== 'unselected';
    const response = await app.inject({
      method: 'POST', url: '/api/intake/commit',
      payload: { assignments: [{ intakeId: item.intakeId, caseId, targetFolderPath: item.targetFolderPath,
        confirmHearing: selected, confirmPreservation: selected }] }
    });
    assert.equal(response.statusCode, 200);
    assert.equal(response.json().results[0].ok, true);
    const rows = dates();
    assert.deepEqual(rows.map(row => row.event_date), !selected ? [] :
      mode === 'cancelled' ? ['2027-04-09'] : ['2027-04-08', '2027-04-09']);
    if (mode === 'confirmed') {
      assert.match(String(rows[0].notes), /第.*行.*4月8日/);
      assert.match(String(rows[1].notes), /第.*行.*乙房产/);
    }
  }
});

test('M6-54 补交材料、请求查封和法院措施分开，申请人身份不吞同句多个对象', async () => {
  const home = '另对被申请人乙方名下房产采取查封措施，期限至2028年4月19日';
  const bank = '同时对申请人甲方银行账户采取冻结措施，从2027年3月9日（含）至2028年3月10日（含）';
  const dated = '申请人甲于2027年11月19日请求';
  const asked = dated + '：\n合成市云湖区人民法院裁定冻结乙方银行存款，期限至2028年3月10日';
  const houseOnly = [['2028-04-19', '不动产']];
  const both = [...houseOnly, ['2028-03-10', '银行存款']];
  for (const { text, expected, skip } of [
    { text: '请补交财产保全申请材料，' + home, expected: houseOnly },
    { text: asked, expected: [] }, { text: asked, expected: [], skip: true },
    { text: asked + '，本院已查封乙方房产，期限至2028年4月19日', expected: houseOnly },
    { text: dated + '人民法院\n查封乙方房产，期限至2028年4月19日，本院已冻结乙方银行存款，期限至2028年3月10日',
      expected: both.slice(1) },
    { text: '请补交财产保全申请材料，' + home + '，' + bank, expected: both },
    { text: '请补交财产保全申请材料，' + home + '，' + bank.replace('2027', '2029'), expected: houseOnly },
    { text: '申请人甲请求查封乙方房产，期限至2028年4月19日，本院依法冻结被申请人银行存款，期限至2028年3月10日',
      expected: both.slice(1) },
    { text: '申请人甲请求人民法院\n查封被申请人乙名下房产，期限至2028年4月19日，本院已冻结被申请人乙银行存款，期限至2028年3月10日',
      expected: both.slice(1) },
    { text: '申请人甲请求：\n查封乙方房产，期限至2028年4月19日，\n同时冻结乙方银行存款，期限至2028年3月10日', expected: [] },
    { text: '申请人申请冻结被申请人存款，并查封乙方房产，期限至2028年4月19日', expected: [] },
    { text: '申请人民法院查封乙方房产，期限至2028年4月19日', expected: [] },
    { text: '本院根据申请人的申请依法查封乙方房产，期限至2028年4月19日', expected: houseOnly },
    { text: '请补交财产保全申请材料，' + home + '，' + bank, expected: both, skip: true }
  ]) {
    const { profile: { caseId } } = createNewCase({ caseName: '合成措施确认' });
    const [item] = await analyzeIntakeFiles({
      files: [{ filename: '合成通知.txt', buffer: Buffer.from(text), mimetype: 'text/plain' }],
      manualCaseId: caseId, mode: 'manual', forceMineru: false
    });
    const rows = () => getDb().prepare('SELECT event_date, property_summary FROM deadlines WHERE case_id=? ORDER BY event_date DESC')
      .all(caseId).map(row => [row.event_date, row.property_summary]);
    assert.deepEqual(rows(), []);
    const staged = getStagedIntakeItem(item.intakeId)!.preservationExpiries!;
    assert.deepEqual(staged.map(e => [e.eventDate, e.propertySummary]), expected, text);
    for (const entry of staged) {
      assert.ok(text.includes(entry.quote));
      assert.equal(entry.preservationCourt, undefined);
      assert.doesNotMatch(entry.quote, /补交|请求/);
      assert.doesNotMatch(entry.quote, entry.propertySummary === '不动产' ? /银行/ : /房产/);
    }
    const res = await app.inject({
      method: 'POST', url: '/api/intake/commit',
      payload: { assignments: [{ intakeId: item.intakeId, caseId, targetFolderPath: item.targetFolderPath, confirmPreservation: !skip }] }
    });
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().results[0].ok, true);
    assert.deepEqual(rows(), skip ? [] : expected, text);
  }
});

test('M6-54 法院具名实施的冻结在暂存、确认和未选时保留各自的依据', async () => {
  const court = '合成市松林区人民法院';
  const request = '申请人甲请求人民法院\n查封乙名下房产，期限至2028年4月19日';
  const bank = '冻结被申请人乙银行存款，期限至2028年3月10日';
  for (const [prefix, action, selected] of [
    [request + '，', court + '已', true], [request + '\n', '同时' + court + '已', true],
    ['申请人甲向本院申请保全\n', court + '已', true], [request + '，', '人民法院已', true],
    [request + '，', court + '已', false],
    ['申请人甲于2028年1月12日向本院提出申请，', '本院裁定', true],
    ['申请人甲向本院提出申请\n', court + '现裁定如下：\n', true],
    ['申请人甲向本院提出申请\n', court + '现裁定如下：\n', false]
  ] as const) {
    const { profile: { caseId } } = createNewCase({ caseName: '合成法院措施' });
    const text = court + '\n' + prefix + action + bank + '。';
    const [item] = await analyzeIntakeFiles({
      files: [{ filename: '合成冻结通知.txt', buffer: Buffer.from(text), mimetype: 'text/plain' }],
      manualCaseId: caseId, mode: 'manual', forceMineru: false
    });
    const rows = () => getDb().prepare('SELECT event_date, property_summary, preservation_court, notes FROM deadlines WHERE case_id=?')
      .all(caseId).map(r => [r.event_date, r.property_summary, r.preservation_court, r.notes]);
    assert.deepEqual(rows(), []);
    const staged = getStagedIntakeItem(item.intakeId)!.preservationExpiries!;
    assert.deepEqual(staged.map(r => [r.eventDate, r.propertySummary, r.preservationCourt, r.quote]),
      [['2028-03-10', '银行存款', court, action + bank]], text);
    const res = await app.inject({
      method: 'POST', url: '/api/intake/commit',
      payload: { assignments: [{ intakeId: item.intakeId, caseId, targetFolderPath: item.targetFolderPath, confirmPreservation: selected }] }
    });
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().results[0].ok, true);
    assert.deepEqual(rows(), selected ? [['2028-03-10', '银行存款', court, '来源' + staged[0].sourceLabel + '：' + action + bank]] : []);
  }
});
