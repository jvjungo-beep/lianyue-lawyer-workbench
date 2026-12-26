import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { IntakeStagedItem } from '@litigation/shared';
import { removeTempDir } from './helpers/winCompat.js';

const storage = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-preserve-')));
process.env.CASE_STORAGE_ROOT = storage;
process.env.DEEPSEEK_API_KEY = '';

const { extractPreservationExpiries } = await import('../preservationCandidate.js');
const { createNewCase, closeAllCaseWatchers, computeSha256 } = await import('../caseManager.js');
const { commitIntakeAssignments } = await import('../intakeEngine.js');
const { getDb } = await import('../db.js');

after(async () => {
  await closeAllCaseWatchers();
  await removeTempDir(storage);
});

// Verbatim structure from the real 查封、扣押、冻结财产通知书 (黄伟俊案, 龙岗法院).
const REAL_NOTICE = `第 1 页/第 2 页
广东省深圳市龙岗区人民法院
查封、扣押、冻结财产通知书
（2025）粤 0307 民初 50070 号
黄伟俊、东莞市宏城实业投资有限公司：
关于 黄伟俊与王路、新丝路(深圳)创意产业投资有限公
司民间借贷纠纷 一案，本院
根据已经发生法律效力的（2025）粤 0307 民初 50070 号民事裁
定，已于 2026 年 06 月 03 日 查封、冻结、扣押下列财产（以
人民币 2004411.11 元为限）：
序
号 权利人 保全财产 实施保全措施时间 保全
期限 保全到期日
1
深圳市宏成实业有限公
司在上海银行
03004526898 账户内的
存款已成功继续冻结
2026 年 5 月 27 日 壹年 2027 年 5 月 27 日
2
深圳市宏成实业有限公
司在杭州银行
账户内的存款，继续冻
结金额为 39.76 元
2026 年 6 月 1 日 壹年 2027 年 5 月 31 日
第 2 页/第 2 页
根据规定，申请续行财产保全的一方，每次于保全期限届满三十日前向本院提出书面申请。
附：《最高人民法院关于适用〈中华人民共和国民事诉讼法〉的解释》第四百八十五条：人民法院冻结被执行人的银行存款的期限不得超过一年，查封、扣押动产的期限不得超过两年，查封不动产、冻结其他财产权的期限不得超过三年。`;

test('real notice: two explicit expiry dates, court and property summary', () => {
  const drafts = extractPreservationExpiries([{ pageNumber: 1, text: REAL_NOTICE }]);
  assert.equal(drafts.length, 2);
  assert.deepEqual(drafts.map((d) => d.eventDate).sort(), ['2027-05-27', '2027-05-31']);
  assert.equal(drafts[0].preservationCourt, '广东省深圳市龙岗区人民法院');
  assert.equal(drafts[0].propertySummary, '银行存款');
  assert.ok(drafts[0].quote.includes('壹年'));
});

test('statutory maximum terms are never treated as expiry dates', () => {
  const text = '人民法院冻结被执行人的银行存款的期限不得超过一年，查封、扣押动产的期限不得超过两年。';
  assert.equal(extractPreservationExpiries([{ pageNumber: 1, text }]).length, 0);
});

test('duration without a printed expiry date is not computed', () => {
  const text = '本院于 2026 年 6 月 3 日查封上述房产，查封期限一年。';
  assert.equal(extractPreservationExpiries([{ pageNumber: 1, text }]).length, 0);
});

test('ruling without expiry dates yields nothing', () => {
  const text = `民事裁定书
申请人于 2025 年 6 月 20 日向本院申请财产保全，请求查封、扣押或冻结被申请人王路的财产。
担保期限为自申请人向法院提出财产保全申请之日起至保全损害之债诉讼时效届满时终止。`;
  assert.equal(extractPreservationExpiries([{ pageNumber: 1, text }]).length, 0);
});

test('prose form "冻结期限至 …" is captured', () => {
  const drafts = extractPreservationExpiries([{ pageNumber: 1, text: '本院冻结被申请人账户存款，冻结期限至 2027 年 5 月 27 日。' }]);
  assert.equal(drafts.length, 1);
  assert.equal(drafts[0].eventDate, '2027-05-27');
});

test('invalid calendar dates are skipped', () => {
  const text = '冻结期限至 2027 年 13 月 1 日';
  assert.equal(extractPreservationExpiries([{ pageNumber: 1, text }]).length, 0);
});

