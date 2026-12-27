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