test('table row with expiry before implementation date is rejected', () => {
  const text = '2026 年 5 月 27 日 壹年 2025 年 5 月 27 日 查封冻结';
  assert.equal(extractPreservationExpiries([{ pageNumber: 1, text }]).length, 0);
});

function seedBundle(intakeId: string, caseId: string, caseName: string): void {
  const itemDir = path.join(storage, '.intake_staging', intakeId);
  fs.mkdirSync(itemDir, { recursive: true });
  const rawFileName = '保全告知书.txt';
  const raw = Buffer.from(REAL_NOTICE, 'utf-8');
  fs.writeFileSync(path.join(itemDir, rawFileName), raw);
  const item: IntakeStagedItem = {
    intakeId,
    originalFileName: rawFileName,
    ext: '.txt',
    sizeBytes: raw.length,
    pageCount: 1,
    parseStatus: 'ready',
    parseMethod: 'plain_text',
    extractedCaseNumber: '',
    extractedCourt: '',
    extractedParties: [],
    extractedCauseOfAction: '',
    docType: '查封、扣押、冻结财产通知书',
    docDate: '',
    summary: '虚拟测试',
    suggestedFileName: '保全告知书.txt',
    matchedCaseId: caseId,
    matchedCaseName: caseName,
    matchConfidence: 1,
    matchReason: '虚拟测试',
    matchMethod: 'manual',
    targetFolderPath: '06_待确认收件箱/待人工复核归档',
    status: 'staged',
    preservationExpiries: extractPreservationExpiries([{ pageNumber: 1, text: REAL_NOTICE }])
  };
  fs.writeFileSync(
    path.join(itemDir, 'bundle.json'),
    JSON.stringify({
      item,
      rawFileName,
      mimeType: 'text/plain',
      sha256: computeSha256(raw),
      pages: [{ pageNumber: 1, text: REAL_NOTICE }]
    })
  );
}

function deadlineRows(caseId: string): Array<Record<string, unknown>> {
  return getDb()
    .prepare('SELECT event_type, title, event_date, operation_id, remind_before_days, preservation_court, property_summary FROM deadlines WHERE case_id=? ORDER BY event_date')
    .all(caseId) as Array<Record<string, unknown>>;
}

test('confirmPreservation writes one idempotent reminder per expiry date', async () => {
  const { profile } = createNewCase({ caseName: '保全提醒落库测试案' });
  seedBundle('intake_preserve_1', profile.caseId, profile.caseName);
  const res = await commitIntakeAssignments([
    {
      intakeId: 'intake_preserve_1',
      caseId: profile.caseId,
      targetFolderPath: '06_待确认收件箱/待人工复核归档',
      confirmPreservation: true
    }
  ]);
  assert.equal(res.results[0].ok, true);
  assert.equal(res.results[0].preservationError, undefined);
  const rows = deadlineRows(profile.caseId);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((r) => r.event_date), ['2027-05-27', '2027-05-31']);
  assert.equal(rows[0].event_type, '保全到期');
  assert.equal(rows[0].title, '保全到期（银行存款）');
  assert.equal(rows[0].remind_before_days, '[30,15,7,1]');
  assert.equal(rows[0].preservation_court, '广东省深圳市龙岗区人民法院');
});

test('re-committing the same notice (duplicate path) never duplicates reminders', async () => {
  const { profile } = createNewCase({ caseName: '保全重复登记幂等案' });
  const assignment = {
    intakeId: 'intake_preserve_2',
    caseId: profile.caseId,
    targetFolderPath: '06_待确认收件箱/待人工复核归档',
    confirmPreservation: true
  };
  seedBundle('intake_preserve_2', profile.caseId, profile.caseName);
  const first = await commitIntakeAssignments([assignment]);
  assert.equal(first.results[0].ok, true);
  assert.equal(deadlineRows(profile.caseId).length, 2);
  // Same content re-dropped: duplicate document path also records preservation.
  seedBundle('intake_preserve_2', profile.caseId, profile.caseName);
  const second = await commitIntakeAssignments([assignment]);
  assert.equal(second.results[0].ok, true);
  assert.equal(second.results[0].duplicate, true);
  assert.equal(deadlineRows(profile.caseId).length, 2, 'operationId dedup keeps exactly two reminders');
});

test('without confirmPreservation no reminder is created', async () => {
  const { profile } = createNewCase({ caseName: '不登记保全提醒案' });
  seedBundle('intake_preserve_3', profile.caseId, profile.caseName);
  const res = await commitIntakeAssignments([
    { intakeId: 'intake_preserve_3', caseId: profile.caseId, targetFolderPath: '06_待确认收件箱/待人工复核归档' }
  ]);
  assert.equal(res.results[0].ok, true);
  assert.equal(deadlineRows(profile.caseId).length, 0);
});

test('preservation failure does not fail the material commit', async () => {
  const { profile } = createNewCase({ caseName: '保全登记失败容错案' });
  seedBundle('intake_preserve_4', profile.caseId, profile.caseName);
  const res = await commitIntakeAssignments(
    [
      {
        intakeId: 'intake_preserve_4',
        caseId: profile.caseId,
        targetFolderPath: '06_待确认收件箱/待人工复核归档',
        confirmPreservation: true
      }
    ],
    async () => {
      throw new Error('mock preservation failure');
    }
  );
  assert.equal(res.results[0].ok, true);
  assert.match(res.results[0].preservationError || '', /mock preservation failure/);
});

test('P0-06 同页同日不同保全对象分别提取，不按页码与日期合并', () => {
  const text = [
    '冻结甲公司在上海银行账户内的存款至2027年5月27日。',
    '查封乙公司名下房产至2027年5月27日。'
  ].join('\n');
  const drafts = extractPreservationExpiries([{ pageNumber: 1, text }]);
  assert.equal(drafts.length, 2, '同日不同对象必须保留两条候选');
  assert.deepEqual(drafts.map((item) => item.eventDate), ['2027-05-27', '2027-05-27']);
  assert.deepEqual(drafts.map((item) => item.propertySummary).sort(), ['不动产', '银行存款']);
  assert.notEqual(drafts[0].quote, drafts[1].quote);
});

test('P0-04 逗号与千分位金额不再截断保全条款，不漏提常见中文表述', () => {
  const commaProse = extractPreservationExpiries([{
    pageNumber: 1,
    text: '本院查封乙公司名下房产，期限至2027年5月27日。冻结甲公司存款1,000,000元至2027年5月28日。'
  }]);
  assert.equal(commaProse.length, 2, '逗号句式与千分位金额均须提取');
  assert.deepEqual(commaProse.map((item) => item.eventDate), ['2027-05-27', '2027-05-28']);
  assert.deepEqual(commaProse.map((item) => item.propertySummary).sort(), ['不动产', '银行存款']);
});

test('P0-04 表格同日同类不同账户分别保留，不按日期与“银行存款”合并', () => {
  const text = [
    '序号 权利人 保全财产 实施保全措施时间 保全期限 保全到期日',
    '1',
    '甲公司在甲银行',
    '62220001 账户内的存款已冻结',
    '2026年5月27日 壹年 2027年5月27日',
    '2',
    '甲公司在乙银行',
    '62220002 账户内的存款已冻结',
    '2026年5月27日 壹年 2027年5月27日'
  ].join('\n');
  const drafts = extractPreservationExpiries([{ pageNumber: 1, text }]);
  assert.equal(drafts.length, 2, '同日同类不同银行账户必须各自成为候选');
  assert.deepEqual(drafts.map((item) => item.eventDate), ['2027-05-27', '2027-05-27']);
  assert.notEqual(drafts[0].quote, drafts[1].quote);
});


test('B1 逗号后是同一保全动作的期限说明时不拆分，并支持“并查封”并列对象', () => {
  const commaExpiry = extractPreservationExpiries([{
    pageNumber: 1,
    text: '本院冻结被申请人账户存款，冻结期限至2027年5月27日。'
  }]);
  assert.equal(commaExpiry.length, 1);
  assert.equal(commaExpiry[0].eventDate, '2027-05-27');
  assert.equal(commaExpiry[0].propertySummary, '银行存款', '对象信息不得被逗号后的“冻结期限”拆丢');
  const parallel = extractPreservationExpiries([{
    pageNumber: 1,
    text: '冻结甲公司存款至2027年5月27日，并查封乙公司房产至2027年6月1日。'
  }]);
  assert.equal(parallel.length, 2);
  assert.deepEqual(parallel.map((item) => item.propertySummary).sort(), ['不动产', '银行存款']);
});
